'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { spawnSync } = require('node:child_process');
const { fetchWithCurl, shouldRetry } = require('../src/fetch-fallback.cjs');
const hasCurl = spawnSync('curl', ['--version'], { stdio: 'ignore' }).status === 0;

test('fetch fallback only retries transport parser errors, never safety or HTTP errors', () => {
  for (const message of ['Parse Error: Invalid header value char', 'Response body length does not match content-length header', 'HPE_INVALID_HEADER_TOKEN', 'socket hang up']) assert.equal(shouldRetry(new Error(message)), true, message);
  for (const message of ['HTTP error: 404', 'Unsafe remote url: local or private addresses are not allowed (localhost)', 'Remote response too large: 2000000 bytes exceeds 1048576 bytes', 'Too many redirects']) assert.equal(shouldRetry(new Error(message)), false, message);
});

test('browser-safe curl fallback reads a document with folded nonstandard headers', { skip: !hasCurl }, async () => {
  const body = '<html><body>ok 中文</body></html>';
  const server = net.createServer((socket) => {
    socket.once('data', () => socket.end(Buffer.concat([
      Buffer.from('HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nX-Bad: one\r\n folded-header\r\nContent-Length: ' + Buffer.byteLength(body) + '\r\nConnection: close\r\n\r\n', 'ascii'),
      Buffer.from(body, 'utf8')
    ])));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  let checks = 0;
  try {
    const result = await fetchWithCurl({ url: 'http://127.0.0.1:' + port + '/x', headers: { 'User-Agent': 'test' }, checkUrl: async (url) => { checks += 1; return { url }; }, signal: AbortSignal.timeout(15000) });
    assert.equal(result.body.toString('utf8'), body);
    assert.equal(result.contentType, 'text/html; charset=utf-8');
    assert.equal(checks, 1);
  } finally { server.close(); }
});

test('fallback refuses a URL rejected by the remote URL safety check before invoking curl', { skip: !hasCurl }, async () => {
  let requested = false;
  const server = net.createServer((socket) => { requested = true; socket.destroy(); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await assert.rejects(() => fetchWithCurl({ url: 'http://127.0.0.1:' + server.address().port + '/', headers: {}, checkUrl: async () => { throw new Error('Unsafe remote url: DNS resolved to local or private address'); }, signal: AbortSignal.timeout(5000) }), /Unsafe remote url/);
    assert.equal(requested, false);
  } finally { server.close(); }
});
