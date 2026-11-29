const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const BASE_URL = 'https://planet.zhuanspirit.com';
const LIST_URL = BASE_URL + '/#/home/todayWork';
const SEARCH_TICKET_PATTERN = 'searchTicket';
const SEARCH_TICKET_FULL = 'https://zzkfapi.zhuanspirit.com/ticket/transfer/searchTicket';
const COMPLETED_STATUS = '3';

const args = process.argv.slice(2);
let accountName = 'default';
let headless = false;
let maxDetails = 0;
let debug = false;

for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === '--account' && args[i + 1]) { accountName = args[i + 1]; i++; }
  else if (arg === '--headless') { headless = true; }
  else if (arg === '--max' && args[i + 1]) { maxDetails = parseInt(args[i + 1], 10); i++; }
  else if (arg === '--debug') { debug = true; }
  else if (arg === '--help' || arg === '-h') {
    console.log('Usage: node scraper.js --account <name> [--headless] [--max N] [--debug]');
    process.exit(0);
  }
}

const workspaceDir = __dirname;
const profileDir = path.join(workspaceDir, 'profiles', accountName);
const outputDir = path.join(workspaceDir, 'output');
const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
const baseName = accountName + '_' + today;

fs.mkdirSync(profileDir, { recursive: true });
fs.mkdirSync(outputDir, { recursive: true });

function log(msg) {
  const ts = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  console.log('[' + ts + '] ' + msg);
}

function prompt(question) {
  return new Promise(function(resolve) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, function(answer) { rl.close(); resolve(answer); });
  });
}

function escapeCSV(value) {
  const s = String(value == null ? '' : value);
  if (s.indexOf(',') >= 0 || s.indexOf('"') >= 0 || s.indexOf('\n') >= 0)
    return '"' + s.replace(/"/g, '""') + '"';
  return s;
}
function saveResults(results) {
  const jsonPath = path.join(outputDir, baseName + '.json');
  fs.writeFileSync(jsonPath, JSON.stringify(results, null, 2), 'utf-8');
  const csvPath = path.join(outputDir, baseName + '.csv');
  const header = '\uFEFF\u5DE5\u5355ID,\u89E3\u51B3\u65B9\u6CD5\n';
  const body = results.map(function(r) {
    return [r.ticketId, r.solution].map(escapeCSV).join(',');
  }).join('\n');
  fs.writeFileSync(csvPath, header + body, 'utf-8');
  return { jsonPath: jsonPath, csvPath: csvPath };
}

// Parse fieldContents JSON string to extract solution text
function extractSolution(fieldContentsStr) {
  if (!fieldContentsStr) return '';
  try {
    var fields = JSON.parse(fieldContentsStr);
    for (var i = 0; i < fields.length; i++) {
      if (fields[i].fieldName === '\u901A\u7528\u89E3\u51B3\u65B9\u6848' && fields[i].fieldShowValue && fields[i].fieldShowValue !== '-') {
        return fields[i].fieldShowValue;
      }
    }
    for (var i = 0; i < fields.length; i++) {
      if (fields[i].fieldName === 'C2\u4E00\u7EBF\u4E13\u7528\u89E3\u51B3\u65B9\u6848' && fields[i].fieldShowValue && fields[i].fieldShowValue !== '-') {
        return fields[i].fieldShowValue;
      }
    }
    for (var i = 0; i < fields.length; i++) {
      if (fields[i].fieldShowValue && fields[i].fieldShowValue !== '-') return fields[i].fieldShowValue;
    }
    return '';
  } catch (e) { return ''; }
}

// Check if a timestamp (ms) falls on today's date
function isToday(timestampMs) {
  if (!timestampMs || timestampMs === '-') return false;
  var n = parseInt(timestampMs);
  if (isNaN(n)) return false;
  return new Date(n).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' }) === today;
}

// Parse searchTicket response body into results, optionally filtering by today
function parseSearchTicketBody(body, filterToday) {
  var results = [];
  if (!body || !body.respData || !body.respData.dataList) return results;
  var list = body.respData.dataList;
  for (var i = 0; i < list.length; i++) {
    var item = list[i];
    if (item.status !== COMPLETED_STATUS) continue;
    if (filterToday && !isToday(item.endTime)) continue;
    results.push({
      ticketId: item.ticketId,
      solution: extractSolution(item.fieldContents),
      statusStr: item.statusStr,
      receiver: item.receiver,
      createTime: item.createTime,
      endTime: item.endTime
    });
  }
  return results;
}
async function checkLoggedIn(page) {
  try {
    var text = await page.evaluate(function() { return document.body.innerText.slice(0, 2000); });
    if (/\u4ECA\u65E5\u5DE5\u4F5C|\u5DE5\u5355|todayWork|\u7ED3\u6848|\u7ED3\u5355|\u5904\u7406\u4E2D/.test(text)) return true;
    if (/\u8BF7\u8F93\u5165|\u767B\u5F55|login/i.test(text)) return false;
    return text.length > 500;
  } catch (e) { return false; }
}

async function launchBrowser(hl) {
  return await chromium.launchPersistentContext(profileDir, {
    headless: hl,
    channel: 'msedge',
    viewport: { width: 1440, height: 900 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    args: ['--disable-blink-features=AutomationControlled'],
  });
}

// Set up API interception: captures searchTicket request body and all responses
function setupApiInterception(page, state) {
  page.on('request', function(request) {
    var url = request.url();
    if (url.indexOf(SEARCH_TICKET_PATTERN) >= 0) {
      var postData = request.postData();
      if (postData) {
        state.requestBody = postData;
        state.requestHeaders = {};
        var headers = request.headers();
        for (var k in headers) {
          if (k.toLowerCase() !== 'content-length') state.requestHeaders[k] = headers[k];
        }
        if (debug) log('  [REQ] body: ' + postData.substring(0, 300));
      }
    }
  });
  page.on('response', function(response) {
    var url = response.url();
    if (url.indexOf(SEARCH_TICKET_PATTERN) >= 0) {
      response.json().then(function(body) {
        state.responses.push({ url: url, status: response.status(), body: body, timestamp: Date.now() });
        var pi = body && body.respData && body.respData.pageInfo;
        if (pi && debug) log('  [RES] page=' + pi.pageNum + ' total=' + pi.total);
      }).catch(function() {});
    }
  });
}

// Try clicking the filter button for completed tickets
async function clickCompletedFilter(page) {
  var selectors = ['text=\u5DF2\u7ED3\u6848', 'text=\u5DF2\u7ED3\u5355', 'text=\u5DF2\u5B8C\u7ED3'];
  for (var i = 0; i < selectors.length; i++) {
    try {
      var el = page.locator(selectors[i]).first();
      if (await el.isVisible({ timeout: 2000 })) {
        await el.click({ timeout: 5000 });
        log('\u70B9\u51FB\u7B5B\u9009: ' + selectors[i].replace('text=', ''));
        return true;
      }
    } catch (e) {}
  }
  var clicked = await page.evaluate(function() {
    var els = document.querySelectorAll('span, a, button, div, li, p');
    var pats = [/^\u5DF2\u7ED3\u6848\s*\d+/, /^\u5DF2\u7ED3\u5355\s*\d+/, /^\u5DF2\u5B8C\u7ED3\s*\d+/];
    for (var i = 0; i < els.length; i++) {
      var t = (els[i].textContent || '').trim();
      for (var j = 0; j < pats.length; j++) {
        if (pats[j].test(t)) { els[i].click(); return t; }
      }
    }
    return null;
  });
  if (clicked) { log('\u70B9\u51FB\u7B5B\u9009: ' + clicked); return true; }
  log('\u672A\u627E\u5230\u7B5B\u9009\u6309\u94AE');
  return false;
}
// Call searchTicket API directly with modified status=3
async function callApiDirectly(page, state) {
  if (!state.requestBody) { log('\u672A\u6355\u83B7\u8BF7\u6C42\u4F53'); return null; }
  var modifiedBody = state.requestBody;
  var parsed = null;
  try { parsed = JSON.parse(state.requestBody); } catch (e) {}
  if (parsed) {
    function replaceStatus(obj) {
      if (!obj || typeof obj !== 'object') return;
      for (var key in obj) {
        var lk = key.toLowerCase();
        if ((lk === 'status' || lk === 'ticketstatus') && typeof obj[key] === 'string') {
          obj[key] = parseInt(COMPLETED_STATUS);
        } else if (typeof obj[key] === 'object') {
          replaceStatus(obj[key]);
        }
      }
    }
    replaceStatus(parsed);
    modifiedBody = JSON.stringify(parsed);
    if (debug) log('  [API] modified: ' + modifiedBody.substring(0, 300));
  }
  try {
    var result = await page.evaluate(async function(url, body, headers) {
      var res = await fetch(url, { method: 'POST', headers: headers, body: body, credentials: 'include' });
      return res.json();
    }, SEARCH_TICKET_FULL, modifiedBody, state.requestHeaders);
    if (result && result.respData && result.respData.dataList) {
      log('\u76F4\u63A5 API \u6210\u529F: ' + result.respData.dataList.length + ' \u6761');
      return result;
    }
    log('\u76F4\u63A5 API \u65E0\u6570\u636E');
    return null;
  } catch (e) {
    log('\u76F4\u63A5 API \u5931\u8D25: ' + e.message.substring(0, 80));
    return null;
  }
}

// Fetch a specific page by modifying the request body
async function fetchApiPage(page, state, pageNum) {
  if (!state.requestBody) return null;
  var parsed;
  try { parsed = JSON.parse(state.requestBody); } catch (e) { return null; }
  function setPage(obj, pn) {
    if (!obj || typeof obj !== 'object') return;
    for (var key in obj) {
      var lk = key.toLowerCase();
      if (lk === 'pagenum' || lk === 'page') obj[key] = pn;
      else if (lk === 'status') obj[key] = parseInt(COMPLETED_STATUS);
      else if (typeof obj[key] === 'object') setPage(obj[key], pn);
    }
  }
  setPage(parsed, pageNum);
  try {
    return await page.evaluate(async function(url, body, headers) {
      var res = await fetch(url, { method: 'POST', headers: headers, body: body, credentials: 'include' });
      return res.json();
    }, SEARCH_TICKET_FULL, JSON.stringify(parsed), state.requestHeaders);
  } catch (e) { return null; }
}
async function main() {
  console.log('');
  console.log('====================================');
  console.log('    \u5DE5\u5355\u6293\u53D6\u5DE5\u5177 v3.1 (API\u6A21\u5F0F)');
  console.log('====================================');
  console.log('  \u8D26\u53F7: ' + accountName);
  console.log('  \u65E5\u671F: ' + today);
  console.log('  \u6A21\u5F0F: ' + (headless ? '\u65E0\u5934' : '\u6709\u754C\u9762'));
  if (maxDetails > 0) console.log('  \u9650\u5236: ' + maxDetails + ' \u6761');
  console.log('');

  log('\u542F\u52A8\u6D4F\u89C8\u5668...');
  var browser = await launchBrowser(headless);
  var page = browser.pages()[0] || (await browser.newPage());

  var apiState = { requestBody: null, requestHeaders: null, responses: [] };
  setupApiInterception(page, apiState);

  log('\u6253\u5F00\u5DE5\u5355\u5217\u8868\u9875\u9762...');
  await page.goto(LIST_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(6000);

  log('\u68C0\u67E5\u767B\u5F55\u72B6\u6001...');
  var loggedIn = await checkLoggedIn(page);

  if (!loggedIn && headless) {
    log('\u672A\u767B\u5F55\uFF0C\u5207\u6362\u4E3A\u6709\u754C\u9762\u6A21\u5F0F...');
    await browser.close();
    browser = await launchBrowser(false);
    page = browser.pages()[0] || (await browser.newPage());
    setupApiInterception(page, apiState);
    await page.goto(LIST_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(6000);
    loggedIn = await checkLoggedIn(page);
  }

  if (!loggedIn) {
    console.log('');
    console.log('>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>');
    console.log('>  \u8BF7\u5728\u6D4F\u89C8\u5668\u4E2D\u624B\u52A8\u767B\u5F55');
    console.log('>  \u767B\u5F55\u6210\u529F\u540E\uFF0C\u56DE\u5230\u6B64\u7EC8\u7AEF\u6309 Enter \u7EE7\u7EED');
    console.log('<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<');
    console.log('');
    await prompt('\u6309 Enter \u7EE7\u7EED...');
    log('\u7B49\u5F85\u9875\u9762\u52A0\u8F7D...');
    await page.waitForTimeout(5000);
    if (page.url().indexOf('todayWork') < 0) {
      await page.goto(LIST_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForTimeout(6000);
    }
    loggedIn = await checkLoggedIn(page);
    if (!loggedIn) {
      log('\u767B\u5F55\u672A\u6210\u529F\uFF0C\u8BF7\u91CD\u8BD5');
      await browser.close();
      process.exit(1);
    }
  }

  log('\u5DF2\u767B\u5F55');

  if (page.url().indexOf('todayWork') < 0) {
    await page.goto(LIST_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(6000);
  }
  // Wait for initial searchTicket API response
  log('\u7B49\u5F85 API \u54CD\u5E94...');
  var waitStart = Date.now();
  while (apiState.responses.length === 0 && Date.now() - waitStart < 15000) {
    await page.waitForTimeout(1000);
  }

  if (apiState.responses.length > 0) {
    var lastResp = apiState.responses[apiState.responses.length - 1];
    var pi = lastResp.body && lastResp.body.respData && lastResp.body.respData.pageInfo;
    log('\u521D\u59CB API \u54CD\u5E94: ' + (pi ? 'total=' + pi.total : 'unknown') + ' \u6761');
  } else {
    log('\u672A\u6355\u83B7\u5230\u521D\u59CB API \u54CD\u5E94');
  }
  if (debug && apiState.requestBody) {
    log('\u8BF7\u6C42\u4F53: ' + apiState.requestBody.substring(0, 500));
  }

  // Strategy 1: Click filter button and wait for new response
  log('\u5C1D\u8BD5\u70B9\u51FB\u5DF2\u7ED3\u6848\u7B5B\u9009...');
  var respCountBefore = apiState.responses.length;
  var clicked = await clickCompletedFilter(page);
  if (clicked) {
    log('\u7B49\u5F85\u65B0\u7684 API \u54CD\u5E94...');
    var waitStart2 = Date.now();
    while (apiState.responses.length <= respCountBefore && Date.now() - waitStart2 < 10000) {
      await page.waitForTimeout(500);
    }
  }

  // Strategy 2: If click didn't trigger new response, call API directly
  var newResponse = null;
  if (apiState.responses.length > respCountBefore) {
    newResponse = apiState.responses[apiState.responses.length - 1].body;
    log('\u70B9\u51FB\u89E6\u53D1\u4E86\u65B0\u7684 API \u54CD\u5E94');
  } else {
    log('\u70B9\u51FB\u672A\u89E6\u53D1\u65B0\u54CD\u5E94\uFF0C\u5C1D\u8BD5\u76F4\u63A5\u8C03\u7528 API...');
    newResponse = await callApiDirectly(page, apiState);
  }

  // Strategy 3: Collect completed tickets from all responses
  var allCompleted = [];
  var seenIds = {};
  if (newResponse) {
    var parsed = parseSearchTicketBody(newResponse, true);
    log('\u65B0\u54CD\u5E94\u4E2D ' + parsed.length + ' \u6761\u5DF2\u7ED3\u5355');
    for (var i = 0; i < parsed.length; i++) {
      if (!seenIds[parsed[i].ticketId]) { seenIds[parsed[i].ticketId] = true; allCompleted.push(parsed[i]); }
    }
  }
  for (var i = 0; i < apiState.responses.length; i++) {
    var parsed = parseSearchTicketBody(apiState.responses[i].body, true);
    for (var j = 0; j < parsed.length; j++) {
      if (!seenIds[parsed[j].ticketId]) { seenIds[parsed[j].ticketId] = true; allCompleted.push(parsed[j]); }
    }
  }
  if (allCompleted.length === 0) {
    log('\u672A\u627E\u5230\u4ECA\u65E5\u5DF2\u7ED3\u5355\uFF0C\u5C1D\u8BD5\u4E0D\u9650\u5236\u65E5\u671F...');
    for (var i = 0; i < apiState.responses.length; i++) {
      var parsed = parseSearchTicketBody(apiState.responses[i].body, false);
      for (var j = 0; j < parsed.length; j++) {
        if (!seenIds[parsed[j].ticketId]) { seenIds[parsed[j].ticketId] = true; allCompleted.push(parsed[j]); }
      }
    }
  }

  // Handle pagination
  if (newResponse && newResponse.respData && newResponse.respData.pageInfo) {
    var pi = newResponse.respData.pageInfo;
    var total = parseInt(pi.total);
    var pageSize = parseInt(pi.pageSize);
    if (total > pageSize && total > allCompleted.length) {
      var totalPages = Math.ceil(total / pageSize);
      log('\u5206\u9875\u62C9\u53D6: ' + total + '/' + pageSize + '/' + totalPages + '\u9875');
      for (var pn = 2; pn <= totalPages; pn++) {
        log('\u62C9\u53D6\u7B2C' + pn + '\u9875...');
        var pr = await fetchApiPage(page, apiState, pn);
        if (pr) {
          var pd = parseSearchTicketBody(pr, true);
          for (var j = 0; j < pd.length; j++) {
            if (!seenIds[pd[j].ticketId]) { seenIds[pd[j].ticketId] = true; allCompleted.push(pd[j]); }
          }
        }
        await page.waitForTimeout(1000);
      }
    }
  }

  if (maxDetails > 0 && allCompleted.length > maxDetails) {
    log('\u9650\u5236\u4E3A\u524D ' + maxDetails + ' \u6761');
    allCompleted = allCompleted.slice(0, maxDetails);
  }
  log('\u5171 ' + allCompleted.length + ' \u6761\u5DF2\u7ED3\u5355\u5DE5\u5355');

  if (allCompleted.length === 0) {
    log('\u672A\u627E\u5230\u5DE5\u5355\uFF0C\u4FDD\u5B58\u8C03\u8BD5\u4FE1\u606F');
    if (debug) {
      fs.writeFileSync(path.join(outputDir, 'debug_' + baseName + '.json'), JSON.stringify({
        requestBody: apiState.requestBody,
        responseCount: apiState.responses.length
      }, null, 2), 'utf-8');
    }
    await browser.close();
    process.exit(1);
  }

  var results = allCompleted.map(function(item) {
    return { ticketId: item.ticketId, solution: item.solution };
  });

  if (debug && apiState.responses.length > 0) {
    fs.writeFileSync(path.join(outputDir, 'api_debug_' + baseName + '.json'), JSON.stringify(apiState.responses, null, 2), 'utf-8');
  }

  var paths = saveResults(results);

  console.log('');
  console.log('====================================');
  console.log('    \u6293\u53D6\u5B8C\u6210!');
  console.log('====================================');
  console.log('  \u8D26\u53F7: ' + accountName);
  console.log('  \u5DE5\u5355\u6570: ' + results.length);
  console.log('  JSON:  ' + paths.jsonPath);
  console.log('  CSV:   ' + paths.csvPath);
  console.log('');

  for (var i = 0; i < Math.min(3, results.length); i++) {
    var preview = results[i].solution.substring(0, 60);
    console.log('  ' + (i + 1) + '. ' + results[i].ticketId + ' -> ' + preview + (results[i].solution.length > 60 ? '...' : ''));
  }
  if (results.length > 3) console.log('  ...');

  await browser.close();
}

main().catch(function(err) {
  console.error('\u9519\u8BEF:', err);
  process.exit(1);
});
