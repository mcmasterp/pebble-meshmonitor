// Settings: how they are stored, and the page that edits them.
'use strict';

var normalizeUrl = require('./api').normalizeUrl;

var DEFAULTS = {
  url: '',
  token: '',
  poll: 15,
  contactDays: 7,
  vibrate: true,
  canned: ['OK', 'Yes', 'No', 'On my way', 'Where are you?', 'I need help', 'Copy that', 'Thanks!', 'Good morning', 'Testing, can you hear me?']
};

function clamp(n, lo, hi, fallback) {
  n = parseInt(n, 10);
  return isNaN(n) ? fallback : Math.min(hi, Math.max(lo, n));
}

function clean(raw) {
  raw = raw || {};
  return {
    url: normalizeUrl(raw.url),
    token: String(raw.token || '').trim(),
    poll: clamp(raw.poll, 5, 300, DEFAULTS.poll),
    contactDays: clamp(raw.contactDays, 1, 90, DEFAULTS.contactDays),
    vibrate: raw.vibrate === undefined ? DEFAULTS.vibrate : !!raw.vibrate,
    canned: Array.isArray(raw.canned)
      ? raw.canned.map(function(s) { return String(s).trim(); }).filter(Boolean).slice(0, 20)
      : DEFAULTS.canned.slice()
  };
}

// The page answers with everything but an unchanged token, which it was never given.
function merge(old, answer) {
  var next = clean(answer);
  if (!next.token) {
    // Never hand a saved token to a different server.
    next.token = next.url === old.url ? old.token : '';
  }
  return next;
}

/* jshint browser: true */
// Runs inside the settings page, not here.
function pageScript() {
  var s = window.SETTINGS;
  function el(id) { return document.getElementById(id); }
  el('url').value = s.url;
  el('poll').value = s.poll;
  el('days').value = s.contactDays;
  el('vibrate').checked = s.vibrate;
  el('canned').value = s.canned.join('\n');
  function tokenHint() {
    var kept = s.hasToken && el('url').value.trim().replace(/\/+$/, '') === s.url;
    el('token').placeholder = kept ? 'Saved. Leave empty to keep it.' : 'mm_v1_\u2026';
    return kept;
  }
  el('url').oninput = tokenHint;
  tokenHint();
  function leave(data) {
    var back = /[?&]return_to=([^&#]+)/.exec(location.href);
    location.href = (back ? decodeURIComponent(back[1]) : 'pebblejs://close#') + data;
  }
  el('cancel').onclick = function() { leave(''); };
  el('save').onclick = function() {
    var url = el('url').value.trim();
    var token = el('token').value.trim();
    var error = !url ? 'Enter your server address.' : !token && !tokenHint() ? 'Enter an API token.' : '';
    el('error').textContent = error;
    if (error) { return; }
    leave(encodeURIComponent(JSON.stringify({
      url: url, token: token, poll: el('poll').value, contactDays: el('days').value,
      vibrate: el('vibrate').checked, canned: el('canned').value.split('\n')
    })));
  };
}

function pageUrl(settings) {
  var shown = JSON.stringify({
    url: settings.url, hasToken: !!settings.token, poll: settings.poll, contactDays: settings.contactDays,
    vibrate: settings.vibrate, canned: settings.canned
  }).replace(/</g, '\\u003c'); // text can't close the script element
  var html = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>MeshMonitor</title><style>' +
    ':root{color-scheme:light dark;--bg:#f4f5f3;--card:#fff;--ink:#1a1f1b;--dim:#5c665e;--line:#cfd6d0;--go:#1f7a45;--bad:#b3261e}' +
    '@media(prefers-color-scheme:dark){:root{--bg:#141815;--card:#1e2420;--ink:#e8ede9;--dim:#9eaaa1;--line:#3a443d;--go:#2f9458;--bad:#ff8a80}}' +
    '*{box-sizing:border-box}body{margin:0;padding:20px 16px 32px;background:var(--bg);color:var(--ink);font:16px/1.45 system-ui,sans-serif;max-width:560px}' +
    'h1{font-size:22px;margin:0 0 16px}h2{font-size:16px;margin:24px 0 8px}' +
    'label{display:block;margin:14px 0 4px;font-weight:600}p{margin:4px 0;color:var(--dim);font-size:14px}' +
    'input[type=text],input[type=url],input[type=password],input[type=number],textarea{width:100%;padding:11px 12px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--ink);font:inherit}' +
    'textarea{min-height:190px}.row{display:flex;align-items:center;gap:10px;margin-top:16px}.row label{margin:0}.row input{width:22px;height:22px}' +
    '#error{color:var(--bad);min-height:22px;margin-top:14px}.buttons{display:flex;gap:10px}' +
    'button{flex:1;padding:13px;border-radius:8px;border:1px solid var(--line);background:var(--card);color:var(--ink);font:inherit;font-weight:600}' +
    '#save{background:var(--go);border-color:var(--go);color:#fff}:focus-visible{outline:3px solid var(--go);outline-offset:2px}</style></head><body>' +
    '<h1>MeshMonitor</h1>' +
    '<label for="url">Server address</label><input id="url" type="url" autocapitalize="off" autocorrect="off" placeholder="http://192.168.1.10:8080">' +
    '<p>Include the base path if you use one, such as https://example.org/meshmonitor. Your phone must be able to reach it.</p>' +
    '<label for="token">API token</label><input id="token" type="password" autocapitalize="off" autocorrect="off" autocomplete="off">' +
    '<p>In MeshMonitor, open your user menu and generate an API token.</p>' +
    '<label for="canned">Quick messages</label><textarea id="canned"></textarea><p>One per line, up to 20.</p>' +
    '<label for="poll">Check for messages every (seconds)</label><input id="poll" type="number" min="5" max="300">' +
    '<p>Only while the app is open on the watch.</p>' +
    '<label for="days">Show contacts heard in the last (days)</label><input id="days" type="number" min="1" max="90">' +
    '<div class="row"><input id="vibrate" type="checkbox"><label for="vibrate">Vibrate for new messages</label></div>' +
    '<div id="error" role="alert"></div><div class="buttons"><button id="cancel">Cancel</button><button id="save">Save</button></div>' +
    '<script>window.SETTINGS=' + shown + ';(' + pageScript.toString() + ')();</script></body></html>';
  return 'data:text/html;charset=utf-8,' + encodeURIComponent(html);
}

// The page's answer as an object, or null when it was cancelled.
function parseAnswer(response) {
  if (!response || response === 'CANCELLED') { return null; }
  var tries = [response];
  try { tries.push(decodeURIComponent(response)); } catch (e) { /* not encoded */ }
  for (var i = 0; i < tries.length; i++) {
    try {
      var o = JSON.parse(tries[i]);
      if (o && typeof o === 'object') { return o; }
    } catch (e2) { /* try the next form */ }
  }
  return null;
}

exports.clean = clean;
exports.merge = merge;
exports.pageUrl = pageUrl;
exports.parseAnswer = parseAnswer;
