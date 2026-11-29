'use strict';

const http = require('node:http');
const path = require('node:path');
const { timingSafeEqual } = require('node:crypto');
const { FeishuSyncCoordinator } = require('./sync-core');

const API_BASE = 'https://open.feishu.cn/open-apis';
const MAX_BODY_BYTES = 64 * 1024 * 1024;
const MAX_SCAN_ROWS = 20000;

function normalizeHeader(value) {
  return String(value || '').replace(/[\s\u3000_：:（）()]/g, '').toLowerCase();
}

const FIELD_ALIASES = {
  date: ['日期'],
  ticketId: ['工单号', '工单id', '工单编号'],
  contacted: ['是否接通'],
  solution: ['解决方案', '解决方法', '协助情况'],
  problemType: ['问题类型'],
  resolved: ['是否解决', '问题是否解决'],
  software: ['是否软件问题'],
  estimatedTime: ['预测时间', '时长范围'],
  name: ['名字', '受理人', '处理人'],
  dispatcher: ['派单人'],
  note: ['备注']
};

function columnName(number) {
  let name = '';
  for (let n = number; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

function dateMatches(value, date) {
  const text = String(value == null ? '' : value).trim();
  if (!text) return false;
  if (text.slice(0, 10) === date) return true;
  const [, year, month, day] = text.match(/^(\d{4})[/.年-](\d{1,2})[/.月-](\d{1,2})/) || [];
  if (year && `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}` === date) return true;
  const [, shortMonth, shortDay] = text.match(/^(\d{1,2})月(\d{1,2})日?$/) || [];
  if (shortMonth && Number(shortMonth) === Number(date.slice(5, 7)) && Number(shortDay) === Number(date.slice(8, 10))) return true;
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const milliseconds = Math.round(Number(text) * 86400000) + Date.UTC(1899, 11, 30);
    return new Date(milliseconds).toISOString().slice(0, 10) === date;
  }
  return false;
}

class FeishuSheetsAdapter {
  constructor(config) {
    this.config = config;
    this.token = null;
    this.tokenExpiresAt = 0;
    this.target = null;
  }

  configured() {
    return Boolean(this.config.appId && this.config.appSecret && this.config.wikiNodeToken);
  }

  async request(method, endpoint, body) {
    const token = await this.getTenantToken();
    const response = await fetch(API_BASE + endpoint, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json; charset=utf-8' })
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(45000)
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || (payload.code !== undefined && payload.code !== 0)) {
      const message = payload.msg || payload.message || response.statusText;
      throw new Error(`飞书 API ${response.status}: ${message}`);
    }
    return payload.data || {};
  }

  async getTenantToken() {
    if (this.token && Date.now() < this.tokenExpiresAt) return this.token;
    const response = await fetch(`${API_BASE}/auth/v3/tenant_access_token/internal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ app_id: this.config.appId, app_secret: this.config.appSecret }),
      signal: AbortSignal.timeout(30000)
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.code !== 0 || !payload.tenant_access_token) {
      throw new Error(`获取飞书访问令牌失败: ${payload.msg || response.statusText}`);
    }
    this.token = payload.tenant_access_token;
    this.tokenExpiresAt = Date.now() + Math.max(60, Number(payload.expire || 7200) - 300) * 1000;
    return this.token;
  }

  async resolveTarget() {
    if (this.target) return this.target;
    if (!this.configured()) throw new Error('服务端尚未配置飞书应用凭据和 Wiki 节点 Token');
    const wiki = await this.request('GET', `/wiki/v2/spaces/get_node?token=${encodeURIComponent(this.config.wikiNodeToken)}`);
    const node = wiki.node || wiki;
    const spreadsheetToken = node.obj_token;
    if (!spreadsheetToken || !/sheet/i.test(String(node.obj_type || 'sheet'))) {
      throw new Error('Wiki 链接未解析到电子表格，请确认该节点是飞书电子表格');
    }
    const sheetData = await this.request('GET', `/sheets/v3/spreadsheets/${encodeURIComponent(spreadsheetToken)}/sheets/query`);
    const sheets = sheetData.sheets || [];
    const wanted = this.config.sheetTitle || '明细登记表';
    const sheet = sheets.find(item => item.title === wanted);
    if (!sheet) throw new Error(`电子表格中找不到工作表“${wanted}”`);
    this.target = { spreadsheetToken, sheetId: sheet.sheet_id || sheet.sheetId, sheetTitle: wanted };
    if (!this.target.sheetId) throw new Error('飞书未返回工作表 ID');
    return this.target;
  }

  async readRange(range) {
    const target = await this.resolveTarget();
    const encodedRange = encodeURIComponent(`${target.sheetId}!${range}`);
    const result = await this.request('GET', `/sheets/v2/spreadsheets/${encodeURIComponent(target.spreadsheetToken)}/values/${encodedRange}?valueRenderOption=ToString`);
    return result.valueRange && result.valueRange.values || [];
  }

  async getSnapshot() {
    const target = await this.resolveTarget();
    const headerRows = await this.readRange('A1:Z1');
    const headers = headerRows[0] || [];
    const width = Math.max(headers.length, 2);
    const headerMap = {};
    for (const [field, aliases] of Object.entries(FIELD_ALIASES)) {
      const names = aliases.map(normalizeHeader);
      const index = headers.findIndex(header => names.includes(normalizeHeader(header)));
      if (index >= 0) headerMap[field] = index + 1;
    }
    const missingFields = Object.keys(FIELD_ALIASES).filter(field => !headerMap[field]);
    if (missingFields.length) {
      const labels = { date: '日期', ticketId: '工单号', contacted: '是否接通', solution: '解决方案', problemType: '问题类型', resolved: '是否解决', software: '是否软件问题', estimatedTime: '预测时间', name: '名字', dispatcher: '派单人', note: '备注' };
      throw new Error(`目标表缺少列标题：${missingFields.map(field => labels[field]).join('、')}；已停止同步`);
    }

    const imageColumns = [];
    headers.forEach((header, index) => {
      const match = String(header || '').match(/^(?:图片|例图)\s*(\d+)$/);
      if (match) imageColumns[Number(match[1]) - 1] = index + 1;
    });

    const rows = [];
    let lastRow = 1;
    for (let start = 2; start <= MAX_SCAN_ROWS + 1; start += 500) {
      const end = Math.min(start + 499, MAX_SCAN_ROWS + 1);
      const values = await this.readRange(`A${start}:${columnName(width)}${end}`);
      let blockHasData = false;
      for (let offset = 0; offset < values.length; offset++) {
        const valuesRow = values[offset] || [];
        if (!valuesRow.some(value => String(value == null ? '' : value).trim() !== '')) continue;
        blockHasData = true;
        const rowIndex = start + offset;
        lastRow = Math.max(lastRow, rowIndex);
        const date = valuesRow[(headerMap.date || 1) - 1];
        const ticketId = String(valuesRow[(headerMap.ticketId || 2) - 1] || '').trim();
        if (ticketId) rows.push({ rowIndex, date, ticketId });
      }
      if (!blockHasData) break;
      if (end === MAX_SCAN_ROWS + 1) {
        throw new Error(`目标表数据已超过安全扫描上限 ${MAX_SCAN_ROWS} 行；为避免覆盖已有数据，已停止同步`);
      }
    }
    return { target, headers, headerMap, imageColumns, rows, lastRow, width };
  }

  findRemoteRow(snapshot, date, ticketId) {
    const row = snapshot.rows.find(item => item.ticketId === ticketId && dateMatches(item.date, date));
    return row ? row.rowIndex : null;
  }

  buildValues(row, snapshot) {
    const width = Math.max(
      snapshot.width || 2,
      ...Object.values(snapshot.headerMap),
      ...snapshot.imageColumns.filter(Number.isInteger),
      0
    );
    const values = new Array(width).fill('');
    for (const field of Object.keys(FIELD_ALIASES)) {
      const column = snapshot.headerMap[field];
      if (column) {
        const value = row[field] == null ? '' : String(row[field]);
        values[column - 1] = field === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value.replace(/-/g, '/') : value;
      }
    }
    return values;
  }

  async writeValuesAtRow(values, rowIndex, snapshot) {
    const target = snapshot.target;
    const range = `${target.sheetId}!A${rowIndex}:${columnName(values.length)}${rowIndex}`;
    await this.request('PUT', `/sheets/v2/spreadsheets/${encodeURIComponent(target.spreadsheetToken)}/values`, {
      valueRange: { range, values: [values] }
    });
  }

  async rowMatches(row, rowIndex, snapshot) {
    const values = (await this.readRange(`A${rowIndex}:${columnName(snapshot.width || 2)}${rowIndex}`))[0] || [];
    const date = values[(snapshot.headerMap.date || 1) - 1];
    const ticketId = String(values[(snapshot.headerMap.ticketId || 2) - 1] || '').trim();
    return ticketId === row.ticketId && dateMatches(date, row.date);
  }

  async writeTicket(row, rowIndex, snapshot) {
    const values = this.buildValues(row, snapshot);
    try {
      await this.writeValuesAtRow(values, rowIndex, snapshot);
    } catch (writeError) {
      try {
        if (!(await this.rowMatches(row, rowIndex, snapshot))) throw writeError;
      } catch (_) {
        throw writeError;
      }
    }

    let skippedImages = 0;
    for (let index = 0; index < row.images.length; index++) {
      const column = snapshot.imageColumns[index];
      if (!column) {
        skippedImages += 1;
        continue;
      }
      const target = snapshot.target;
      const image = row.images[index];
      const cell = `${columnName(column)}${rowIndex}`;
      const range = `${target.sheetId}!${cell}:${cell}`;
      const bytes = Array.from(Buffer.from(image.data, 'base64'));
      await this.request('POST', `/sheets/v2/spreadsheets/${encodeURIComponent(target.spreadsheetToken)}/values_image`, {
        range,
        name: image.name,
        image: bytes
      });
    }
    return { skippedImages };
  }
}

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('请求内容过大，图片请压缩后再同步'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (_) { reject(new Error('请求 JSON 格式无效')); }
    });
    request.on('error', reject);
  });
}

function matchesApiKey(request, expected) {
  const header = String(request.headers.authorization || '');
  const supplied = header.replace(/^Bearer\s+/i, '');
  if (!expected || !supplied) return false;
  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function sendJson(response, status, data) {
  const body = Buffer.from(JSON.stringify(data));
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store'
  });
  response.end(body);
}

function createSyncServer({ coordinator, apiKey }) {
  return http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    if (request.method === 'GET' && url.pathname === '/health') {
      return sendJson(response, 200, { ok: true, service: 'ticket-feishu-sync' });
    }
    if (!['/api/import', '/api/reimport'].includes(url.pathname) || request.method !== 'POST') {
      return sendJson(response, 404, { ok: false, message: 'Not found' });
    }
    if (!matchesApiKey(request, apiKey)) return sendJson(response, 401, { ok: false, message: '同步服务密钥无效' });
    try {
      const body = await readJsonBody(request);
      const result = url.pathname === '/api/reimport' ? await coordinator.reimportRows(body.rows) : await coordinator.importRows(body.rows);
      return sendJson(response, result.ok ? 200 : 207, result);
    } catch (error) {
      const message = String(error && error.message || error);
      const status = /格式|必须|最多|不能超过|无效|没有选择/.test(message) ? 400 : 503;
      return sendJson(response, status, { ok: false, message });
    }
  });
}

function loadConfig() {
  return {
    appId: process.env.FEISHU_APP_ID || '',
    appSecret: process.env.FEISHU_APP_SECRET || '',
    wikiNodeToken: process.env.FEISHU_WIKI_NODE_TOKEN || '',
    sheetTitle: process.env.FEISHU_SHEET_TITLE || '明细登记表',
    apiKey: process.env.SYNC_API_KEY || '',
    dbPath: process.env.SYNC_DB_PATH || path.join(__dirname, 'data', 'ticket-sync.sqlite'),
    host: process.env.HOST || '0.0.0.0',
    port: Number(process.env.PORT || 8787)
  };
}

if (require.main === module) {
  const config = loadConfig();
  if (!config.apiKey || config.apiKey.length < 24) {
    console.error('请设置至少 24 位的 SYNC_API_KEY');
    process.exit(1);
  }
  if (!config.appId || !config.appSecret || !config.wikiNodeToken) {
    console.error('请设置 FEISHU_APP_ID、FEISHU_APP_SECRET 和 FEISHU_WIKI_NODE_TOKEN');
    process.exit(1);
  }
  require('node:fs').mkdirSync(path.dirname(config.dbPath), { recursive: true });
  const adapter = new FeishuSheetsAdapter(config);
  const coordinator = new FeishuSyncCoordinator({ dbPath: config.dbPath, adapter });
  const server = createSyncServer({ coordinator, apiKey: config.apiKey });
  server.listen(config.port, config.host, () => {
    console.log(`工单飞书同步服务已启动: http://${config.host}:${config.port}`);
    console.log(`目标工作表: ${config.sheetTitle}; SQLite: ${config.dbPath}`);
  });
  const shutdown = () => server.close(() => { coordinator.close(); process.exit(0); });
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { FeishuSheetsAdapter, createSyncServer, dateMatches, normalizeHeader };
