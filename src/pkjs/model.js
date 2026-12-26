// What the app knows about one MeshMonitor source: channels, nodes, messages, unread counts.
'use strict';

var fmt = require('./format');
var P = require('./proto');

var BROADCAST = '!ffffffff';
var TEXT_PORTS = { 1: true, 10: true }; // text message, detection sensor alert
var KEEP_MESSAGES = 600;
var OVERVIEW = 150;
var NODES_FRESH_MS = 60000;
var ACK_WAIT_MS = 30000; // MeshMonitor's own pending -> no answer boundary
var ONLINE_S = 2 * 3600;

function Model(api, source, options) {
  this.api = api;
  this.source = source;
  this.meshcore = /^meshcore/i.test(source.type || '');
  this.days = options.contactDays || 7;
  this.store = options.store;       // {get(key), set(key, value)}
  this.now = options.now || Date.now;
  this.storeKey = 'read:' + api.base + '|' + source.id;
  this.read = this.store.get(this.storeKey) || null;
  if (!this.read) {
    // Everything from before the first run counts as read.
    this.read = { base: this.now(), conv: {} };
    this.store.set(this.storeKey, this.read);
  }
  this.self = {};
  this.connected = null;
  this.statusError = null;
  this.channels = [];
  this.nodes = {};
  this.nodesAt = 0;
  this.missing = {};
  this.messages = {};
  this.handles = {};
  this.entities = [null];
}

// ---- handles: the small numbers the watch uses to name things ----

Model.prototype.handle = function(kind, id) {
  var key = kind + ':' + id;
  if (!this.handles[key]) {
    this.handles[key] = this.entities.length;
    this.entities.push({ kind: kind, id: id });
  }
  return this.handles[key];
};

Model.prototype.entity = function(handle) {
  return this.entities[handle] || null;
};

// ---- loading ----

Model.prototype.get = function(path, done) {
  this.api.source(this.source.id, 'GET', path, null, done);
};

Model.prototype.loadStatus = function(done) {
  var self = this;
  this.get('/status', function(err, data) {
    self.statusError = err;
    if (!err && data) {
      self.connected = !!data.connected && data.nodeResponsive !== false;
      if (data.localNodeId) {
        self.self = { nodeId: data.localNodeId, nodeNum: data.localNodeNum, longName: data.longName,
          shortName: data.shortName };
      }
    }
    done(err);
  });
};

Model.prototype.loadChannels = function(done) {
  var self = this;
  this.get('/channels', function(err, data) {
    if (!err) {
      self.channels = (data || []).filter(function(c) {
        return self.meshcore ? !!(c.name || c.id === 0) : c.role !== 0;
      }).sort(function(a, b) { return a.id - b.id; });
    }
    done(err);
  });
};

Model.prototype.addNodes = function(rows) {
  var self = this;
  rows.forEach(function(n) {
    if (!n || !n.nodeId) { return; }
    self.nodes[n.nodeId] = n;
    if (n.isLocalNode && !self.self.nodeId) { self.self = n; }
  });
};

Model.prototype.loadNodes = function(force, done) {
  var self = this;
  if (!force && this.now() - this.nodesAt < NODES_FRESH_MS) { return done(null); }
  this.get('/nodes?active=true&sinceDays=' + this.days, function(err, data) {
    if (!err) {
      self.nodesAt = self.now();
      self.addNodes(data || []);
    }
    done(err);
  });
};

// One node, always fresh. A node outside the active window is still found this way.
Model.prototype.loadNode = function(nodeId, done) {
  var self = this;
  this.get('/nodes/' + encodeURIComponent(nodeId), function(err, data) {
    if (err) { self.missing[nodeId] = true; } else { self.addNodes([data]); }
    done(err, data);
  });
};

Model.prototype.addMessages = function(rows) {
  var self = this;
  var fresh = [];
  this.updated = []; // known messages whose delivery state moved
  (rows || []).forEach(function(m) {
    if (!m || !m.id) { return; }
    if (!self.meshcore && m.portnum !== null && m.portnum !== undefined && !TEXT_PORTS[m.portnum]) { return; }
    var old = self.messages[m.id];
    if (!old) {
      fresh.push(m);
    } else if (old.deliveryState !== m.deliveryState || old.ackFailed !== m.ackFailed || old.delivered !== m.delivered) {
      self.updated.push(m);
    }
    self.messages[m.id] = m;
  });
  var all = this.sorted();
  for (var i = 0; i < all.length - KEEP_MESSAGES; i++) { delete this.messages[all[i].id]; }
  return fresh;
};

Model.prototype.sorted = function() {
  var self = this;
  return Object.keys(this.messages).map(function(id) { return self.messages[id]; })
    .sort(function(a, b) { return arrived(a) - arrived(b); });
};

// Server arrival time, the order MeshMonitor's own chat uses: senders' clocks are often wrong.
function arrived(m) { return m.createdAt || m.timestamp || 0; }

Model.prototype.loadMessages = function(query, done) {
  var self = this;
  this.get('/messages?' + query, function(err, data) {
    done(err, err ? [] : self.addMessages(data));
  });
};

// The newest messages everywhere, plus DMs asked for on their own so that a busy channel
// can't push them out of the window.
Model.prototype.loadOverview = function(done) {
  var self = this;
  this.loadMessages('limit=' + OVERVIEW, function(err) {
    if (err) { return done(err); }
    self.loadMessages('channel=-1&limit=' + OVERVIEW, function() { done(null); });
  });
};

// done(err, [conversations that changed], somethingToAnnounce)
Model.prototype.poll = function(done) {
  var self = this;
  this.loadMessages('limit=50', function(err, fresh) {
    if (err) { return done(err, [], false); }
    var changed = {};
    var announce = false;
    fresh.forEach(function(m) {
      var conv = self.convOf(m);
      if (!conv) { return; }
      changed[conv] = true;
      if (self.isUnread(m, conv)) { announce = true; }
    });
    self.updated.forEach(function(m) {
      var conv = self.convOf(m);
      if (conv) { changed[conv] = true; }
    });
    done(null, Object.keys(changed), announce);
  });
};

// ---- messages ----

Model.prototype.isMine = function(m) {
  if (this.meshcore) {
    if (m.fromNodeId) { return m.fromNodeId === this.self.nodeId || m.fromNodeId === 'mc:local'; }
    return !!m.fromName && m.fromName === this.self.longName;
  }
  if (this.self.nodeId) { return m.fromNodeId === this.self.nodeId; }
  return m.transportMechanism === 0; // MeshMonitor stamps what it sends itself as INTERNAL
};

// MeshMonitor stores what it hears as '!ffffffff' and what it sends itself as 'broadcast'.
function isBroadcast(m) { return !m.toNodeId || m.toNodeId === BROADCAST || m.toNodeId === 'broadcast'; }

function isReaction(m) { return !!m.emoji && !!m.replyId; }

// 'c:<index>' for a channel, 'n:<nodeId>' for a direct chat, null for traffic between others.
Model.prototype.convOf = function(m) {
  var direct = this.meshcore ? m.channel === -1 : !isBroadcast(m);
  if (!direct) { return m.channel >= 0 ? 'c:' + m.channel : null; }
  var peer;
  if (this.isMine(m)) {
    peer = m.toNodeId;
  } else if (this.meshcore || !this.self.nodeId || m.toNodeId === this.self.nodeId) {
    peer = m.fromNodeId;
  }
  return peer ? 'n:' + peer : null;
};

Model.prototype.isUnread = function(m, conv) {
  return !this.isMine(m) && !isReaction(m) && arrived(m) > Math.max(this.read.base, this.read.conv[conv] || 0);
};

Model.prototype.markRead = function(conv, messages) {
  var newest = messages.reduce(function(t, m) { return Math.max(t, arrived(m)); }, 0);
  if (newest <= (this.read.conv[conv] || 0)) { return false; }
  this.read.conv[conv] = newest;
  this.store.set(this.storeKey, this.read);
  return true;
};

// {conv: {last, unread}} for every conversation in the cache.
Model.prototype.conversations = function() {
  var self = this;
  var convs = {};
  this.sorted().forEach(function(m) {
    var conv = self.convOf(m);
    if (!conv || isReaction(m)) { return; }
    var c = convs[conv] || (convs[conv] = { last: null, unread: 0 });
    c.last = m;
    if (self.isUnread(m, conv)) { c.unread++; }
  });
  return convs;
};

Model.prototype.unread = function() {
  var convs = this.conversations();
  var total = { channels: 0, dms: 0 };
  Object.keys(convs).forEach(function(k) {
    total[k.charAt(0) === 'c' ? 'channels' : 'dms'] += convs[k].unread;
  });
  return total;
};

Model.prototype.nodeName = function(nodeId) {
  var n = this.nodes[nodeId];
  if (n && (n.longName || n.shortName)) { return n.longName || n.shortName; }
  if (nodeId === this.self.nodeId && this.self.longName) { return this.self.longName; }
  nodeId = String(nodeId || 'Unknown');
  return nodeId.indexOf('mc:') === 0 ? nodeId.slice(3, 11) : nodeId;
};

Model.prototype.numName = function(num) {
  if (num === this.self.nodeNum) { return 'You'; }
  for (var id in this.nodes) {
    if (this.nodes[id].nodeNum === num) { return this.nodeName(id); }
  }
  var hex = (num >>> 0).toString(16);
  while (hex.length < 8) { hex = '0' + hex; }
  return '!' + hex;
};

Model.prototype.senderName = function(m) {
  if (this.isMine(m)) { return 'You'; }
  return m.fromNodeId ? this.nodeName(m.fromNodeId) : (m.fromName || 'Unknown');
};

Model.prototype.channelName = function(index) {
  for (var i = 0; i < this.channels.length; i++) {
    var c = this.channels[i];
    if (c.id === index) { return c.displayName || c.name || (index === 0 ? 'Primary' : 'Channel ' + index); }
  }
  return 'Channel ' + index;
};

Model.prototype.convName = function(conv) {
  return conv.charAt(0) === 'c' ? this.channelName(Number(conv.slice(2))) : this.nodeName(conv.slice(2));
};

// The packet id that a reply or a reaction names. Row ids end in it.
function packetId(m) {
  var tail = /_(\d+)$/.exec(m.id);
  if (tail) { return Number(tail[1]); }
  return typeof m.requestId === 'number' ? m.requestId : null;
}

Model.prototype.statusFlag = function(m) {
  var F = P.MSG_FLAG;
  if (!this.isMine(m)) { return 0; }
  if (m.ackFailed || m.routingErrorReceived || m.deliveryState === 'failed') { return F.MINE | F.FAILED; }
  if (m.deliveryState === 'confirmed' || (this.meshcore && m.delivered)) { return F.MINE | F.CONFIRMED; }
  if (m.deliveryState === 'delivered' || this.meshcore) { return F.MINE | F.SENT; }
  if (m.deliveryState === 'pending' || m.wantAck) {
    return F.MINE | (this.now() - arrived(m) < ACK_WAIT_MS ? F.PENDING : F.FAILED);
  }
  return F.MINE | F.SENT;
};

// Loads a conversation far enough back to skip `skip` messages and fill a page of `rows`.
// done(err, messages) with messages oldest first, reactions folded into their target.
Model.prototype.loadConversation = function(conv, skip, rows, done) {
  var self = this;
  var want = skip + rows + 1;
  // Reactions and node-to-node traffic share the window, so ask for more than is shown.
  var limit = Math.min(500, want * 2 + 20);
  var channel = conv.charAt(0) === 'c' ? conv.slice(2) : '-1';
  if (channel === '-1') { limit = Math.max(limit, OVERVIEW); }
  this.loadMessages('channel=' + channel + '&limit=' + limit, function(err) {
    if (err) { return done(err); }
    done(null, self.thread(conv));
  });
};

Model.prototype.thread = function(conv) {
  var self = this;
  var shown = [];
  var byPacket = {};
  var reactions = [];
  this.sorted().forEach(function(m) {
    if (self.convOf(m) !== conv) { return; }
    if (isReaction(m)) { reactions.push(m); return; }
    var item = { message: m, reactions: '' };
    shown.push(item);
    var id = packetId(m);
    if (id !== null) { byPacket[id] = item; }
  });
  reactions.forEach(function(r) {
    var target = byPacket[r.replyId];
    if (target) { target.reactions += (target.reactions ? ' ' : '') + r.text; }
  });
  return shown;
};

// ---- rows for the watch ----

Model.prototype.preview = function(m) {
  if (!m) { return 'No messages yet'; }
  return (this.isMine(m) ? 'You: ' : '') + String(m.text || '').replace(/\s+/g, ' ');
};

function seconds(ms) { return Math.floor((ms || 0) / 1000); }

Model.prototype.channelRows = function() {
  var self = this;
  var convs = this.conversations();
  return this.channels.map(function(c) {
    var conv = convs['c:' + c.id] || { last: null, unread: 0 };
    var last = conv.last;
    var text = self.preview(last);
    if (last && !self.isMine(last)) {
      var n = self.nodes[last.fromNodeId];
      text = ((n && n.shortName) || self.senderName(last)) + ': ' + text;
    }
    return { handle: self.handle('c', c.id), title: self.channelName(c.id), subtitle: text,
      time: last ? seconds(arrived(last)) : 0, badge: conv.unread };
  });
};

Model.prototype.dmRows = function() {
  var self = this;
  var convs = this.conversations();
  return Object.keys(convs).filter(function(k) { return k.charAt(0) === 'n'; })
    .sort(function(a, b) { return arrived(convs[b].last) - arrived(convs[a].last); })
    .map(function(k) {
      return { handle: self.handle('n', k.slice(2)), title: self.convName(k),
        subtitle: self.preview(convs[k].last), time: seconds(arrived(convs[k].last)), badge: convs[k].unread };
    });
};

Model.prototype.contactRows = function(query) {
  var self = this;
  var now = seconds(this.now());
  var cutoff = now - this.days * 86400;
  // Dictation adds punctuation and capitals of its own.
  var words = String(query || '').toLowerCase().replace(/[.,!?]/g, ' ').split(/\s+/).filter(Boolean);
  return Object.keys(this.nodes).map(function(id) { return self.nodes[id]; })
    .filter(function(n) {
      if (n.nodeId === self.self.nodeId || n.isLocalNode || n.isIgnored || n.nodeId === BROADCAST) { return false; }
      if (!words.length) { return n.isFavorite || (n.lastHeard || 0) >= cutoff; }
      var name = [n.longName, n.shortName, n.nodeId].join(' ').toLowerCase();
      return words.every(function(w) { return name.indexOf(w) >= 0; });
    })
    .sort(function(a, b) {
      return (b.isFavorite ? 1 : 0) - (a.isFavorite ? 1 : 0) || (b.lastHeard || 0) - (a.lastHeard || 0);
    })
    .map(function(n) {
      return { handle: self.handle('n', n.nodeId), title: self.nodeName(n.nodeId), subtitle: fmt.contactSubtitle(n),
        time: n.lastHeard || 0, flags: (n.isFavorite ? P.ROW_FLAG.FAVORITE : 0) |
          (now - (n.lastHeard || 0) < ONLINE_S ? P.ROW_FLAG.ONLINE : 0) };
    });
};

Model.prototype.messageRow = function(item) {
  var m = item.message;
  return { handle: this.handle('m', m.id), time: seconds(arrived(m)), flags: this.statusFlag(m),
    sender: this.senderName(m), text: m.text, reactions: item.reactions };
};

Model.prototype.messageBody = function(m) {
  var F = P.MSG_FLAG;
  var flag = this.statusFlag(m);
  var hopCount = this.meshcore ? m.hopCount
    : (fmt.isNumber(m.hopStart) && fmt.isNumber(m.hopLimit) ? m.hopStart - m.hopLimit : null);
  var state = flag & F.FAILED ? 'Not acknowledged' : flag & F.CONFIRMED ? 'Received by them'
    : flag & F.PENDING ? 'Sending\u2026' : flag & F.MINE ? 'Sent to the mesh' : '';
  var lines = [
    state,
    !(flag & F.MINE) && fmt.hops(hopCount),
    m.viaMqtt && 'Via MQTT',
    !(flag & F.MINE) && fmt.isNumber(m.rxSnr) && 'SNR ' + m.rxSnr + ' dB',
    !(flag & F.MINE) && fmt.isNumber(m.rxRssi) && m.rxRssi !== 0 && 'RSSI ' + m.rxRssi + ' dBm'
  ].filter(Boolean);
  return P.drawable(m.text) + (lines.length ? '\n\n' + lines.join('\n') : '');
};

Model.prototype.messageCan = function(m) {
  var id = packetId(m);
  var can = 0;
  if (this.meshcore ? !this.isMine(m) : id !== null) { can |= P.CAN.REPLY; }
  if (!this.meshcore && id !== null) { can |= P.CAN.REACT; }
  if (!this.isMine(m) && m.fromNodeId) { can |= P.CAN.OPEN_SENDER; }
  return can;
};

// ---- sending ----

// target: a conversation, optionally with the message being answered. done(err)
Model.prototype.send = function(conv, text, replyTo, reaction, done) {
  var self = this;
  var body = { text: String(text || '').trim() };
  if (conv.charAt(0) === 'c') { body.channel = Number(conv.slice(2)); } else { body.toNodeId = conv.slice(2); }
  if (replyTo && this.meshcore) {
    body.text = '@[' + this.senderName(replyTo) + '] ' + body.text; // MeshCore's own reply convention
  } else if (replyTo) {
    var id = packetId(replyTo);
    if (id === null) { return done({ message: 'That message cannot be answered', status: 0 }); }
    body.replyId = id;
    if (reaction) { body.emoji = 1; }
  }
  if (!body.text) { return done({ message: 'Nothing to send', status: 0 }); }
  this.api.source(this.source.id, 'POST', '/messages', body, function(err, data) {
    if (!err && data && !self.self.nodeId && /^\d+_\d+$/.test(data.messageId || '')) {
      // Without info:read the status call can't say which node is ours; the sent id can.
      var num = Number(data.messageId.split('_')[0]);
      self.self = { nodeNum: num, nodeId: '!' + ('0000000' + num.toString(16)).slice(-8) };
    }
    done(err, data);
  });
};

Model.prototype.action = function(name, nodeId, extra, done) {
  var body = { destination: nodeId };
  for (var k in extra) { body[k] = extra[k]; }
  this.api.source(this.source.id, 'POST', '/actions/' + name, body, done);
};

function answered(t) {
  return Array.isArray(t.route) || (typeof t.route === 'string' && t.route !== '' && t.route !== 'null');
}

// The newest answered traceroute with a node, either direction. done(err, trace or null)
Model.prototype.latestTrace = function(nodeId, done) {
  this.get('/traceroutes?limit=100', function(err, data) {
    if (err) { return done(err); }
    var best = null;
    (data || []).forEach(function(t) {
      if (t.toNodeId !== nodeId && t.fromNodeId !== nodeId) { return; }
      // By row id: the timestamp is the radio's clock. MeshCore rows have no id.
      if (answered(t) && (!best || (t.id || t.timestamp) > (best.id || best.timestamp))) { best = t; }
    });
    done(null, best);
  });
};

Model.prototype.statusBody = function() {
  var self = this;
  var now = seconds(this.now());
  var nodes = Object.keys(this.nodes).map(function(id) { return self.nodes[id]; });
  var online = nodes.filter(function(n) { return now - (n.lastHeard || 0) < ONLINE_S; }).length;
  var me = this.nodes[this.self.nodeId] || {};
  return [
    this.connected === null ? 'Link state unknown (needs info:read)' : this.connected ? 'Connected' : 'Radio not connected',
    this.self.longName && this.self.longName + (this.self.shortName ? ' (' + this.self.shortName + ')' : ''),
    this.self.nodeId && !this.meshcore && this.self.nodeId,
    fmt.battery(me) && 'Battery ' + fmt.battery(me),
    fmt.isNumber(me.channelUtilization) && 'Ch. use ' + me.channelUtilization.toFixed(1) + '%',
    fmt.isNumber(me.airUtilTx) && 'Air TX ' + me.airUtilTx.toFixed(1) + '%',
    online + ' online now',
    nodes.length + ' heard in ' + this.days + ' days',
    'Source: ' + this.source.name + (this.meshcore ? ' (MeshCore)' : '')
  ].filter(Boolean).join('\n');
};

module.exports = Model;
module.exports.arrived = arrived;
