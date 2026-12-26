'use strict';
// Runs the phone side in Node with a stand-in for the watch and for XMLHttpRequest.
const App = require('../src/pkjs/app');
const Link = require('../src/pkjs/link');
const config = require('../src/pkjs/config');
const P = require('../src/pkjs/proto');

global.XMLHttpRequest = class {
  constructor() { this.headers = {}; this.control = new AbortController(); }
  open(method, url) { this.method = method; this.url = url; }
  setRequestHeader(k, v) { this.headers[k] = v; }
  abort() { this.control.abort(); }
  send(body) {
    fetch(this.url, { method: this.method, headers: this.headers, body: body || undefined, signal: this.control.signal })
      .then(async (r) => { this.status = r.status; this.responseText = await r.text(); this.onload(); },
        () => this.onerror());
  }
};

function decode(data, header, strings) {
  const buf = Buffer.from(data || []);
  const rows = [];
  let at = 0;
  while (at < buf.length) {
    const row = { handle: buf.readUInt32LE(at), time: buf.readUInt32LE(at + 4), bytes: [...buf.subarray(at + 8, at + header)], s: [] };
    at += header;
    for (let i = 0; i < strings; i++) {
      const end = buf.indexOf(0, at);
      row.s.push(buf.toString('utf8', at, end));
      at = end + 1;
    }
    rows.push(row);
  }
  return rows;
}

class Watch {
  constructor(settings, limits) {
    this.limits = Object.assign({ MaxRows: 24, MaxBytes: 3600, Chunk: 900 }, limits);
    this.log = [];
    this.seen = 0;
    this.memory = {};
    const store = { get: (k) => (k in this.memory ? JSON.parse(this.memory[k]) : null), set: (k, v) => { this.memory[k] = JSON.stringify(v); } };
    const link = new Link((dict, ok) => { this.log.push(dict); setImmediate(ok); });
    this.app = new App({ link, store, settings: config.clean(settings) });
    this.req = 0;
  }
  async until(what, test, ms = 8000) {
    const end = Date.now() + ms;
    for (;;) {
      const hit = this.log.find(test);
      if (hit) { return hit; }
      if (Date.now() > end) { throw new Error('timed out waiting for ' + what + '; got ' + JSON.stringify(this.log.slice(-3))); }
      await new Promise((r) => setTimeout(r, 10));
    }
  }
  async hello() {
    this.log.length = 0;
    this.app.receive(Object.assign({ Cmd: P.CMD.HELLO }, this.limits));
    return this.until('summary', (m) => m.Cmd === P.CMD.SUMMARY);
  }
  ask(msg) {
    const Req = ++this.req;
    this.app.receive(Object.assign({ Req }, msg));
    return Req;
  }
  async rows(msg) {
    const Req = this.ask(msg);
    await this.until('rows', (m) => m.Req === Req && (m.Cmd === P.CMD.RESULT || (m.Cmd === P.CMD.ROWS && (m.Flags & P.ROWS_FLAG.LAST))));
    const parts = this.log.filter((m) => m.Req === Req);
    const error = parts.find((m) => m.Cmd === P.CMD.RESULT);
    if (error) { return { error: error.Text }; }
    const chat = msg.Cmd === P.CMD.CHAT;
    const rows = parts.flatMap((p) => decode(p.Data, chat ? 9 : 10, chat ? 3 : 2));
    return { title: parts[0].Title, next: parts[parts.length - 1].Next, parts, rows };
  }
  list(Kind, extra) { return this.rows(Object.assign({ Cmd: P.CMD.LIST, Kind }, extra)); }
  chat(Handle, Cursor) { return this.rows({ Cmd: P.CMD.CHAT, Handle, Cursor: Cursor || 0 }); }
  async answer(msg, ms) {
    const Req = this.ask(msg);
    return this.until('answer', (m) => m.Req === Req, ms);
  }
  stop() { clearTimeout(this.app.timer); }
}

module.exports = { Watch, P, decode };
