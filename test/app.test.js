'use strict';
// The phone side against a small server that answers like MeshMonitor 4.18.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { Watch, P } = require('./harness');
const config = require('../src/pkjs/config');
const Link = require('../src/pkjs/link');

const ME = '!a1b2c3d4', ALICE = '!11111111', BOB = '!22222222', ALL = '!ffffffff';
const num = (id) => parseInt(id.slice(1), 16);
const node = (id, longName, extra) => Object.assign({ nodeId: id, nodeNum: num(id), longName, shortName: longName.slice(0, 3),
  lastHeard: Math.floor(Date.now() / 1000) - 60, hopsAway: 1, protocol: 'meshtastic' }, extra);

async function setup(t, options = {}) {
  const db = {
    sources: [{ id: 's1', name: 'Home', type: 'meshtastic_tcp', enabled: true, isPrimary: true }],
    status: { localNodeId: ME, localNodeNum: num(ME), longName: 'Base', shortName: 'BSE', connected: true, nodeResponsive: true },
    channels: [{ id: 0, name: '', displayName: 'Primary', role: 1 }, { id: 1, name: 'Hiking', displayName: 'Hiking', role: 2 }, { id: 2, name: '', role: 0 }],
    nodes: [node(ME, 'Base'), node(ALICE, 'Alice Hill', { isFavorite: true, lastHeard: 1 }), node(BOB, 'Bob')],
    messages: [], traces: [], posts: [], fail: {}
  };
  let packet = 100;
  db.add = (from, to, channel, text, extra) => {
    const id = ++packet;
    const m = Object.assign({ id: 's1_' + num(from) + '_' + id, fromNodeId: from, toNodeId: to, channel, text, portnum: 1,
      timestamp: Date.now(), createdAt: Date.now() + id }, extra);
    db.messages.push(m);
    return m;
  };
  const server = http.createServer((q, r) => {
    let body = '';
    q.on('data', (d) => { body += d; }).on('end', () => {
      const u = new URL(q.url, 'http://x');
      const send = (status, o) => { r.writeHead(status, { 'content-type': 'application/json' }); r.end(JSON.stringify(o)); };
      const data = (d, status) => send(status || 200, { success: true, data: d });
      if (q.headers.authorization !== 'Bearer mm_v1_good') { return send(401, { success: false, error: 'Unauthorized' }); }
      const path = u.pathname.replace('/api/v1', '').replace(/^\/sources\/[^/]+/, '');
      if (db.fail[path]) { return send(db.fail[path][0], db.fail[path][1]); }
      if (q.method === 'POST') {
        const json = JSON.parse(body);
        db.posts.push([path, json]);
        if (path === '/messages') {
          // As the real server stores its own sends.
          const m = db.add(ME, json.toNodeId || 'broadcast', json.toNodeId ? -1 : json.channel, json.text,
            { emoji: json.emoji, replyId: json.replyId, deliveryState: 'pending', wantAck: true });
          return data({ messageId: num(ME) + '_' + m.id.split('_')[2], deliveryState: 'pending', messageCount: 1 }, 201);
        }
        return data({ message: 'sent' });
      }
      if (u.pathname === '/api/v1/sources') { return data(db.sources); }
      if (path === '/messages') {
        const c = u.searchParams.get('channel');
        return data(db.messages.filter((m) => c === null || m.channel === Number(c))
          .sort((a, b) => b.createdAt - a.createdAt).slice(0, Number(u.searchParams.get('limit'))));
      }
      if (path === '/nodes') { return data(db.nodes); }
      if (path.startsWith('/nodes/')) {
        const n = db.nodes.find((x) => x.nodeId === decodeURIComponent(path.slice(7)));
        return n ? data(n) : send(404, { success: false, error: 'Not Found', message: 'Node not found' });
      }
      return data({ '/status': db.status, '/channels': db.channels, '/traceroutes': db.traces }[path]);
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const watch = new Watch(Object.assign({ url: '127.0.0.1:' + server.address().port, token: 'mm_v1_good', poll: 300 }, options.settings), options.limits);
  t.after(() => { watch.stop(); server.closeAllConnections(); server.close(); });
  return { db, watch };
}

async function poll(watch) {
  const from = watch.log.length;
  watch.app.tick();
  await watch.until('poll', (m) => m.Cmd === P.CMD.SUMMARY && watch.log.indexOf(m) >= from);
  await new Promise((r) => setTimeout(r, 20));
  return watch.log.slice(from);
}

test('asks for settings before the first setup, and says when the token is wrong', async (t) => {
  const none = await setup(t, { settings: { url: '', token: '' } });
  assert.equal((await none.watch.hello()).State, P.STATE.UNCONFIGURED);
  const bad = await setup(t, { settings: { token: 'nope' } });
  const s = await bad.watch.hello();
  assert.equal(s.State, P.STATE.ERROR);
  assert.match(s.Text, /Token rejected/);
});

test('new messages raise unread counts and vibrate; reading a chat clears them', async (t) => {
  const { db, watch } = await setup(t);
  db.add(BOB, ALL, 1, 'old news', { createdAt: 1000 });
  let s = await watch.hello();
  assert.deepEqual([s.Title, s.Text, s.UnreadCh, s.UnreadDm], ['Home', 'Base', 0, 0]);
  db.add(BOB, ALL, 1, 'anyone there?');
  db.add(ALICE, ME, -1, 'psst');
  db.add(BOB, ALICE, 0, 'not for us');
  const pushes = await poll(watch);
  assert.deepEqual([pushes[0].UnreadCh, pushes[0].UnreadDm, pushes[0].Vibe], [1, 1, 1]);
  assert.equal(pushes.filter((m) => m.Cmd === P.CMD.CHANGED).length, 2);

  const channels = await watch.list(P.LIST.CHANNELS);
  assert.deepEqual(channels.rows.map((r) => r.s), [['Primary', 'No messages yet'], ['Hiking', 'Bob: anyone there?']]);
  assert.equal(channels.rows[1].bytes[0], 1);
  const chat = await watch.chat(channels.rows[1].handle);
  assert.deepEqual(chat.rows.map((r) => r.s[1]), ['old news', 'anyone there?']);
  assert.equal((await watch.list(P.LIST.CHANNELS)).rows[1].bytes[0], 0);

  const dms = await watch.list(P.LIST.DMS);
  assert.deepEqual(dms.rows.map((r) => r.s), [['Alice Hill', 'psst']]);
});

test('sends to channels and people, replies and reacts', async (t) => {
  const { db, watch } = await setup(t);
  const m = db.add(BOB, ALL, 1, 'summit?');
  await watch.hello();
  const hiking = (await watch.list(P.LIST.CHANNELS)).rows[1].handle;
  const row = (await watch.chat(hiking)).rows[0];
  const packet = Number(m.id.split('_')[2]);
  assert.equal((await watch.answer({ Cmd: P.CMD.SEND, Handle: hiking, Text: ' On my way ' })).Text, 'Sent');
  await watch.answer({ Cmd: P.CMD.SEND, Reply: row.handle, Text: 'Yes' });
  await watch.answer({ Cmd: P.CMD.SEND, Reply: row.handle, React: 1 });
  const alice = (await watch.list(P.LIST.CONTACTS)).rows[0];
  assert.equal(alice.s[0], 'Alice Hill'); // a favourite comes first even when not heard lately
  await watch.answer({ Cmd: P.CMD.SEND, Handle: alice.handle, Text: 'hi' });
  assert.deepEqual(db.posts.map((p) => p[1]), [
    { text: 'On my way', channel: 1 },
    { text: 'Yes', channel: 1, replyId: packet },
    { text: '\u{1F44D}', channel: 1, replyId: packet, emoji: 1 },
    { text: 'hi', toNodeId: ALICE }
  ]);
  const chat = await watch.chat(hiking);
  assert.deepEqual(chat.rows.map((r) => r.s), [['Bob', 'summit?', '\u{1F44D}'], ['You', 'On my way', ''], ['You', 'Yes', '']]);
  assert.equal(chat.rows[1].bytes[0], P.MSG_FLAG.MINE | P.MSG_FLAG.PENDING);
});

test('a delivery state that changes refreshes the open chat', async (t) => {
  const { db, watch } = await setup(t);
  const m = db.add(ME, ALICE, -1, 'hello', { deliveryState: 'pending' });
  await watch.hello();
  const alice = (await watch.list(P.LIST.DMS)).rows[0].handle;
  m.deliveryState = 'confirmed';
  const pushes = await poll(watch);
  assert.deepEqual(pushes.filter((p) => p.Cmd === P.CMD.CHANGED).map((p) => p.Handle), [alice]);
  assert.equal(pushes[0].Vibe, 0);
  assert.equal((await watch.chat(alice)).rows[0].bytes[0], P.MSG_FLAG.MINE | P.MSG_FLAG.CONFIRMED);
});

test('pages through long history within the limits of the smallest watch', async (t) => {
  const limits = { MaxRows: 8, MaxBytes: 900, Chunk: 360 };
  const { db, watch } = await setup(t, { limits });
  for (let i = 0; i < 40; i++) { db.add(BOB, ALL, 0, 'm' + i + ' ' + '\u{1F6B2}'.repeat(30)); }
  await watch.hello();
  const primary = (await watch.list(P.LIST.CHANNELS)).rows[0].handle;
  const seen = [];
  let cursor = 0;
  do {
    const page = await watch.chat(primary, cursor);
    assert.ok(page.rows.length >= 1 && page.rows.length <= 8);
    assert.ok(page.parts.every((p) => p.Data.length <= 360));
    assert.ok(page.parts.reduce((n, p) => n + p.Data.length, 0) <= 900);
    seen.unshift(...page.rows.map((r) => r.s[1].split(' ')[0]));
    cursor = page.next;
  } while (cursor);
  assert.deepEqual(seen, Array.from({ length: 40 }, (_, i) => 'm' + i));
});

test('one oversized message is cut at a character, not in the middle of one', async (t) => {
  const { db, watch } = await setup(t, { limits: { MaxRows: 8, MaxBytes: 900, Chunk: 360 } });
  db.add(BOB, ALL, 0, '\u{1F6B2}'.repeat(400));
  await watch.hello();
  const page = await watch.chat((await watch.list(P.LIST.CHANNELS)).rows[0].handle);
  assert.ok(page.parts[0].Data.length <= 360);
  assert.match(page.rows[0].s[1], /^(\u{1F6B2})+\u2026$/u);
});

test('contact search copes with dictated punctuation', async (t) => {
  const { watch } = await setup(t);
  await watch.hello();
  assert.deepEqual((await watch.list(P.LIST.SEARCH, { Text: 'Hill, Alice.' })).rows.map((r) => r.s[0]), ['Alice Hill']);
  assert.equal((await watch.list(P.LIST.SEARCH, { Text: 'nobody' })).rows.length, 0);
});

test('a missing permission is named, and the status permission is optional', async (t) => {
  const { db, watch } = await setup(t);
  const denied = (resource, action) => [403, { success: false, error: 'Forbidden', message: 'Insufficient permissions', required: { resource, action } }];
  db.fail['/status'] = denied('info', 'read');
  db.add(ME, 'broadcast', 0, 'mine', { transportMechanism: 0 });
  assert.equal((await watch.hello()).State, P.STATE.OK);
  const primary = (await watch.list(P.LIST.CHANNELS)).rows[0].handle;
  assert.equal((await watch.chat(primary)).rows[0].s[0], 'You');
  db.fail['/messages'] = denied('channel_0', 'write');
  const r = await watch.answer({ Cmd: P.CMD.SEND, Handle: primary, Text: 'x' });
  assert.deepEqual([r.Ok, r.Text], [0, 'Token lacks permission channel_0:write']);
});

test('stale handles are refused rather than sent to the wrong place', async (t) => {
  const { db, watch } = await setup(t);
  await watch.hello();
  const r = await watch.answer({ Cmd: P.CMD.SEND, Handle: 9999, Text: 'x' });
  assert.equal(r.Ok, 0);
  assert.equal(db.posts.length, 0);
});

test('MeshCore replies name the sender and carry no Meshtastic fields', async (t) => {
  const { db, watch } = await setup(t);
  db.sources = [{ id: 'mc', name: 'Core', type: 'meshcore', isPrimary: true }];
  db.status = { localNodeId: null, connected: true, nodeResponsive: true };
  db.nodes = [{ nodeId: 'mc:' + 'aa'.repeat(32), longName: 'Me', isLocalNode: true, protocol: 'meshcore' }];
  db.messages = [{ id: 'm1', fromNodeId: null, fromName: 'Eve', toNodeId: ALL, channel: 0, text: 'hey', createdAt: Date.now() }];
  await watch.hello();
  await watch.list(P.LIST.CONTACTS);
  const row = (await watch.chat((await watch.list(P.LIST.CHANNELS)).rows[0].handle)).rows[0];
  assert.equal(row.s[0], 'Eve');
  assert.equal((await watch.answer({ Cmd: P.CMD.DETAIL, Handle: row.handle })).Flags, P.CAN.REPLY);
  await watch.answer({ Cmd: P.CMD.SEND, Reply: row.handle, Text: 'hello' });
  assert.deepEqual(db.posts[0][1], { text: '@[Eve] hello', channel: 0 });
});

test('settings: a saved token is never shown, nor passed to another server', () => {
  const old = config.clean({ url: 'https://mesh.example/', token: 'mm_v1_secret', canned: ['</script>'] });
  assert.equal(old.url, 'https://mesh.example');
  const page = decodeURIComponent(config.pageUrl(old));
  assert.ok(!page.includes('mm_v1_secret'));
  assert.equal(page.split('</script>').length, 2);
  assert.equal(config.merge(old, { url: 'https://mesh.example/' }).token, 'mm_v1_secret');
  assert.equal(config.merge(old, { url: 'https://other.example' }).token, '');
  assert.deepEqual(config.parseAnswer(encodeURIComponent('{"url":"x"}')), { url: 'x' });
  assert.equal(config.parseAnswer(''), null);
});

test('the link to the watch keeps order and retries', async () => {
  const got = [];
  let failures = 2;
  const link = new Link((d, ok, failed) => { if (failures-- > 0) { failed(); } else { got.push(d); ok(); } });
  link.push(1); link.push(2); link.push(3);
  await new Promise((r) => setTimeout(r, 900));
  assert.deepEqual(got, [1, 2, 3]);
});

test('home reports a server that fails while the app is open, and recovers', async (t) => {
  const { db, watch } = await setup(t);
  assert.equal((await watch.hello()).State, P.STATE.OK);
  db.fail['/messages'] = [500, { success: false, error: 'Internal Server Error' }];
  const down = (await poll(watch)).filter((m) => m.Cmd === P.CMD.SUMMARY).pop();
  assert.equal(down.State, P.STATE.ERROR);
  assert.ok(down.Text);
  delete db.fail['/messages'];
  const up = (await poll(watch)).filter((m) => m.Cmd === P.CMD.SUMMARY).pop();
  assert.equal(up.State, P.STATE.OK);
});
