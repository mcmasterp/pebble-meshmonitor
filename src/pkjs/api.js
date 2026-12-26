// MeshMonitor REST API v1 client. Every path is under /api/v1 and needs a Bearer token.
'use strict';

var TIMEOUT_MS = 15000;

function normalizeUrl(url) {
  url = String(url || '').trim().replace(/\/+$/, '').replace(/\/api(\/v1)?$/i, '');
  if (url && !/^https?:\/\//i.test(url)) { url = 'http://' + url; }
  return url;
}

function errorFor(status, body) {
  var said = body && (body.message || body.error);
  if (status === 401) { return 'Token rejected. Check it in settings.'; }
  if (status === 403) {
    var need = body && body.required;
    return need ? 'Token lacks permission ' + need.resource + ':' + need.action : (said || 'Not allowed');
  }
  if (status === 429) {
    return 'Too many requests' + (body && body.retryAfterSeconds ? '. Retry in ' + body.retryAfterSeconds + 's' : '');
  }
  if (said && typeof said === 'string') { return said; }
  if (status === 404) { return 'Not found. Needs MeshMonitor 4.14 or later.'; }
  return 'Server error ' + status;
}

function Api(url, token) {
  this.base = normalizeUrl(url);
  this.token = String(token || '').trim();
}

// done(err, data, status): err is {message, status}. done is called exactly once.
Api.prototype.request = function(method, path, body, done) {
  var xhr = new XMLHttpRequest();
  var finished = false;
  var timer = null;
  function finish(err, data) {
    if (finished) { return; }
    finished = true;
    clearTimeout(timer);
    done(err, data);
  }
  // The phone apps don't all honour xhr.timeout.
  timer = setTimeout(function() {
    finish({ message: 'Server did not answer', status: 0 });
    try { xhr.abort(); } catch (e) { /* already over */ }
  }, TIMEOUT_MS);
  xhr.onload = function() {
    var json = null;
    try { json = JSON.parse(xhr.responseText); } catch (e) { /* handled below */ }
    if (xhr.status >= 200 && xhr.status < 300) {
      if (!json || json.success !== true) {
        finish({ message: 'That address is not a MeshMonitor server', status: xhr.status });
      } else {
        finish(null, json.data);
      }
      return;
    }
    finish({ message: errorFor(xhr.status, json), status: xhr.status });
  };
  xhr.onerror = function() {
    finish({
      message: xhr._notAllowed ? 'Allow network access for this app in the Pebble app'
        : 'Cannot reach the server',
      status: 0
    });
  };
  try {
    xhr.open(method, this.base + '/api/v1' + path, true);
    xhr.setRequestHeader('Authorization', 'Bearer ' + this.token);
    xhr.setRequestHeader('Accept', 'application/json');
    if (body) { xhr.setRequestHeader('Content-Type', 'application/json'); }
    xhr.send(body ? JSON.stringify(body) : null);
  } catch (e) {
    finish({ message: 'Bad server address', status: 0 });
  }
};

Api.prototype.source = function(sourceId, method, path, body, done) {
  this.request(method, '/sources/' + encodeURIComponent(sourceId) + path, body, done);
};

module.exports = Api;
module.exports.normalizeUrl = normalizeUrl;
