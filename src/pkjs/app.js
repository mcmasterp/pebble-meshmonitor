// Answers the watch's requests from a Model, and polls for new messages while the watchapp is open.
'use strict';

var Api = require('./api');
var Model = require('./model');
var P = require('./proto');
var fmt = require('./format');

var CMD = P.CMD, LIST = P.LIST, STATE = P.STATE;
var TRACE_POLL_MS = 4000;
var TRACE_POLLS = 15;

// env: {link, settings, store, now, setTimeout}
function App(env) {
  this.link = env.link;
  this.store = env.store;
  this.now = env.now || Date.now;
  this.limits = { rows: 10, bytes: 1200, chunk: 300 };
  this.timer = null;
  this.sources = [];
  this.model = null;
  this.waiting = [];
  this.generation = 0;
  this.configure(env.settings);
}

App.prototype.configure = function(settings) {
  this.settings = settings;
  this.generation++; // answers to the old server's requests are dropped
  this.model = null;
  this.sources = [];
  this.connecting = false;
  this.error = null;
  clearTimeout(this.timer);
};

App.prototype.configured = function() {
  return !!(this.settings.url && this.settings.token);
};

// ---- outgoing ----

App.prototype.fail = function(req, message) {
  this.link.push({ Cmd: CMD.RESULT, Req: req, Ok: 0, Text: P.clipText(message, 120) });
};

App.prototype.ok = function(req, message) {
  this.link.push({ Cmd: CMD.RESULT, Req: req, Ok: 1, Text: P.clipText(message, 120) });
};

App.prototype.info = function(req, title, body, can, handle) {
  this.link.push({ Cmd: CMD.INFO, Req: req, Title: P.clipText(P.drawable(title), 40),
    Text: P.clipText(P.drawable(body), Math.min(this.limits.chunk, 900)), Flags: can || 0, Handle: handle || 0 });
};

// rows: packed byte arrays. Sent in chunks that fit the watch's inbox, never splitting a row.
App.prototype.rows = function(req, title, rows, next) {
  var self = this;
  var chunks = [];
  var chunk = { data: [], count: 0 };
  rows.forEach(function(row) {
    if (chunk.count && chunk.data.length + row.length > self.limits.chunk) {
      chunks.push(chunk);
      chunk = { data: [], count: 0 };
    }
    chunk.data = chunk.data.concat(row);
    chunk.count++;
  });
  chunks.push(chunk);
  chunks.forEach(function(c, i) {
    var last = i === chunks.length - 1;
    var dict = { Cmd: CMD.ROWS, Req: req, Count: c.count, Title: P.clipText(P.drawable(title), 40), Next: next || 0,
      Flags: (i === 0 ? P.ROWS_FLAG.FIRST : 0) | (last ? P.ROWS_FLAG.LAST : 0) | (next ? P.ROWS_FLAG.MORE : 0) };
    if (c.count) { dict.Data = c.data; }
    self.link.push(dict);
  });
};

// As many rows as fit a page, starting at cursor.
App.prototype.page = function(req, title, items, cursor) {
  var out = [];
  var bytes = 0;
  var i = cursor;
  for (; i < items.length && out.length < this.limits.rows; i++) {
    var row = P.listRow(items[i]);
    if (out.length && bytes + row.length > this.limits.bytes) { break; }
    out.push(row);
    bytes += row.length;
  }
  this.rows(req, title, out, i < items.length ? i : 0);
};

App.prototype.summary = function(vibe) {
  var dict = { Cmd: CMD.SUMMARY, State: STATE.OK, Title: 'MeshMonitor', Text: '', UnreadCh: 0, UnreadDm: 0,
    Count: this.sources.length, Vibe: vibe && this.settings.vibrate ? 1 : 0 };
  if (!this.configured()) {
    dict.State = STATE.UNCONFIGURED;
    dict.Text = 'Open this app\'s settings in the Pebble app to add your server.';
  } else if (this.error) {
    dict.State = STATE.ERROR;
    dict.Text = this.error;
  } else if (this.model) {
    var unread = this.model.unread();
    dict.UnreadCh = unread.channels;
    dict.UnreadDm = unread.dms;
    dict.Text = this.model.connected === false ? 'Radio not connected' : (this.model.self.longName || 'Connected');
  }
  if (this.model) { dict.Title = this.model.source.name || dict.Title; }
  dict.Title = P.clipText(P.drawable(dict.Title), 40);
  dict.Text = P.clipText(P.drawable(dict.Text), 120);
  this.link.push(dict);
};

App.prototype.canned = function() {
  // Whole lines only: a cut-off message would be sent cut off.
  var text = '';
  var max = this.limits.chunk;
  (this.settings.canned || []).forEach(function(line) {
    line = String(line).trim();
    var next = text + (text ? '\n' : '') + line;
    if (line && P.utf8(line).length <= 200 && P.utf8(next).length <= max) { text = next; }
  });
  this.link.push({ Cmd: CMD.CANNED, Text: text });
};

// ---- connecting ----

// Runs fn(model) once the source is known. fn is not called on failure; failed(message) is.
App.prototype.ready = function(fn, failed) {
  if (!this.configured()) { return failed('Add your server in settings'); }
  if (this.model) { return fn(this.model); }
  this.waiting.push({ fn: fn, failed: failed });
  if (!this.connecting) { this.connect(); }
};

App.prototype.settle = function(message) {
  var waiting = this.waiting;
  var model = this.model;
  this.waiting = [];
  this.connecting = false;
  waiting.forEach(function(w) { if (model) { w.fn(model); } else { w.failed(message); } });
};

App.prototype.connect = function() {
  var self = this;
  var generation = this.generation;
  this.connecting = true;
  var api = new Api(this.settings.url, this.settings.token);
  api.request('GET', '/sources', null, function(err, sources) {
    if (generation !== self.generation) { return; }
    if (!err && !(sources && sources.length)) { err = { message: 'This token cannot see any source' }; }
    if (err) {
      self.error = err.message;
      return self.settle(err.message);
    }
    self.sources = sources;
    self.error = null;
    self.useSource(api, self.pickSource());
    self.settle();
  });
};

App.prototype.pickSource = function() {
  var wanted = this.store.get('source');
  var byId = this.sources.filter(function(s) { return s.id === wanted; })[0];
  return byId || this.sources.filter(function(s) { return s.isPrimary; })[0] || this.sources[0];
};

App.prototype.useSource = function(api, source) {
  this.model = new Model(api, source, { contactDays: this.settings.contactDays, store: this.store, now: this.now });
};

// Everything the home screen shows, then the polling loop.
App.prototype.start = function() {
  var self = this;
  var generation = this.generation;
  clearTimeout(this.timer);
  if (!this.configured()) { return this.summary(); }
  this.ready(function(model) {
    var left = 3;
    function part(err) {
      if (generation !== self.generation || model !== self.model) { return; }
      if (err) { self.error = err.message; }
      if (--left === 0) {
        self.summary();
        self.schedule();
      }
    }
    // Who we are decides which messages are ours, so it comes first. It needs info:read,
    // which is worth doing without, so its error is not the app's.
    model.loadStatus(function() {
      model.loadChannels(part);
      model.loadNodes(true, function() { part(null); });
      model.loadOverview(part);
    });
  }, function() {
    if (generation !== self.generation) { return; }
    self.summary();
    self.schedule();
  });
};

App.prototype.schedule = function() {
  var self = this;
  clearTimeout(this.timer);
  this.timer = setTimeout(function() { self.tick(); }, Math.max(5, this.settings.poll || 15) * 1000);
};

App.prototype.tick = function() {
  var self = this;
  var generation = this.generation;
  var model = this.model;
  if (!model || this.error) {
    this.error = null;
    return this.start();
  }
  model.poll(function(err, changed, announce) {
    if (generation !== self.generation || model !== self.model) { return; }
    self.error = err ? err.message : null;
    if (err || changed.length) { self.summary(announce); }
    changed.forEach(function(conv) { self.changed(conv); });
    self.schedule();
  });
};

App.prototype.changed = function(conv) {
  this.link.push({ Cmd: CMD.CHANGED, Handle: this.convHandle(conv) });
};

App.prototype.convHandle = function(conv) {
  return conv.charAt(0) === 'c' ? this.model.handle('c', Number(conv.slice(2))) : this.model.handle('n', conv.slice(2));
};

// ---- requests ----

App.prototype.receive = function(msg) {
  var self = this;
  var req = msg.Req || 0;
  if (msg.Cmd === CMD.HELLO) {
    this.limits = { rows: msg.MaxRows || 10, bytes: msg.MaxBytes || 1200, chunk: msg.Chunk || 300 };
    this.canned();
    return this.start();
  }
  var handler = { 2: this.onList, 3: this.onChat, 4: this.onSend, 5: this.onDetail, 6: this.onAction, 7: this.onSource }[msg.Cmd];
  if (!handler) { return; }
  this.ready(function(model) {
    handler.call(self, model, req, msg);
  }, function(message) { self.fail(req, message); });
};

// The thing a request names, or null after telling the watch that it is gone.
App.prototype.target = function(model, req, handle, kinds) {
  var e = model.entity(handle);
  if (e && kinds.indexOf(e.kind) >= 0) { return e; }
  this.fail(req, 'Out of date. Go back and try again.');
  return null;
};

App.prototype.onList = function(model, req, msg) {
  var self = this;
  var cursor = msg.Cursor || 0;
  function show(title, rows) {
    return function(err) {
      if (err) { return self.fail(req, err.message); }
      self.page(req, title, rows(), cursor);
    };
  }
  switch (msg.Kind) {
    case LIST.CHANNELS:
      return model.loadChannels(function(err) {
        if (err) { return self.fail(req, err.message); }
        // A quiet channel may have nothing among the newest messages: ask for it by itself.
        var convs = model.conversations();
        var quiet = model.channels.filter(function(c) { return !convs['c:' + c.id]; }).slice(0, 8);
        var left = quiet.length;
        var done = show('Channels', function() { return model.channelRows(); });
        if (!left) { return done(null); }
        quiet.forEach(function(c) {
          model.loadMessages('channel=' + c.id + '&limit=5', function() { if (--left === 0) { done(null); } });
        });
      });
    case LIST.DMS:
      return model.loadMessages('channel=-1&limit=150', function(err) {
        if (err) { return self.fail(req, err.message); }
        // Name people who were not heard lately.
        var unknown = Object.keys(model.conversations()).filter(function(k) {
          return k.charAt(0) === 'n' && !model.nodes[k.slice(2)] && !model.missing[k.slice(2)];
        }).slice(0, 6);
        var left = unknown.length;
        var done = show('Direct chats', function() { return model.dmRows(); });
        if (!left) { return done(null); }
        unknown.forEach(function(k) {
          model.loadNode(k.slice(2), function() { if (--left === 0) { done(null); } });
        });
      });
    case LIST.CONTACTS:
      return model.loadNodes(false, show('Contacts', function() { return model.contactRows(''); }));
    case LIST.SEARCH:
      return model.loadNodes(false, show('"' + msg.Text + '"', function() { return model.contactRows(msg.Text); }));
    case LIST.SOURCES:
      return show('Sources', function() {
        return self.sources.map(function(s, i) {
          return { handle: i + 1, title: s.name, subtitle: /^meshcore/i.test(s.type) ? 'MeshCore' : 'Meshtastic',
            flags: s.id === model.source.id ? P.ROW_FLAG.SELECTED : 0 };
        });
      })(null);
    case LIST.STATUS:
      return model.loadStatus(function() {
        model.loadNodes(true, function(err) {
          if (err && model.statusError) { return self.fail(req, err.message); }
          self.info(req, 'Status', model.statusBody(), 0, 0);
        });
      });
    default:
      self.fail(req, 'Unknown list');
  }
};

App.prototype.onChat = function(model, req, msg) {
  var self = this;
  var e = this.target(model, req, msg.Handle, ['c', 'n']);
  if (!e) { return; }
  var conv = e.kind + ':' + e.id;
  var skip = msg.Cursor || 0;
  model.loadConversation(conv, skip, this.limits.rows, function(err, items) {
    if (err) { return self.fail(req, err.message); }
    var rows = [];
    var bytes = 0;
    var i = items.length - 1 - skip;
    for (; i >= 0 && rows.length < self.limits.rows; i--) {
      var row = P.messageRow(model.messageRow(items[i]), Math.min(700, self.limits.chunk - 100));
      if (rows.length && bytes + row.length > self.limits.bytes) { break; }
      rows.unshift(row);
      bytes += row.length;
    }
    self.rows(req, model.convName(conv), rows, i >= 0 ? items.length - 1 - i : 0);
    if (skip === 0 && model.markRead(conv, items.map(function(it) { return it.message; }))) { self.summary(); }
  });
};

App.prototype.onSend = function(model, req, msg) {
  var self = this;
  var replyTo = null;
  var conv;
  if (msg.Reply) {
    var r = this.target(model, req, msg.Reply, ['m']);
    if (!r) { return; }
    replyTo = model.messages[r.id];
    if (!replyTo) { return this.fail(req, 'That message is no longer loaded'); }
    conv = model.convOf(replyTo);
  } else {
    var e = this.target(model, req, msg.Handle, ['c', 'n']);
    if (!e) { return; }
    conv = e.kind + ':' + e.id;
  }
  var reaction = msg.React ? P.REACTIONS[msg.React - 1] : null;
  if (!conv || (msg.React && !reaction)) { return this.fail(req, 'Cannot answer that message'); }
  model.send(conv, reaction || msg.Text, replyTo, !!reaction, function(err, data) {
    if (err) { return self.fail(req, err.message); }
    self.ok(req, data && data.deliveryState === 'queued' ? 'Queued in ' + data.messageCount + ' parts' : 'Sent');
    if (model === self.model) { self.changed(conv); }
  });
};

var NODE_CAN = P.CAN.CHAT | P.CAN.TRACE | P.CAN.TELEMETRY;

App.prototype.onDetail = function(model, req, msg) {
  var self = this;
  var e = this.target(model, req, msg.Handle, ['m', 'n']);
  if (!e) { return; }
  if (e.kind === 'm') {
    var m = model.messages[e.id];
    if (!m) { return this.fail(req, 'That message is no longer loaded'); }
    var sender = m.fromNodeId && !model.isMine(m) ? model.handle('n', m.fromNodeId) : 0;
    return this.info(req, model.senderName(m), model.messageBody(m), model.messageCan(m), sender);
  }
  model.loadNode(e.id, function(err, node) {
    node = node || model.nodes[e.id];
    var can = NODE_CAN | (model.meshcore ? 0 : P.CAN.POSITION | P.CAN.NODEINFO);
    if (!node) {
      // A chat partner that MeshMonitor has no node for can still be written to.
      return err && err.status !== 404 ? self.fail(req, err.message)
        : self.info(req, model.nodeName(e.id), 'Not in the node list', can, msg.Handle);
    }
    self.info(req, model.nodeName(e.id), fmt.nodeBody(node, model.nodes[model.self.nodeId], self.now()), can, msg.Handle);
  });
};

App.prototype.onAction = function(model, req, msg) {
  var self = this;
  var e = this.target(model, req, msg.Handle, ['n']);
  if (!e) { return; }
  function report(text) {
    return function(err) { if (err) { self.fail(req, err.message); } else { self.ok(req, text); } };
  }
  switch (msg.Action) {
    case P.ACTION.TRACE:
      return this.trace(model, req, e.id);
    case P.ACTION.POSITION:
      return model.action('request-position', e.id, {}, report('Position requested'));
    case P.ACTION.NODEINFO:
      return model.action('request-nodeinfo', e.id, {}, report('Info exchange requested'));
    case P.ACTION.TELEMETRY:
      return model.action('request-telemetry', e.id, { type: model.meshcore ? 'status' : 'device' },
        report('Telemetry requested'));
    default:
      self.fail(req, 'Unknown action');
  }
};

// Traceroutes answer over the air, up to a minute later: ask, then watch for a newer result.
App.prototype.trace = function(model, req, nodeId) {
  var self = this;
  model.latestTrace(nodeId, function(err, before) {
    // Without traceroute:read the request still works, but the answer can't be shown.
    var blind = err;
    model.action('traceroute', nodeId, {}, function(err2) {
      if (err2) { return self.fail(req, err2.message); }
      if (blind) { return self.ok(req, 'Sent. No permission to read the result.'); }
      self.ok(req, 'Tracing, up to 1 min\u2026');
      var polls = 0;
      function look() {
        if (model !== self.model) { return; }
        model.latestTrace(nodeId, function(err3, t) {
          if (t && (!before || t.id !== before.id || t.timestamp !== before.timestamp)) {
            return self.info(req, 'Traceroute', fmt.traceBody(t, function(n) { return model.numName(n); }), 0, 0);
          }
          if (++polls >= TRACE_POLLS) { return self.fail(req, 'No traceroute answer'); }
          setTimeout(look, TRACE_POLL_MS);
        });
      }
      setTimeout(look, TRACE_POLL_MS);
    });
  });
};

App.prototype.onSource = function(model, req, msg) {
  var source = this.sources[(msg.Handle || 0) - 1];
  if (!source) { return this.fail(req, 'Unknown source'); }
  this.store.set('source', source.id);
  if (source.id !== model.source.id) { this.useSource(model.api, source); }
  this.ok(req, source.name);
  this.start();
};

module.exports = App;
