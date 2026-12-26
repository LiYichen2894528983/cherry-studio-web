'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { Readable, Writable } = require('node:stream');
const { mkdtemp, rm } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createFiles } = require('../src/files.cjs');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z1a0AAAAASUVORK5CYII=', 'base64');

test('staged image upload is served inline with its image MIME type for authenticated preview', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cherry-preview-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const files = createFiles(() => directory);
  const uploadReq = Readable.from([PNG]);
  uploadReq.headers = { 'content-length': String(PNG.length) };
  uploadReq.setTimeout = () => {};
  const uploaded = await files.upload(uploadReq, new URL('http://localhost/api/files?name=preview-test.png'));
  assert.equal(uploaded.name, 'preview-test.png');
  assert.equal(uploaded.size, PNG.length);

  const headers = {};
  const chunks = [];
  const response = new Writable({ write(chunk, _encoding, done) { chunks.push(chunk); done(); } });
  response.writeHead = (status, values) => { headers.status = status; Object.assign(headers, values); };
  await files.download(response, uploaded.id, new URL('http://localhost/api/files/' + uploaded.id + '?name=preview-test.png&inline=1&stage=1'));
  assert.equal(headers.status, 200);
  assert.equal(headers['Content-Type'], 'image/png');
  assert.match(headers['Content-Disposition'], /^inline; filename\*=UTF-8''preview-test\.png$/);
  assert.equal(headers['Cache-Control'], 'private, no-store');
  assert.equal(headers['X-Content-Type-Options'], 'nosniff');
  assert.deepEqual(Buffer.concat(chunks), PNG);

  const attachmentHeaders = {};
  const attachment = new Writable({ write(_chunk, _encoding, done) { done(); } });
  attachment.writeHead = (status, values) => { attachmentHeaders.status = status; Object.assign(attachmentHeaders, values); };
  await files.download(attachment, uploaded.id, new URL('http://localhost/api/files/' + uploaded.id + '?stage=1'));
  assert.match(attachmentHeaders['Content-Disposition'], /^attachment;/);
  assert.equal(await files.fromStage(uploaded.id) !== null, true);
  assert.equal(await files.fromStage('../preview-test.png'), null);
});

test('pasted browser temporary paths resolve to their uploaded staged preview URL', () => {
  const preload = fs.readFileSync(path.join(__dirname, '../public/preload.js'), 'utf8');
  assert.match(preload, /pending\.uploadedPath = metadata\?\.path;/);
  assert.match(preload, /if \(decoded\.startsWith\(temporaryPrefix\)\) \{/);
  assert.match(preload, /return localAttachmentUrl\('file:\/\/' \+ pending\.uploadedPath, name \|\| pending\.name \|\| '', inline\);/);
});
