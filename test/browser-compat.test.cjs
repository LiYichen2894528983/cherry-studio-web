'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomBytes, webcrypto } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { runInNewContext } = require('node:vm');

const source = readFileSync(path.join(__dirname, '../public/browser-compat.js'), 'utf8');

test('HTTP browser SHA-256 fallback matches native digest including block boundaries and buffer views', async () => {
  const context = { crypto: {}, navigator: {}, DOMException, EventTarget, Uint8Array, Uint32Array, ArrayBuffer, DataView };
  runInNewContext(source, context);
  const inputs = [Buffer.from(''), Buffer.from('abc'), Buffer.from('智能体设置 🔒')];
  for (const size of [1, 55, 56, 63, 64, 65, 119, 120, 128, 1024, 8193]) inputs.push(randomBytes(size));
  for (const input of inputs) {
    for (const algorithm of ['SHA-256', 'SHA-384', 'SHA-512']) {
      const digest = await context.crypto.subtle.digest({ name: algorithm }, input);
      assert.equal(Buffer.from(digest).toString('hex'), createHash(algorithm.toLowerCase().replace('-', '')).update(input).digest('hex'));
    }
  }
  const bytes = new Uint8Array([1, 2, 3, 4, 5]);
  const view = new DataView(bytes.buffer, 1, 3);
  assert.equal(Buffer.from(await context.crypto.subtle.digest('SHA-256', view)).toString('hex'), createHash('sha256').update(bytes.subarray(1, 4)).digest('hex'));
  await assert.rejects(context.crypto.subtle.digest('SHA-1', bytes), { name: 'NotSupportedError' });
  assert.deepEqual(Array.from(await context.navigator.mediaDevices.enumerateDevices()), []);
  await assert.rejects(context.navigator.mediaDevices.getUserMedia({ audio: true }), { name: 'NotAllowedError' });
});

test('native secure-context clipboard and cryptographic interfaces stay intact', () => {
  const clipboard = { writeText() {} };
  const context = { crypto: webcrypto, navigator: { clipboard, mediaDevices: {} } };
  runInNewContext(source, context);
  assert.equal(context.crypto.subtle, webcrypto.subtle);
  assert.equal(context.navigator.clipboard, clipboard);
});
