'use strict';

const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

function hashPayload(row) {
  return crypto.createHash('sha256').update(JSON.stringify(row)).digest('hex');
}

function validateDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function normalizeRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('工单数据格式无效');
  const date = String(row.date || '');
  const ticketId = String(row.ticketId || '').trim();
  if (!validateDate(date)) throw new Error('工单日期必须为 YYYY-MM-DD');
  if (!/^\d{8,30}$/.test(ticketId)) throw new Error('工单号格式无效');
  const images = Array.isArray(row.images) ? row.images : [];
  if (images.length > 30) throw new Error('单个工单最多同步 30 张图片');
  const cleanImages = images.map((image, index) => {
    const extension = String(image.extension || '').toLowerCase();
    if (!['png', 'jpeg'].includes(extension)) throw new Error('图片格式仅支持 PNG/JPEG');
    const data = String(image.data || '');
    if (!data || !/^[A-Za-z0-9+/]+={0,2}$/.test(data) || data.length % 4 !== 0) throw new Error('图片数据格式无效');
    if (Buffer.byteLength(data, 'base64') > 8 * 1024 * 1024) throw new Error('单张图片不能超过 8 MB');
    return {
      name: String(image.name || `${ticketId}-${index + 1}.${extension}`).slice(0, 120),
      extension,
      data
    };
  });
  return {
    date,
    ticketId,
    contacted: String(row.contacted || ''),
    solution: String(row.solution || ''),
    problemType: String(row.problemType || ''),
    resolved: String(row.resolved || ''),
    software: String(row.software || ''),
    estimatedTime: String(row.estimatedTime || ''),
    name: String(row.name || ''),
    dispatcher: String(row.dispatcher || '行星工单'),
    note: String(row.note || ''),
    images: cleanImages
  };
}

class FeishuSyncCoordinator {
  constructor({ dbPath, adapter }) {
    if (!adapter || typeof adapter.getSnapshot !== 'function' || typeof adapter.writeTicket !== 'function' || typeof adapter.findRemoteRow !== 'function') {
      throw new Error('缺少飞书表格适配器');
    }
    this.adapter = adapter;
    this.db = new DatabaseSync(dbPath || ':memory:');
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS ticket_imports (
        date TEXT NOT NULL,
        ticket_id TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL,
        row_index INTEGER,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (date, ticket_id)
      );
      CREATE TABLE IF NOT EXISTS ticket_reimports (
        date TEXT NOT NULL,
        ticket_id TEXT NOT NULL,
        attempt_no INTEGER NOT NULL,
        source_row_index INTEGER,
        target_row_index INTEGER NOT NULL,
        status TEXT NOT NULL,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (date, ticket_id, attempt_no)
      );
      UPDATE ticket_reimports SET status = 'failed', error = '服务重启后可安全重试' WHERE status = 'processing';
      UPDATE ticket_imports SET status = 'failed', error = '服务重启后自动恢复' WHERE status = 'processing';
    `);
    this.queue = Promise.resolve();
  }

  close() {
    this.db.close();
  }

  enqueue(task) {
    const result = this.queue.then(task);
    this.queue = result.catch(() => {});
    return result;
  }

  async importRows(inputRows) {
    return this.enqueue(async () => {
      if (!Array.isArray(inputRows) || inputRows.length === 0) throw new Error('没有可同步的工单');
      if (inputRows.length > 300) throw new Error('单次最多同步 300 条工单');
      const rows = inputRows.map(normalizeRow);
      const seen = new Set();
      const uniqueRows = [];
      const inBatchDuplicates = [];
      for (const row of rows) {
        const key = `${row.date}\0${row.ticketId}`;
        if (seen.has(key)) inBatchDuplicates.push({ date: row.date, ticketId: row.ticketId, reason: '本批次重复' });
        else {
          seen.add(key);
          uniqueRows.push(row);
        }
      }

      const now = new Date().toISOString();
      for (const row of uniqueRows) {
        const prior = this.findRecord(row.date, row.ticketId);
        if (prior && prior.status === 'failed') {
          this.db.prepare('UPDATE ticket_imports SET payload_hash = ?, payload_json = ?, updated_at = ? WHERE date = ? AND ticket_id = ? AND status = \'failed\'')
            .run(hashPayload(row), JSON.stringify(row), now, row.date, row.ticketId);
        }
      }
      const snapshot = await this.adapter.getSnapshot();
      const counts = { imported: 0, duplicates: inBatchDuplicates, recovered: 0, imageWarnings: [], reimportAvailable: [] };
      await this.recoverPending(snapshot, counts);

      for (const row of uniqueRows) {
        const prior = this.findRecord(row.date, row.ticketId);
        const remoteRow = this.adapter.findRemoteRow(snapshot, row.date, row.ticketId);
        if (prior && prior.status === 'done') {
          counts.duplicates.push({ date: row.date, ticketId: row.ticketId, reason: '服务端已记录' });
          const latestReimport = this.findLatestReimport(row.date, row.ticketId);
          const resumePendingReimport = latestReimport && ['processing', 'failed'].includes(latestReimport.status) && remoteRow === latestReimport.target_row_index;
          if (!remoteRow || resumePendingReimport) {
            counts.reimportAvailable.push({ date: row.date, ticketId: row.ticketId, reason: resumePendingReimport ? '上次重新导入未完成，可恢复预留行' : '表格中已找不到工单行' });
          }
          continue;
        }
        if (remoteRow && (!prior || prior.status !== 'failed')) {
          this.markRemoteDuplicate(row, remoteRow);
          counts.duplicates.push({ date: row.date, ticketId: row.ticketId, reason: '表格中已存在' });
          continue;
        }

        const rowIndex = prior && prior.row_index ? prior.row_index : snapshot.lastRow + 1;
        if (!prior) snapshot.lastRow = rowIndex;
        const payloadHash = hashPayload(row);
        this.reserve(row, payloadHash, rowIndex);
        try {
          const writeResult = await this.adapter.writeTicket(row, rowIndex, snapshot);
          this.recordImageWarning(counts, row, writeResult);
          this.markDone(row, rowIndex);
          snapshot.rows.push({ rowIndex, date: row.date, ticketId: row.ticketId });
          snapshot.lastRow = Math.max(snapshot.lastRow, rowIndex);
          counts.imported += 1;
        } catch (error) {
          this.markFailed(row, error);
          return {
            ok: false,
            ...counts,
            failed: { date: row.date, ticketId: row.ticketId, message: error.message },
            message: `同步在工单 ${row.ticketId} 处中断；已写入内容会在下次同步时按原行恢复，不会重复追加。`
          };
        }
      }
      return { ok: true, ...counts };
    });
  }

  async reimportRows(inputRows) {
    return this.enqueue(async () => {
      if (!Array.isArray(inputRows) || inputRows.length === 0) throw new Error('没有选择要重新导入的工单');
      if (inputRows.length > 300) throw new Error('单次最多重新导入 300 条工单');
      const rows = inputRows.map(input => {
        const identity = normalizeRow({ date: input && input.date, ticketId: input && input.ticketId });
        return { date: identity.date, ticketId: identity.ticketId };
      });
      const snapshot = await this.adapter.getSnapshot();
      const counts = { reimported: 0, skipped: [], imageWarnings: [] };
      const seen = new Set();
      for (const requestedRow of rows) {
        const key = `${requestedRow.date}\0${requestedRow.ticketId}`;
        if (seen.has(key)) {
          counts.skipped.push({ date: requestedRow.date, ticketId: requestedRow.ticketId, reason: '本批次重复' });
          continue;
        }
        seen.add(key);
        const prior = this.findRecord(requestedRow.date, requestedRow.ticketId);
        if (!prior || prior.status !== 'done') {
          counts.skipped.push({ date: requestedRow.date, ticketId: requestedRow.ticketId, reason: '服务端没有可重新导入的成功记录' });
          continue;
        }
        const row = normalizeRow(JSON.parse(prior.payload_json));

        const latest = this.findLatestReimport(row.date, row.ticketId);
        const targetSnapshot = latest && { ...snapshot, rows: snapshot.rows.filter(item => item.rowIndex === latest.target_row_index) };
        const targetContainsTicket = latest && this.adapter.findRemoteRow(targetSnapshot, row.date, row.ticketId) === latest.target_row_index;
        const remoteRow = this.adapter.findRemoteRow(snapshot, row.date, row.ticketId);
        const resume = latest && ['processing', 'failed'].includes(latest.status) && targetContainsTicket && remoteRow === latest.target_row_index;
        if (remoteRow && !resume) {
          counts.skipped.push({ date: row.date, ticketId: row.ticketId, reason: '飞书表格中已存在，未重复写入' });
          continue;
        }

        const now = new Date().toISOString();
        let attemptNo;
        let rowIndex;
        if (resume) {
          attemptNo = latest.attempt_no;
          rowIndex = latest.target_row_index;
          this.db.prepare(`UPDATE ticket_reimports SET status = 'processing', error = NULL, updated_at = ? WHERE date = ? AND ticket_id = ? AND attempt_no = ?`)
            .run(now, row.date, row.ticketId, attemptNo);
        } else {
          if (latest && ['processing', 'failed'].includes(latest.status)) {
            this.db.prepare(`UPDATE ticket_reimports SET status = 'abandoned', error = ?, updated_at = ? WHERE date = ? AND ticket_id = ? AND attempt_no = ?`)
              .run('未在预留行发现该工单；改为追加到当前表格末尾', now, row.date, row.ticketId, latest.attempt_no);
          }
          attemptNo = (latest ? latest.attempt_no : 0) + 1;
          rowIndex = snapshot.lastRow + 1;
          this.db.prepare(`INSERT INTO ticket_reimports
            (date, ticket_id, attempt_no, source_row_index, target_row_index, status, error, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, 'processing', NULL, ?, ?)`)
            .run(row.date, row.ticketId, attemptNo, prior.row_index, rowIndex, now, now);
        }

        try {
          const writeResult = await this.adapter.writeTicket(row, rowIndex, snapshot);
          this.recordImageWarning(counts, row, writeResult);
          const completedAt = new Date().toISOString();
          this.db.prepare(`UPDATE ticket_reimports SET status = 'done', error = NULL, updated_at = ? WHERE date = ? AND ticket_id = ? AND attempt_no = ?`)
            .run(completedAt, row.date, row.ticketId, attemptNo);
          this.db.prepare(`UPDATE ticket_imports SET payload_hash = ?, payload_json = ?, row_index = ?, error = NULL, updated_at = ? WHERE date = ? AND ticket_id = ? AND status = 'done'`)
            .run(hashPayload(row), JSON.stringify(row), rowIndex, completedAt, row.date, row.ticketId);
          snapshot.rows.push({ rowIndex, date: row.date, ticketId: row.ticketId });
          snapshot.lastRow = Math.max(snapshot.lastRow, rowIndex);
          counts.reimported += 1;
        } catch (error) {
          this.db.prepare(`UPDATE ticket_reimports SET status = 'failed', error = ?, updated_at = ? WHERE date = ? AND ticket_id = ? AND attempt_no = ?`)
            .run(String(error && error.message || error).slice(0, 1000), new Date().toISOString(), row.date, row.ticketId, attemptNo);
          return {
            ok: false,
            ...counts,
            failed: { date: row.date, ticketId: row.ticketId, message: error.message },
            message: `重新导入工单 ${row.ticketId} 失败；可安全重试，服务端会先检查预留行，不会覆盖其他工单。`
          };
        }
      }
      return { ok: true, ...counts };
    });
  }


  findRecord(date, ticketId) {
    return this.db.prepare('SELECT * FROM ticket_imports WHERE date = ? AND ticket_id = ?').get(date, ticketId) || null;
  }

  findLatestReimport(date, ticketId) {
    return this.db.prepare('SELECT * FROM ticket_reimports WHERE date = ? AND ticket_id = ? ORDER BY attempt_no DESC LIMIT 1').get(date, ticketId) || null;
  }
  reserve(row, payloadHash, rowIndex) {
    const now = new Date().toISOString();
    const existing = this.findRecord(row.date, row.ticketId);
    if (existing && existing.status !== 'failed') throw new Error('工单已被其他同步任务占用');
    this.db.prepare(`
      INSERT INTO ticket_imports(date, ticket_id, payload_hash, payload_json, status, row_index, error, created_at, updated_at)
      VALUES(?, ?, ?, ?, 'processing', ?, NULL, ?, ?)
      ON CONFLICT(date, ticket_id) DO UPDATE SET
        payload_hash = excluded.payload_hash,
        payload_json = excluded.payload_json,
        status = 'processing',
        row_index = COALESCE(ticket_imports.row_index, excluded.row_index),
        error = NULL,
        updated_at = excluded.updated_at
    `).run(row.date, row.ticketId, payloadHash, JSON.stringify(row), rowIndex, now, now);
  }

  markDone(row, rowIndex) {
    this.db.prepare(`UPDATE ticket_imports SET status = 'done', row_index = ?, error = NULL, updated_at = ? WHERE date = ? AND ticket_id = ?`)
      .run(rowIndex, new Date().toISOString(), row.date, row.ticketId);
  }

  markFailed(row, error) {
    this.db.prepare(`UPDATE ticket_imports SET status = 'failed', error = ?, updated_at = ? WHERE date = ? AND ticket_id = ?`)
      .run(String(error && error.message || error).slice(0, 1000), new Date().toISOString(), row.date, row.ticketId);
  }

  markRemoteDuplicate(row, rowIndex) {
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO ticket_imports(date, ticket_id, payload_hash, payload_json, status, row_index, error, created_at, updated_at)
      VALUES(?, ?, ?, ?, 'done', ?, NULL, ?, ?)
      ON CONFLICT(date, ticket_id) DO UPDATE SET status = 'done', row_index = excluded.row_index, error = NULL, updated_at = excluded.updated_at
    `).run(row.date, row.ticketId, hashPayload(row), JSON.stringify(row), rowIndex, now, now);
  }

  recordImageWarning(counts, row, writeResult) {
    const skippedImages = Number(writeResult && writeResult.skippedImages || 0);
    if (skippedImages > 0) counts.imageWarnings.push({ ticketId: row.ticketId, skippedImages });
  }

  async recoverPending(snapshot, counts) {
    const pending = this.db.prepare(`SELECT * FROM ticket_imports WHERE status = 'failed' ORDER BY row_index`).all();
    for (const record of pending) {
      const row = JSON.parse(record.payload_json);
      const remoteRow = this.adapter.findRemoteRow(snapshot, row.date, row.ticketId);
      const rowIndex = record.row_index || (remoteRow || snapshot.lastRow + 1);
      try {
        const writeResult = await this.adapter.writeTicket(row, rowIndex, snapshot);
        this.recordImageWarning(counts, row, writeResult);
        this.markDone(row, rowIndex);
        snapshot.rows.push({ rowIndex, date: row.date, ticketId: row.ticketId });
        snapshot.lastRow = Math.max(snapshot.lastRow, rowIndex);
        counts.recovered += 1;
      } catch (error) {
        this.markFailed(row, error);
        throw new Error(`上次同步的工单 ${row.ticketId} 尚未恢复成功：${error.message}`);
      }
    }
  }
}

module.exports = { FeishuSyncCoordinator, normalizeRow, validateDate };
