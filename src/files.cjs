'use strict';
const { randomUUID } = require('node:crypto');
const { createReadStream, createWriteStream, promises: fs } = require('node:fs');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');
const { HttpError } = require('./http.cjs');

const LIMIT = 32 * 1024 * 1024;
const ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const safeName = (name) => typeof name === 'string' && Buffer.byteLength(name) <= 220 &&
  name.trim() && !/[\\/:*?"<>|\x00-\x1f\x7f]/.test(name) && !['.', '..'].includes(name) && !/[. ]$/.test(name);
const inlineTypes = { '.png': 'image/png', '.gif': 'image/gif', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.mp4': 'video/mp4' };

function createFiles(profile) {
  const staging = () => path.join(profile(), 'web-uploads');
  const managed = () => path.join(profile(), 'Data', 'Files');
  let active = 0;

  function childOf(root, filename) {
    const relative = path.relative(root, filename);
    return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
  }

  async function verified(root, filename) {
    if (typeof filename !== 'string' || !path.isAbsolute(filename)) return null;
    try {
      const resolved = path.resolve(filename);
      if (!childOf(root, resolved)) return null;
      const [realRoot, realFile, stat] = await Promise.all([fs.realpath(root), fs.realpath(resolved), fs.lstat(resolved)]);
      return stat.isFile() && childOf(realRoot, realFile) && path.relative(realRoot, realFile) === path.relative(root, resolved)
        ? realFile : null;
    } catch { return null; }
  }

  async function fromStage(id) {
    if (!ID.test(id || '')) return null;
    try {
      const folder = path.join(staging(), id);
      const names = await fs.readdir(folder);
      if (names.length !== 1 || names[0] === '.uploading') return null;
      return verified(staging(), path.join(folder, names[0]));
    } catch { return null; }
  }

  async function fromManaged(id) {
    if (!ID.test(id || '')) return null;
    try {
      const root = managed();
      const names = await fs.readdir(root);
      const name = names.find((item) => item === id || item.startsWith(id + '.'));
      return name ? verified(root, path.join(root, name)) : null;
    } catch { return null; }
  }

  async function sweep() {
    const root = staging();
    const entries = await fs.readdir(root, { withFileTypes: true });
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    for (const entry of entries) {
      if (!entry.isDirectory() || !ID.test(entry.name)) continue;
      const folder = path.join(root, entry.name);
      const stat = await fs.lstat(folder).catch(() => null);
      if (stat?.isDirectory() && stat.mtimeMs < cutoff) await fs.rm(folder, { recursive: true, force: true });
    }
    return entries.length;
  }

  async function upload(req, url) {
    const name = url.searchParams.get('name');
    if (!safeName(name)) throw new HttpError(400, '文件名无效');
    if (Number(req.headers['content-length']) > LIMIT) throw new HttpError(413, '单文件上限为 32 MiB');
    if (active >= 4) throw new HttpError(429, '上传任务繁忙');
    active++;
    const id = randomUUID();
    const folder = path.join(staging(), id);
    try {
      await fs.mkdir(staging(), { recursive: true, mode: 0o700 });
      if (await sweep() >= 128) throw new HttpError(429, '临时上传空间已满');
      await fs.mkdir(folder, { mode: 0o700 });
      let size = 0;
      const limit = new Transform({
        transform(bytes, _encoding, done) {
          size += bytes.length;
          if (size > LIMIT) return done(new HttpError(413, '单文件上限为 32 MiB'));
          done(null, bytes);
        }
      });
      const pending = path.join(folder, '.uploading');
      req.setTimeout(60_000, () => req.destroy());
      try { await pipeline(req.iterator({ destroyOnReturn: false }), limit, createWriteStream(pending, { mode: 0o600, flags: 'wx' })); }
      finally { req.setTimeout(0); }
      await fs.rename(pending, path.join(folder, name));
      return { id, name, size };
    } catch (error) {
      await fs.rm(folder, { recursive: true, force: true }).catch(() => {});
      throw error;
    } finally { active--; }
  }

  async function download(res, id, url) {
    const isStaged = url.searchParams.get('stage') === '1';
    const file = await (isStaged ? fromStage(id) : fromManaged(id));
    if (!file) throw new HttpError(404, '附件不存在');
    const stat = await fs.stat(file);
    const requested = url.searchParams.get('name');
    const name = safeName(requested) ? requested : path.basename(file);
    const type = inlineTypes[path.extname(file).toLowerCase()];
    res.writeHead(200, {
      'Cache-Control': 'private, no-store',
      'Content-Type': type || 'application/octet-stream',
      'Content-Length': stat.size,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Content-Disposition': (type && url.searchParams.get('inline') === '1' ? 'inline' : 'attachment') +
        "; filename*=UTF-8''" + encodeURIComponent(name).replace(/['()]/g, (char) => '%' + char.charCodeAt(0).toString(16))
    });
    await pipeline(createReadStream(file), res);
  }

  async function check(filename, allowStaged = true) {
    return await verified(managed(), filename) || (allowStaged && await verified(staging(), filename)) || null;
  }

  function localPath(value) {
    try { return typeof value === 'string' && value.startsWith('file:') ? fileURLToPath(value) : value; }
    catch { return null; }
  }

  return { upload, download, fromManaged, fromStage, check, localPath };
}

module.exports = { createFiles, ID };
