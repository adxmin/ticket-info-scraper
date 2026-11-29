// ==UserScript==
// @name         工单信息获取
// @namespace    https://planet.zhuanspirit.com/
// @version      4.98
// @description  抓取并导出工单，支持同步至共享飞书表格
// @match        https://planet.zhuanspirit.com/*
// @grant        GM_xmlhttpRequest
// @connect      planet.zhuanspirit.com
// @connect      *
// @require     https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js
// @run-at       document-start
// @author       xiaozhou
// ==/UserScript==

(function () {

'use strict';
  if (window.self !== window.top) {
    // Force <audio> preload="metadata" so browser only downloads file headers (a few KB each),
    // not full audio files. Duration still populates .zz-common-audio-player-audio-timeformat-right.
    // No fetch/XHR blocking — the audio player needs its API calls to get recording URLs.
    // Without those URLs, no audio element is created and the duration text never populates,
    // causing the script to poll until timeout (appears stuck "loading recordings").
    function patchAudio(el) {
      try {
        el.preload = 'metadata';
        Object.defineProperty(el, 'preload', {
          get: function () { return 'metadata'; },
          set: function () { },
          configurable: true
        });
        var _origSA = el.setAttribute;
        el.setAttribute = function (name, value) {
          if (name && String(name).toLowerCase() === 'preload') {
            return _origSA.call(this, 'preload', 'metadata');
          }
          return _origSA.apply(this, arguments);
        };
      } catch (e) { }
    }
    var _origCreate = document.createElement;
    document.createElement = function (tag) {
      var el = _origCreate.call(document, tag);
      if (tag && String(tag).toLowerCase() === 'audio') patchAudio(el);
      return el;
    };
    var _origAudioCtor = window.Audio;
    if (_origAudioCtor) {
      window.Audio = function (src) {
        var el = new _origAudioCtor(src);
        patchAudio(el);
        return el;
      };
      window.Audio.prototype = _origAudioCtor.prototype;
    }
    return;
  }

var API_URL = 'https://zzkfapi.zhuanspirit.com/ticket/transfer/searchTicket';
var DURATION_CACHE_VERSION = '4.92';
  var STATUS_PENDING = '2';
  var STATUS_COMPLETED = '3';

  var capBody = null;
  var capHeaders = {};
  var capBodyTime = 0;
  var capWaiters = [];

  var panel, statusText, dot, countLabel;
  var pendingTbody, completedTbody, tablePending, tableCompleted;
 var btnCsv, btnCopy, btnRefresh, syncFeishuButton;
 var syncInProgress = false;

  var tabPending, tabCompleted;

  var pendingSortKey = 'limitTime';
  var pendingSortDir = 'asc';
  var pendingHeaderRow = null;

  var currentTab = 'pending';
  var pendingResults = [];
  var pendingChecked = new Set();
  var pendingCheckAll = null;
  var completedResults = [];
  var pendingLoaded = false;
  var completedLoaded = false;
  var pendingLoading = false;
  var completedLoading = false;

var opDurations = {};
 var opLoading = false;
 var ticketImages = {};
 var ticketCompletedImages = {};
 var ticketImagesChecked = {};

  var pageDataResults = [];
  var pageDataLoading = false;
  var pageDataOpDurations = {};
  var exportInProgress = false;
  var pageDataOverlay = null, pageDataTbody = null, pageDataTable = null;
  var pageDataStatusText = null, pageDataDot = null, pageDataCount = null;
  var pageDataRefreshBtn = null, pageDataExportBtn = null, pageDataSyncBtn = null;


 // === Customizable settings (persisted in localStorage) ===
 var settings = {
  autoNavPending: true,
  autoNavCompleted: true,
 clickOutsideHide: true,
 onlyCompletedImages: true,
 redFontUnmatched: false,
reinstallTime: 30,
  installDriverTime: 15,
  syncServerUrl: '',
  syncApiKey: '',
  exportCols: {
   date: true, ticketId: true, images: true, contacted: true, solution: true,
   problemType: true, resolved: true, software: true, estimatedTime: true,
   name: true, dispatcher: true, note: true
},
customKeywords: {
  problemType: '',
  unresolved: '',
  hardware: '',
  reinstall: '',
  driver: ''
}
};
var PROBLEM_TYPES = [
  '要求远程重装系统','系统版本问题','其他系统问题','弹窗报错','玩游戏卡顿',
  '开机后卡顿','系统蓝屏','无法安装软件','微软系统更新问题','账号注册相关',
  '微软系统问题','搜不到蓝牙设备','无法连接蓝牙','WiFi信号弱','提示需要管理员密码',
  '苹果系统更新问题','苹果系统问题','使用时自动关机','无法连接热点','硬盘无法分盘',
  '闪退','开机速度慢','循环重启','硬盘读取异常','系统中毒',
  '硬件故障/瑕疵（屏幕、声音、蓝牙、触控板、Wi-Fi）','驱动异常'
];
var EXPORT_COLS = [
  {key:'date', label:'日期'},
  {key:'ticketId', label:'工单号'},
  {key:'images', label:'图片', settingOnly:true},
  {key:'contacted', label:'是否接通'},
  {key:'solution', label:'解决方案'},
  {key:'problemType', label:'问题类型'},
  {key:'resolved', label:'是否解决'},
  {key:'software', label:'是否软件问题'},
  {key:'estimatedTime', label:'预测时间'},
  {key:'name', label:'名字'},
  {key:'dispatcher', label:'派单人'},
  {key:'note', label:'备注'}
];

  function loadSettings() {
    try {
      var raw = localStorage.getItem('gz-settings');
      if (!raw) return;
      var s = JSON.parse(raw);
      if (typeof s.autoNavPending === 'boolean') settings.autoNavPending = s.autoNavPending;
      else if (typeof s.autoNav === 'boolean') settings.autoNavPending = s.autoNav;
     if (typeof s.autoNavCompleted === 'boolean') settings.autoNavCompleted = s.autoNavCompleted;
     else if (typeof s.autoNav === 'boolean') settings.autoNavCompleted = s.autoNav;
    if (typeof s.clickOutsideHide === 'boolean') settings.clickOutsideHide = s.clickOutsideHide;
    if (typeof s.syncServerUrl === 'string' && s.syncServerUrl.trim()) settings.syncServerUrl = s.syncServerUrl;
    if (typeof s.syncApiKey === 'string' && s.syncApiKey.trim()) settings.syncApiKey = s.syncApiKey;
    if (typeof s.onlyCompletedImages === 'boolean') settings.onlyCompletedImages = s.onlyCompletedImages;
    if (typeof s.redFontUnmatched === 'boolean') settings.redFontUnmatched = s.redFontUnmatched;
    if (typeof s.reinstallTime === 'number') settings.reinstallTime = s.reinstallTime;
     if (typeof s.installDriverTime === 'number') settings.installDriverTime = s.installDriverTime;
     if (s.exportCols && typeof s.exportCols === 'object') {
       for (var k in settings.exportCols) {
        if (typeof s.exportCols[k] === 'boolean') settings.exportCols[k] = s.exportCols[k];
      }
    }
    if (s.customKeywords && typeof s.customKeywords === 'object') {
      for (var kw in settings.customKeywords) {
        if (typeof s.customKeywords[kw] === 'string') settings.customKeywords[kw] = s.customKeywords[kw];
      }
    }
  } catch (e) {}
  }

  function saveSettings() {
    try { localStorage.setItem('gz-settings', JSON.stringify(settings)); } catch (e) {}
  }
   function openKeywordSettings() {
     var w = window.open('', 'gz-keywords', 'width=820,height=960,scrollbars=yes,resizable=yes');
     if (!w) { alert('\u65e0\u6cd5\u6253\u5f00\u65b0\u7a97\u53e3\uff0c\u8bf7\u68c0\u67e5\u6d4f\u89c8\u5668\u5f39\u7a97\u62e6\u622a\u8bbe\u7f6e'); return; }
     var raw = {};
     try { raw = JSON.parse(localStorage.getItem('gz-settings') || '{}'); } catch (e) {}
     var ck = raw.customKeywords || {};
     var rt = raw.reinstallTime || 30, dt = raw.installDriverTime || 15;
     // Parse existing custom keywords
     var data = { pt: [], ur: [], hw: [], ri: [], dr: [] };
     (ck.problemType || '').split('\n').forEach(function(line) {
       line = line.trim();
       if (!line) return;
       var idx = line.indexOf('|');
       if (idx < 0) return;
       var kw = line.substring(0, idx).trim(), pt = line.substring(idx + 1).trim();
       if (kw && pt) data.pt.push({ keyword: kw, problemType: pt });
     });
     var kwMap = { ur: 'unresolved', hw: 'hardware', ri: 'reinstall', dr: 'driver' };
     Object.keys(kwMap).forEach(function(cat) {
       data[cat] = (ck[kwMap[cat]] || '').split(/[,，\n]/).map(function(s) { return s.trim(); }).filter(function(s) { return s.length > 0; });
     });
    function esc(s) { return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
    var bpt = '蓝屏/BSOD → 系统蓝屏\n闪退/崩溃退出 → 闪退\n循环重启/反复重启/无限重启 → 循环重启\n自动关机/意外关机/莫名关机/突然关机 → 使用时自动关机\n弹窗报错/错误提示/错误弹窗 → 弹窗报错\n无法安装/安装失败/不能安装/安装不上 → 无法安装软件\n流氓软件/病毒/木马/中毒 → 系统中毒\n管理员密码/管理员权限 → 提示需要管理员密码\n注册账号/微软账号/Microsoft账号/Apple ID/苹果ID/创建用户/创建本地用户/账户登录/账号登录 → 账号注册相关\n系统版本/版本不对/版本问题/版本降级/家庭版/专业版/激活码/升级系统 → 系统版本问题\n跑分/鲁大师/性能测试 → 其他系统问题\n推测硬件/大概率硬件/推测没有接好/设备管理器代码/设备代码/售后记录 → 硬件故障/瑕疵（屏幕、声音、蓝牙、触控板、Wi-Fi）\n硬件/瑕疵/进水/漏电/主板/屏幕坏/屏幕裂/碎屏/花屏/显示器故障/寄回检修/寄回售后/寄回维修/无法检测到/无法识别到/温度/扬声器/喇叭坏/键盘失灵/触控板坏/充电口/电源口/电池鼓包/烧 → 硬件故障/瑕疵（屏幕、声音、蓝牙、触控板、Wi-Fi）\nCPU锁频/锁频/稳定性测试锁频/CPU问题 → 硬件故障/瑕疵（屏幕、声音、蓝牙、触控板、Wi-Fi）\n搜不到蓝牙/找不到蓝牙 → 搜不到蓝牙设备\n蓝牙连接/蓝牙配对/蓝牙断开/蓝牙连不上 → 无法连接蓝牙\nWiFi/Wi-Fi/无线信号/信号弱/信号差 → WiFi信号弱\n热点/手机热点/移动热点 → 无法连接热点\n分盘/分区 → 硬盘无法分盘\n硬盘读取异常/读取异常/磁盘错误 → 硬盘读取异常\n游戏卡/游戏掉帧/掉帧/帧率/帧数 → 玩游戏卡顿\n开机慢/启动慢/开机速度/启动速度 → 开机速度慢\n开机卡/启动卡/开机后卡顿 → 开机后卡顿\n微软更新/Windows更新/win更新 → 微软系统更新问题\n苹果更新/macOS更新 → 苹果系统更新问题\n远程重装/重装系统/重置系统/安装win/安装系统 → 要求远程重装系统\n驱动 → 驱动异常\n微软系统/Windows/win10/win11 → 微软系统问题\n苹果系统/macOS → 苹果系统问题\n（未命中以上任何关键词时） → 其他系统问题';
    var bur = '联系不上, 无法联系, 打不通, 联系失败, 电话未接, 客户未接, 拒接, 未解决, 无法解决, 问题未解决, 无法远程, 无法远程解决, 网络差, 网络太差, 网络状况差, 硬件问题, 硬件故障, 推测硬件, 推测没有接好, 售后记录, 设备代码, 判断故障, 判断硬件, 申请售后, 自行售后, 联系售后, 联系客服, 无效, 退货, 未接通, 没空, 没时间, 改约, 后续进线, 待回访, 再进线, 拒绝远程, 寄回, 寄修, 线下维修, 返厂, 送修, 到店维修, 门店维修, 旗舰店';
    var bhw = '更换主板/屏幕/电池/硬盘/内存/电源/键盘/触控板/显卡/网卡, 换新主板/屏幕/电池/硬盘/内存, 硬件损坏, 模块损坏, 主板故障, 进水, 烧毁, 鼓包, 漏电, 短路, 推测没有接好, 售后记录, 设备代码, 推测硬件, 大概率硬件, CPU锁频, 锁频, 无效, 烤机, 温度\n（注：以下问题类型也自动判定为非软件问题：硬件故障/瑕疵、硬盘读取异常、使用时自动关机、循环重启、搜不到蓝牙设备、WiFi信号弱）\n（例外：含无法检测到/无法识别到的工单即使判定为硬件故障，是否软件仍为是）';
    var bri = '重装系统, 重装至(版本号如25h2), 重装家庭版/专业版系统, 重置系统, 系统重置, 恢复出厂设置\n（注：含"自行重装/自行重置/指导恢复出厂/指导重装/指导重置"时不额外增加时间）';
    var bdr = '安装驱动, 安装显卡驱动, 安装网卡驱动等';
    var ptOptions = PROBLEM_TYPES.map(function(pt) { return '<option value="' + esc(pt) + '">' + esc(pt) + '</option>'; }).join('');
     var css = [
       'body{font-family:-apple-system,"Microsoft YaHei",sans-serif;margin:0;padding:24px;background:#f9fafb;color:#1d2939}',
       'h1{font-size:18px;margin:0 0 4px}',
       '.desc{font-size:12px;color:#667085;margin:0 0 20px}',
       '.section{background:#fff;border:1px solid #eaecf0;border-radius:8px;padding:16px;margin-bottom:16px}',
       '.section h2{font-size:14px;margin:0 0 10px}',
       '.add-row{display:flex;gap:8px;margin-bottom:10px;align-items:center}',
       '.kw-input{flex:1;min-width:0;padding:6px 10px;border:1px solid #d0d5dd;border-radius:6px;font-size:12px;font-family:inherit;box-sizing:border-box}',
       '.kw-input:focus{outline:none;border-color:#2563eb}',
       '.kw-select{max-width:240px;padding:6px 10px;border:1px solid #d0d5dd;border-radius:6px;font-size:12px;font-family:inherit;box-sizing:border-box}',
       '.btn-add{padding:6px 14px;background:#2563eb;color:#fff;border:none;border-radius:6px;font-size:12px;cursor:pointer;font-family:inherit;white-space:nowrap}',
       '.kw-list{display:flex;flex-wrap:wrap;gap:6px;min-height:28px}',
       '.kw-item{display:inline-flex;align-items:center;gap:4px;background:#f0f5ff;border:1px solid #d0e0ff;border-radius:16px;padding:3px 4px 3px 10px;font-size:12px;line-height:1.4}',
       '.kw-item .kw-arrow{color:#98a2b3;font-size:11px}',
       '.kw-item .kw-type{color:#475467;max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
       '.del-btn{background:none;border:none;color:#98a2b3;cursor:pointer;font-size:16px;padding:0 4px;line-height:1}',
       '.del-btn:hover{color:#ef4444}',
       '.empty-hint{font-size:11px;color:#d0d5dd;padding:4px 0}',
       '.hint{font-size:11px;color:#98a2b3;margin:8px 0 0}',
       '.btn-bar{display:flex;gap:8px;justify-content:flex-end;margin-top:8px;position:sticky;bottom:0;background:#f9fafb;padding:12px 0 0}',
       'button.save-btn{padding:8px 24px;border:none;border-radius:6px;font-size:13px;cursor:pointer;font-family:inherit;background:#2563eb;color:#fff}',
      'button.cancel-btn{padding:8px 24px;border:none;border-radius:6px;font-size:13px;cursor:pointer;font-family:inherit;background:#eaecf0;color:#475467}'
      ,'.builtin-toggle{font-size:11px;color:#2563eb;cursor:pointer;margin:8px 0 0;display:inline-block}'
      ,'.builtin-box{display:none;font-size:11px;color:#98a2b3;background:#f9fafb;border:1px solid #eaecf0;border-radius:6px;padding:8px 10px;margin:6px 0 0;white-space:pre-wrap;line-height:1.6;max-height:240px;overflow-y:auto}'
      ,'.builtin-box.show{display:block}'
    ].join('');
     var html = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>\u5173\u952e\u8bcd\u81ea\u5b9a\u4e49</title><style>' + css + '</style></head><body>' +
       '<h1>\u5173\u952e\u8bcd\u81ea\u5b9a\u4e49</h1><p class="desc">\u81ea\u5b9a\u4e49\u5173\u952e\u8bcd\u4f18\u5148\u4e8e\u5185\u7f6e\u89c4\u5219\u5339\u914d\u3002\u70b9\u00d7\u5220\u9664\u5df2\u6709\u9879\u3002</p>' +
       '<div class="section"><h2>\u95ee\u9898\u7c7b\u578b\u5173\u952e\u8bcd</h2>' +
       '<div class="add-row"><input type="text" id="pt-kw" class="kw-input" placeholder="\u8f93\u5165\u5173\u952e\u8bcd"><select id="pt-type" class="kw-select">' + ptOptions + '</select><button id="pt-add" class="btn-add">\u6dfb\u52a0</button></div>' +
       '<div id="pt-list" class="kw-list"></div><p class="hint">\u5305\u542b\u5339\u914d\uff08indexOf\uff09\uff0c\u4f18\u5148\u4e8e\u5185\u7f6e\u6b63\u5219\u3002</p><div class="builtin-toggle" data-builtin="pt">查看内置关键词</div><div class="builtin-box" id="builtin-pt">' + bpt + '</div></div>' +
       '<div class="section"><h2>\u672a\u89e3\u51b3\u5173\u952e\u8bcd</h2>' +
       '<div class="add-row"><input type="text" id="ur-kw" class="kw-input" placeholder="\u8f93\u5165\u5173\u952e\u8bcd"><button id="ur-add" class="btn-add">\u6dfb\u52a0</button></div>' +
       '<div id="ur-list" class="kw-list"></div><p class="hint">\u547d\u4e2d\u4efb\u4e00\u5173\u952e\u8bcd\u65f6\u6807\u8bb0\u4e3a\u672a\u89e3\u51b3\u3002</p><div class="builtin-toggle" data-builtin="ur">查看内置关键词</div><div class="builtin-box" id="builtin-ur">' + bur + '</div></div>' +
       '<div class="section"><h2>\u786c\u4ef6\u5173\u952e\u8bcd</h2>' +
       '<div class="add-row"><input type="text" id="hw-kw" class="kw-input" placeholder="\u8f93\u5165\u5173\u952e\u8bcd"><button id="hw-add" class="btn-add">\u6dfb\u52a0</button></div>' +
       '<div id="hw-list" class="kw-list"></div><p class="hint">\u547d\u4e2d\u4efb\u4e00\u5173\u952e\u8bcd\u65f6\u6807\u8bb0\u4e3a\u975e\u8f6f\u4ef6\u95ee\u9898\u3002</p><div class="builtin-toggle" data-builtin="hw">查看内置关键词</div><div class="builtin-box" id="builtin-hw">' + bhw + '</div></div>' +
       '<div class="section"><h2>\u91cd\u88c5\u5173\u952e\u8bcd</h2>' +
       '<div class="add-row"><input type="text" id="ri-kw" class="kw-input" placeholder="\u8f93\u5165\u5173\u952e\u8bcd"><button id="ri-add" class="btn-add">\u6dfb\u52a0</button></div>' +
       '<div id="ri-list" class="kw-list"></div><p class="hint">\u547d\u4e2d\u65f6\u9884\u6d4b\u65f6\u95f4\u989d\u5916\u52a0' + rt + '\u5206\u949f\u3002</p><div class="builtin-toggle" data-builtin="ri">查看内置关键词</div><div class="builtin-box" id="builtin-ri">' + bri + '</div></div>' +
       '<div class="section"><h2>\u9a71\u52a8\u5173\u952e\u8bcd</h2>' +
       '<div class="add-row"><input type="text" id="dr-kw" class="kw-input" placeholder="\u8f93\u5165\u5173\u952e\u8bcd"><button id="dr-add" class="btn-add">\u6dfb\u52a0</button></div>' +
       '<div id="dr-list" class="kw-list"></div><p class="hint">\u547d\u4e2d\u65f6\u9884\u6d4b\u65f6\u95f4\u989d\u5916\u52a0' + dt + '\u5206\u949f\u3002</p><div class="builtin-toggle" data-builtin="dr">查看内置关键词</div><div class="builtin-box" id="builtin-dr">' + bdr + '</div></div>' +
       '<div class="btn-bar"><button class="cancel-btn" id="btn-cancel">\u53d6\u6d88</button><button class="save-btn" id="btn-save">\u4fdd\u5b58</button></div>' +
       '</body></html>';
     w.document.open();
     w.document.write(html);
     w.document.close();
     var doc = w.document;
     function renderPT() {
       var el = doc.getElementById('pt-list');
       if (!el) return;
       if (data.pt.length === 0) { el.innerHTML = '<span class="empty-hint">\u6682\u65e0\u81ea\u5b9a\u4e49\u89c4\u5219</span>'; return; }
       el.innerHTML = data.pt.map(function(r, i) {
         return '<div class="kw-item"><span>' + esc(r.keyword) + '</span><span class="kw-arrow">\u2192</span><span class="kw-type" title="' + esc(r.problemType) + '">' + esc(r.problemType) + '</span><button class="del-btn" data-cat="pt" data-idx="' + i + '">\u00d7</button></div>';
       }).join('');
     }
     function renderKW(cat) {
       var el = doc.getElementById(cat + '-list');
       if (!el) return;
       if (data[cat].length === 0) { el.innerHTML = '<span class="empty-hint">\u6682\u65e0\u81ea\u5b9a\u4e49\u5173\u952e\u8bcd</span>'; return; }
       el.innerHTML = data[cat].map(function(kw, i) {
         return '<div class="kw-item"><span>' + esc(kw) + '</span><button class="del-btn" data-cat="' + cat + '" data-idx="' + i + '">\u00d7</button></div>';
       }).join('');
     }
     renderPT();
      ['ur','hw','ri','dr'].forEach(renderKW);
      // Add event listeners for add buttons
      var toggles = doc.querySelectorAll('.builtin-toggle');
      for (var ti = 0; ti < toggles.length; ti++) {
        toggles[ti].addEventListener('click', function() {
          var bid = 'builtin-' + this.getAttribute('data-builtin');
          var box = doc.getElementById(bid);
          if (box) { box.classList.toggle('show'); this.textContent = box.classList.contains('show') ? '\u6536\u8d77\u5185\u7f6e\u5173\u952e\u8bcd' : '\u67e5\u770b\u5185\u7f6e\u5173\u952e\u8bcd'; }
        });
      }
      var ptAddBtn = doc.getElementById('pt-add');
     if (ptAddBtn) ptAddBtn.addEventListener('click', function() {
       var kwEl = doc.getElementById('pt-kw'), typeEl = doc.getElementById('pt-type');
       var kw = kwEl.value.trim();
       if (!kw) return;
       data.pt.push({ keyword: kw, problemType: typeEl.value });
       kwEl.value = '';
       renderPT();
     });
     var ptKwInput = doc.getElementById('pt-kw');
     if (ptKwInput) ptKwInput.addEventListener('keydown', function(e) { if (e.key === 'Enter') { e.preventDefault(); ptAddBtn.click(); } });
     ['ur','hw','ri','dr'].forEach(function(cat) {
       var addBtn = doc.getElementById(cat + '-add'), kwEl = doc.getElementById(cat + '-kw');
       if (addBtn) addBtn.addEventListener('click', function() {
         var kw = kwEl.value.trim();
         if (!kw) return;
         data[cat].push(kw);
         kwEl.value = '';
         renderKW(cat);
       });
       if (kwEl) kwEl.addEventListener('keydown', function(e) { if (e.key === 'Enter') { e.preventDefault(); addBtn.click(); } });
     });
     // Delete via event delegation
     doc.addEventListener('click', function(e) {
       var t = e.target;
       if (!t || !t.classList || !t.classList.contains('del-btn')) return;
       var cat = t.getAttribute('data-cat'), idx = parseInt(t.getAttribute('data-idx'), 10);
       if (isNaN(idx)) return;
       data[cat].splice(idx, 1);
       if (cat === 'pt') renderPT(); else renderKW(cat);
     });
     // Cancel
     var cancelBtn = doc.getElementById('btn-cancel');
     if (cancelBtn) cancelBtn.addEventListener('click', function() { w.close(); });
     // Save
     var saveBtn = doc.getElementById('btn-save');
     if (saveBtn) saveBtn.addEventListener('click', function() {
       settings.customKeywords = {
         problemType: data.pt.map(function(r) { return r.keyword + '|' + r.problemType; }).join('\n'),
         unresolved: data.ur.join(', '),
         hardware: data.hw.join(', '),
         reinstall: data.ri.join(', '),
         driver: data.dr.join(', ')
       };
       saveSettings();
       w.close();
     });
   }

  function captureNotify() {
    capWaiters.forEach(function (fn) { try { fn(); } catch (e) {} });
    capWaiters = [];
  }

  function waitForCapture(ms) {
    return new Promise(function (resolve) {
      if (capBody) { resolve(true); return; }
      var done = false;
      var cb = function () {
        if (!done) { done = true; clearTimeout(timer); resolve(true); }
      };
      var timer = setTimeout(function () {
        done = true;
        capWaiters = capWaiters.filter(function (f) { return f !== cb; });
        resolve(false);
      }, ms);
      capWaiters.push(cb);
    });
  }

  function triggerPageLoad(targetTab) {
    var hash = location.hash || '';
    var clickTab = function () {
      try {
        // Strategy 1: click-area elements (the actual clickable blocks on the dashboard)
        var clickAreas = document.querySelectorAll('[class*="click-area"]');
        for (var i = 0; i < clickAreas.length; i++) {
          var t = (clickAreas[i].textContent || '').trim();
          if (targetTab === 'completed' && (t.indexOf('已结案') >= 0 || t.indexOf('已完结') >= 0)) {
            clickAreas[i].click(); return;
          }
          if (targetTab !== 'completed' && t.indexOf('待处理') >= 0) {
            clickAreas[i].click(); return;
          }
        }
        // Strategy 2: fallback to generic text matching on nav elements
        var navs = document.querySelectorAll('a, span, div, li, button');
      var patterns = targetTab === 'completed' ? ['已结案', '已完结'] : ['待处理'];
        for (var j = 0; j < navs.length; j++) {
          var t2 = (navs[j].textContent || '').trim();
          if (t2.length < 15) {
            for (var k = 0; k < patterns.length; k++) {
              if (t2.indexOf(patterns[k]) >= 0) { navs[j].click(); return; }
            }
          }
        }
      } catch (e) {}
    };
    if (hash.indexOf('todayWork') < 0) {
      location.hash = '#/home/todayWork';
      // SPA needs time to render after hash change; retry clicking the tab
      setTimeout(clickTab, 1500);
      setTimeout(clickTab, 3000);
      setTimeout(clickTab, 5000);
   } else {
      clickTab();
      setTimeout(clickTab, 1500);
      setTimeout(clickTab, 3000);
   }
  }

  function relTime(ts) {
    if (!ts) return '';
    var diff = Date.now() - ts;
    if (diff < 60000) return '刚刚';
    if (diff < 3600000) return Math.floor(diff / 60000) + '分钟前';
    return Math.floor(diff / 3600000) + '小时前';
  }

  function parseTimeToSeconds(text) {
    if (!text) return 0;
    var s = String(text).trim();
    if (!s) return 0;
    var total = 0;
    var reMin = s.match(/([\d.]+)\s*分钟/);
    if (reMin) { total += parseFloat(reMin[1]) * 60; }
    var reSec = s.match(/([\d.]+)\s*秒/);
    if (reSec) { total += parseFloat(reSec[1]); }
    var reHour = s.match(/([\d.]+)\s*小时/);
    if (reHour) { total += parseFloat(reHour[1]) * 3600; }
    if (total > 0) return total;
    var reHMS = s.match(/(\d{1,2}):(\d{2}):(\d{2})/);
    if (reHMS) { return parseInt(reHMS[1], 10) * 3600 + parseInt(reHMS[2], 10) * 60 + parseInt(reHMS[3], 10); }
    var reTime = s.match(/(\d{1,2}):(\d{2})/);
    if (reTime) { return parseInt(reTime[1], 10) * 60 + parseInt(reTime[2], 10); }
    var n = parseFloat(s);
    if (!isNaN(n)) return n;
    return 0;
  }

  function formatDuration(sec) {
    if (sec == null || sec === 0) return '0秒';
    var h = Math.floor(sec / 3600);
    var m = Math.floor((sec % 3600) / 60);
    var s = Math.round(sec % 60);
    var parts = [];
    if (h > 0) parts.push(h + '小时');
    if (m > 0) parts.push(m + '分');
    if (s > 0 || parts.length === 0) parts.push(s + '秒');
   return parts.join('');
 }
  // 解析逗号分隔的关键词列表
  function parseCustomKeywordList(text) {
    if (!text) return [];
    return text.split(/[,，\n]/).map(function(s) { return s.trim(); }).filter(function(s) { return s.length > 0; });
  }
  // 解析问题类型自定义规则（每行一条：关键词|问题类型）
  function parseCustomProblemTypeRules(text) {
    if (!text) return [];
    return text.split('\n').map(function(line) {
      line = line.trim();
      if (!line) return null;
      var idx = line.indexOf('|');
      if (idx < 0) return null;
      var kw = line.substring(0, idx).trim();
      var pt = line.substring(idx + 1).trim();
      if (!kw || !pt) return null;
      return { keyword: kw, problemType: pt };
    }).filter(function(r) { return r !== null; });
  }
  function matchAnyKeyword(sol, keywords) {
    for (var i = 0; i < keywords.length; i++) {
      if (sol.indexOf(keywords[i]) >= 0) return true;
    }
    return false;
  }

 function isContacted(solution) {
    var sol = String(solution || '');
    if (/\u8054\u7CFB\u4E0D\u4E0A|\u65E0\u6CD5\u8054\u7CFB|\u6253\u4E0D\u901A|\u8054\u7CFB\u5931\u8D25|\u7535\u8BDD\u672A\u63A5|\u672A\u63A5\u901A/.test(sol)) return '\u5426';
    return '\u662F';
  }

 function classifyProblemType(solution) {
   var sol = String(solution || '');
   if (!sol) return '';
    // 自定义关键词优先匹配
    var customRules = parseCustomProblemTypeRules(settings.customKeywords.problemType);
    for (var ci = 0; ci < customRules.length; ci++) {
      if (sol.indexOf(customRules[ci].keyword) >= 0) return customRules[ci].problemType;
    }
   var patterns = [
     { re: /推测.*硬件|推测.*适配器|大概率.*硬件|推测.*没有接好|设备管理器.*代码|设备代码|售后记录/, label: '硬件故障/瑕疵（屏幕、声音、蓝牙、触控板、Wi-Fi）' },
     { re: /蓝屏|BSOD/i, label: '系统蓝屏' },
     { re: /闪退|崩溃退出/, label: '闪退' },
     { re: /循环重启|反复重启|无限重启/, label: '循环重启' },
     { re: /自动关机|意外关机|莫名关机|突然关机/, label: '使用时自动关机' },
     { re: /弹窗报错|错误提示|错误弹窗/, label: '弹窗报错' },
     { re: /无法安装|安装失败|不能安装|安装不上/, label: '无法安装软件' },
      { re: /流氓软件|病毒|木马|中毒/, label: '系统中毒' },
     { re: /管理员密码|管理员权限/, label: '提示需要管理员密码' },
     { re: /注册.*账号|账号.*注册|Microsoft.*账号|微软账号|Apple.*ID|苹果.*ID|创建.*用户|账户.*登录|账号.*登录|本地.*用户/i, label: '账号注册相关' },
    { re: /系统版本|版本.*不对|版本.*问题|版本降级|家庭版|专业版|激活码|升级系统/, label: '系统版本问题' },
     { re: /跑分|鲁大师|性能测试/, label: '其他系统问题' },
    { re: /硬件|瑕疵|进水|漏电|主板|屏幕.*坏|屏幕.*裂|碎屏|花屏|显示器.*故障|寄回.*检修|寄回.*售后|寄回.*维修|无法检测到|无法识别到|温度.*度|扬声器|喇叭.*坏|键盘.*失灵|触控板.*坏|充电口|电源口|电池.*鼓包|烧/, label: '硬件故障/瑕疵（屏幕、声音、蓝牙、触控板、Wi-Fi）' },
     { re: /cpu.*锁频|锁频|稳定性测试.*锁频|cpu.*问题/, label: '硬件故障/瑕疵（屏幕、声音、蓝牙、触控板、Wi-Fi）' },
     { re: /搜不到.*蓝牙|找不到.*蓝牙|蓝牙.*搜不到|蓝牙.*找不到/, label: '搜不到蓝牙设备' },
     { re: /蓝牙.*连接|连接.*蓝牙|蓝牙.*配对|蓝牙.*断开|蓝牙.*连不上/, label: '无法连接蓝牙' },
     { re: /WiFi|Wi-?Fi|无线.*信号|信号弱|信号差/, label: 'WiFi信号弱' },
     { re: /热点|手机热点|移动热点/, label: '无法连接热点' },
     { re: /分盘|分区/, label: '硬盘无法分盘' },
     { re: /硬盘.*读取|硬盘.*异常|读取异常|磁盘.*错误/, label: '硬盘读取异常' },
     { re: /游戏.*卡|游戏.*掉帧|玩游戏.*卡|掉帧|帧率|帧数/, label: '玩游戏卡顿' },
     { re: /开机.*慢|启动.*慢|开机速度|启动速度/, label: '开机速度慢' },
     { re: /开机.*卡|启动.*卡|开机后.*卡顿/, label: '开机后卡顿' },
     { re: /微软.*更新|Windows.*更新|win.*更新/i, label: '微软系统更新问题' },
     { re: /苹果.*更新|macOS.*更新/, label: '苹果系统更新问题' },
      { re: /远程.*重装|重装系统|重置系统|安装.*win|安装.*系统/, label: '要求远程重装系统' },
     { re: /驱动/, label: '驱动异常' },
     { re: /微软系统|Windows|win10|win11/i, label: '微软系统问题' },
     { re: /苹果系统|macOS/i, label: '苹果系统问题' }
    ];
    for (var i = 0; i < patterns.length; i++) {
      if (patterns[i].re.test(sol)) return patterns[i].label;
    }
    return '其他系统问题';
  }

 function isResolved(solution) {
   var sol = String(solution || '');
   // 自定义未解决关键词优先
   if (matchAnyKeyword(sol, parseCustomKeywordList(settings.customKeywords.unresolved))) return '否';
  if (/已解决|已自行解决/.test(sol)) return '是';
    if (/联系不上|无法联系|打不通|联系失败|电话未接|客户未接|拒接/.test(sol)) return '否';
    if (/未解决|问题未解决|无法远程|无法.*远程.*解决/.test(sol)) return '否';
   // 无法解决后若紧跟重装/重置等成功动作，不判定为未解决
   if (/无法解决/.test(sol) && !/无法解决.{0,15}(?:重装|重置|修复|已处理|已解决|协助)/.test(sol)) return '否';
    if (/网络.*差|网络.*太差|网络状况差/.test(sol)) return '否';
  if (/硬件问题|硬件故障|推测.*硬件|推测.*没有接好|售后记录|设备代码|判断.*故障|判断.*硬件/.test(sol)) return '否';
  if (/申请售后|申请.*售后|自行.*售后/.test(sol)) return '否';
  if (/联系售后|联系客服/.test(sol)) return '否';
   if (/无效/.test(sol) && ((sol.match(/无效/g)||[]).length >= 2 || !/无效[,，].*(?:协助|新建|创建|修复|已处理|已解决|重装|重置)/.test(sol))) return '否';
  if (/退货/.test(sol)) return '否';
   if (/未接通/.test(sol)) return '否';
   if (/没空|没时间|改约/.test(sol)) return '否';
  if (/仍然.*无法/.test(sol)) return '否';
  if (/不方便处理/.test(sol) && !/已提供|已协助|已指导/.test(sol)) return '否';
  if (/告知.*不提供/.test(sol)) return '否';
   if (/后续.*进线|待.*回访|再.*进线/.test(sol)) return '否';
    if (/拒绝.*远程/.test(sol)) return '否';
    if (/寄回|寄修|线下维修|返厂|送修|到店维修|门店维修|旗舰店/.test(sol)) return '否';
    return '是';
  }

function isSoftwareProblem(problemType, solution) {
  var sol = String(solution || '');
  // 自定义硬件关键词优先
  if (matchAnyKeyword(sol, parseCustomKeywordList(settings.customKeywords.hardware))) return '否';
  if (/更换.*(主板|屏幕|电池|硬盘|内存|电源|键盘|触控板|显卡|网卡)|换新.*(主板|屏幕|电池|硬盘|内存)/.test(sol)) return '否';
  if (/硬件损坏|模块损坏|主板故障|进水|烧毁|鼓包|漏电|短路|推测.*没有接好|推测.*适配器|推测.*不支持|售后记录|设备代码|推测.*硬件|大概率.*硬件|cpu.*锁频|锁频/.test(sol)) return '否';
  if (/此前已重装/.test(sol) && /仍然|寄回|售后|硬件|故障/.test(sol)) return '否';
  if (/释放静电.*已恢复|释放静电.*已正常/.test(sol)) return '否';
    if (/无效/.test(sol) && /寄回|寄修|返厂|送修|返修|硬件|故障|无法识别到|不支持|疑似.*硬件/.test(sol) && ((sol.match(/无效/g)||[]).length >= 2 || !/无效[,，].*(?:协助|新建|创建|修复|已处理|已解决|重装|重置)/.test(sol))) return '否';
  if (/烤机|温度.*度/.test(sol)) return '否';
    if (/重装|重置|安装.{0,6}驱动|更新.{0,6}驱动|卸载重装|清理注册表|修改注册表|系统设置|组策略|安全模式|系统还原|磁盘清理|sfc|dism|命令行|CMD|PowerShell/i.test(sol)) return '是';
  // 无法检测到/无法识别到显卡等，可能是驱动问题，即使判定为硬件故障也视为软件问题
    if (/无法检测到|无法识别到/.test(sol)) return '是';
    var hardwareTypes = [
      '硬件故障/瑕疵（屏幕、声音、蓝牙、触控板、Wi-Fi）',
      '硬盘读取异常',
      '使用时自动关机',
      '循环重启',
      '搜不到蓝牙设备',
      'WiFi信号弱'
    ];
    for (var i = 0; i < hardwareTypes.length; i++) {
      if (problemType === hardwareTypes[i]) return '否';
    }
   return '是';
 }
  // 是否命中软件关键词（用于判断是否软件问题是否为默认值）
 function hasSoftwareKeyword(solution) {
   var sol = String(solution || '');
   return /重装|重置|安装.{0,6}驱动|更新.{0,6}驱动|卸载重装|清理注册表|修改注册表|系统设置|组策略|安全模式|系统还原|磁盘清理|sfc|dism|命令行|CMD|PowerShell/i.test(sol);
 }

 // 是否命中未解决关键词（用于判断是否解决是否为默认值）
 function hasUnresolvedKeyword(solution) {
   var sol = String(solution || '');
   return /联系不上|无法联系|打不通|联系失败|电话未接|客户未接|拒接|未接通|未解决|无法解决|问题未解决|无法远程|无法.*远程.*解决|网络.*差|网络.*太差|网络状况差|硬件问题|硬件故障|推测.*硬件|推测.*没有接好|售后记录|设备代码|判断.*故障|判断.*硬件|申请售后|申请.*售后|自行.*售后|联系售后|联系客服|无效|退货|没空|没时间|改约|仍然.*无法|不方便处理|告知.*不提供|后续.*进线|待.*回访|再.*进线|拒绝.*远程|寄回|寄修|线下维修|返厂|送修|到店维修|门店维修|旗舰店/.test(sol);
}
// 是否命中已解决关键词（用于判断是否解决是否为默认值）
function hasResolvedKeyword(solution) {
  var sol = String(solution || '');
   return /已解决|已自行|协助.*解决|协助.*重装|协助.*安装|协助.*分区|重装系统|重置系统|安装.{0,6}驱动|更新.{0,6}驱动|卸载重装|修复|已处理|自行处理|自行解决|自行升级|自行重装|自行安装/.test(sol);
 }

function calcEstimatedTime(ticketId, solution) {
    var sec = opDurations[ticketId] || 0;
    var min = sec / 60;
    var sol = String(solution || '');
   // 用户自行操作或指导下用户自行操作时，不额外增加时间
   var selfAction = /自行.*(重装|重置|安装.{0,6}驱动)|指导.*(恢复出厂|重装|重置)/.test(sol);
   // 用户不方便重装时，不额外增加重装时间
   var postponeReinstall = /不方便.{0,10}重装系统/.test(sol);
    var hasCustomReinstall = matchAnyKeyword(sol, parseCustomKeywordList(settings.customKeywords.reinstall));
    if (!selfAction && !postponeReinstall && (/(重装系统|重装至|重装.{1,4}版系统|重置系统|系统重置|恢复出厂设置)/.test(sol) || hasCustomReinstall)) min += settings.reinstallTime;
    var hasCustomDriver = matchAnyKeyword(sol, parseCustomKeywordList(settings.customKeywords.driver));
    if (!selfAction && (/(?:安装|更新).{0,6}驱动/.test(sol) || hasCustomDriver)) min += settings.installDriverTime;
   if (min < 15) return '15分钟';
   if (min < 30) return '30分钟';
   if (min < 45) return '45分钟';
    if (min < 60) return '1个小时';
    if (min < 120) return '2个小时';
    return '2个小时以上';
 }

  function getOpDurationViaIframe(ticketId, timeout, imageOnly) {
    return new Promise(function (resolve) {
      var url = 'https://planet.zhuanspirit.com/#/ticket/' + ticketId;
      var iframe = document.createElement('iframe');
      iframe.style.cssText = 'position:fixed;left:-9999px;top:0;width:1280px;height:5000px;border:0;';
      iframe.src = url;
      var done = false;
      var lastDoc = null;
      function finish(val) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        var foundImages = extractImageUrlsFromDocument(lastDoc, false);
        var completedImages = extractImageUrlsFromDocument(lastDoc, true);
        if (foundImages.length) ticketImages[ticketId] = uniqueImageUrls((ticketImages[ticketId] || []).concat(foundImages));
        if (completedImages.length) ticketCompletedImages[ticketId] = uniqueImageUrls((ticketCompletedImages[ticketId] || []).concat(completedImages));
        if (imageOnly && hasCompletedTicketLog(lastDoc)) ticketImagesChecked[ticketId] = true;
        try { document.body.removeChild(iframe); } catch (e) {}
        resolve(val);
      }
      var timer = setTimeout(function () { finish(null); }, timeout || 20000);
      iframe.onload = function () {
        var tries = 0;
        var maxTries = imageOnly ? 75 : 60;
        var lastCount = -1;
        var stableCount = 0;
        var lastSum = -1;
        var lastImageSignature = null;
        var imageStableCount = 0;
        var cssInjected = false;
        function poll() {
          tries++;
          if (tries > maxTries) { finish(null); return; }
          try {
             var doc = iframe.contentDocument || (iframe.contentWindow && iframe.contentWindow.document);
             if (!doc) { setTimeout(poll, 400); return; }
             lastDoc = doc;
            // Inject CSS once to expand scroll containers so all audio players render
            if (!cssInjected && doc.head) {
             cssInjected = true;
             var style = doc.createElement('style');
              // Keep overflow so infinite-scroll-component can detect scroll events;
              // just raise max-height so the container is tall enough to render all items
              style.textContent = '[class*="ticket-logs-wrap"]{max-height:9999px!important;}';
              doc.head.appendChild(style);
            }
            // Scroll to bottom every 2nd poll to trigger infinite-scroll lazy loading
            if (tries % 2 === 0) {
              var sc = doc.querySelector('[class*="ticket-logs-wrap"]');
              if (sc) { sc.scrollTop = sc.scrollHeight; }
              var sc2 = doc.querySelector('.infinite-scroll-component');
              if (sc2) { sc2.scrollTop = sc2.scrollHeight; }
              var sc3 = doc.querySelector('[class*="ticket-log"]');
              if (sc3) { sc3.scrollTop = sc3.scrollHeight; }
            }
            if (imageOnly) {
              var logs = doc.querySelectorAll('.ticket-log-content___3Py1j');
              var completedLogCount = 0;
              var completedImageCount = 0;
              for (var logIndex = 0; logIndex < logs.length; logIndex++) {
                var logText = String(logs[logIndex].innerText || logs[logIndex].textContent || '').replace(/[\s\u00a0]/g, '');
                if (!/工单状态[:：]结单/.test(logText)) continue;
                completedLogCount++;
                completedImageCount += logs[logIndex].querySelectorAll('img.ant-image-img.imgFit___32Esg, img[class~="ant-image-img"][class~="imgFit___32Esg"]').length;
              }
              var imageSignature = completedLogCount + ':' + completedImageCount;
              if (imageSignature === lastImageSignature) imageStableCount++;
              else { lastImageSignature = imageSignature; imageStableCount = 1; }
              if (tries >= 15 && completedLogCount > 0 && imageStableCount >= 8) { finish(null); return; }
              if (tries >= maxTries) { finish(null); return; }
              setTimeout(poll, 400);
              return;
            }
            var els = doc.querySelectorAll('.zz-common-audio-player-audio-timeformat-right');
            if (els && els.length > 0) {
              // Treat zero/placeholder text as not loaded yet, not as a real duration.
              var allZero = true;
              var total = 0;
              for (var i = 0; i < els.length; i++) {
                var seconds = parseTimeToSeconds(els[i].textContent);
                total += seconds;
                if (seconds > 0) allZero = false;
              }
              if (allZero) {
                if (tries < maxTries) { setTimeout(poll, 400); return; }
                finish(null);
                return;
              }
              // Wait for element count AND sum to stabilize (3 consecutive same)
              if (els.length !== lastCount || total !== lastSum) {
                lastCount = els.length;
                lastSum = total;
                stableCount = 1;
                setTimeout(poll, 400);
                return;
              }
              stableCount++;
              if (stableCount < 3) {
                setTimeout(poll, 400);
                return;
              }
             finish(total);
             return;
           }
            // No audio elements: if ticket logs have loaded, conclude no call records quickly
            if (tries > 20) {
              var hasLogs = doc.querySelector('[class*="ticket-log"]') || doc.querySelector('.infinite-scroll-component');
              if (hasLogs) { finish(null); return; }
            }
            setTimeout(poll, 400);
          } catch (e) {
            setTimeout(poll, 400);
          }
        }
        setTimeout(poll, 500);
      };
      document.body.appendChild(iframe);
    });
  }

  function loadOpDurations() {
    if (opLoading) return;
    opLoading = true;
    btnRefresh.disabled = true;

    setStatus('抓取通话耗时...', 'on');
    var queue = uniqueTicketRows(completedResults).filter(function (r) {
      return opDurations[r.ticketId] == null;
    });
    if (queue.length === 0) {
      opLoading = false;
      btnRefresh.disabled = false;

      setStatus('完成 · ' + getToday() + (capBodyTime ? ' · 参数 ' + relTime(capBodyTime) : ''), 'ok');
      renderCompleted();
      return;
    }
    var CONCURRENCY = 4;
    var idx = 0;
    var done = 0;
    var total = queue.length;
    function finish() {
      btnRefresh.disabled = false;
      opLoading = false;
      saveOpDurations();
      setStatus('完成 · ' + getToday() + (capBodyTime ? ' · 参数 ' + relTime(capBodyTime) : ''), 'ok');
      renderCompleted();
    }
    function next() {
      if (idx >= total) return;
      var r = queue[idx];
      idx++;
      setStatus('抓取通话耗时 ' + (done + 1) + '/' + total + ' ...', 'on');
      getOpDurationViaIframe(r.ticketId, 20000).then(function (sec) {
        if (sec != null) {
          opDurations[r.ticketId] = sec;
          renderCompleted();
        }
        done++;
        if (done >= total) { finish(); return; }
        next();
      }).catch(function () {
        done++;
        if (done >= total) { finish(); return; }
        next();
      });
    }
    for (var i = 0; i < Math.min(CONCURRENCY, total); i++) next();
  }

  function saveOpDurations() {
    try {
      var today = getToday();
      var data = { date: today, version: DURATION_CACHE_VERSION, durations: opDurations };
      localStorage.setItem('gz-op-durations', JSON.stringify(data));
    } catch (e) {}
  }

  function loadOpDurationsFromStorage() {
    try {
      var raw = localStorage.getItem('gz-op-durations');
      if (!raw) return;
      var data = JSON.parse(raw);
      if (data && data.date === getToday() && data.durations) {
        if (data.version === DURATION_CACHE_VERSION) {
          opDurations = data.durations;
        } else if (data.version === '4.77') {
          opDurations = Object.assign({}, data.durations);
          Object.keys(opDurations).forEach(function (ticketId) {
            if (Number(opDurations[ticketId]) === 0) delete opDurations[ticketId];
          });
        }
      }
    } catch (e) {}
  }

 function getToday() {
   return new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
 }
  function isToday(ts) {
    return isDateMatch(ts, getToday());
  }
  function isDateMatch(ts, dateStr) {
    if (!ts || ts === '-') return false;
    var n = parseInt(ts, 10);
    if (isNaN(n)) return false;
    return new Date(n).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' }) === dateStr;
  }

  function formatTicketDate(ts) {
    if (!ts || ts === '-') return '';
    var value = String(ts);
    if (/^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
    var n = parseInt(value, 10);
    if (isNaN(n)) return '';
    try { return new Date(n).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' }); }
    catch (e) { return ''; }
  }

  function extractSolution(fc) {
    if (!fc) return '';
    try {
      var fields = JSON.parse(fc);
      for (var i = 0; i < fields.length; i++) {
        if (fields[i].fieldName === '通用解决方案' && fields[i].fieldShowValue && fields[i].fieldShowValue !== '-')
          return fields[i].fieldShowValue;
      }
      for (var i = 0; i < fields.length; i++) {
        if (fields[i].fieldName === 'C2一线专用解决方案' && fields[i].fieldShowValue && fields[i].fieldShowValue !== '-')
          return fields[i].fieldShowValue;
      }
      for (var i = 0; i < fields.length; i++) {
        if (fields[i].fieldShowValue && fields[i].fieldShowValue !== '-') return fields[i].fieldShowValue;
      }
      return '';
    } catch (e) { return ''; }
  }

  function extractNamedField(item, fieldName) {
    if (!item) return '';
    var direct = item[fieldName];
    if (direct !== undefined && direct !== null && String(direct).trim() !== '') {
      return String(direct).trim();
    }
    if (!item.fieldContents) return '';
    try {
      var fields = typeof item.fieldContents === 'string' ? JSON.parse(item.fieldContents) : item.fieldContents;
      if (!Array.isArray(fields)) return '';
      for (var i = 0; i < fields.length; i++) {
        var field = fields[i] || {};
        if (field.fieldName !== fieldName && field.name !== fieldName && field.key !== fieldName && field.className !== fieldName) continue;
        var value = field.fieldShowValue;
        if (value === undefined || value === null || String(value).trim() === '') value = field.fieldValue;
        if (value === undefined || value === null || String(value).trim() === '') value = field.value;
        return value == null ? '' : String(value).trim();
      }
    } catch (e) {}
    return '';
  }

  function getCurrentAgentName() {
    var el = document.querySelector('.ant-dropdown-trigger span.name___2h166');
    if (!el) el = document.querySelector('span.name___2h166');
    return el ? String(el.textContent || '').trim() : '';
  }

  function uniqueImageUrls(urls) {
    var seen = {};
    return (urls || []).filter(function (url) {
      url = String(url || '').trim();
      if (!url || seen[url]) return false;
      seen[url] = true;
      return true;
    });
  }

  function getTicketImageUrls(ticketId, fallbackUrls) {
    if (settings.onlyCompletedImages) return uniqueImageUrls(ticketCompletedImages[ticketId] || []);
    return uniqueImageUrls((fallbackUrls || []).concat(ticketImages[ticketId] || []));
  }

  function requestImageBlob(url) {
    return new Promise(function (resolve, reject) {
      if (typeof GM_xmlhttpRequest !== 'function') { reject(new Error('油猴图片请求不可用')); return; }
      GM_xmlhttpRequest({
        method: 'GET',
        url: url,
        responseType: 'blob',
        withCredentials: true,
        timeout: 30000,
        onload: function (response) {
          if (response.status < 200 || response.status >= 300 || !response.response) { reject(new Error('图片请求失败: ' + response.status)); return; }
          var blob = response.response instanceof Blob ? response.response : new Blob([response.response]);
          if (!blob.type) {
            var contentType = String(response.responseHeaders || '').match(/^content-type:\s*([^\r\n;]+)/im);
            if (contentType) blob = new Blob([blob], { type: contentType[1].trim() });
          }
          resolve(blob);
        },
        onerror: function () { reject(new Error('图片请求失败')); },
        ontimeout: function () { reject(new Error('图片请求超时')); }
      });
    });
  }

  function readBlobAsDataUrl(blob) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result || '')); };
      reader.onerror = function () { reject(new Error('图片读取失败')); };
      reader.readAsDataURL(blob);
    });
  }

  function convertBlobToPng(blob) {
    return new Promise(function (resolve, reject) {
      function drawImage(image, cleanup) {
        var canvas = document.createElement('canvas');
        canvas.width = image.width || image.naturalWidth;
        canvas.height = image.height || image.naturalHeight;
        var context = canvas.getContext('2d');
        if (!canvas.width || !canvas.height || !context) { cleanup(); reject(new Error('图片格式无法转换')); return; }
        context.drawImage(image, 0, 0);
        cleanup();
        canvas.toBlob(function (png) { png ? resolve(png) : reject(new Error('图片格式无法转换')); }, 'image/png');
      }
      if (typeof createImageBitmap === 'function') {
        createImageBitmap(blob).then(function (bitmap) {
          drawImage(bitmap, function () { if (bitmap.close) bitmap.close(); });
        }).catch(reject);
        return;
      }
      var objectUrl = URL.createObjectURL(blob);
      var image = new Image();
      image.onload = function () { drawImage(image, function () { URL.revokeObjectURL(objectUrl); }); };
      image.onerror = function () { URL.revokeObjectURL(objectUrl); reject(new Error('图片格式无法解码')); };
      image.src = objectUrl;
    });
  }

  async function imageBlobToExportData(blob, url) {
    var mime = String(blob.type || '').toLowerCase().split(';')[0];
    var path = String(url || '').split(/[?#]/)[0].toLowerCase();
    if ((!mime || mime === 'application/octet-stream') && /\.png$/.test(path)) mime = 'image/png';
    if ((!mime || mime === 'application/octet-stream') && /\.jpe?g$/.test(path)) mime = 'image/jpeg';
    if (mime === 'image/jpg') mime = 'image/jpeg';
    if (mime !== 'image/png' && mime !== 'image/jpeg') {
      blob = await convertBlobToPng(blob);
      mime = 'image/png';
    } else {
      blob = new Blob([blob], { type: mime });
    }
    return { base64: await readBlobAsDataUrl(blob), extension: mime === 'image/jpeg' ? 'jpeg' : 'png' };
  }

  async function prepareExportImages(rows) {
    var scanRows = uniqueTicketRows(rows).filter(function (row) { return !ticketImagesChecked[row.ticketId]; });
    var scanIndex = 0;
    async function scanWorker() {
      while (scanIndex < scanRows.length) {
        var row = scanRows[scanIndex++];
        try { await getOpDurationViaIframe(row.ticketId, 30000, true); }
        catch (error) { console.warn('[工单图片] 工单详情扫描失败:', row.ticketId, error); }
        if (!ticketImagesChecked[row.ticketId]) row._imageScanFailed = true;
      }
    }
    var scanWorkers = [];
    for (var scanWorkerIndex = 0; scanWorkerIndex < Math.min(3, scanRows.length); scanWorkerIndex++) scanWorkers.push(scanWorker());
    await Promise.all(scanWorkers);
    var tasks = [];
    (rows || []).forEach(function (row) {
      var links = getTicketImageUrls(row.ticketId, row.images);
      row._exportImageLinks = links;
      row._exportImages = new Array(links.length).fill(null);
      links.forEach(function (url, index) { tasks.push({ row: row, url: url, index: index }); });
    });
    var nextIndex = 0;
    async function worker() {
      while (nextIndex < tasks.length) {
        var task = tasks[nextIndex++];
        try {
          var blob = await requestImageBlob(task.url);
          task.row._exportImages[task.index] = await imageBlobToExportData(blob, task.url);
        } catch (error) {
          task.row._exportImages[task.index] = null;
          console.warn('[工单图片] 图片读取失败，将保留链接回退:', task.url, error);
        }
      }
    }
    var workers = [];
    for (var i = 0; i < Math.min(4, tasks.length); i++) workers.push(worker());
    await Promise.all(workers);
  }

  function canvasToBlob(canvas, mime, quality) {
    return new Promise(function (resolve, reject) {
      canvas.toBlob(function (blob) { blob ? resolve(blob) : reject(new Error('图片压缩失败')); }, mime, quality);
    });
  }

  async function drawBlobToCanvas(blob) {
    var source;
    var cleanup = function () {};
    if (typeof createImageBitmap === 'function') {
      source = await createImageBitmap(blob);
      cleanup = function () { if (source.close) source.close(); };
    } else {
      var objectUrl = URL.createObjectURL(blob);
      source = await new Promise(function (resolve, reject) {
        var image = new Image();
        image.onload = function () { resolve(image); };
        image.onerror = function () { reject(new Error('图片解码失败')); };
        image.src = objectUrl;
      }).catch(function (error) { URL.revokeObjectURL(objectUrl); throw error; });
      cleanup = function () { URL.revokeObjectURL(objectUrl); };
    }
    var canvas = document.createElement('canvas');
    canvas.width = source.width || source.naturalWidth;
    canvas.height = source.height || source.naturalHeight;
    var context = canvas.getContext('2d');
    if (!canvas.width || !canvas.height || !context) { cleanup(); throw new Error('图片无法绘制'); }
    context.drawImage(source, 0, 0);
    cleanup();
    return canvas;
  }

  async function compressImageForFeishu(image) {
    var maxBytes = 7.5 * 1024 * 1024;
    var data = String(image.base64 || '');
    if (base64DecodedByteLength(data.replace(/^data:image\/[^;]+;base64,/i, '')) <= maxBytes) return image;
    try {
      var response = await fetch(data);
      if (!response.ok) return image;
      var blob = await response.blob();
      var canvas = await drawBlobToCanvas(blob);
      var mime = String(image.extension || '').toLowerCase() === 'png' ? 'image/png' : 'image/jpeg';
      if (mime === 'image/png') {
        var png = await canvasToBlob(canvas, 'image/png');
        if (png.size <= maxBytes) return { base64: await readBlobAsDataUrl(png), extension: 'png' };
      }
      var qualities = [0.94, 0.9, 0.86, 0.82, 0.78, 0.74, 0.7, 0.66];
      var candidate = null;
      for (var resizePass = 0; resizePass < 12; resizePass++) {
        var context = canvas.getContext('2d');
        context.save();
        context.globalCompositeOperation = 'destination-over';
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.restore();
        for (var qualityIndex = 0; qualityIndex < qualities.length; qualityIndex++) {
          candidate = await canvasToBlob(canvas, 'image/jpeg', qualities[qualityIndex]);
          if (candidate.size <= maxBytes) return { base64: await readBlobAsDataUrl(candidate), extension: 'jpeg' };
        }
        var maxDimension = Math.max(canvas.width, canvas.height);
        if (maxDimension <= 1280 || !candidate) break;
        var scale = Math.max(1280 / maxDimension, Math.min(0.9, Math.sqrt(maxBytes / candidate.size) * 0.92));
        var resized = document.createElement('canvas');
        resized.width = Math.max(1, Math.floor(canvas.width * scale));
        resized.height = Math.max(1, Math.floor(canvas.height * scale));
        var resizedContext = resized.getContext('2d');
        if (!resizedContext) break;
        resizedContext.fillStyle = '#ffffff';
        resizedContext.fillRect(0, 0, resized.width, resized.height);
        resizedContext.drawImage(canvas, 0, 0, resized.width, resized.height);
        canvas = resized;
      }
    } catch (error) {
      console.warn('[工单图片] 超限图片压缩失败:', error);
    }
    return image;
  }

  async function compressOversizedExportImages(rows) {
    var tasks = [];
    (rows || []).forEach(function (row) {
      (row._exportImages || []).forEach(function (image, index) {
        if (image && image.base64) tasks.push({ row: row, index: index, image: image });
      });
    });
    var nextIndex = 0;
    var compressedCount = 0;
    async function worker() {
      while (nextIndex < tasks.length) {
        var task = tasks[nextIndex++];
        if (base64DecodedByteLength(String(task.image.base64).replace(/^data:image\/[^;]+;base64,/i, '')) <= 7.5 * 1024 * 1024) continue;
        var compressed = await compressImageForFeishu(task.image);
        if (compressed !== task.image) {
          task.row._exportImages[task.index] = compressed;
          compressedCount++;
        }
      }
    }
    var workers = [];
    for (var i = 0; i < Math.min(2, tasks.length); i++) workers.push(worker());
    await Promise.all(workers);
    return compressedCount;
  }

  function looksLikeImageUrl(url) {
    return /\.(?:png|jpe?g|webp|bmp)(?:[?#].*)?$/i.test(url) ||
      /(?:image|img|picture|pic|attachment|upload|oss|qiniu)/i.test(url);
  }

  function extractImageUrlsFromValue(value, urls, depth, keyHint) {
    if (value == null || depth > 6) return;
    if (typeof value === 'string') {
      var htmlMatches = value.match(/<img[^>]+(?:src|data-src)=["']([^"']+)["']/ig) || [];
      htmlMatches.forEach(function (tag) {
        var m = tag.match(/(?:src|data-src)=["']([^"']+)["']/i);
        if (m && /^https?:\/\//i.test(m[1])) urls.push(m[1]);
      });
      var urlMatches = value.match(/https?:\/\/[^\s"'<>]+/ig) || [];
      urlMatches.forEach(function (url) {
        url = url.replace(/[),.;]+$/, '');
        if (looksLikeImageUrl(url) || /(?:image|img|picture|pic|attachment|file|图片)/i.test(String(keyHint || ''))) urls.push(url);
      });
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(function (item) { extractImageUrlsFromValue(item, urls, depth + 1, keyHint); });
      return;
    }
    if (typeof value === 'object') {
      Object.keys(value).forEach(function (key) {
        var child = value[key];
        if (typeof child === 'string' && /^(?:url|src|href|fileUrl|imageUrl|imgUrl|picUrl|previewUrl)$/i.test(key)) {
          extractImageUrlsFromValue(child, urls, depth + 1, key);
        } else {
          extractImageUrlsFromValue(child, urls, depth + 1, key);
        }
      });
    }
  }

  function extractImageUrlsFromItem(item) {
    if (!item) return [];
    var urls = [];
    var source = item;
    try {
      source = Object.assign({}, item);
      if (item.fieldContents) {
        source.fieldContents = typeof item.fieldContents === 'string' ? JSON.parse(item.fieldContents) : item.fieldContents;
      }
    } catch (e) {}
    extractImageUrlsFromValue(source, urls, 0, '');
    return uniqueImageUrls(urls);
  }

  function extractImageUrlsFromDocument(doc, completedOnly) {
    if (!doc) return [];
    var urls = [];
    var logs = doc.querySelectorAll('.ticket-log-content___3Py1j');
    for (var i = 0; i < logs.length; i++) {
      var log = logs[i];
      var text = String(log.innerText || log.textContent || '').replace(/[\s\u00a0]/g, '');
      if (completedOnly && !/工单状态[:：]结单/.test(text)) continue;
      var imgs = log.querySelectorAll('img.ant-image-img.imgFit___32Esg, img[class~="ant-image-img"][class~="imgFit___32Esg"]');
      for (var j = 0; j < imgs.length; j++) {
        var src = imgs[j].getAttribute('src') || imgs[j].getAttribute('data-src') || imgs[j].getAttribute('data-original');
        if (!src || /^(?:blob:)/i.test(src)) continue;
        try { src = new URL(src, doc.baseURI || doc.location.href).href; } catch (e) {}
        urls.push(src);
      }
    }
    return uniqueImageUrls(urls);
  }

  function hasCompletedTicketLog(doc) {
    if (!doc) return false;
    var logs = doc.querySelectorAll('.ticket-log-content___3Py1j');
    for (var i = 0; i < logs.length; i++) {
      var text = String(logs[i].innerText || logs[i].textContent || '').replace(/[\s\u00a0]/g, '');
      if (/工单状态[:：]结单/.test(text)) return true;
    }
    return false;
  }

  function setStatusVal(obj, val) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
    for (var key in obj) {
      if (!obj.hasOwnProperty(key)) continue;
      var lk = key.toLowerCase();
      if ((lk === 'status' || lk === 'ticketstatus') && typeof obj[key] !== 'object') {
        obj[key] = parseInt(val, 10);
      } else if (typeof obj[key] === 'object' && !Array.isArray(obj[key])) {
        setStatusVal(obj[key], val);
      }
    }
  }

  function setPageNum(obj, pn) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
    for (var key in obj) {
      if (!obj.hasOwnProperty(key)) continue;
      var lk = key.toLowerCase();
      if (lk === 'pagenum' || lk === 'page') {
        obj[key] = pn;
      } else if (typeof obj[key] === 'object' && !Array.isArray(obj[key])) {
        setPageNum(obj[key], pn);
      }
    }
  }

  async function callApi(parsed) {
    var headers = {};
    for (var k in capHeaders) {
      if (k.toLowerCase() !== 'content-length') headers[k] = capHeaders[k];
    }
    headers['Content-Type'] = 'application/json';
    var resp = await fetch(API_URL, {
      method: 'POST', headers: headers, body: JSON.stringify(parsed), credentials: 'include'
    });
    var data = await resp.json();
    if (!resp.ok) throw new Error('接口返回 HTTP ' + resp.status);
    if (data && data.respCode != null && String(data.respCode) !== '0') {
      throw new Error('接口业务错误: ' + (data.respMsg || data.respCode));
    }
    if (!data || !data.respData) throw new Error('接口返回异常，可能是登录已过期');
    return data;
  }

  function parseCompletedResp(body, targetDate) {
    var out = [];
    if (!body || !body.respData || !body.respData.dataList) return out;
    for (var i = 0; i < body.respData.dataList.length; i++) {
      var item = body.respData.dataList[i];
      if (String(item.status) !== STATUS_COMPLETED) continue;
      if (targetDate && !isDateMatch(item.endTime, targetDate)) continue;
      out.push({ ticketId: item.ticketId, date: formatTicketDate(item.endTime), endTime: item.endTime, name: extractNamedField(item, 'name___2h166'), images: [], solution: extractSolution(item.fieldContents) });
    }
    return out;
  }

  function uniqueTicketRows(rows) {
    var seen = Object.create(null);
    return (rows || []).filter(function (row) {
      var ticketId = String(row && row.ticketId || '').trim();
      if (!ticketId || seen[ticketId]) return false;
      seen[ticketId] = true;
      return true;
    });
  }

  function cleanOptDesc(s) {
    if (!s || s === '-') return '';
    var parts = String(s).split('~|').map(function (t) { return t.trim(); });
    var filtered = parts.filter(function (t) { return t.length > 0; });
    return filtered.length > 0 ? filtered[filtered.length - 1] : '';
  }

  function parsePendingResp(body) {
    var out = [];
    if (!body || !body.respData || !body.respData.dataList) return out;
    for (var i = 0; i < body.respData.dataList.length; i++) {
      var item = body.respData.dataList[i];
      if (String(item.status) !== STATUS_PENDING) continue;
      var cd = formatCountdown(item.limitTime);
      out.push({
         ticketId: item.ticketId,
         name: extractNamedField(item, 'name___2h166') || getCurrentAgentName(),
         images: [],
        optDesc: cleanOptDesc(item.optDesc) || extractSolution(item.fieldContents) || '-',
        limitTime: item.limitTime,
        countdownText: cd.text,
        overdue: cd.overdue,
        urgent: cd.urgent
      });
    }
    return out;
  }

  function formatCountdown(ms) {
    if (ms === '-' || ms === null || ms === undefined) return { text: '-', overdue: false, urgent: false };
    var n = parseInt(ms, 10);
    if (isNaN(n)) return { text: '-', overdue: false, urgent: false };
    var overdue = n < 0;
    var abs = Math.abs(n);
    var h = Math.floor(abs / 3600000);
    var m = Math.floor((abs % 3600000) / 60000);
    var text;
    if (h > 0) { text = h + 'h ' + m + 'm'; } else { text = m + 'm'; }
    if (overdue) text = '超时 ' + text;
    return { text: text, overdue: overdue, urgent: !overdue && abs < 3600000 };
  }

  async function fetchCompleted(targetDate) {
    targetDate = targetDate || getToday();
    if (!capBody) throw new Error('未捕获请求参数，请先在页面上加载工单列表');
    var parsed = JSON.parse(capBody);
    setStatusVal(parsed, STATUS_COMPLETED);
    parsed.status = parseInt(STATUS_COMPLETED, 10);
    var data = await callApi(parsed);
    var all = uniqueTicketRows(parseCompletedResp(data, targetDate));
    var seen = Object.create(null);
    all.forEach(function (r) { seen[r.ticketId] = true; });
    var pi = data && data.respData && data.respData.pageInfo;
    if (pi) {
      var total = parseInt(pi.total, 10);
      var pageSize = parseInt(pi.pageSize, 10);
      if (total > pageSize && total > all.length) {
        var pages = Math.ceil(total / pageSize);
        for (var pn = 2; pn <= pages; pn++) {
          var p = JSON.parse(capBody);
          setStatusVal(p, STATUS_COMPLETED);
          p.status = parseInt(STATUS_COMPLETED, 10);
          setPageNum(p, pn);
          var pr = await callApi(p);
          var pd = parseCompletedResp(pr, targetDate);
          for (var j = 0; j < pd.length; j++) {
            if (!seen[pd[j].ticketId]) { seen[pd[j].ticketId] = true; all.push(pd[j]); }
          }
        }
      }
    }
    return all;
  }

  async function fetchPending() {
    if (!capBody) throw new Error('未捕获请求参数，请先在页面上加载工单列表');
    var parsed = JSON.parse(capBody);
    setStatusVal(parsed, STATUS_PENDING);
    parsed.status = parseInt(STATUS_PENDING, 10);
    delete parsed.createTime;
    delete parsed.endTime;
    if (!parsed.pageFrom) parsed.pageFrom = 'todaywork';
    if (!parsed.sortType) parsed.sortType = 'desc';
    if (!parsed.orderBy) parsed.orderBy = 'urgeCount';
    var data = await callApi(parsed);
    var all = parsePendingResp(data);
    var seen = {};
    all.forEach(function (r) { seen[r.ticketId] = true; });
    var pi = data && data.respData && data.respData.pageInfo;
    if (pi) {
      var total = parseInt(pi.total, 10);
      var pageSize = parseInt(pi.pageSize, 10);
      if (total > pageSize && total > all.length) {
        var pages = Math.ceil(total / pageSize);
        for (var pn = 2; pn <= pages; pn++) {
          var p = JSON.parse(capBody);
          setStatusVal(p, STATUS_PENDING);
          p.status = parseInt(STATUS_PENDING, 10);
          delete p.createTime;
          delete p.endTime;
          if (!p.pageFrom) p.pageFrom = 'todaywork';
          if (!p.sortType) p.sortType = 'desc';
          if (!p.orderBy) p.orderBy = 'urgeCount';
          setPageNum(p, pn);
          var pr = await callApi(p);
          var pd = parsePendingResp(pr);
          for (var j = 0; j < pd.length; j++) {
            if (!seen[pd[j].ticketId]) { seen[pd[j].ticketId] = true; all.push(pd[j]); }
          }
        }
      }
    }
    return all;
  }

  function dlFile(blob, name) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

 function getCurrentResults() {
   return currentTab === 'pending' ? pendingResults : completedResults;
 }

  function computeExportRow(r) {
    var pType = classifyProblemType(r.solution);
    var resolved = isResolved(r.solution);
    var software = isSoftwareProblem(pType, r.solution);
    var sol = String(r.solution || '');
    var hasSW = hasSoftwareKeyword(r.solution);
    var hasUnres = hasUnresolvedKeyword(sol);
    var hasRes = hasResolvedKeyword(sol);
    return {
      date: r.date || formatTicketDate(r.endTime) || '-',
      ticketId: r.ticketId, name: String(r.name || getCurrentAgentName() || ''), images: getTicketImageUrls(r.ticketId, r.images), contacted: isContacted(r.solution), solution: sol, dispatcher: '行星工单', note: '',
      problemType: pType || '-', resolved: resolved, software: software,
      estimatedTime: calcEstimatedTime(r.ticketId, r.solution),
      _pType: pType, _resolved: resolved, _software: software, _hasSW: hasSW,
      _hasUnres: hasUnres, _hasRes: hasRes, _sol: sol
    };
  }

  function postFeishuRows(serverUrl, apiKey, rows, endpoint) {
    return new Promise(function (resolve, reject) {
      if (typeof GM_xmlhttpRequest !== 'function') {
        reject(new Error('油猴跨域请求不可用，请确认脚本授权了 GM_xmlhttpRequest'));
        return;
      }
      GM_xmlhttpRequest({
        method: 'POST',
        url: serverUrl.replace(/\/+$/, '') + (endpoint || '/api/import'),
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + apiKey
        },
        data: JSON.stringify({ rows: rows }),
        timeout: 180000,
        onload: function (response) {
          var result;
          try { result = JSON.parse(response.responseText || '{}'); }
          catch (e) { reject(new Error('同步服务返回了无法识别的数据')); return; }
          if (response.status >= 200 && response.status < 300) resolve(result);
          else reject(new Error(result.message || ('同步服务请求失败: HTTP ' + response.status)));
        },
        onerror: function () { reject(new Error('无法连接同步服务，请检查地址和网络')); },
        ontimeout: function () { reject(new Error('同步请求超时；请先查看表格，避免重复操作')); }
      });
    });
  }

  function showReimportPicker(rows) {
    return new Promise(function (resolve) {
      var overlay = document.createElement('div');
      overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:12px;background:rgba(15,23,42,.48);font:14px/1.45 system-ui,sans-serif;color:#1f2937';
      var modal = document.createElement('div');
      modal.setAttribute('role', 'dialog');
      modal.setAttribute('aria-modal', 'true');
      modal.setAttribute('aria-labelledby', 'gz-reimport-title');
      modal.style.cssText = 'width:min(620px,calc(100vw - 24px));max-height:85vh;display:flex;flex-direction:column;background:#fff;border:1px solid #d1d5db;border-radius:8px;box-shadow:0 18px 50px rgba(0,0,0,.25);overflow:hidden';
      var header = document.createElement('div');
      header.style.cssText = 'padding:16px 18px 10px;border-bottom:1px solid #e5e7eb';
      var title = document.createElement('h2');
      title.id = 'gz-reimport-title';
      title.textContent = '可重新导入的工单 (' + rows.length + ')';
      title.style.cssText = 'margin:0;font-size:17px;font-weight:600';
      var description = document.createElement('div');
      description.textContent = '提交前会再次核验。已删除的工单会追加到末尾；上次中断的重导入会检查预留行后续传。';
      description.style.cssText = 'margin-top:6px;color:#6b7280;font-size:12px';
      header.appendChild(title);
      header.appendChild(description);

      var selectBar = document.createElement('label');
      selectBar.style.cssText = 'display:flex;align-items:center;gap:8px;padding:10px 18px;border-bottom:1px solid #e5e7eb;cursor:pointer';
      var selectAll = document.createElement('input');
      selectAll.type = 'checkbox';
      var selectText = document.createElement('span');
      selectText.textContent = '全选';
      selectBar.appendChild(selectAll);
      selectBar.appendChild(selectText);

      var list = document.createElement('div');
      list.style.cssText = 'overflow:auto;padding:4px 18px;min-height:80px';
      var checkboxes = [];
      var confirmButton = document.createElement('button');
      confirmButton.type = 'button';
      confirmButton.disabled = true;
      confirmButton.style.cssText = 'border:0;border-radius:5px;padding:8px 13px;background:#2563eb;color:#fff;font:inherit;cursor:pointer;opacity:.55';
      var cancelButton = document.createElement('button');
      cancelButton.type = 'button';
      cancelButton.textContent = '取消';
      cancelButton.style.cssText = 'border:1px solid #d1d5db;border-radius:5px;padding:8px 13px;background:#fff;color:#374151;font:inherit;cursor:pointer';
      var footer = document.createElement('div');
      footer.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;padding:12px 18px;border-top:1px solid #e5e7eb';
      footer.appendChild(cancelButton);
      footer.appendChild(confirmButton);

      function selectedRows() {
        return checkboxes.filter(function (item) { return item.checkbox.checked; }).map(function (item) { return item.row; });
      }
      function refreshSelection() {
        var count = selectedRows().length;
        confirmButton.textContent = '重新导入已选 (' + count + ')';
        confirmButton.disabled = count === 0;
        confirmButton.style.opacity = count ? '1' : '.55';
        selectAll.checked = count === rows.length;
        selectAll.indeterminate = count > 0 && count < rows.length;
      }
      function finish(selection) {
        document.removeEventListener('keydown', onKeyDown, true);
        overlay.remove();
        resolve(selection);
      }
      function onKeyDown(event) {
        if (event.key === 'Escape') finish([]);
      }

      rows.forEach(function (row) {
        var item = document.createElement('label');
        item.style.cssText = 'display:flex;align-items:flex-start;gap:10px;padding:10px 0;border-bottom:1px solid #f1f5f9;cursor:pointer';
        var checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.style.cssText = 'margin-top:3px;flex:0 0 auto';
        checkbox.addEventListener('change', refreshSelection);
        var text = document.createElement('span');
        text.style.cssText = 'display:block;min-width:0;overflow-wrap:anywhere';
        var id = document.createElement('span');
        id.textContent = String(row.date || '') + '  ' + String(row.ticketId || '');
        id.style.cssText = 'display:block;font-weight:600';
        text.appendChild(id);
        if (row._reimportReason) {
          var reason = document.createElement('span');
          reason.textContent = String(row._reimportReason);
          reason.style.cssText = 'display:block;margin-top:3px;color:#2563eb;font-size:12px';
          text.appendChild(reason);
        }
        if (row.solution) {
          var solution = document.createElement('span');
          solution.textContent = String(row.solution).slice(0, 160);
          solution.style.cssText = 'display:block;margin-top:3px;color:#6b7280;font-size:12px';
          text.appendChild(solution);
        }
        item.appendChild(checkbox);
        item.appendChild(text);
        list.appendChild(item);
        checkboxes.push({ checkbox: checkbox, row: row });
      });
      selectAll.addEventListener('change', function () {
        checkboxes.forEach(function (item) { item.checkbox.checked = selectAll.checked; });
        refreshSelection();
      });
      cancelButton.addEventListener('click', function () { finish([]); });
      confirmButton.addEventListener('click', function () { finish(selectedRows()); });
      overlay.addEventListener('click', function (event) { if (event.target === overlay) finish([]); });
      modal.appendChild(header);
      modal.appendChild(selectBar);
      modal.appendChild(list);
      modal.appendChild(footer);
      overlay.appendChild(modal);
      document.body.appendChild(overlay);
      document.addEventListener('keydown', onKeyDown, true);
      cancelButton.focus();
    });
  }

  function base64DecodedByteLength(value) {
    var data = String(value || '').replace(/\s/g, '');
    if (!data) return 0;
    var padding = data.slice(-2) === '==' ? 2 : (data.slice(-1) === '=' ? 1 : 0);
    return Math.max(0, Math.floor(data.length * 3 / 4) - padding);
  }

  function splitRowsIntoSyncBatches(rows) {
    var maxRows = 300;
    var maxImageBytes = 48 * 1024 * 1024;
    var maxSingleImageBytes = 7.5 * 1024 * 1024;
    var batches = [];
    var imageWarnings = [];
    var batch = [];
    var batchImageBytes = 0;
    (rows || []).forEach(function (row) {
      var rowImageBytes = 0;
      var skippedImages = 0;
      var skippedOversizedImages = 0;
      var keptImages = [];
      (row.images || []).forEach(function (image) {
        var encodedBytes = String(image.data || '').replace(/\s/g, '').length;
        var decodedBytes = base64DecodedByteLength(image.data);
        if (decodedBytes > maxSingleImageBytes) {
          skippedImages++;
          skippedOversizedImages++;
        } else if (keptImages.length < 30 && encodedBytes <= maxImageBytes - rowImageBytes) {
          keptImages.push(image);
          rowImageBytes += encodedBytes;
        } else {
          skippedImages++;
        }
      });
      row.images = keptImages;
      if (skippedImages) imageWarnings.push({ ticketId: row.ticketId, skippedImages: skippedImages, oversizedImages: skippedOversizedImages });
      if (batch.length && (batch.length >= maxRows || batchImageBytes + rowImageBytes > maxImageBytes)) {
        batches.push(batch);
        batch = [];
        batchImageBytes = 0;
      }
      batch.push(row);
      batchImageBytes += rowImageBytes;
    });
    if (batch.length) batches.push(batch);
    return { batches: batches, imageWarnings: imageWarnings };
  }

  async function syncRowsToFeishu(sourceRows, reportStatus, durationSource, scopeNote) {
    if (syncInProgress || exportInProgress) return;
    if (!sourceRows || !sourceRows.length) return;
    var notify = typeof reportStatus === 'function' ? reportStatus : setStatus;
    var baseUrl = String(settings.syncServerUrl || '').trim();
    var apiKey = String(settings.syncApiKey || '').trim();
    if (!baseUrl || !apiKey) {
      notify('请先在设置中填写共享同步服务地址和密钥', '');
      document.getElementById('gz-settings-btn').click();
      return;
    }
    var parsedUrl;
    try {
      parsedUrl = new URL(baseUrl);
      if (!/^https?:$/.test(parsedUrl.protocol)) throw new Error('protocol');
    } catch (e) {
      notify('同步服务地址无效，请在设置中检查', '');
      return;
    }

    var savedDurations = opDurations;
    if (durationSource) opDurations = durationSource;
    exportInProgress = true;
    syncInProgress = true;
    syncExportButtons();
    try {
      notify('同步中，正在准备工单数据...' + (scopeNote ? '；' + scopeNote : ''), 'on');
      var exportRows = sourceRows.map(computeExportRow);
      if (settings.exportCols.images) {
        notify('同步中，正在读取工单图片...', 'on');
        await prepareExportImages(exportRows);
        var compressedCount = await compressOversizedExportImages(exportRows);
        if (compressedCount) notify('同步中，已压缩 ' + compressedCount + ' 张超限图片，继续准备写入...', 'on');
      }
      var rows = exportRows.map(function (row) {
        var images = [];
        if (settings.exportCols.images) {
          (row._exportImages || []).forEach(function (image, index) {
            if (!image || !image.base64) return;
            var data = image.base64.replace(/^data:image\/[^;]+;base64,/i, '');
            images.push({ name: String(row.ticketId) + '-' + (index + 1) + '.' + image.extension, extension: image.extension, data: data });
          });
          if (images.length !== (row._exportImageLinks || []).length) {
            throw new Error('工单 ' + row.ticketId + ' 有图片未能读取，请检查图片访问权限后重试');
          }
        }
        return { date: row.date, ticketId: String(row.ticketId), contacted: row.contacted, solution: row.solution, problemType: row.problemType, resolved: row.resolved, software: row.software, estimatedTime: row.estimatedTime, name: row.name, dispatcher: row.dispatcher, note: row.note, images: images };
      });
      var syncBatches = splitRowsIntoSyncBatches(rows);
      var batches = syncBatches.batches;
      var result = {
        ok: true,
        imported: 0,
        duplicates: [],
        reimportAvailable: [],
        reimported: 0,
        reimportSkipped: [],
        recovered: 0,
        imageWarnings: syncBatches.imageWarnings,
        imageScanWarnings: exportRows.filter(function (row) { return row._imageScanFailed; }).map(function (row) { return String(row.ticketId); })
      };
      var rowsByKey = Object.create(null);
      rows.forEach(function (row) { rowsByKey[row.date + '\0' + row.ticketId] = row; });
      for (var batchIndex = 0; batchIndex < batches.length; batchIndex++) {
        notify('同步中，正在写入飞书表格... 第 ' + (batchIndex + 1) + '/' + batches.length + ' 批', 'on');
        var batchResult;
        try {
          batchResult = await postFeishuRows(parsedUrl.origin + parsedUrl.pathname.replace(/\/+$/, ''), apiKey, batches[batchIndex]);
        } catch (requestError) {
          var prefix = batchIndex > 0 ? '前 ' + batchIndex + ' 批已提交；' : '';
          throw new Error(prefix + '第 ' + (batchIndex + 1) + '/' + batches.length + ' 批请求失败：' + (requestError.message || requestError) + '。可以重试，已写入工单会自动去重');
        }
        result.imported += Number(batchResult.imported || 0);
        result.duplicates = result.duplicates.concat(Array.isArray(batchResult.duplicates) ? batchResult.duplicates : []);
        result.recovered += Number(batchResult.recovered || 0);
        result.imageWarnings = result.imageWarnings.concat(Array.isArray(batchResult.imageWarnings) ? batchResult.imageWarnings : []);
        result.reimportAvailable = result.reimportAvailable.concat(Array.isArray(batchResult.reimportAvailable) ? batchResult.reimportAvailable : []);
        if (batchResult.ok === false) {
          result.ok = false;
          result.failed = batchResult.failed;
          result.message = batchResult.message;
          break;
        }
      }
      if (result.ok && result.reimportAvailable.length) {
        var candidateRows = [];
        var candidateSeen = Object.create(null);
        result.reimportAvailable.forEach(function (candidate) {
          var key = candidate.date + '\0' + candidate.ticketId;
          if (!candidateSeen[key] && rowsByKey[key]) {
            candidateSeen[key] = true;
            candidateRows.push(Object.assign({}, rowsByKey[key], { _reimportReason: candidate.reason || '' }));
          }
        });
        if (candidateRows.length) {
          var selectedRows = await showReimportPicker(candidateRows);
          if (selectedRows.length) {
            var reimportRows = selectedRows.map(function (row) { return { date: row.date, ticketId: row.ticketId }; });
            var reimportBatches = splitRowsIntoSyncBatches(reimportRows);
            result.imageWarnings = result.imageWarnings.concat(reimportBatches.imageWarnings);
            for (var reimportIndex = 0; reimportIndex < reimportBatches.batches.length; reimportIndex++) {
              notify('重新导入中，正在追加到飞书表格末尾... 第 ' + (reimportIndex + 1) + '/' + reimportBatches.batches.length + ' 批', 'on');
              var reimportResult;
              try {
                reimportResult = await postFeishuRows(parsedUrl.origin + parsedUrl.pathname.replace(/\/+$/, ''), apiKey, reimportBatches.batches[reimportIndex], '/api/reimport');
              } catch (reimportError) {
                result.reimportFailed = { message: reimportError.message || String(reimportError) };
                break;
              }
              result.reimported += Number(reimportResult.reimported || 0);
              result.reimportSkipped = result.reimportSkipped.concat(Array.isArray(reimportResult.skipped) ? reimportResult.skipped : []);
              result.imageWarnings = result.imageWarnings.concat(Array.isArray(reimportResult.imageWarnings) ? reimportResult.imageWarnings : []);
              if (reimportResult.ok === false) {
                result.reimportFailed = reimportResult.failed || { message: reimportResult.message || '重新导入失败' };
                result.reimportMessage = reimportResult.message;
                break;
              }
            }
          } else {
            result.reimportCancelled = true;
          }
        }
      }
      var duplicateCount = Math.max(0, result.duplicates.length - result.reimported);
      var summary = (result.ok === false ? '同步部分完成' : '同步完成') + ' · 新增 ' + result.imported + ' 条，重复跳过 ' + duplicateCount + ' 条';
      if (result.reimported) summary += '；重新导入 ' + result.reimported + ' 条';
      if (result.reimportCancelled) summary += '；发现 ' + result.reimportAvailable.length + ' 条可重新导入记录，未选择';
      if (result.reimportSkipped.length) summary += '；二次核验后跳过 ' + result.reimportSkipped.length + ' 条';
      if (result.reimportFailed) summary += '；重新导入失败' + (result.reimportFailed.ticketId ? ' 工单 ' + result.reimportFailed.ticketId : '');
      if (result.recovered) summary += '，恢复 ' + result.recovered + ' 条';
      if (result.imageScanWarnings.length) summary += '；结单图片未确认（请检查工单详情加载后重试）：' + result.imageScanWarnings.join('、');
      if (result.imageWarnings.length) {
        var warningCounts = Object.create(null);
        result.imageWarnings.forEach(function (warning) {
          var key = String(warning.ticketId);
          var entry = warningCounts[key] || (warningCounts[key] = { skipped: 0, oversized: 0 });
          entry.skipped += Number(warning.skippedImages || 0);
          entry.oversized += Number(warning.oversizedImages || 0);
        });
        var warningText = Object.keys(warningCounts).map(function (ticketId) {
          var entry = warningCounts[ticketId];
          return ticketId + ' 跳过 ' + entry.skipped + ' 张图片' + (entry.oversized ? '（其中 ' + entry.oversized + ' 张压缩后仍超过安全大小）' : '');
        }).join('；');
        summary += '；图片未同步：' + warningText;
      }
      if (scopeNote) summary += '；' + scopeNote;
      if (result.ok === false && result.failed) summary += '；失败工单 ' + result.failed.ticketId;
      notify(summary, result.ok === false || result.reimportFailed ? '' : 'ok');
      if (result.ok === false) alert(summary + '\n' + (result.message || (result.failed && result.failed.message) || '请检查服务端状态'));
      else if (result.reimportFailed) alert(summary + '\n' + (result.reimportMessage || result.reimportFailed.message || '请检查同步服务状态'));
    } catch (error) {
      var message = error && error.message ? error.message : String(error);
      notify('同步失败: ' + message, '');
    } finally {
      opDurations = savedDurations;
      exportInProgress = false;
      syncInProgress = false;
      syncExportButtons();
    }
  }

  function syncCompletedToFeishu() {
    if (currentTab !== 'completed') {
      setStatus('请切换到已完结工单后同步', '');
      return;
    }
    return syncRowsToFeishu(completedResults.slice(), setStatus, opDurations);
  }

  function syncPageDataToFeishu() {
    if (pageDataLoading || syncInProgress || exportInProgress) return;
    var completedRows = pageDataResults.filter(function (row) { return row.status === STATUS_COMPLETED; });
    if (!completedRows.length) {
      setPdStatus('当前页面没有已完结工单可同步', '');
      return;
    }
    var pendingCount = pageDataResults.length - completedRows.length;
    var scopeNote = pendingCount > 0 ? '仅同步已完结 ' + completedRows.length + ' 条，待处理 ' + pendingCount + ' 条未同步' : '同步页面中的已完结工单';
    return syncRowsToFeishu(completedRows, setPdStatus, pageDataOpDurations, scopeNote);
  }

  function syncExportButtons() {
    if (btnCsv) {
      btnCsv.textContent = exportInProgress && !syncInProgress ? '导出中...' : '导出';
      btnCsv.disabled = exportInProgress || getCurrentResults().length === 0;
    }
    if (syncFeishuButton) {
      syncFeishuButton.textContent = syncInProgress ? '同步中...' : '同步飞书';
      syncFeishuButton.style.display = currentTab === 'completed' ? '' : 'none';
      syncFeishuButton.disabled = exportInProgress || currentTab !== 'completed' || completedResults.length === 0;
    }
    if (pageDataExportBtn) {
      pageDataExportBtn.textContent = exportInProgress && !syncInProgress ? '导出中...' : '导出';
      pageDataExportBtn.disabled = exportInProgress || pageDataResults.length === 0;
    }
    if (pageDataSyncBtn) {
      var hasCompletedPageData = pageDataResults.some(function (row) { return row.status === STATUS_COMPLETED; });
      pageDataSyncBtn.textContent = syncInProgress ? '同步中...' : '同步飞书';
      pageDataSyncBtn.disabled = exportInProgress || pageDataLoading || !hasCompletedPageData;
    }
    if (pageDataRefreshBtn) pageDataRefreshBtn.disabled = pageDataLoading || exportInProgress;
  }

  async function runExport(task, isPageData) {
    if (exportInProgress) return;
    exportInProgress = true;
    var count = isPageData ? pageDataResults.length : getCurrentResults().length;
    try {
      syncExportButtons();
      if (isPageData) setPdStatus('导出中，请稍候...', 'on');
      else setStatus('导出中，请稍候...', 'on');
      await task();
      if (isPageData) setPdStatus('导出完成 · ' + count + ' 条', 'ok');
      else setStatus('导出完成 · ' + count + ' 条', 'ok');
    } catch (e) {
      var message = e && e.message ? e.message : String(e);
      if (isPageData) setPdStatus('导出失败: ' + message, '');
      else setStatus('导出失败: ' + message, '');
      alert('导出失败: ' + message);
    } finally {
      exportInProgress = false;
      syncExportButtons();
    }
  }

 async function exportCompletedXlsx(results, dateStr) {
    if (settings.exportCols.images) await prepareExportImages(results);
    else results.forEach(function (r) { r._exportImageLinks = []; r._exportImages = []; });
    var hasImages = settings.exportCols.images && results.some(function (r) {
      return r._exportImageLinks && r._exportImageLinks.length > 0;
    });
    var enabled = EXPORT_COLS.filter(function(c){ return !c.settingOnly && settings.exportCols[c.key]; });
    var imageCount = 0;
    if (hasImages) results.forEach(function (r) { imageCount = Math.max(imageCount, (r._exportImageLinks || []).length); });
    var extraImageCols = [];
    for (var imageIndex = 0; imageIndex < imageCount; imageIndex++) {
      extraImageCols.push({ key: 'image' + (imageIndex + 1), label: '图片' + (imageIndex + 1), imageIndex: imageIndex });
    }
    var columns = enabled.concat(extraImageCols);
    var cwb = new ExcelJS.Workbook();
    var cws = cwb.addWorksheet('已完结工单');
    var hdr = cws.addRow(columns.map(function(c){ return c.label; }));
    var CENTER_KEYS = ['contacted', 'problemType', 'resolved', 'software'];
    columns.forEach(function(c, i) {
      var hc = hdr.getCell(i + 1);
      hc.font = { bold: true };
      if (CENTER_KEYS.indexOf(c.key) >= 0) hc.alignment = { horizontal: 'center' };
    });
    var exportRows = [];
    results.forEach(function(r){
      var v = computeExportRow(r);
      var row = cws.addRow(columns.map(function(c){ return typeof c.imageIndex === 'number' ? '' : String(v[c.key] == null ? '' : v[c.key]); }));
      exportRows.push(row);
      columns.forEach(function(c, idx) {
        var cell = row.getCell(idx + 1);
        if (CENTER_KEYS.indexOf(c.key) >= 0) cell.alignment = { horizontal: 'center' };
        if (c.key === 'ticketId') cell.numFmt = '@';
        if (typeof c.imageIndex === 'number' && r._exportImageLinks && r._exportImageLinks[c.imageIndex] && !(r._exportImages && r._exportImages[c.imageIndex])) {
          cell.value = { text: '打开图片', hyperlink: r._exportImageLinks[c.imageIndex] };
        }
        if (settings.redFontUnmatched && c.key === 'problemType' && (!v._pType || v._pType === '其他系统问题')) {
          cell.font = { color: { argb: 'FF9C0006' } };
        } else if (settings.redFontUnmatched && c.key === 'software' && !v._hasSW && v._software === '是') {
          cell.font = { color: { argb: 'FF9C0006' } };
        } else if (settings.redFontUnmatched && c.key === 'resolved' && v._resolved === '是' && !v._hasUnres && !v._hasRes) {
          cell.font = { color: { argb: 'FF9C0006' } };
        }
      });
      if (r._exportImages && r._exportImages.some(function (image) { return !!image; })) {
        row.height = 90;
      }
    });
    if (hasImages) {
      results.forEach(function(r, resultIndex){
        var row = exportRows[resultIndex];
        if (!row || !r._exportImages || !r._exportImages.length) return;
        var rowBase = row.number - 1;
        columns.forEach(function (column, columnIndex) {
          var imageIndex = column.imageIndex;
          var image = typeof imageIndex === 'number' ? r._exportImages[imageIndex] : null;
          if (!image) return;
          var imageId = cwb.addImage({ base64: image.base64, extension: image.extension });
          cws.addImage(imageId, {
            tl: { col: columnIndex, row: rowBase },
            br: { col: columnIndex + 1, row: rowBase + 1 }
          });
        });
      });
    }
    columns.forEach(function(c, i) {
      var w = 12;
      if (c.key === 'date') w = 14;
      if (c.key === 'ticketId') w = 26;
      else if (c.key === 'name') w = 18;
      else if (typeof c.imageIndex === 'number') w = 24;
      else if (c.key === 'solution') w = 40;
      else if (c.key === 'problemType') w = 20;
      cws.getColumn(i + 1).width = w;
    });
    var buffer = await cwb.xlsx.writeBuffer();
    dlFile(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), '已完结工单_' + dateStr + '.xlsx');
  }

function dlCSV() {
  if (exportInProgress) return;
  var results = getCurrentResults();
  if (!results.length) return;
  if (typeof ExcelJS === 'undefined') { alert('ExcelJS未加载，请刷新页面重试'); return; }
  var isPendingExport = currentTab === 'pending';
  runExport(async function () {
    if (isPendingExport) {
      var pwb = new ExcelJS.Workbook();
      var pws = pwb.addWorksheet('待处理工单');
      pws.addRow(['工单号', '追加说明', '节点倒计时']);
      results.forEach(function(r){
        pws.addRow([String(r.ticketId || ''), String(r.optDesc || ''), String(r.countdownText || '-')]);
      });
      pws.getColumn(1).width = 26;
      pws.getColumn(2).width = 40;
      pws.getColumn(3).width = 14;
      var buffer = await pwb.xlsx.writeBuffer();
      dlFile(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), '待处理工单_' + getToday() + '.xlsx');
    } else {
      await exportCompletedXlsx(results, getToday());
    }
  }, false);
}


  function parsePageDataResp(body) {
    var out = [];
    if (!body || !body.respData || !body.respData.dataList) return out;
    for (var i = 0; i < body.respData.dataList.length; i++) {
      var item = body.respData.dataList[i];
      var sol = extractSolution(item.fieldContents);
      var desc = cleanOptDesc(item.optDesc) || sol || '-';
      out.push({
        ticketId: item.ticketId,
        date: formatTicketDate(item.endTime),
        name: extractNamedField(item, 'name___2h166'),
        images: [],
        status: String(item.status),
        statusText: String(item.status) === STATUS_COMPLETED ? '\u5df2\u5b8c\u7ed3' : '\u5f85\u5904\u7406',
        solution: sol,
        optDesc: desc,
        endTime: item.endTime
      });
    }
    return out;
  }

  async function fetchPageData() {
    if (!capBody) throw new Error('未捕获请求参数，请先在页面上操作一次');
    var parsed = JSON.parse(capBody);
    var data = await callApi(parsed);
    return uniqueTicketRows(parsePageDataResp(data));
  }

  function renderPageData() {
    if (!pageDataTbody) return;
    pageDataTbody.innerHTML = '';
    if (pageDataResults.length === 0) {
      pageDataTbody.innerHTML = '<tr><td colspan="4" class="empty">\u6682\u65e0\u6570\u636e</td></tr>';
    } else {
      pageDataResults.forEach(function (r) {
        var tr = document.createElement('tr');
        var td1 = document.createElement('td');
        var a = document.createElement('a');
        a.className = 'gz-link';
        a.href = 'https://planet.zhuanspirit.com/#/ticket/' + r.ticketId;
        a.target = '_self';
        a.textContent = r.ticketId;
        td1.appendChild(a);
        var td2 = document.createElement('td');
        td2.textContent = r.statusText;
        var td3 = document.createElement('td');
        td3.textContent = r.solution || r.optDesc || '-';
        var td4 = document.createElement('td');
        td4.className = 'gz-op-time';
        if (r.status === STATUS_COMPLETED) {
          if (pageDataOpDurations[r.ticketId] != null) {
            td4.textContent = formatDuration(pageDataOpDurations[r.ticketId]);
          } else if (pageDataLoading) {
            td4.textContent = '...';
            td4.style.color = '#98a2b3';
          } else {
            td4.textContent = '-';
            td4.style.color = '#d0d5dd';
          }
        } else {
          td4.textContent = '-';
          td4.style.color = '#d0d5dd';
        }
        tr.appendChild(td1); tr.appendChild(td2); tr.appendChild(td3); tr.appendChild(td4);
        pageDataTbody.appendChild(tr);
      });
    }
    if (pageDataCount) pageDataCount.textContent = pageDataResults.length + ' \u6761';
    if (pageDataExportBtn) {
      pageDataExportBtn.textContent = exportInProgress ? '导出中...' : '导出';
      pageDataExportBtn.disabled = exportInProgress || pageDataResults.length === 0;
    }
    syncExportButtons();
  }

  function setPdStatus(text, state) {
    if (!pageDataStatusText) return;
    text = String(text);
    if (exportInProgress) {
      if (/^抓取通话耗时\s+\d+\/\d+/.test(text)) {
        text = (syncInProgress ? '同步中' : '导出中') + '，请稍候... · ' + text;
        state = 'on';
      } else if (!/^(导出|同步)/.test(text)) {
        return;
      }
    }
    pageDataStatusText.textContent = text;
    if (pageDataDot) pageDataDot.className = 'd' + (state ? ' ' + state : '');
  }

  function loadPageDataDurations() {
    var queue = uniqueTicketRows(pageDataResults).filter(function (r) {
      return r.status === STATUS_COMPLETED && pageDataOpDurations[r.ticketId] == null;
    });
    if (queue.length === 0) return;
    var CONCURRENCY = 4;
    var idx = 0, done = 0;
    var total = queue.length;
    function next() {
      if (idx >= total) return;
      var r = queue[idx++];
      setPdStatus('抓取通话耗时 ' + (done + 1) + '/' + total + ' ...', 'on');
      getOpDurationViaIframe(r.ticketId, 20000).then(function (sec) {
        if (sec != null) {
          pageDataOpDurations[r.ticketId] = sec;
          renderPageData();
        }
        done++;
        if (done >= total) { setPdStatus('\u5b8c\u6210 \u00b7 ' + pageDataResults.length + ' \u6761', 'ok'); return; }
        next();
      }).catch(function () {
        done++;
        if (done >= total) { setPdStatus('\u5b8c\u6210 \u00b7 ' + pageDataResults.length + ' \u6761', 'ok'); return; }
        next();
      });
    }
    for (var i = 0; i < Math.min(CONCURRENCY, total); i++) next();
  }

  async function refreshPageData() {
    if (pageDataLoading) return;
    if (!capBody) {
      setPdStatus('\u65e0\u8bf7\u6c42\u53c2\u6570\uff0c\u8bf7\u5148\u5728\u5de5\u5355\u9875\u9762\u64cd\u4f5c\u4e00\u6b21', '');
      return;
    }
    pageDataLoading = true;
    if (pageDataRefreshBtn) pageDataRefreshBtn.disabled = true;
    syncExportButtons();
    setPdStatus('\u62ce\u53d6\u4e2d...', 'on');
    try {
      pageDataResults = await fetchPageData();
      pageDataOpDurations = {};
      renderPageData();
      setPdStatus('\u5b8c\u6210 \u00b7 ' + pageDataResults.length + ' \u6761', 'ok');
      loadPageDataDurations();
    } catch (e) {
      setPdStatus('\u9519\u8bef: ' + e.message, '');
      console.error('[\u5de5\u5355\u62ce\u53d6]', e);
    } finally {
      pageDataLoading = false;
      if (pageDataRefreshBtn) pageDataRefreshBtn.disabled = false;
      syncExportButtons();
    }
  }

  function openPageDataPanel() {
    var so = document.getElementById('gz-settings-overlay');
    if (so) so.classList.remove('show');
    if (pageDataOverlay) {
      var sb = document.getElementById('gz-pagedata-box');
      if (sb) {
        sb.style.position = '';
        sb.style.left = '';
        sb.style.top = '';
        sb.style.transform = '';
        sb.style.margin = '';
      }
      pageDataOverlay.classList.add('show');
      refreshPageData();
    }
  }

  function exportPageData() {
    if (exportInProgress || pageDataResults.length === 0) return;
    if (typeof ExcelJS === 'undefined') { alert('ExcelJS未加载，请刷新页面重试'); return; }
    runExport(async function () {
      var savedDurations = opDurations;
      opDurations = pageDataOpDurations;
      try {
        await exportCompletedXlsx(pageDataResults, getToday());
      } finally {
        opDurations = savedDurations;
      }
    }, true);
  }

  function dlJSON() {
    var results = getCurrentResults();
    var data;
    if (currentTab === 'pending') {
      data = results.map(function (r) {
        return { 工单号: r.ticketId, 追加说明: r.optDesc || '', 节点倒计时: r.countdownText || '' };
      });
   } else {
     var enabled = EXPORT_COLS.filter(function(c){ return !c.settingOnly && settings.exportCols[c.key]; });
     data = results.map(function (r) {
       var v = computeExportRow(r);
       var obj = {};
       enabled.forEach(function(c){ obj[c.label] = v[c.key]; });
       return obj;
     });
   }
    var prefix = currentTab === 'pending' ? '待处理工单' : '已完结工单';
    dlFile(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), prefix + '_' + getToday() + '.json');
  }

  function copyTSV() {
    var results = getCurrentResults();
    var lines;
    if (currentTab === 'pending') {
      lines = ['工单号\t追加说明\t节点倒计时'];
      results.forEach(function (r) {
        lines.push(r.ticketId + '\t' + (r.optDesc || '').replace(/\t/g, ' ').replace(/\n/g, '；') + '\t' + (r.countdownText || '-'));
      });
   } else {
     var enabled = EXPORT_COLS.filter(function(c){ return !c.settingOnly && settings.exportCols[c.key]; });
     lines = [enabled.map(function(c){ return c.label; }).join('\t')];
     results.forEach(function (r) {
       var v = computeExportRow(r);
       lines.push(enabled.map(function(c){ return String(v[c.key]).replace(/\t/g, ' '); }).join('\t'));
     });
   }
    navigator.clipboard.writeText(lines.join('\n')).then(function () {
      btnCopy.textContent = '已复制';
      setTimeout(function () { btnCopy.textContent = '复制'; }, 1500);
    });
  }

  function injectCSS() {
    var s = document.createElement('style');
    s.textContent = [
      '#gz-fab{position:fixed;bottom:24px;right:24px;z-index:999999;width:52px;height:52px;border-radius:50%;background:#2563eb;color:#fff;border:none;cursor:pointer;box-shadow:0 4px 12px rgba(37,99,235,.4);display:flex;align-items:center;justify-content:center;transition:all .2s}',
      '#gz-fab:hover{transform:scale(1.08);box-shadow:0 6px 18px rgba(37,99,235,.5)}',
      '#gz-fab svg{width:24px;height:24px}',
      '#gz-panel{position:fixed;bottom:88px;right:24px;z-index:999998;width:700px;max-width:calc(100vw - 48px);max-height:560px;background:#fff;border-radius:12px;box-shadow:0 8px 32px rgba(0,0,0,.18);display:none;flex-direction:column;overflow:hidden;font-family:-apple-system,"Microsoft YaHei",sans-serif}',
      '#gz-panel.show{display:flex}',
      '#gz-panel .hd{padding:14px 18px;background:#2563eb;color:#fff;display:flex;align-items:center;justify-content:space-between}',
      '#gz-panel .hd h3{margin:0;font-size:15px;font-weight:600}',
      '#gz-panel .hd .x{background:0;border:0;color:#fff;cursor:pointer;font-size:22px;line-height:1}',
      '#gz-panel .tabs{display:flex;border-bottom:1px solid #eaecf0}',
      '#gz-panel .tab{flex:1;padding:10px 16px;border:none;background:#f9fafb;color:#667085;font-size:13px;font-weight:500;cursor:pointer;transition:all .15s;border-bottom:2px solid transparent}',
      '#gz-panel .tab.active{background:#fff;color:#2563eb;border-bottom-color:#2563eb}',
      '#gz-panel .tab:hover:not(.active){background:#f2f4f7}',
      '#gz-panel .st{padding:10px 18px;font-size:13px;color:#667085;border-bottom:1px solid #eaecf0;display:flex;align-items:center;gap:8px}',
      '#gz-panel .st .d{width:8px;height:8px;border-radius:50%;background:#d0d5dd;flex-shrink:0}',
      '#gz-panel .st .d.on{background:#f59e0b;animation:gz-pulse 1s infinite}',
      '#gz-panel .st .d.ok{background:#12b76a}',
      '@keyframes gz-pulse{0%,100%{opacity:1}50%{opacity:.35}}',
      '#gz-panel .tw{flex:1 1 auto;overflow-y:auto;min-height:60px}',
      '#gz-panel table{width:100%;border-collapse:collapse;font-size:13px}',
      '#gz-panel th{text-align:left;padding:8px 14px;background:#f9fafb;color:#667085;font-weight:600;border-bottom:1px solid #eaecf0;position:sticky;top:0;white-space:nowrap}',
      '#gz-panel th.sortable{cursor:pointer;user-select:none}',
      '#gz-panel th.sortable:hover{background:#eef1f5;color:#1d2939}',
      '#gz-panel th.sortable .arr{display:inline-block;margin-left:4px;color:#98a2b3;font-size:11px;vertical-align:middle}',
      '#gz-panel th.sortable.sorted .arr{color:#2563eb}',
      '#gz-panel .gz-resize{position:absolute;bottom:0;left:0;width:18px;height:18px;cursor:nesw-resize;z-index:5;opacity:.3;transition:opacity .15s}',
      '#gz-panel .gz-resize:hover{opacity:.7}',
      '#gz-panel .gz-resize::after{content:"";position:absolute;bottom:3px;left:3px;width:8px;height:8px;background-image:radial-gradient(circle,#475467 1.2px,transparent 1.5px);background-size:4px 4px}',
      '#gz-panel td{padding:8px 14px;border-bottom:1px solid #f2f4f7;color:#1d2939;vertical-align:top}',
      '#gz-panel td:first-child{font-family:monospace;white-space:nowrap;color:#475467}',
      '#gz-panel th.gz-chk{width:34px;text-align:center;padding:8px 6px}',
      '#gz-panel .tbl-pending td.gz-chk{text-align:center;width:34px;white-space:nowrap;font-family:inherit;color:inherit}',
      '#gz-panel .tbl-pending td.gz-tid{font-family:monospace;white-space:nowrap;color:#475467;min-width:140px}',
      '#gz-panel .tbl-pending td.gz-desc{word-break:break-word;white-space:pre-line}',
      '#gz-panel .tbl-pending td.gz-cd{white-space:nowrap;text-align:right;min-width:100px}',
      '#gz-panel .tbl-pending input[type=checkbox]{width:15px;height:15px;cursor:pointer;vertical-align:middle}',
      '#gz-panel .tbl-pending tr.pinned{background:#fffbeb}',
      '#gz-panel .tbl-pending tr.pinned td{border-bottom-color:#fde68a}',
      '#gz-panel .tbl-completed td:first-child{min-width:200px}',
      '#gz-panel .tbl-completed .gz-op-time{white-space:nowrap;min-width:80px;text-align:center;color:#475467}',
      '#gz-panel .tbl-completed .gz-type-cell{min-width:90px;font-size:12px}',
      '#gz-panel .tbl-completed .gz-bool-cell{text-align:center;white-space:nowrap}',
      '#gz-panel .gz-uncertain{color:#e11d48;font-weight:600}',
      '#gz-panel a.gz-link{color:#2563eb;text-decoration:none;cursor:pointer;white-space:nowrap}',
      '#gz-panel a.gz-link:hover{text-decoration:underline}',
      '#gz-panel .cd-overdue{color:#d92d20;font-weight:600}',
      '#gz-panel .cd-urgent{color:#d6770a;font-weight:600}',
      '#gz-panel .ft{padding:10px 18px;border-top:1px solid #eaecf0;display:flex;align-items:center;justify-content:space-between;gap:8px}',
      '#gz-panel .ct{font-size:13px;color:#667085}',
      '#gz-panel .bs{display:flex;gap:8px}',
      '#gz-panel .b{padding:6px 14px;border-radius:6px;border:none;cursor:pointer;font-size:13px;font-weight:500;transition:all .15s}',
      '#gz-panel .b-pri{background:#2563eb;color:#fff}',
      '#gz-panel .b-pri:hover{background:#1d4ed8}',
      '#gz-panel .b-sec{background:#f2f4f7;color:#475467}',
      '#gz-panel .b-sec:hover{background:#eaecf0}',
      '#gz-panel .b:disabled{opacity:.45;cursor:not-allowed}',
      '#gz-panel .empty{padding:40px;text-align:center;color:#98a2b3;font-size:14px}',
      '#gz-settings-overlay{position:fixed;inset:0;z-index:1000000;background:rgba(0,0,0,.08);display:none;align-items:center;justify-content:center}',
      '#gz-settings-overlay.show{display:flex}',
      '#gz-settings-box{background:#fff;border-radius:12px;box-shadow:0 8px 32px rgba(0,0,0,.2);width:460px;max-width:calc(100vw - 32px);font-family:-apple-system,"Microsoft YaHei",sans-serif;overflow:hidden}',
      '#gz-settings-box .sb-hd{padding:14px 18px;background:#2563eb;color:#fff;display:flex;align-items:center;justify-content:space-between;cursor:move;user-select:none}',
      '#gz-settings-box .sb-hd h3{margin:0;font-size:15px;font-weight:600}',
      '#gz-settings-box .sb-hd .x{background:0;border:0;color:#fff;cursor:pointer;font-size:22px;line-height:1}',
      '#gz-settings-box .sb-body{padding:18px;display:flex;flex-direction:column;gap:18px}',
      '#gz-settings-box .sb-row{display:flex;align-items:center;justify-content:space-between;gap:12px}',
      '#gz-settings-box .sb-label{font-size:13px;color:#475467;font-weight:500}',
      '#gz-settings-box .sb-desc{font-size:11px;color:#98a2b3;margin-top:3px}',
      '#gz-settings-box .sb-toggle{position:relative;width:40px;height:22px;border-radius:11px;background:#d0d5dd;cursor:pointer;transition:background .2s;flex-shrink:0}',
      '#gz-settings-box .sb-toggle.on{background:#2563eb}',
      '#gz-settings-box .sb-toggle::after{content:"";position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:#fff;transition:left .2s}',
      '#gz-settings-box .sb-toggle.on::after{left:21px}',
      '#gz-settings-box .sb-input{width:60px;padding:4px 8px;border:1px solid #d0d5dd;border-radius:6px;font-size:13px;text-align:center;font-family:inherit}',
      '#gz-settings-box .sb-input:focus{outline:none;border-color:#2563eb}',
      '#gz-settings-box .sb-unit{font-size:12px;color:#98a2b3}',
     '#gz-settings-box .sb-foot{padding:12px 18px;border-top:1px solid #eaecf0;display:flex;justify-content:flex-end;gap:8px}',
     '#gz-settings-box .sb-body{max-height:72vh;overflow-y:auto}',
     '#gz-settings-box .sb-section-title{font-size:13px;font-weight:600;color:#1d2939;margin:0 0 10px;padding-bottom:6px;border-bottom:1px solid #eaecf0}',
     '#gz-settings-box .sb-col-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px 16px;margin-top:4px}',
     '#gz-settings-box .sb-col-row{display:flex;align-items:center;justify-content:space-between;gap:8px}',
    '#gz-settings-box .sb-col-row .sb-label{font-size:12px}',
     '#gz-settings-box .sb-textarea{width:100%;min-height:60px;padding:6px 8px;border:1px solid #d0d5dd;border-radius:6px;font-size:12px;font-family:inherit;resize:vertical;box-sizing:border-box;line-height:1.5}',
     '#gz-settings-box .sb-textarea:focus{outline:none;border-color:#2563eb}',
     '#gz-settings-box .sb-kw-row{display:flex;flex-direction:column;gap:4px}',
     '#gz-settings-box .sb-kw-row .sb-label{font-size:12px}',
      '#gz-settings-box .sb-kw-row .sb-desc{font-size:11px;color:#98a2b3}',
      '#gz-pagedata-overlay{position:fixed;inset:0;z-index:1000001;background:rgba(0,0,0,.12);display:none;align-items:center;justify-content:center}',
      '#gz-pagedata-overlay.show{display:flex}',
      '#gz-pagedata-box{background:#fff;border-radius:12px;box-shadow:0 8px 32px rgba(0,0,0,.2);width:720px;max-width:calc(100vw - 32px);max-height:calc(100vh - 64px);font-family:-apple-system,"Microsoft YaHei",sans-serif;overflow:hidden;display:flex;flex-direction:column}',
      '#gz-pagedata-box .sb-hd{padding:14px 18px;background:#2563eb;color:#fff;display:flex;align-items:center;justify-content:space-between;cursor:move;user-select:none}',
      '#gz-pagedata-box .sb-hd h3{margin:0;font-size:15px;font-weight:600}',
      '#gz-pagedata-box .sb-hd .x{background:0;border:0;color:#fff;cursor:pointer;font-size:22px;line-height:1}',
      '#gz-pagedata-box .pd-st{padding:10px 18px;font-size:13px;color:#667085;border-bottom:1px solid #eaecf0;display:flex;align-items:center;gap:8px}',
      '#gz-pagedata-box .pd-st .d{width:8px;height:8px;border-radius:50%;background:#d0d5dd;flex-shrink:0}',
      '#gz-pagedata-box .pd-st .d.on{background:#f59e0b;animation:gz-pulse 1s infinite}',
      '#gz-pagedata-box .pd-st .d.ok{background:#12b76a}',
      '#gz-pagedata-box .pd-tw{flex:1 1 auto;overflow-y:auto;min-height:120px}',
      '#gz-pagedata-box table{width:100%;border-collapse:collapse;font-size:13px}',
      '#gz-pagedata-box th{text-align:left;padding:8px 14px;background:#f9fafb;color:#667085;font-weight:600;border-bottom:1px solid #eaecf0;position:sticky;top:0;white-space:nowrap}',
      '#gz-pagedata-box td{padding:8px 14px;border-bottom:1px solid #f2f4f7;color:#1d2939;vertical-align:top}',
      '#gz-pagedata-box td:first-child{font-family:monospace;white-space:nowrap;color:#475467;min-width:200px}',
      '#gz-pagedata-box a.gz-link{color:#2563eb;text-decoration:none;cursor:pointer;white-space:nowrap}',
      '#gz-pagedata-box a.gz-link:hover{text-decoration:underline}',
      '#gz-pagedata-box .gz-op-time{white-space:nowrap;min-width:80px;text-align:center;color:#475467}',
      '#gz-pagedata-box .empty{padding:40px;text-align:center;color:#98a2b3;font-size:14px}',
      '#gz-pagedata-box .pd-ft{padding:10px 18px;border-top:1px solid #eaecf0;display:flex;align-items:center;justify-content:space-between;gap:8px}',
      '#gz-pagedata-box .pd-ct{font-size:13px;color:#667085}',
      '#gz-pagedata-box .pd-bs{display:flex;gap:8px}',
      '#gz-pagedata-box .b{padding:6px 14px;border-radius:6px;border:none;cursor:pointer;font-size:13px;font-weight:500;transition:all .15s}',
      '#gz-pagedata-box .b-pri{background:#2563eb;color:#fff}',
      '#gz-pagedata-box .b-pri:hover{background:#1d4ed8}',
      '#gz-pagedata-box .b-sec{background:#f2f4f7;color:#475467}',
      '#gz-pagedata-box .b-sec:hover{background:#eaecf0}',
      '#gz-pagedata-box .b:disabled{opacity:.45;cursor:not-allowed}',
   ].join('\n');
    document.head.appendChild(s);
  }

  function createUI() {
    injectCSS();
    var fab = document.createElement('button');
    fab.id = 'gz-fab';
    fab.title = '工单抓取';
    fab.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';
    fab.addEventListener('click', function () {
      if (panel.classList.contains('show')) {
        panel.classList.remove('show');
      } else {
        panel.classList.add('show');
        if (!pendingLoaded && !completedLoaded && !pendingLoading && !completedLoading) {
          doExtractAll();
        } else {
          var loaded = currentTab === 'pending' ? pendingLoaded : completedLoaded;
          var loading = currentTab === 'pending' ? pendingLoading : completedLoading;
          if (!loaded && !loading) doExtract();
        }
      }
    });
    document.body.appendChild(fab);

    panel = document.createElement('div');
    panel.id = 'gz-panel';
    panel.innerHTML =
      '<div class="hd"><h3>工单抓取</h3><button class="x">&times;</button></div>' +
      '<div class="tabs">' +
        '<button class="tab active" id="gz-tab-pending">待处理工单</button>' +
        '<button class="tab" id="gz-tab-completed">已完结工单</button>' +
      '</div>' +
      '<div class="st"><span class="d"></span><span class="txt">就绪</span></div>' +
      '<div class="tw">' +
        '<table class="tbl-pending" id="gz-tbl-pending"><thead><tr>' +
          '<th class="gz-chk"><input type="checkbox" id="gz-pending-all" title="全选/取消全选"></th>' +
          '<th class="sortable" data-sort="ticketId">工单号<span class="arr"></span></th>' +
          '<th class="sortable" data-sort="optDesc">追加说明<span class="arr"></span></th>' +
          '<th class="sortable" data-sort="limitTime">节点倒计时<span class="arr"></span></th>' +
      '</tr></thead><tbody></tbody></table>' +
'<table class="tbl-completed" id="gz-tbl-completed" style="display:none"><thead><tr><th>工单号</th><th>解决方案</th><th>通话耗时</th></tr></thead><tbody></tbody></table>' +
      '</div>' +
      '<div class="ft"><span class="ct">0 条</span><div class="bs">' +
      '<button class="b b-sec" id="gz-copy">复制</button>' +
      '<button class="b b-sec" id="gz-csv" disabled>导出</button>' +
      '<button class="b b-sec" id="gz-sync-feishu" disabled>同步飞书</button>' +
     '<button class="b b-sec" id="gz-settings-btn" title="设置">设置</button>' +
      '<button class="b b-pri" id="gz-refresh">刷新</button>' +

      '</div></div>' +
      '<div class="gz-resize" id="gz-resize" title="拖拽调整大小"></div>';
    document.body.appendChild(panel);

    // Settings modal
    var settingsOverlay = document.createElement('div');
    settingsOverlay.id = 'gz-settings-overlay';
    settingsOverlay.innerHTML =
      '<div id="gz-settings-box">' +
        '<div class="sb-hd"><h3>设置</h3><button class="x">&times;</button></div>' +
        '<div class="sb-body">' +
          '<div class="sb-row">' +
            '<div><div class="sb-label">待处理工单刷新时自动跳转至待处理页面</div><div class="sb-desc">关闭后刷新不切换页面</div></div>' +
            '<div class="sb-toggle" id="gz-set-autonav-pending"></div>' +
          '</div>' +
         '<div class="sb-row">' +
           '<div><div class="sb-label">已完结工单刷新时自动跳转至已结案</div><div class="sb-desc">关闭后刷新不切换页面，抓取可能变慢</div></div>' +
        '<div class="sb-toggle" id="gz-set-autonav-completed"></div>' +
        '</div>' +
         '<div class="sb-row">' +
           '<div><div class="sb-label">点击面板外部自动隐藏</div><div class="sb-desc">开启后点击工单抓取以外的区域自动收起面板</div></div>' +
           '<div class="sb-toggle" id="gz-set-click-outside"></div>' +
         '</div>' +
        '<div class="sb-section-title">导出设置</div>' +
         '<div class="sb-row">' +
           '<div><div class="sb-label">解决方法含重装系统/重装至/重置系统，额外增加</div><div class="sb-desc">导出时影响预测时间</div></div>' +
           '<div style="display:flex;align-items:center;gap:4px"><input type="number" class="sb-input" id="gz-set-reinstall" min="0" max="120" step="5"><span class="sb-unit">分钟</span></div>' +
         '</div>' +
         '<div class="sb-row">' +
           '<div><div class="sb-label">解决方法含安装/更新驱动，额外增加</div><div class="sb-desc">导出时影响预测时间</div></div>' +
           '<div style="display:flex;align-items:center;gap:4px"><input type="number" class="sb-input" id="gz-set-driver" min="0" max="120" step="5"><span class="sb-unit">分钟</span></div>' +
         '</div>' +
         '<div class="sb-col-grid">' +
            '<div class="sb-col-row"><div class="sb-label">日期</div><div class="sb-toggle" id="gz-set-exp-date"></div></div>' +
           '<div class="sb-col-row"><div class="sb-label">工单号</div><div class="sb-toggle" id="gz-set-exp-ticketId"></div></div>' +
           '<div class="sb-col-row"><div class="sb-label">图片</div><div class="sb-toggle" id="gz-set-exp-images"></div></div>' +
           '<div class="sb-col-row"><div class="sb-label">是否接通</div><div class="sb-toggle" id="gz-set-exp-contacted"></div></div>' +
           '<div class="sb-col-row"><div class="sb-label">解决方案</div><div class="sb-toggle" id="gz-set-exp-solution"></div></div>' +
           '<div class="sb-col-row"><div class="sb-label">问题类型</div><div class="sb-toggle" id="gz-set-exp-problemType"></div></div>' +
           '<div class="sb-col-row"><div class="sb-label">是否解决</div><div class="sb-toggle" id="gz-set-exp-resolved"></div></div>' +
           '<div class="sb-col-row"><div class="sb-label">是否软件问题</div><div class="sb-toggle" id="gz-set-exp-software"></div></div>' +
           '<div class="sb-col-row"><div class="sb-label">预测时间</div><div class="sb-toggle" id="gz-set-exp-estimatedTime"></div></div>' +
            '<div class="sb-col-row"><div class="sb-label">名字</div><div class="sb-toggle" id="gz-set-exp-name"></div></div>' +
            '<div class="sb-col-row"><div class="sb-label">派单人</div><div class="sb-toggle" id="gz-set-exp-dispatcher"></div></div>' +
            '<div class="sb-col-row"><div class="sb-label">备注</div><div class="sb-toggle" id="gz-set-exp-note"></div></div>' +
         '</div>' +
'<div class="sb-row"><div><div class="sb-label">仅获取结单图片</div><div class="sb-desc">开启时只导出结单日志图片；关闭时导出当前工单日志中的全部图片</div></div><div class="sb-toggle" id="gz-set-only-completed-images"></div></div>' +
 '<div class="sb-row"><div><div class="sb-label">未命中字段标红字体</div><div class="sb-desc">问题类型/是否软件问题/是否解决未命中时导出标红</div></div><div class="sb-toggle" id="gz-set-red-font"></div></div>' +
'<div class="sb-row" style="align-items:center"><div><div class="sb-label">导出页面工单数据</div><div class="sb-desc">PS:工单查询界面查询时 需填写对应受理人，工单状态，结单时间(×掉创建时间)</div></div><button class="b b-pri" id="gz-set-pagedata" style="margin-left:auto;padding:6px 16px">导出页面数据</button></div>' +
        '<div class="sb-section-title">关键词自定义</div>' +
        '<div class="sb-row" style="align-items:center"><div><div class="sb-label">关键词自定义设置</div><div class="sb-desc">点击按钮在新页面编辑关键词，可查看内置关键词参考</div></div><button class="b b-pri" id="gz-set-kw-open" style="margin-left:auto;padding:6px 16px">关键词自定义 →</button></div>' +
        '<div class="sb-section-title">飞书同步</div>' +
        '<div class="sb-row"><div style="width:100%"><div class="sb-label">共享同步服务地址</div><input class="sb-input" id="gz-set-sync-url" type="url" placeholder="https://sync.example.com" style="width:100%;margin-top:6px"></div></div>' +
        '<div class="sb-row"><div style="width:100%"><div class="sb-label">同步密钥</div><input class="sb-input" id="gz-set-sync-key" type="password" autocomplete="new-password" style="width:100%;margin-top:6px"><div class="sb-desc">所有电脑配置相同地址和密钥；飞书应用凭据只保存在共享服务端</div></div></div>' +
       '</div>' +
        '<div class="sb-foot"><button class="b b-pri" id="gz-set-save">保存</button></div>' +
      '</div>';
    document.body.appendChild(settingsOverlay);

    // Page data overlay
    pageDataOverlay = document.createElement('div');
    pageDataOverlay.id = 'gz-pagedata-overlay';
    pageDataOverlay.innerHTML =
      '<div id="gz-pagedata-box">' +
        '<div class="sb-hd"><h3>页面工单数据</h3><button class="x">&times;</button></div>' +
        '<div class="pd-st"><span class="d"></span><span class="txt">就绪</span></div>' +
        '<div class="pd-tw">' +
          '<table id="gz-pagedata-tbl"><thead><tr><th>工单号</th><th>状态</th><th>解决方案</th><th>通话耗时</th></tr></thead><tbody></tbody></table>' +
        '</div>' +
        '<div class="pd-ft"><span class="pd-ct">0 条</span><div class="pd-bs">' +
          '<button class="b b-sec" id="gz-pagedata-export" disabled>导出</button>' +
          '<button class="b b-sec" id="gz-pagedata-sync" title="仅同步当前页面中的已完结工单" disabled>同步飞书</button>' +
          '<button class="b b-pri" id="gz-pagedata-refresh">刷新</button>' +
        '</div></div>' +
      '</div>';
    document.body.appendChild(pageDataOverlay);

    pageDataTbody = pageDataOverlay.querySelector('#gz-pagedata-tbl tbody');
    pageDataTable = pageDataOverlay.querySelector('#gz-pagedata-tbl');
    pageDataStatusText = pageDataOverlay.querySelector('.pd-st .txt');
    pageDataDot = pageDataOverlay.querySelector('.pd-st .d');
    pageDataCount = pageDataOverlay.querySelector('.pd-ct');
    pageDataRefreshBtn = pageDataOverlay.querySelector('#gz-pagedata-refresh');
    pageDataExportBtn = pageDataOverlay.querySelector('#gz-pagedata-export');
    pageDataSyncBtn = pageDataOverlay.querySelector('#gz-pagedata-sync');

    pageDataOverlay.querySelector('.x').addEventListener('click', function () { pageDataOverlay.classList.remove('show'); });
    pageDataOverlay.addEventListener('click', function (e) { if (e.target === pageDataOverlay) pageDataOverlay.classList.remove('show'); });
    pageDataRefreshBtn.addEventListener('click', refreshPageData);
    pageDataExportBtn.addEventListener('click', exportPageData);
    pageDataSyncBtn.addEventListener('click', syncPageDataToFeishu);

    statusText = panel.querySelector('.st .txt');
    dot = panel.querySelector('.st .d');
    pendingTbody = panel.querySelector('#gz-tbl-pending tbody');
    completedTbody = panel.querySelector('#gz-tbl-completed tbody');
    tablePending = panel.querySelector('#gz-tbl-pending');
    tableCompleted = panel.querySelector('#gz-tbl-completed');
    pendingHeaderRow = panel.querySelector('#gz-tbl-pending thead tr');
    pendingCheckAll = panel.querySelector('#gz-pending-all');
    tabPending = panel.querySelector('#gz-tab-pending');
    tabCompleted = panel.querySelector('#gz-tab-completed');
    countLabel = panel.querySelector('.ct');
    btnCsv = panel.querySelector('#gz-csv');
    syncFeishuButton = panel.querySelector('#gz-sync-feishu');
    btnCopy = panel.querySelector('#gz-copy');
   btnRefresh = panel.querySelector('#gz-refresh');


   panel.querySelector('.x').addEventListener('click', function () { panel.classList.remove('show'); });
   tabPending.addEventListener('click', function () { switchTab('pending'); });
   tabCompleted.addEventListener('click', function () { switchTab('completed'); });
   btnRefresh.addEventListener('click', doExtract);

   btnCsv.addEventListener('click', dlCSV);
   syncFeishuButton.addEventListener('click', syncCompletedToFeishu);
  btnCopy.addEventListener('click', copyTSV);

   // Settings modal wiring
   var settingsBtn = panel.querySelector('#gz-settings-btn');
   var settingsOverlay = document.getElementById('gz-settings-overlay');
   var settingsTogglePending = document.getElementById('gz-set-autonav-pending');
  var settingsToggleCompleted = document.getElementById('gz-set-autonav-completed');
var settingsToggleOutside = document.getElementById('gz-set-click-outside');
var settingsToggleRedFont = document.getElementById('gz-set-red-font');
var settingsToggleOnlyCompletedImages = document.getElementById('gz-set-only-completed-images');
var settingsReinstall = document.getElementById('gz-set-reinstall');
  var settingsDriver = document.getElementById('gz-set-driver');
  var settingsSave = document.getElementById('gz-set-save');
  var settingsClose = settingsOverlay.querySelector('.x');

  function openSettings() {
    settingsTogglePending.classList.toggle('on', settings.autoNavPending);
    settingsToggleCompleted.classList.toggle('on', settings.autoNavCompleted);
settingsToggleOutside.classList.toggle('on', settings.clickOutsideHide);
settingsToggleRedFont.classList.toggle('on', settings.redFontUnmatched);
settingsToggleOnlyCompletedImages.classList.toggle('on', settings.onlyCompletedImages);
  settingsReinstall.value = settings.reinstallTime;
  document.getElementById('gz-set-sync-url').value = settings.syncServerUrl;
  document.getElementById('gz-set-sync-key').value = settings.syncApiKey;
  settingsDriver.value = settings.installDriverTime;
  EXPORT_COLS.forEach(function (c) {
     var el = document.getElementById('gz-set-exp-' + c.key);
     if (el) el.classList.toggle('on', settings.exportCols[c.key]);
   });
   var sb = document.getElementById('gz-settings-box');
    sb.style.position = '';
    sb.style.left = '';
    sb.style.top = '';
    sb.style.transform = '';
    sb.style.margin = '';
    settingsOverlay.classList.add('show');
   }
   function closeSettings() { settingsOverlay.classList.remove('show'); }

   settingsBtn.addEventListener('click', openSettings);
   settingsClose.addEventListener('click', closeSettings);
   settingsOverlay.addEventListener('click', function (e) {
     if (e.target === settingsOverlay) closeSettings();
   });
   settingsTogglePending.addEventListener('click', function () {
     settingsTogglePending.classList.toggle('on');
   });
 settingsToggleCompleted.addEventListener('click', function () {
   settingsToggleCompleted.classList.toggle('on');
 });
 settingsToggleOutside.addEventListener('click', function () {
   settingsToggleOutside.classList.toggle('on');
 });
 settingsToggleRedFont.addEventListener('click', function () {
   settingsToggleRedFont.classList.toggle('on');
 });
 settingsToggleOnlyCompletedImages.addEventListener('click', function () {
   settingsToggleOnlyCompletedImages.classList.toggle('on');
 });
  var settingsKwOpen = document.getElementById('gz-set-kw-open');
  if (settingsKwOpen) settingsKwOpen.addEventListener('click', openKeywordSettings);
var btnPageData = document.getElementById('gz-set-pagedata');
  if (btnPageData) btnPageData.addEventListener('click', openPageDataPanel);
 EXPORT_COLS.forEach(function (c) {
     var el = document.getElementById('gz-set-exp-' + c.key);
     if (el) el.addEventListener('click', function () { el.classList.toggle('on'); });
   });
  settingsSave.addEventListener('click', function () {
     settings.autoNavPending = settingsTogglePending.classList.contains('on');
    settings.autoNavCompleted = settingsToggleCompleted.classList.contains('on');
   settings.clickOutsideHide = settingsToggleOutside.classList.contains('on');
   settings.redFontUnmatched = settingsToggleRedFont.classList.contains('on');
   settings.onlyCompletedImages = settingsToggleOnlyCompletedImages.classList.contains('on');
  settings.reinstallTime = Math.max(0, Math.min(120, parseInt(settingsReinstall.value, 10) || 0));
   settings.installDriverTime = Math.max(0, Math.min(120, parseInt(settingsDriver.value, 10) || 0));
   settings.syncServerUrl = document.getElementById('gz-set-sync-url').value.trim().replace(/\/+$/, '');
   settings.syncApiKey = document.getElementById('gz-set-sync-key').value.trim();
   EXPORT_COLS.forEach(function (c) {
      var el = document.getElementById('gz-set-exp-' + c.key);
      if (el) settings.exportCols[c.key] = el.classList.contains('on');
    });
   saveSettings();
    closeSettings();
  });

  // Settings box drag by header
  (function () {
    var box = document.getElementById('gz-settings-box');
    var hd = box.querySelector('.sb-hd');
    var dragging = false, dx = 0, dy = 0;
    hd.addEventListener('mousedown', function (e) {
      if (e.target.tagName === 'BUTTON' || e.target.classList.contains('x')) return;
      dragging = true;
      var rect = box.getBoundingClientRect();
      box.style.position = 'fixed';
      box.style.left = rect.left + 'px';
      box.style.top = rect.top + 'px';
      box.style.transform = 'none';
      box.style.margin = '0';
      dx = e.clientX - rect.left;
      dy = e.clientY - rect.top;
      e.preventDefault();
    });
    document.addEventListener('mousemove', function (e) {
      if (!dragging) return;
      var x = e.clientX - dx;
      var y = e.clientY - dy;
      x = Math.max(0, Math.min(window.innerWidth - box.offsetWidth, x));
      y = Math.max(0, Math.min(window.innerHeight - box.offsetHeight, y));
      box.style.left = x + 'px';
      box.style.top = y + 'px';
    });
  document.addEventListener('mouseup', function () { dragging = false; });
})();

  // Page data box drag by header
  (function () {
    var box = document.getElementById('gz-pagedata-box');
    var hd = box.querySelector('.sb-hd');
    var dragging = false, dx = 0, dy = 0;
    hd.addEventListener('mousedown', function (e) {
      if (e.target.tagName === 'BUTTON' || e.target.classList.contains('x')) return;
      dragging = true;
      var rect = box.getBoundingClientRect();
      box.style.position = 'fixed';
      box.style.left = rect.left + 'px';
      box.style.top = rect.top + 'px';
      box.style.transform = 'none';
      box.style.margin = '0';
      dx = e.clientX - rect.left;
      dy = e.clientY - rect.top;
      e.preventDefault();
    });
    document.addEventListener('mousemove', function (e) {
      if (!dragging) return;
      var x = e.clientX - dx;
      var y = e.clientY - dy;
      x = Math.max(0, Math.min(window.innerWidth - box.offsetWidth, x));
      y = Math.max(0, Math.min(window.innerHeight - box.offsetHeight, y));
      box.style.left = x + 'px';
      box.style.top = y + 'px';
    });
   document.addEventListener('mouseup', function () { dragging = false; });
 })();

  // Click outside panel to hide (if enabled in settings)
  // Click outside panel to hide (if enabled in settings; only real user clicks)
  document.addEventListener('click', function (e) {
    if (!e.isTrusted) return;
    if (!settings.clickOutsideHide) return;
    if (!panel.classList.contains('show')) return;
    var overlay = document.getElementById('gz-settings-overlay');
    if (overlay && overlay.classList.contains('show')) return;
    var pdOverlay = document.getElementById('gz-pagedata-overlay');
    if (pdOverlay && pdOverlay.classList.contains('show')) return;
    if (panel.contains(e.target)) return;
    if (fab.contains(e.target)) return;
    panel.classList.remove('show');
  }, true);

 loadSettings();
   loadPendingChecked();
   loadOpDurationsFromStorage();
    if (pendingCheckAll) {
      pendingCheckAll.addEventListener('change', function () {
        var on = pendingCheckAll.checked;
        pendingResults.forEach(function (r) {
          if (on) pendingChecked.add(r.ticketId); else pendingChecked.delete(r.ticketId);
        });
        savePendingChecked();
        renderPending();
      });
    }

    Array.prototype.forEach.call(
      pendingHeaderRow.querySelectorAll('th.sortable'),
      function (th) {
        th.addEventListener('click', function () {
          var key = th.getAttribute('data-sort');
          if (pendingSortKey === key) {
            pendingSortDir = pendingSortDir === 'asc' ? 'desc' : 'asc';
          } else {
            pendingSortKey = key;
            pendingSortDir = 'asc';
          }
          renderPending();
        });
      }
    );

    var resizeHandle = panel.querySelector('#gz-resize');
    resizeHandle.addEventListener('mousedown', function (e) {
      e.preventDefault();
      var startX = e.clientX, startY = e.clientY;
      var startW = panel.offsetWidth, startH = panel.offsetHeight;
      var rect = panel.getBoundingClientRect();
      var minW = 420, minH = 320;
      function onMove(ev) {
        var dw = ev.clientX - startX;
        var dh = ev.clientY - startY;
        var newW = Math.max(minW, Math.min(startW - dw, rect.right - 8));
        var newH = Math.max(minH, Math.min(startH + dh, window.innerHeight - rect.top - 8));
        panel.style.width = newW + 'px';
        panel.style.height = newH + 'px';
      }
      function onUp() {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        try {
          localStorage.setItem('gz-panel-w', panel.style.width);
          localStorage.setItem('gz-panel-h', panel.style.height);
        } catch (e) {}
      }
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });

    try {
      var sw = localStorage.getItem('gz-panel-w');
      var sh = localStorage.getItem('gz-panel-h');
      if (sw) panel.style.width = sw;
      if (sh) panel.style.height = sh;
    } catch (e) {}
  }

  function setStatus(text, state) {
    text = String(text);
    if (exportInProgress && !syncInProgress) {
      if (/^抓取通话耗时\s+\d+\/\d+/.test(text)) {
        text = '导出中，请稍候... · ' + text;
        state = 'on';
      } else if (text.indexOf('导出') !== 0) {
        return;
      }
    }
    statusText.textContent = text;
    dot.className = 'd' + (state ? ' ' + state : '');
  }

  function renderPending() {
    updatePendingSortIndicators();
    pendingTbody.innerHTML = '';
    if (pendingResults.length === 0) {
      pendingTbody.innerHTML = '<tr><td colspan="4" class="empty">今日暂无待处理工单</td></tr>';
      syncPendingCheckAll();
      return;
    }
    var rows = sortedPending(pendingResults);
    var pinned = [], rest = [];
    rows.forEach(function (r) {
      if (pendingChecked.has(r.ticketId)) pinned.push(r); else rest.push(r);
    });
    pinned.concat(rest).forEach(function (r) {
      var isOn = pendingChecked.has(r.ticketId);
      var tr = document.createElement('tr');
      if (isOn) tr.className = 'pinned';
      var c = document.createElement('td');
      c.className = 'gz-chk';
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = isOn;
      cb.dataset.tid = r.ticketId;
      cb.addEventListener('change', onPendingCheckChange);
      c.appendChild(cb);
      var td1 = document.createElement('td');
      td1.className = 'gz-tid';
      var a1 = document.createElement('a');
      a1.className = 'gz-link';
      a1.href = 'https://planet.zhuanspirit.com/#/ticket/' + r.ticketId;
      a1.target = '_self';
      a1.textContent = r.ticketId;
      td1.appendChild(a1);
      var td2 = document.createElement('td');
      td2.className = 'gz-desc';
      td2.textContent = r.optDesc || '-';
      var td3 = document.createElement('td');
      td3.className = 'gz-cd';
      td3.textContent = r.countdownText;
      if (r.overdue) td3.classList.add('cd-overdue');
      else if (r.urgent) td3.classList.add('cd-urgent');
      tr.appendChild(c); tr.appendChild(td1); tr.appendChild(td2); tr.appendChild(td3);
      pendingTbody.appendChild(tr);
    });
    syncPendingCheckAll();
  }

  function onPendingCheckChange(e) {
    var tid = e.target.dataset.tid;
    if (!tid) return;
    if (e.target.checked) pendingChecked.add(tid);
    else pendingChecked.delete(tid);
    savePendingChecked();
    renderPending();
  }

  function syncPendingCheckAll() {
    if (!pendingCheckAll) return;
    var n = pendingResults.length;
    var checked = 0;
    var live = new Set();
    pendingResults.forEach(function (r) {
      if (pendingChecked.has(r.ticketId)) checked++;
      live.add(r.ticketId);
    });
    var stale = false;
    pendingChecked.forEach(function (tid) { if (!live.has(tid)) stale = true; });
    if (stale) {
      pendingChecked.forEach(function (tid) { if (!live.has(tid)) pendingChecked.delete(tid); });
      savePendingChecked();
    }
    pendingCheckAll.checked = (n > 0 && checked === n);
    pendingCheckAll.indeterminate = (checked > 0 && checked < n);
  }

  function savePendingChecked() {
    try { localStorage.setItem('gz-pending-checked', JSON.stringify(Array.from(pendingChecked))); } catch (e) {}
  }

  function loadPendingChecked() {
    try {
      var raw = localStorage.getItem('gz-pending-checked');
      if (!raw) return;
      JSON.parse(raw).forEach(function (tid) { pendingChecked.add(tid); });
    } catch (e) {}
  }

  function sortedPending(arr) {
    var dir = pendingSortDir === 'asc' ? 1 : -1;
    return arr.slice().sort(function (a, b) {
      if (pendingSortKey === 'limitTime') {
        var an = (a.limitTime === '-' || a.limitTime == null || a.limitTime === '') ? null : parseInt(a.limitTime, 10);
        var bn = (b.limitTime === '-' || b.limitTime == null || b.limitTime === '') ? null : parseInt(b.limitTime, 10);
        if (an === null && bn === null) return 0;
        if (an === null) return 1;
        if (bn === null) return -1;
        return (an - bn) * dir;
      }
      var as = String(a[pendingSortKey] || '');
      var bs = String(b[pendingSortKey] || '');
      return as.localeCompare(bs, 'zh') * dir;
    });
  }

  function updatePendingSortIndicators() {
    Array.prototype.forEach.call(
      pendingHeaderRow.querySelectorAll('th.sortable'),
      function (th) {
        var key = th.getAttribute('data-sort');
        var arr = th.querySelector('.arr');
        if (key === pendingSortKey) {
          th.classList.add('sorted');
          if (arr) arr.textContent = pendingSortDir === 'asc' ? '↑' : '↓';
        } else {
          th.classList.remove('sorted');
          if (arr) arr.textContent = '';
        }
      }
    );
  }

  function renderCompleted() {
      completedTbody.innerHTML = '';
    if (completedResults.length === 0) {
      completedTbody.innerHTML = '<tr><td colspan="3" class="empty">今日暂无已完结工单</td></tr>';
    } else {
      completedResults.forEach(function (r) {
        var tr = document.createElement('tr');
        var td1 = document.createElement('td');
        var a1 = document.createElement('a');
        a1.className = 'gz-link';
        a1.href = 'https://planet.zhuanspirit.com/#/ticket/' + r.ticketId;
        a1.target = '_self';
        a1.textContent = r.ticketId;
        td1.appendChild(a1);
        var td2 = document.createElement('td');
        td2.className = 'gz-op-time';
        if (opDurations[r.ticketId] != null) {
          td2.textContent = formatDuration(opDurations[r.ticketId]);
        } else if (opLoading) {
          td2.textContent = '...';
          td2.style.color = '#98a2b3';
        } else {
          td2.textContent = '-';
          td2.style.color = '#d0d5dd';
        }
      var td3 = document.createElement('td');
      td3.textContent = r.solution || '-';
        tr.appendChild(td1); tr.appendChild(td3); tr.appendChild(td2);
      completedTbody.appendChild(tr);
      });
    }



  }

  function render() {
    if (currentTab === 'pending') renderPending();
    else renderCompleted();
    var results = getCurrentResults();
    countLabel.textContent = results.length + ' 条';
   syncExportButtons();
   btnCopy.disabled = results.length === 0;
  }

  function switchTab(tab) {
    currentTab = tab;
    tabPending.classList.toggle('active', tab === 'pending');
    tabCompleted.classList.toggle('active', tab === 'completed');
    tablePending.style.display = tab === 'pending' ? 'table' : 'none';
    tableCompleted.style.display = tab === 'completed' ? 'table' : 'none';
    render();
    var loaded = tab === 'pending' ? pendingLoaded : completedLoaded;
    var loading = tab === 'pending' ? pendingLoading : completedLoading;
    if (!loaded && !loading) doExtract();
  }

async function tryExtract(isPending) {
  var autoNav = isPending ? settings.autoNavPending : settings.autoNavCompleted;
  // autoNav关闭时不做过期检查，保留已捕获参数供刷新复用
  if (autoNav && capBody && capBodyTime && (Date.now() - capBodyTime > 120000)) {
    capBody = null;
  }
  if (!capBody) {
    if (autoNav) {
      setStatus('等待捕获请求参数...', 'on');
      triggerPageLoad(isPending ? undefined : 'completed');
      await waitForCapture(10000);
       if (!capBody) throw new Error('未能捕获请求参数，请确保已登录并在工单页面');
     } else {
       throw new Error('无请求参数，请先在工单页面操作一次或开启自动跳转');
     }
   }
   try {
     if (isPending) {
       pendingResults = await fetchPending();
       pendingLoaded = true;
     } else {
       completedResults = await fetchCompleted();
       completedLoaded = true;
     }
   } catch (e) {
     var autoNav2 = isPending ? settings.autoNavPending : settings.autoNavCompleted;
     if (!autoNav2) throw e;
     setStatus('重新捕获请求参数...', 'on');
     capBody = null;
     triggerPageLoad(isPending ? undefined : 'completed');
     await waitForCapture(15000);
     if (!capBody) throw new Error('未能捕获请求参数，请确保已登录并在工单页面');
     if (isPending) {
       pendingResults = await fetchPending();
       pendingLoaded = true;
     } else {
       completedResults = await fetchCompleted();
       completedLoaded = true;
     }
   }
 }

  async function fetchTab(isPending) {
    if (isPending && pendingLoading) return;
    if (!isPending && completedLoading) return;
    if (isPending) pendingLoading = true; else completedLoading = true;
    btnRefresh.disabled = true;
    try {
      setStatus('抓取中...', 'on');
      await tryExtract(isPending);
    } catch (e) {
      setStatus('错误: ' + e.message, '');
      console.error('[工单抓取]', e);
    } finally {
      if (isPending) pendingLoading = false; else completedLoading = false;
      btnRefresh.disabled = false;
    }
  }

 async function doExtract() {
   var isPending = currentTab === 'pending';
    // Invalidate cached params so the script navigates to the corresponding page
    if (isPending ? settings.autoNavPending : settings.autoNavCompleted) { capBody = null; }
    await fetchTab(isPending);
    render();
    // Retry with fresh params if completed results are empty
    if (!isPending && completedLoaded && completedResults.length === 0) {
      if (settings.autoNavCompleted) { capBody = null; }
      setStatus('重新捕获参数重试...', 'on');
      await fetchTab(false);
      render();
    }
    if (isPending ? pendingLoaded : completedLoaded) {
      setStatus('完成 · ' + getToday() + (capBodyTime ? ' · 参数 ' + relTime(capBodyTime) : ''), 'ok');
    }
    if (!isPending && completedLoaded) {
      loadOpDurations();
    }
  }

  async function doExtractAll() {
    await fetchTab(true);
    render();
    if (settings.autoNavCompleted) { capBody = null; }
    await fetchTab(false);
    render();
    setStatus('完成 · ' + getToday() + (capBodyTime ? ' · 参数 ' + relTime(capBodyTime) : ''), 'ok');
    loadOpDurations();
  }

  // === Fetch interceptor: capture searchTicket request params ===
  var origFetch = window.fetch;
  window.fetch = function (input, init) {
    var url = (typeof input === 'string') ? input : (input && input.url) || '';
    if (url.indexOf('searchTicket') >= 0 && init && init.body) {
      try {
        capBody = init.body;
        capHeaders = {};
        if (init.headers) {
          if (init.headers instanceof Headers) {
            init.headers.forEach(function (v, k) { capHeaders[k] = v; });
          } else if (typeof init.headers === 'object') {
            for (var k in init.headers) { capHeaders[k] = init.headers[k]; }
          }
        }
        capBodyTime = Date.now();
        captureNotify();
        console.log('[工单抓取] 捕获fetch请求参数', String(capBody).substring(0, 200));
      } catch (e) {}
    }
    return origFetch.apply(this, arguments);
  };

  // Also intercept XMLHttpRequest
  var origOpen = XMLHttpRequest.prototype.open;
  var origSend = XMLHttpRequest.prototype.send;
  var origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
  XMLHttpRequest.prototype.open = function (method, url) {
    this._gzUrl = url || '';
    this._gzHeaders = {};
    return origOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.setRequestHeader = function (k, v) {
    if (this._gzHeaders) this._gzHeaders[k] = v;
    return origSetHeader.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function (body) {
    if (this._gzUrl && this._gzUrl.indexOf('searchTicket') >= 0 && body) {
      try {
        capBody = body;
        capHeaders = {};
        if (this._gzHeaders) {
          for (var k in this._gzHeaders) { capHeaders[k] = this._gzHeaders[k]; }
        }
        capBodyTime = Date.now();
        captureNotify();
        console.log('[工单抓取] 捕获XHR请求参数', String(body).substring(0, 200));
      } catch (e) {}
    }
    return origSend.apply(this, arguments);
  };

  // === Init ===
  function init() {
    createUI();
    triggerPageLoad();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();
