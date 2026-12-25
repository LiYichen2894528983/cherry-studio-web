'use strict';

// Web retention treats every cherry-studio backup in the configured bucket/root
// as one pool, regardless of which hostname/device suffix produced it. Other
// objects in the bucket are never counted or deleted.
const BACKUP_FILE = /^cherry-studio\..+\.zip$/;
const MAX_RETENTION_LIMIT = 100000;

function parseRetentionLimit(value) {
  if (value === undefined || value === null || value === '') return 0;
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_RETENTION_LIMIT) return null;
  return value;
}

function modifiedTime(file) {
  const value = Date.parse(file?.modifiedTime);
  return Number.isFinite(value) ? value : 0;
}

function selectBackupsToDelete(files, limit) {
  if (!Array.isArray(files) || !Number.isSafeInteger(limit) || limit <= 0) return [];
  return files
    .filter((file) => typeof file?.fileName === 'string' && BACKUP_FILE.test(file.fileName))
    .sort((left, right) => modifiedTime(right) - modifiedTime(left) || right.fileName.localeCompare(left.fileName))
    .slice(limit)
    .map((file) => file.fileName);
}

async function enforceRetention({ listFiles, deleteFile, maxBackups, logger = {}, attempts = 3, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  const limit = parseRetentionLimit(maxBackups);
  if (limit === null) {
    logger.warn?.('[s3-retention] invalid max backups value; cleanup skipped', { maxBackups });
    return { limit: null, deleted: [], remaining: null, skipped: true };
  }
  if (limit === 0) return { limit: 0, deleted: [], remaining: null, skipped: false };
  const files = await listFiles();
  if (!Array.isArray(files)) throw new Error('S3 backup list did not return an array');
  const expired = selectBackupsToDelete(files, limit);
  const deleted = [];
  for (const fileName of expired) {
    let lastError;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        await deleteFile(fileName);
        lastError = null;
        deleted.push(fileName);
        break;
      } catch (error) {
        lastError = error;
        if (attempt < attempts) await wait(attempt * 500);
      }
    }
    if (lastError) {
      const error = new Error(`Failed to delete old S3 backup ${fileName}: ${lastError.message || lastError}`);
      error.cause = lastError;
      error.deleted = deleted;
      throw error;
    }
  }
  if (deleted.length) logger.info?.('[s3-retention] removed old backups', { deleted, limit });
  const total = files.filter((file) => typeof file?.fileName === 'string' && BACKUP_FILE.test(file.fileName)).length;
  return { limit, deleted, remaining: total - deleted.length, skipped: false };
}

module.exports = { BACKUP_FILE, MAX_RETENTION_LIMIT, parseRetentionLimit, selectBackupsToDelete, enforceRetention };
