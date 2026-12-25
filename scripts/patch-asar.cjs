'use strict';
const fs = require('node:fs');
const path = require('node:path');
const patch2211 = require('./patch-2211.cjs');
const transfer = require('./patch-transfer.cjs');
const { createHash } = require('node:crypto');

// Add an entry point that registers the Web adapter before loading the stock Main.
const [source, expectedVersion] = process.argv.slice(2);
if (!source || !expectedVersion) throw new Error('Usage: patch-asar.cjs <app.asar> <upstream version>');
const input = fs.openSync(source, 'r');
const temporary = source + '.web-tmp';
function read(length, offset) {
  const buffer = Buffer.alloc(length);
  if (fs.readSync(input, buffer, 0, length, offset) !== length) throw new Error('Incomplete ASAR');
  return buffer;
}
function metadata(bytes, offset) {
  const hash = createHash('sha256').update(bytes).digest('hex');
  const blockSize = 4194304;
  const blocks = [];
  for (let start = 0; start < bytes.length; start += blockSize) {
    blocks.push(createHash('sha256').update(bytes.subarray(start, start + blockSize)).digest('hex'));
  }
  return { size: bytes.length, offset: String(offset), integrity: { algorithm: 'SHA256', hash, blockSize, blocks } };
}


try {
  const prefix = read(16, 0);
  const bodyStart = 8 + prefix.readUInt32LE(4);
  const bodySize = fs.fstatSync(input).size - bodyStart;
  const header = JSON.parse(read(prefix.readUInt32LE(12), 16));
  const file = header.files['package.json'];
  const main = header.files.out.files.main.files;
  const pkg = JSON.parse(read(file.size, bodyStart + Number(file.offset)));
  if (pkg.version !== expectedVersion || pkg.main !== './out/main/main.js' || main['web-entry.js']) {
    throw new Error('Unexpected upstream package');
  }
  pkg.main = './out/main/web-entry.js';
  const packageBytes = Buffer.from(JSON.stringify(pkg));
  const entry = Buffer.from("'use strict';\nglobalThis[Symbol.for('cherry-web.agent-policy')] = 1;\nrequire(process.env.CHERRY_WEB_BOOTSTRAP);\nrequire('./main.js');\n");
  if (expectedVersion !== '2.2.11') throw new Error('Unsupported Web adaptation version');
  const appended = [];
  let offset = bodySize;
  function append(parent, name, bytes) {
    parent[name] = metadata(bytes, offset);
    appended.push(bytes);
    offset += bytes.length;
  }
  function existing(entry) {
    if (!entry || entry.unpacked || typeof entry.offset !== 'string') throw new Error('Missing packed ASAR entry');
    return read(entry.size, bodyStart + Number(entry.offset));
  }
  function digest(bytes) {
    return createHash('sha256').update(bytes).digest('hex');
  }
  append(header.files, 'package.json', packageBytes);
  append(main, 'web-entry.js', entry);
  append(main, 'main.js', Buffer.from(transfer.patchBackupMain(patch2211.patchMain(existing(main['main.js']).toString('utf8')))));
  const s3Chunk = 'S3Storage-CMxBB5t4.js';
  append(main, s3Chunk, Buffer.from(transfer.patchS3Storage(existing(main[s3Chunk]).toString('utf8'))));
  const remoteFetchChunk = 'remoteFetch-CMlu7bxr.js';
  append(main, remoteFetchChunk, Buffer.from(patch2211.patchRemoteFetch(existing(main[remoteFetchChunk]).toString('utf8'))));
  const fetchChunk = 'fetch-TvFMp6so.js';
  append(main, fetchChunk, Buffer.from(patch2211.patchFetchServer(existing(main[fetchChunk]).toString('utf8'))));
  const durable = header.files.node_modules.files['@cherrystudio'].files['agent-runtime-pi-durable'].files.dist.files;
  append(durable, 'index.mjs', Buffer.from(patch2211.patchDurable(existing(durable['index.mjs']).toString('utf8'))));

  // The supplied Windows patch's individual source files are byte-identical in Linux v2.2.11.
  // Both original and replacement hashes must match before updating any entry.
  const patchRoot = path.join(__dirname, 'eyes-disclosure');
  const manifest = JSON.parse(fs.readFileSync(path.join(patchRoot, 'patch.json'), 'utf8'));
  if (manifest.version !== expectedVersion) throw new Error('Eyes/Disclosure patch version mismatch');
  for (const spec of manifest.entries) {
    const parts = spec.path.split('/');
    const name = parts.pop();
    const parent = parts.reduce((node, part) => node[part].files, header.files);
    const original = existing(parent[name]);
    const filename = path.resolve(patchRoot, spec.source);
    if (!filename.startsWith(path.join(patchRoot, 'assets') + path.sep)) throw new Error('Invalid patch asset path');
    const replacement = fs.readFileSync(filename);
    if (digest(original) !== spec.original_sha256 || digest(replacement) !== spec.patched_sha256) {
      throw new Error('Eyes/Disclosure checksum mismatch: ' + spec.path);
    }
    const adapted = spec.path.startsWith('out/main/streamManager-')
      ? Buffer.from(patch2211.patchMemory(patch2211.patchChatMcp(replacement.toString('utf8')))) : replacement;
    append(parent, name, adapted);
  }

  const json = Buffer.from(JSON.stringify(header));
  const padded = Math.ceil(json.length / 4) * 4;
  prefix.writeUInt32LE(4, 0);
  prefix.writeUInt32LE(8 + padded, 4);
  prefix.writeUInt32LE(4 + padded, 8);
  prefix.writeUInt32LE(json.length, 12);
  const output = fs.openSync(temporary, 'wx', fs.fstatSync(input).mode & 0o777);
  try {
    for (const buffer of [prefix, json, Buffer.alloc(padded - json.length)]) fs.writeFileSync(output, buffer);
    for (let offset = 0; offset < bodySize; offset += 8 * 1024 * 1024) {
      fs.writeFileSync(output, read(Math.min(8 * 1024 * 1024, bodySize - offset), bodyStart + offset));
    }
    for (const bytes of appended) fs.writeFileSync(output, bytes);
  } finally {
    fs.closeSync(output);
  }
} finally {
  fs.closeSync(input);
}
fs.renameSync(temporary, source);
