'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { FeishuSyncCoordinator, normalizeRow, validateDate } = require('./sync-core');
const { FeishuSheetsAdapter, createSyncServer } = require('./sync-server');

class MockAdapter {
  constructor() {
    this.rows = [];
    this.writes = [];
    this.failAfterFirstWrite = false;
    this.skippedImages = 0;
  }

  async getSnapshot() {
    return {
      rows: this.rows.map(row => ({ ...row })),
      lastRow: this.rows.reduce((max, row) => Math.max(max, row.rowIndex), 1)
    };
  }

  findRemoteRow(snapshot, date, ticketId) {
    const row = snapshot.rows.find(item => item.date === date && item.ticketId === ticketId);
    return row ? row.rowIndex : null;
  }

  async writeTicket(row, rowIndex) {
    this.writes.push({ ticketId: row.ticketId, rowIndex });
    const existing = this.rows.find(item => item.rowIndex === rowIndex);
    const stored = { date: row.date, ticketId: row.ticketId, rowIndex, solution: row.solution };
    if (existing) Object.assign(existing, stored);
    else this.rows.push(stored);
    if (this.failAfterFirstWrite) {
      this.failAfterFirstWrite = false;
      throw new Error('模拟写入成功但响应丢失');
    }
    return { skippedImages: this.skippedImages };
  }
}

function makeRow(ticketId, date = '2026-11-21') {
  return { date, ticketId, solution: '处理完成' };
}

function normalizeTestRow(ticketId, count) {
  const row = makeRow(ticketId);
  row.images = Array.from({ length: count }, (_, index) => ({ name: `img-${index + 1}.png`, extension: 'png', data: 'aGVsbG8=' }));
  return normalizeRow(row);
}

function createCoordinator(adapter) {
  return new FeishuSyncCoordinator({ dbPath: ':memory:', adapter });
}

test('严格验证 ISO 日期', () => {
  assert.equal(validateDate('2026-11-21'), true);
  assert.equal(validateDate('2026-02-30'), false);
  assert.equal(validateDate('2026-13-01'), false);
  assert.equal(validateDate('21/11/2026'), false);
});

test('并发请求的同日同工单只追加一次', async () => {
  const adapter = new MockAdapter();
  const coordinator = createCoordinator(adapter);
  try {
    const results = await Promise.all([
      coordinator.importRows([makeRow('2098754533906300996')]),
      coordinator.importRows([makeRow('2098754533906300996')])
    ]);
    assert.equal(results.reduce((sum, result) => sum + result.imported, 0), 1);
    assert.equal(results.reduce((sum, result) => sum + result.duplicates.length, 0), 1);
    assert.equal(adapter.rows.length, 1);
    assert.equal(adapter.writes.length, 1);
  } finally {
    coordinator.close();
  }
});

test('同一工单不同日期允许再次导入', async () => {
  const adapter = new MockAdapter();
  const coordinator = createCoordinator(adapter);
  try {
    const first = await coordinator.importRows([makeRow('2098754533906300996', '2026-11-20')]);
    const second = await coordinator.importRows([makeRow('2098754533906300996', '2026-11-21')]);
    assert.equal(first.imported, 1);
    assert.equal(second.imported, 1);
    assert.equal(adapter.rows.length, 2);
    assert.notEqual(adapter.rows[0].rowIndex, adapter.rows[1].rowIndex);
  } finally {
    coordinator.close();
  }
});

test('批次内重复工单只写一次并回报重复', async () => {
  const adapter = new MockAdapter();
  const coordinator = createCoordinator(adapter);
  try {
    const result = await coordinator.importRows([
      makeRow('2098754533906300996'),
      makeRow('2098754533906300996')
    ]);
    assert.equal(result.imported, 1);
    assert.equal(result.duplicates.length, 1);
    assert.equal(adapter.rows.length, 1);
  } finally {
    coordinator.close();
  }
});

test('写入响应丢失后在原行恢复，不重复追加', async () => {
  const adapter = new MockAdapter();
  adapter.failAfterFirstWrite = true;
  const coordinator = createCoordinator(adapter);
  try {
    const failed = await coordinator.importRows([makeRow('2098754533906300996')]);
    assert.equal(failed.ok, false);
    assert.equal(adapter.rows.length, 1);
    const recovered = await coordinator.importRows([makeRow('2098754533906300996')]);
    assert.equal(recovered.recovered, 1);
    assert.equal(recovered.imported, 0);
    assert.equal(recovered.duplicates.length, 1);
    assert.equal(adapter.rows.length, 1);
    assert.deepEqual(adapter.writes.map(item => item.rowIndex), [2, 2]);
  } finally {
    coordinator.close();
  }
});

test('只将表格中缺失的已导入工单列为候选，并从当前末行连续追加', async () => {
  const adapter = new MockAdapter();
  const coordinator = createCoordinator(adapter);
  const row = makeRow('2098754533906300996');
  try {
    await coordinator.importRows([row]);
    adapter.rows.length = 0;
    const duplicate = await coordinator.importRows([row]);
    assert.deepEqual(duplicate.reimportAvailable, [{ date: row.date, ticketId: row.ticketId, reason: '表格中已找不到工单行' }]);
    const result = await coordinator.reimportRows([{ date: row.date, ticketId: row.ticketId, solution: '客户端伪造值' }]);
    assert.equal(result.reimported, 1);
    assert.equal(adapter.rows[0].rowIndex, 2);
    assert.equal(adapter.rows[0].solution, '处理完成');
    const audit = coordinator.db.prepare('SELECT * FROM ticket_reimports WHERE date = ? AND ticket_id = ?').get(row.date, row.ticketId);
    assert.equal(audit.source_row_index, 2);
    assert.equal(audit.target_row_index, 2);
    assert.equal(audit.status, 'done');
  } finally {
    coordinator.close();
  }
});
test('表格中仍存在的工单会在重新导入时被二次核验拦截', async () => {
  const adapter = new MockAdapter();
  const coordinator = createCoordinator(adapter);
  const row = makeRow('2098754533906300996');
  try {
    await coordinator.importRows([row]);
    const result = await coordinator.reimportRows([{ date: row.date, ticketId: row.ticketId }]);
    assert.equal(result.reimported, 0);
    assert.equal(result.skipped.length, 1);
    assert.match(result.skipped[0].reason, /表格中已存在/);
    assert.equal(adapter.writes.length, 1);
  } finally {
    coordinator.close();
  }
});

test('五条已删除记录从当前末行连续补回，不因旧行号多空一行', async () => {
  const adapter = new MockAdapter();
  adapter.rows.push({ date: '2026-10-01', ticketId: '999999999999', rowIndex: 2030, solution: '保留数据' });
  const coordinator = createCoordinator(adapter);
  const rows = Array.from({ length: 5 }, (_, index) => makeRow(String(2098754533906300996n + BigInt(index))));
  try {
    await coordinator.importRows(rows);
    assert.deepEqual(adapter.rows.filter(row => row.ticketId !== '999999999999').map(row => row.rowIndex), [2031, 2032, 2033, 2034, 2035]);
    adapter.rows = adapter.rows.filter(row => row.ticketId === '999999999999');
    const duplicate = await coordinator.importRows(rows);
    assert.equal(duplicate.reimportAvailable.length, 5);
    const result = await coordinator.reimportRows(rows.map(row => ({ date: row.date, ticketId: row.ticketId })));
    assert.equal(result.reimported, 5);
    assert.deepEqual(adapter.rows.filter(row => row.ticketId !== '999999999999').map(row => row.rowIndex), [2031, 2032, 2033, 2034, 2035]);
    assert.deepEqual(adapter.rows.find(row => row.ticketId === '999999999999'), { date: '2026-10-01', ticketId: '999999999999', rowIndex: 2030, solution: '保留数据' });
  } finally {
    coordinator.close();
  }
});
test('重新导入响应丢失后在预留行恢复，不产生第二条记录', async () => {
  const adapter = new MockAdapter();
  const coordinator = createCoordinator(adapter);
  const row = makeRow('2098754533906300996');
  const identity = { date: row.date, ticketId: row.ticketId };
  try {
    await coordinator.importRows([row]);
    adapter.rows.length = 0;
    adapter.failAfterFirstWrite = true;
    const failed = await coordinator.reimportRows([identity]);
    assert.equal(failed.ok, false);
    const pending = await coordinator.importRows([row]);
    assert.match(pending.reimportAvailable[0].reason, /未完成/);
    const recovered = await coordinator.reimportRows([identity]);
    assert.equal(recovered.reimported, 1);
    assert.equal(adapter.rows.length, 1);
    assert.deepEqual(adapter.writes.map(item => item.rowIndex), [2, 2, 2]);
    const audit = coordinator.db.prepare('SELECT status FROM ticket_reimports WHERE date = ? AND ticket_id = ?').get(row.date, row.ticketId);
    assert.equal(audit.status, 'done');
  } finally {
    coordinator.close();
  }
});

test('飞书单元格日期格式使用斜杠且保留工单号', () => {
  const adapter = new FeishuSheetsAdapter({});
  const values = adapter.buildValues(makeRow('2098754533906300996'), {
    width: 2,
    headerMap: { date: 1, ticketId: 2 },
    imageColumns: []
  });
  assert.deepEqual(values, ['2026/11/21', '2098754533906300996']);
});

test('图片列不足时工单仍成功并报告跳过数量', async () => {
  const adapter = new MockAdapter();
  adapter.skippedImages = 2;
  const coordinator = createCoordinator(adapter);
  try {
    const row = makeRow('2098754533906300996');
    row.images = [{ name: 'one.png', extension: 'png', data: 'aGVsbG8=' }, { name: 'two.png', extension: 'png', data: 'aGVsbG8=' }];
    const result = await coordinator.importRows([row]);
    assert.equal(result.ok, true);
    assert.equal(result.imported, 1);
    assert.deepEqual(result.imageWarnings, [{ ticketId: '2098754533906300996', skippedImages: 2 }]);
    assert.equal(adapter.rows.length, 1);
  } finally {
    coordinator.close();
  }
});

test('飞书写入只保存有图片列的图片，其余返回跳过数', async () => {
  const adapter = new FeishuSheetsAdapter({});
  const imageRanges = [];
  adapter.writeValuesAtRow = async () => {};
  adapter.request = async (method, endpoint, body) => { imageRanges.push(body.range); return {}; };
  const snapshot = {
    width: 12,
    headerMap: { date: 1, ticketId: 2 },
    imageColumns: [12, 13],
    target: { sheetId: 'sheet-id', spreadsheetToken: 'spreadsheet-token' }
  };
  const row = normalizeTestRow('2098754533906300996', 3);
  const result = await adapter.writeTicket(row, 2, snapshot);
  assert.equal(result.skippedImages, 1);
  assert.deepEqual(imageRanges, ['sheet-id!L2:L2', 'sheet-id!M2:M2']);
});

test('恢复失败工单时也汇总被跳过的图片', async () => {
  const adapter = new MockAdapter();
  adapter.failAfterFirstWrite = true;
  const coordinator = createCoordinator(adapter);
  try {
    const row = makeRow('2098754533906300996');
    row.images = [{ name: 'one.png', extension: 'png', data: 'aGVsbG8=' }];
    const failed = await coordinator.importRows([row]);
    assert.equal(failed.ok, false);
    adapter.skippedImages = 3;
    const recovered = await coordinator.importRows([row]);
    assert.equal(recovered.recovered, 1);
    assert.deepEqual(recovered.imageWarnings, [{ ticketId: '2098754533906300996', skippedImages: 3 }]);
  } finally {
    coordinator.close();
  }
});

test('共享 HTTP 服务拒绝无效密钥，并串行去重并发客户端', async () => {
  const adapter = new MockAdapter();
  const coordinator = createCoordinator(adapter);
  const apiKey = 'test-sync-key-with-at-least-24-chars';
  const server = createSyncServer({ coordinator, apiKey });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const endpoint = `http://127.0.0.1:${address.port}/api/import`;
  try {
    const denied = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rows: [makeRow('2098754533906300996')] }) });
    assert.equal(denied.status, 401);
    const submit = () => fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` }, body: JSON.stringify({ rows: [makeRow('2098754533906300996')] }) });
    const responses = await Promise.all([submit(), submit()]);
    const results = await Promise.all(responses.map(response => response.json()));
    assert.equal(responses.every(response => response.status === 200), true);
    assert.equal(results.reduce((sum, result) => sum + result.imported, 0), 1);
    assert.equal(results.reduce((sum, result) => sum + result.duplicates.length, 0), 1);
    assert.equal(adapter.rows.length, 1);
    const reimportEndpoint = `http://127.0.0.1:${address.port}/api/reimport`;
    const deniedReimport = await fetch(reimportEndpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rows: [{ date: '2026-11-21', ticketId: '2098754533906300996' }] }) });
    assert.equal(deniedReimport.status, 401);
    const blockedReimport = await fetch(reimportEndpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` }, body: JSON.stringify({ rows: [{ date: '2026-11-21', ticketId: '2098754533906300996' }] }) });
    assert.equal(blockedReimport.status, 200);
    const blockedResult = await blockedReimport.json();
    assert.match(blockedResult.skipped[0].reason, /表格中已存在/);
    assert.equal(adapter.writes.length, 1);
  } finally {
    await new Promise(resolve => server.close(resolve));
    coordinator.close();
  }
});
