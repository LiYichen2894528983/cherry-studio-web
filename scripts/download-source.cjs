'use strict';
const { createHash, randomUUID } = require('node:crypto');
const { createWriteStream } = require('node:fs');
const { mkdir, rename, rm, readFile } = require('node:fs/promises');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const path = require('node:path');
const lock = require('../upstream.json');
const { sourceFor } = require('../src/version.cjs');

async function run() {
  const settings = process.env.CHERRY_SOURCE_SETTINGS_FILE
    ? JSON.parse(await readFile(process.env.CHERRY_SOURCE_SETTINGS_FILE, 'utf8')) : {};
  const url = new URL(sourceFor(process.env.CHERRY_SOURCE_URL || settings.sourceUrl));
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Use a credential-free HTTPS source URL');
  const file = path.resolve(process.argv[2] || 'vendor/cherry-studio-' + lock.tag + '.tar.gz');
  const temp = file + '.' + randomUUID() + '.tmp';
  await mkdir(path.dirname(file), { recursive: true });
  const response = await fetch(url, { signal: AbortSignal.timeout(5 * 60_000), headers: { 'User-Agent': 'Cherry-Studio-Web' } });
  if (!response.ok || !response.body || new URL(response.url).protocol !== 'https:') throw new Error('Source download failed (HTTP ' + response.status + ')');
  const hash = createHash('sha256');
  let size = 0;
  const digest = new Transform({
    transform(chunk, _encoding, done) {
      size += chunk.length;
      if (size > 512 * 1024 * 1024) return done(new Error('Source archive exceeds 512 MiB'));
      hash.update(chunk);
      done(null, chunk);
    }
  });
  try {
    await pipeline(Readable.fromWeb(response.body), digest, createWriteStream(temp, { flags: 'wx' }));
    if (hash.digest('hex') !== lock.sourceSha256) throw new Error('Source SHA-256 mismatch');
    await rename(temp, file);
    console.log('Verified source ' + lock.commit + ' at ' + file);
  } finally {
    await rm(temp, { force: true });
  }
}

run().catch((error) => { console.error(error.message); process.exitCode = 1; });
