'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const test = require('node:test');
const { WebSocket } = require('ws');
const { createGateway } = require('../src/gateway.cjs');

const password = 'test-only-event-replay-password';

test('a long event burst during a disconnect is replayed after reconnect instead of forcing a page reload', async (t) => {
  let publish;
  const { server, close } = createGateway({
    password,
    adapter: { ready: () => true, onEvent(fn) { publish = fn; }, async invoke() { return 1; } },
    versions: {}
  });
  t.after(close);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const login = await fetch(origin + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ password })
  });
  assert.equal(login.status, 200);
  const auth = { Cookie: login.headers.get('set-cookie').split(';')[0] };
  const tab = randomUUID();
  const endpoint = origin.replace('http:', 'ws:') + '/api/events?client=' + tab;
  const first = new WebSocket(endpoint, { origin, headers: auth });
  t.after(() => first.terminate());
  const [handshakePacket] = await once(first, 'message');
  const handshake = JSON.parse(handshakePacket);
  assert.equal(handshake.ready, true);
  const closed = once(first, 'close');
  first.terminate();
  await closed;

  // 300 events × ~10KB = >2MB and >256 entries: both exceeded the old replay
  // limits. A long reasoning turn produces a similar live event burst.
  const padding = 'x'.repeat(10_000);
  const count = 300;
  for (let i = 0; i < count; i += 1) publish('data-api:data-changed', [{ path: '/topics/burst-' + i, pad: padding }]);

  const reconnected = new WebSocket(endpoint + '&epoch=' + handshake.epoch + '&after=0', { origin, headers: auth });
  t.after(() => reconnected.terminate());
  const packets = [];
  await new Promise((resolve, reject) => {
    reconnected.on('error', reject);
    reconnected.on('message', (body) => {
      const packet = JSON.parse(body);
      packets.push(packet);
      if (packet.synced) resolve();
    });
  });
  assert.equal(packets[0].ready, true);
  assert.equal(packets[0].resumed, true, 'the full disconnect burst must still be resumable');
  assert.equal(packets.filter((packet) => packet.seq > 0 && !packet.synced).length, count);
  assert.equal(packets.at(-1).synced, true);
  assert.equal(packets.at(-1).seq, count);
});
