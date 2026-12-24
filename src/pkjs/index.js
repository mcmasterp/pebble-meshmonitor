var Clay = require('pebble-clay');
var clayConfig = require('./config');
var clay = new Clay(clayConfig, null, { autoHandleEvents: false });

var DEFAULT_PRESETS = [
  'Ping / Check-in',
  'Copy that',
  'On my way',
  'Status check?'
];

function getSettings() {
  var saved = {};
  try {
    saved = JSON.parse(localStorage.getItem('mm_settings') || '{}');
  } catch (e) {}

  return {
    baseUrl: (saved.CFG_BASE_URL || '').replace(/\/+$/, ''),
    apiToken: saved.CFG_API_TOKEN || '',
    sourceId: saved.CFG_SOURCE_ID || 'default',
    presets: [
      saved.CFG_PRESET_0 || DEFAULT_PRESETS[0],
      saved.CFG_PRESET_1 || DEFAULT_PRESETS[1],
      saved.CFG_PRESET_2 || DEFAULT_PRESETS[2],
      saved.CFG_PRESET_3 || DEFAULT_PRESETS[3]
    ]
  };
}

function apiRequest(method, path, body, onSuccess, onError) {
  var cfg = getSettings();
  if (!cfg.baseUrl || !cfg.apiToken) {
    onError('Configure URL & Token in Pebble app settings');
    return;
  }

  var xhr = new XMLHttpRequest();
  xhr.open(method, cfg.baseUrl + '/api/v1/sources/' + encodeURIComponent(cfg.sourceId) + path, true);
  xhr.setRequestHeader('Authorization', 'Bearer ' + cfg.apiToken);
  if (body) {
    xhr.setRequestHeader('Content-Type', 'application/json');
  }
  xhr.onload = function() {
    if (xhr.status >= 200 && xhr.status < 300) {
      try {
        var parsed = xhr.responseText ? JSON.parse(xhr.responseText) : {};
        onSuccess(parsed);
      } catch (e) {
        onError('JSON parse error');
      }
    } else {
      onError('HTTP ' + xhr.status);
    }
  };
  xhr.onerror = function() {
    onError('Network unreachable');
  };
  xhr.send(body ? JSON.stringify(body) : null);
}

function syncPresetsToWatch(doneCallback) {
  var presets = getSettings().presets;
  var idx = 0;
  function sendNext() {
    if (idx >= presets.length) {
      if (doneCallback) doneCallback();
      return;
    }
    Pebble.sendAppMessage({
      KEY_CMD: 13,
      KEY_PRESET_IDX: idx,
      KEY_TEXT: String(presets[idx]).substring(0, 38)
    }, function() {
      idx++;
      sendNext();
    }, function() {
      setTimeout(sendNext, 100);
    });
  }
  sendNext();
}

function streamListToWatch(type, items, doneCallback) {
  if (!items || items.length === 0) {
    Pebble.sendAppMessage({
      KEY_CMD: 10,
      KEY_TYPE: type,
      KEY_INDEX: 0,
      KEY_TOTAL: 0
    }, function() {
      if (doneCallback) doneCallback();
    });
    return;
  }

  var idx = 0;
  function sendNext() {
    if (idx >= items.length) {
      if (doneCallback) doneCallback();
      return;
    }
    var item = items[idx];
    Pebble.sendAppMessage({
      KEY_CMD: 10,
      KEY_TYPE: type,
      KEY_INDEX: idx,
      KEY_TOTAL: items.length,
      KEY_ID: String(item.id).substring(0, 68),
      KEY_TITLE: String(item.title).substring(0, 28),
      KEY_SUBTITLE: String(item.subtitle).substring(0, 32)
    }, function() {
      idx++;
      sendNext();
    }, function() {
      setTimeout(sendNext, 100);
    });
  }
  sendNext();
}

function loadChannelsAndContacts() {
  apiRequest('GET', '/channels', null, function(res) {
    var list = res.data || res.channels || res || [];
    var channels = [];
    for (var i = 0; i < list.length && channels.length < 12; i++) {
      var ch = list[i];
      if (ch.enabled === false) continue;
      var slot = (ch.index !== undefined) ? ch.index : (ch.channel !== undefined ? ch.channel : i);
      var name = ch.name || ('Channel ' + slot);
      channels.push({
        id: String(slot),
        title: '#' + slot + ' ' + name,
        subtitle: ch.role || 'Channel'
      });
    }
    streamListToWatch(1, channels, function() {
      setTimeout(loadContacts, 250);
    });
  }, function(err) {
    Pebble.sendAppMessage({ KEY_CMD: 12, KEY_TEXT: err });
  });
}

function loadContacts() {
  apiRequest('GET', '/nodes', null, function(res) {
    var list = res.data || res.nodes || res || [];
    list.sort(function(a, b) {
      var favA = a.isFavorite ? 1 : 0;
      var favB = b.isFavorite ? 1 : 0;
      if (favA !== favB) return favB - favA;
      return (b.lastHeard || 0) - (a.lastHeard || 0);
    });

    var nodes = [];
    for (var i = 0; i < list.length && nodes.length < 15; i++) {
      var n = list[i];
      var nodeId = n.id || n.nodeId || n.publicKey || '';
      if (!nodeId) continue;
      var label = n.longName || n.name || n.shortName || nodeId.substring(0, 10);
      var prefix = n.isFavorite ? '* ' : '';
      var sub = n.role || (n.hopsAway !== undefined ? n.hopsAway + ' hops' : 'Node');
      nodes.push({
        id: String(nodeId),
        title: prefix + label,
        subtitle: sub
      });
    }
    streamListToWatch(2, nodes);
  }, function(err) {
    Pebble.sendAppMessage({ KEY_CMD: 12, KEY_TEXT: err });
  });
}

function loadMessages(targetType, targetId) {
  var query = '?limit=15';
  if (targetType === 1) {
    query += '&channel=' + encodeURIComponent(targetId);
  } else {
    query += '&nodeId=' + encodeURIComponent(targetId);
  }

  apiRequest('GET', '/messages' + query, null, function(res) {
    var list = res.data || res.messages || res || [];
    var filtered = [];
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      if (targetType === 1 && m.channel !== undefined && String(m.channel) !== String(targetId)) {
        continue;
      }
      if (targetType === 2) {
        var matchesNode = (m.from === targetId || m.to === targetId || m.fromNodeId === targetId || m.toNodeId === targetId);
        if ((m.from || m.to || m.fromNodeId || m.toNodeId) && !matchesNode) continue;
      }
      var sender = m.senderName || m.fromName || m.from || 'Node';
      var body = m.text || m.message || '';
      if (!body) continue;
      filtered.push(sender + ': ' + body);
      if (filtered.length >= 6) break;
    }

    var combined = filtered.length > 0 ? filtered.join('\n---\n') : 'No recent messages.';
    Pebble.sendAppMessage({
      KEY_CMD: 11,
      KEY_TEXT: combined.substring(0, 420)
    });
  }, function(err) {
    Pebble.sendAppMessage({ KEY_CMD: 11, KEY_TEXT: 'Load failed: ' + err });
  });
}

function sendMessage(targetType, targetId, text) {
  var maxBytes = (targetType === 1) ? 125 : 145;
  var safeText = String(text).replace(/[\r\n]+/g, ' ').substring(0, maxBytes);

  var payload = { text: safeText };
  if (targetType === 1) {
    payload.channel = parseInt(targetId, 10);
  } else {
    payload.toNodeId = String(targetId);
  }

  apiRequest('POST', '/messages', payload, function() {
    Pebble.sendAppMessage({ KEY_CMD: 12, KEY_TEXT: 'Sent!' });
    setTimeout(function() {
      loadMessages(targetType, targetId);
    }, 800);
  }, function(err) {
    Pebble.sendAppMessage({ KEY_CMD: 12, KEY_TEXT: 'Send err: ' + err });
  });
}

function runNodeAction(nodeId, actionName) {
  var encId = encodeURIComponent(nodeId);
  if (actionName === 'traceroute') {
    apiRequest('POST', '/nodes/' + encId + '/traceroute', {}, function(res) {
      var route = res.route || res.hops || res.message || 'Traceroute queued';
      Pebble.sendAppMessage({ KEY_CMD: 11, KEY_TEXT: 'Traceroute:\n' + JSON.stringify(route) });
    }, function(err) {
      Pebble.sendAppMessage({ KEY_CMD: 11, KEY_TEXT: 'Traceroute err: ' + err });
    });
  } else if (actionName === 'position') {
    apiRequest('POST', '/nodes/' + encId + '/request-position', {}, function() {
      Pebble.sendAppMessage({ KEY_CMD: 11, KEY_TEXT: 'Position request sent to node.' });
    }, function(err) {
      Pebble.sendAppMessage({ KEY_CMD: 11, KEY_TEXT: 'Position err: ' + err });
    });
  } else if (actionName === 'telemetry') {
    apiRequest('POST', '/nodes/' + encId + '/request-telemetry', {}, function() {
      Pebble.sendAppMessage({ KEY_CMD: 11, KEY_TEXT: 'Telemetry request sent to node.' });
    }, function(err) {
      Pebble.sendAppMessage({ KEY_CMD: 11, KEY_TEXT: 'Telemetry err: ' + err });
    });
  } else if (actionName === 'favorite') {
    // Fetch current favorite state and toggle it
    apiRequest('GET', '/nodes/' + encId, null, function(res) {
      var node = res.data || res;
      var nextState = !node.isFavorite;
      apiRequest('PATCH', '/nodes/' + encId, { isFavorite: nextState }, function() {
        Pebble.sendAppMessage({
          KEY_CMD: 11,
          KEY_TEXT: nextState ? 'Added to Favorites (*)' : 'Removed from Favorites'
        });
        loadContacts();
      }, function(err) {
        Pebble.sendAppMessage({ KEY_CMD: 11, KEY_TEXT: 'Favorite err: ' + err });
      });
    }, function(err) {
      Pebble.sendAppMessage({ KEY_CMD: 11, KEY_TEXT: 'Node lookup err: ' + err });
    });
  }
}

Pebble.addEventListener('showConfiguration', function() {
  var saved = {};
  try {
    saved = JSON.parse(localStorage.getItem('mm_settings') || '{}');
  } catch (e) {}
  clay.setSettings(saved);
  Pebble.openURL(clay.generateUrl());
});

Pebble.addEventListener('webviewclosed', function(e) {
  if (!e || !e.response) return;
  var dict = clay.getSettings(e.response, false);
  localStorage.setItem('mm_settings', JSON.stringify(dict));
  syncPresetsToWatch(function() {
    loadChannelsAndContacts();
  });
});

Pebble.addEventListener('ready', function() {
  syncPresetsToWatch(function() {
    loadChannelsAndContacts();
  });
});

Pebble.addEventListener('appmessage', function(e) {
  var d = e.payload;
  if (d.KEY_CMD === 1) {
    loadChannelsAndContacts();
  } else if (d.KEY_CMD === 2) {
    loadMessages(d.KEY_TYPE, d.KEY_ID);
  } else if (d.KEY_CMD === 3) {
    sendMessage(d.KEY_TYPE, d.KEY_ID, d.KEY_TEXT);
  } else if (d.KEY_CMD === 4) {
    runNodeAction(d.KEY_ID, d.KEY_TEXT);
  }
});
