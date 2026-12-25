'use strict';
const { createReadStream, createWriteStream, promises: fs } = require('node:fs');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');
const { setTimeout: wait } = require('node:timers/promises');
const path = require('node:path');
const { HttpError } = require('./http.cjs');
const { createBackupProgress } = require('./backup-progress.cjs');

function isBackupBusy(error) {
  return [error?.message, error?.cause?.message, error?.diagnostic?.error?.message].some((message) =>
    /BACKUP_ACTIVE_WRITERS|BACKUP_OPERATION_BUSY|active writers|already.*backup/i.test(message || ''));
}

function createBackupActions(profile, invoke) {
  const progress = createBackupProgress();
  async function withBackup(kind, id, operation) {
    return progress.run(kind, id, async () => {
      let folder;
      try {
        const root = path.join(profile(), 'web-backups');
        await fs.mkdir(root, { mode: 0o700, recursive: true });
        folder = await fs.mkdtemp(path.join(root, 'operation-'));
        return await operation(folder);
      } finally {
        if (folder) await fs.rm(folder, { recursive: true, force: true }).catch(() => {});
      }
    });
  }

  async function createArchive(filename, folder) {
    // Skill mirrors and other file writers can finish after a restore's main
    // services become ready. Retry the whole upstream snapshot in that case.
    const backoff = [250, 750, 1500];
    for (let attempt = 0; ; attempt++) {
      try { return await invoke('backup:backup', filename, folder, false); }
      catch (error) {
        const message = String(error?.message || '');
        if (!isBackupBusy(error) && !/data changed while backup|does not match the live database/i.test(message) &&
            !((error?.code === 'ENOENT' || /\bENOENT\b/.test(message)) && /lstat|stat|copyfile/i.test(message))) throw error;
        if (attempt === backoff.length) throw new HttpError(409, '应用仍在整理数据，请稍后重新下载备份。');
        await wait(backoff[attempt]);
      }
    }
  }

  return {
    progress,
    async exportBackup(res, id) {
      await withBackup('backup', id, async (folder) => {
        const filename = 'cherry-studio-' + new Date().toISOString().slice(0, 10) + '.zip';
        const expected = path.join(folder, filename);
        const result = await createArchive(filename, folder);
        const created = typeof result === 'string' ? result : result?.result;
        if (typeof created !== 'string' || path.resolve(created) !== expected) throw new HttpError(500, '官方备份未生成');
        const stat = await fs.lstat(expected);
        if (!stat.isFile()) throw new HttpError(500, '官方备份未生成');
        res.writeHead(200, {
          'Content-Type': 'application/zip', 'Content-Length': stat.size,
          'Content-Disposition': 'attachment; filename="' + filename + '"',
          'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'
        });
        let sent = 0;
        progress.update('download', 0, stat.size);
        const meter = new Transform({ transform(chunk, _encoding, done) {
          sent += chunk.length;
          progress.update('download', sent, stat.size);
          done(null, chunk);
        } });
        await pipeline(createReadStream(expected), meter, res);
      });
    },
    async restoreBackup(req, id) {
      const type = req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
      if (!['application/zip', 'application/x-zip-compressed', 'application/octet-stream'].includes(type)) {
        throw new HttpError(415, '请选择官方 ZIP 备份文件');
      }
      return withBackup('restore', id, async (folder) => {
        const target = path.join(folder, 'restore.zip');
        const storage = await fs.statfs(folder, { bigint: true }).catch(() => null);
        const available = storage ? storage.bavail * storage.bsize : null;
        const declared = req.headers['content-length'];
        if (available !== null && declared && BigInt(declared) > available) {
          throw new HttpError(507, '服务器磁盘空间不足，无法暂存备份');
        }
        let size = 0n;
        progress.update('upload', 0, Number(declared));
        const limit = new Transform({
          transform(bytes, _encoding, done) {
            size += BigInt(bytes.length);
            progress.update('upload', Number(size), Number(declared));
            if (available !== null && size > available) return done(new HttpError(507, '服务器磁盘空间不足，无法暂存备份'));
            done(null, bytes);
          }
        });
        req.setTimeout(60_000, () => req.destroy());
        try {
          await pipeline(req.iterator({ destroyOnReturn: false }), limit, createWriteStream(target, { mode: 0o600, flags: 'wx' }));
        } catch (error) {
          if (error.code === 'ENOSPC') throw new HttpError(507, '服务器磁盘空间不足，无法暂存备份');
          throw error;
        } finally { req.setTimeout(0); }
        if (size < 22n) throw new HttpError(400, 'ZIP 备份文件不完整');
        progress.update('restoring', 0, 100, 'percent', 'preparing');
        // Official restore performs ZIP validation, SQLite migration and atomic promotion at boot.
        try { await invoke('backup:restore', target); }
        catch (error) {
          if (isBackupBusy(error)) throw new HttpError(409, '请等待对话或备份任务完成后重试恢复。');
          const details = typeof error?.message === 'string' ? error.message : '';
          if (/newer version|database is ahead/i.test(details)) throw new HttpError(409, '此备份来自较新的 Cherry Studio。请先升级接收端。');
          if (/unsupported (?:v1 backup|backup version)/i.test(details)) {
            throw new HttpError(400, '源文件格式较旧。请用 Cherry Studio v2 升级数据后重新导出 ZIP。');
          }
          throw new HttpError(400, '官方恢复校验失败。请检查备份格式、版本和存储空间。');
        }
      });
    },
    async remoteBackup(ch, config, id) {
      const kind = ch.includes('restore') ? 'remote-restore' : 'remote-backup';
      return progress.run(kind, id, async () => {
        progress.update(kind === 'remote-restore' ? 'remote-download' : 'creating', 0, null);
        try { return await invoke(ch, config); }
        catch (error) {
          if (isBackupBusy(error)) throw new HttpError(409, '已有备份或恢复任务正在运行');
          throw new HttpError(502, '远程备份或恢复失败，请检查存储连接、文件及服务器空间。');
        }
      });
    }
  };
}

module.exports = { createBackupActions };
