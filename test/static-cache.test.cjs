'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const test = require('node:test');
const { brotliDecompressSync, gunzipSync } = require('node:zlib');
const { acceptsEncoding, createStaticCache } = require('../src/static-cache.cjs');

function fakeRequest(headers = {}, method = 'GET') {
  return { method, headers: Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value])) };
}

function fakeResponse() {
  return {
    status: null,
    headers: null,
    body: undefined,
    ended: false,
    writeHead(status, headers) { this.status = status; this.headers = headers; },
    end(body) { this.body = body; this.ended = true; }
  };
}

function send(cache, { req, key = '/asset.js', body = 'console.log("hello static cache");\n'.repeat(80), type = 'text/javascript', cacheControl = 'private, max-age=3600', headers = {} } = {}) {
  const res = fakeResponse();
  cache.respond(req, res, { key, body, type, cacheControl, headers });
  return res;
}

test('content-encoding negotiation honours quality zero and wildcards', () => {
  assert.equal(acceptsEncoding('gzip, br', 'br'), true);
  assert.equal(acceptsEncoding('br;q=0, gzip', 'br'), false);
  assert.equal(acceptsEncoding('br;q=0.0, gzip;q=0.8', 'gzip'), true);
  assert.equal(acceptsEncoding('gzip;q=0, *;q=0.5', 'gzip'), false);
  assert.equal(acceptsEncoding('deflate, *;q=0.2', 'br'), true);
  assert.equal(acceptsEncoding('', 'br'), false);
  assert.equal(acceptsEncoding(undefined, 'gzip'), false);
});

test('brotli is preferred, cached once and reused for repeated browser requests', () => {
  const cache = createStaticCache({ maxBytes: 1024 * 1024 });
  const source = 'export const rows = Array.from({ length: 200 }, (_, index) => ({ id: index }));\n'.repeat(40);
  const first = send(cache, { req: fakeRequest({ 'accept-encoding': 'gzip, deflate, br' }), body: source });
  assert.equal(first.status, 200);
  assert.equal(first.headers['Content-Encoding'], 'br');
  assert.equal(first.headers.Vary, 'Accept-Encoding');
  assert.equal(first.headers['Cache-Control'], 'private, max-age=3600');
  assert.match(first.headers.ETag, /^"[A-Za-z0-9_-]+"$/);
  assert.ok(first.body.length < Buffer.byteLength(source) / 2);
  assert.equal(brotliDecompressSync(first.body).toString(), source);
  const afterFirst = cache.stats();
  assert.equal(afterFirst.misses, 1);
  assert.equal(afterFirst.hits, 0);
  const second = send(cache, { req: fakeRequest({ 'accept-encoding': 'br, gzip' }), body: source });
  assert.equal(second.status, 200);
  assert.equal(second.body, first.body, 'cached representation buffer should be reused');
  assert.equal(cache.stats().misses, 1);
  assert.equal(cache.stats().hits, 1);
  assert.equal(cache.stats().entries, 1);
});

test('gzip fallback and identity responses decompress correctly without repeated work', () => {
  const cache = createStaticCache({ maxBytes: 1024 * 1024 });
  const source = '<!doctype html><title>Test</title>' + '<div>hello</div>'.repeat(120);
  const gzip = send(cache, { req: fakeRequest({ 'accept-encoding': 'gzip' }), body: source, type: 'text/html; charset=utf-8', key: 'page' });
  assert.equal(gzip.headers['Content-Encoding'], 'gzip');
  assert.equal(gunzipSync(gzip.body).toString(), source);
  const secondGzip = send(cache, { req: fakeRequest({ 'accept-encoding': 'gzip' }), body: source, type: 'text/html; charset=utf-8', key: 'page' });
  assert.equal(secondGzip.body, gzip.body);
  const identity = send(cache, { req: fakeRequest(), body: source, type: 'text/html; charset=utf-8', key: 'page' });
  assert.equal(identity.headers['Content-Encoding'], undefined);
  assert.equal(identity.body.toString(), source);
  assert.equal(cache.stats().entries, 2);
});

test('conditional GET returns 304 with validators and no body', () => {
  const cache = createStaticCache({ maxBytes: 1024 * 1024 });
  const source = 'body { color: #123; }\n'.repeat(120);
  const first = send(cache, { req: fakeRequest({ 'accept-encoding': 'gzip' }), body: source, type: 'text/css', key: 'site.css', cacheControl: 'private, max-age=300' });
  const cached = send(cache, { req: fakeRequest({ 'accept-encoding': 'gzip', 'if-none-match': first.headers.ETag }), body: source, type: 'text/css', key: 'site.css', cacheControl: 'private, max-age=300' });
  assert.equal(cached.status, 304);
  assert.equal(cached.body, undefined);
  assert.equal(cached.headers.ETag, first.headers.ETag);
  assert.equal(cached.headers['Cache-Control'], 'private, max-age=300');
  assert.equal(cache.stats().hits, 1);
  assert.equal(cache.stats().misses, 1);
  const changed = send(cache, { req: fakeRequest({ 'accept-encoding': 'gzip', 'if-none-match': first.headers.ETag }), body: source + '/* changed */', type: 'text/css', key: 'site.css', cacheControl: 'private, max-age=300' });
  assert.equal(changed.status, 200);
  assert.notEqual(changed.headers.ETag, first.headers.ETag);
});

test('small, binary, ranged and HEAD responses are handled without retaining unneeded bodies', () => {
  const cache = createStaticCache({ maxBytes: 1024 * 1024 });
  const small = send(cache, { req: fakeRequest({ 'accept-encoding': 'br, gzip' }), body: 'console.log(1)', type: 'text/javascript' });
  assert.equal(small.headers['Content-Encoding'], undefined);
  assert.equal(small.body.toString(), 'console.log(1)');
  const png = randomBytes(4096);
  const binary = send(cache, { req: fakeRequest({ 'accept-encoding': 'br, gzip' }), body: png, type: 'image/png' });
  assert.equal(binary.headers['Content-Encoding'], undefined);
  assert.deepEqual(binary.body, png);
  const source = 'x'.repeat(4096);
  const ranged = send(cache, { req: fakeRequest({ range: 'bytes=0-9', 'accept-encoding': 'gzip' }), body: source, key: 'video-like' });
  assert.equal(ranged.headers['Content-Encoding'], undefined);
  const head = send(cache, { req: fakeRequest({ 'accept-encoding': 'gzip' }, 'HEAD'), body: source });
  assert.equal(head.status, 200);
  assert.equal(head.ended, true);
  assert.equal(head.body, undefined);
  assert.ok(Number(head.headers['Content-Length']) > 0);
});

test('cache is byte-bounded and evicts the least recently used representation', () => {
  const cache = createStaticCache({ maxBytes: 1000 });
  const first = send(cache, { req: fakeRequest(), body: randomBytes(600), type: 'application/octet-stream', key: 'one' });
  assert.equal(first.status, 200);
  assert.equal(cache.stats().entries, 1);
  const second = send(cache, { req: fakeRequest(), body: randomBytes(600), type: 'application/octet-stream', key: 'two' });
  assert.equal(second.status, 200);
  assert.equal(cache.stats().entries, 1);
  assert.ok(cache.stats().bytes <= 1000);
  const missed = send(cache, { req: fakeRequest(), body: randomBytes(600), type: 'application/octet-stream', key: 'one' });
  assert.equal(missed.status, 200);
  assert.equal(cache.stats().misses, 3);
  const oversized = send(cache, { req: fakeRequest(), body: randomBytes(2000), type: 'application/octet-stream', key: 'huge' });
  assert.equal(oversized.status, 200);
  assert.ok(cache.stats().bytes <= 1000);
});
