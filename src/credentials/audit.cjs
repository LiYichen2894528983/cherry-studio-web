'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { gzipSync } = require('node:zlib');

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Append-only JSONL audit trail. Entries are written synchronously so a reveal
 * is never returned unless its audit record is safely on disk. Rotated logs are
 * gzipped, retained for 90 days and capped at 50 MB in total.
 */
function createAuditLog(options = {}) {
  const dir = path.resolve(options.dir || '/data/profile/WebSecurity');
  const maxBytes = Number.isSafeInteger(options.maxBytes) && options.maxBytes > 0 ? options.maxBytes : 10 * 1024 * 1024;
  const totalBytes = Number.isSafeInteger(options.totalBytes) && options.totalBytes > 0 ? options.totalBytes : 50 * 1024 * 1024;
  const retainDays = Number.isFinite(options.retainDays) && options.retainDays > 0 ? options.retainDays : 90;
  const compressAfterDays = Number.isFinite(options.compressAfterDays) && options.compressAfterDays >= 0 ? options.compressAfterDays : 7;
  const now = typeof options.now === 'function' ? options.now : () => new Date();
  const logFile = path.join(dir, 'audit.log');
  let currentDay = '';
  let lastPrune = 0;

  function prepareDir() {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(dir, 0o700); } catch {}
  }

  function rotatedFiles() {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return []; }
    return names.filter((name) => /^audit-\d{4}-\d{2}-\d{2}T[0-9A-Za-z.-]+\.log(?:\.gz)?$/.test(name)).map((name) => {
      const file = path.join(dir, name);
      try { const stat = fs.statSync(file); return { file, name, size: stat.size, mtimeMs: stat.mtimeMs }; }
      catch { return null; }
    }).filter(Boolean);
  }

  function prune() {
    const at = now().getTime();
    lastPrune = at;
    for (const entry of rotatedFiles()) {
      if (entry.name.endsWith('.gz')) continue;
      if (at - entry.mtimeMs < compressAfterDays * DAY_MS) continue;
      try {
        const compressed = entry.file + '.gz';
        fs.writeFileSync(compressed, gzipSync(fs.readFileSync(entry.file)), { mode: 0o600, flag: 'wx' });
        fs.unlinkSync(entry.file);
      } catch (error) {
        if (error?.code !== 'EEXIST') console.warn('[credentials] audit compression failed:', error?.message || error);
      }
    }
    const files = rotatedFiles().sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const entry of files) {
      if (at - entry.mtimeMs > retainDays * DAY_MS) { try { fs.unlinkSync(entry.file); } catch {} }
    }
    let total = 0;
    try { total += fs.statSync(logFile).size; } catch {}
    const remaining = rotatedFiles().sort((a, b) => b.mtimeMs - a.mtimeMs);
    const sizes = new Map(remaining.map((entry) => [entry.file, entry.size]));
    for (const entry of remaining) total += entry.size;
    for (let index = remaining.length - 1; index >= 0 && total > totalBytes; index--) {
      const entry = remaining[index];
      try { fs.unlinkSync(entry.file); total -= sizes.get(entry.file) || 0; } catch {}
    }
  }

  function rotate(at) {
    let exists = false;
    try { exists = fs.statSync(logFile).isFile(); } catch {}
    if (!exists) return;
    const stamp = at.toISOString().replace(/[:]/g, '-').replace(/\.\d+Z$/, 'Z');
    let target = path.join(dir, 'audit-' + stamp + '.log');
    for (let suffix = 1; fs.existsSync(target); suffix++) target = path.join(dir, 'audit-' + stamp + '-' + suffix + '.log');
    fs.renameSync(logFile, target);
  }

  function write(entry) {
    prepareDir();
    const at = now();
    const day = at.toISOString().slice(0, 10);
    const line = JSON.stringify({ at: at.toISOString(), ...entry }) + '\n';
    const bytes = Buffer.byteLength(line);
    let size = 0;
    try { size = fs.statSync(logFile).size; } catch {}
    let rotated = false;
    if (size > 0 && (currentDay && day !== currentDay || size + bytes > maxBytes)) {
      rotate(at);
      rotated = true;
      size = 0;
    }
    currentDay = day;
    fs.appendFileSync(logFile, line, { encoding: 'utf8', mode: 0o600 });
    try { fs.chmodSync(logFile, 0o600); } catch {}
    if (rotated || !lastPrune || at.getTime() - lastPrune > 60 * 60 * 1000) prune();
    return entry;
  }

  function readRecent(limit = 50) {
    const max = Math.max(1, Math.min(200, Number.isSafeInteger(limit) ? limit : 50));
    let text = '';
    try { text = fs.readFileSync(logFile, 'utf8'); } catch { return []; }
    return text.trimEnd().split('\n').slice(-max).filter(Boolean).flatMap((line) => {
      try { return [JSON.parse(line)]; } catch { return []; }
    });
  }

  return { dir, logFile, write, readRecent, prune, _rotatedFiles: rotatedFiles };
}

module.exports = { createAuditLog };
