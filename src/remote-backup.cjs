'use strict';
const { HttpError } = require('./http.cjs');

const MASK = '••••••••';
const sensitive = new Set(['data.backup.s3.access_key_id', 'data.backup.s3.secret_access_key', 'data.backup.webdav.pass']);
const backupPreference = /^data\.backup\.(?:s3\.(?:endpoint|region|bucket|access_key_id|secret_access_key|root|auto_sync|skip_backup_file|sync_interval|sync_start|max_backups)|webdav\.(?:host|user|pass|path|auto_sync|skip_backup_file|sync_interval|sync_start|max_backups|disable_stream|allow_self_signed_tls)|general\.skip_backup_file)$/;
const remoteCommands = new Set([
  'backup:backupToS3', 'backup:restoreFromS3', 'backup:listS3Files', 'backup:deleteS3File',
  'backup:backupToWebdav', 'backup:restoreFromWebdav', 'backup:listWebdavFiles', 'backup:deleteWebdavFile', 'backup:checkConnection'
]);
const longCommands = new Set(['backup:backupToS3', 'backup:restoreFromS3', 'backup:backupToWebdav', 'backup:restoreFromWebdav']);

function isPlaceholderCredential(value) {
  return typeof value === 'string' && value.length > 0 && /^•+$/.test(value);
}

// Earlier builds echoed the mask back into editable credential inputs, which
// could store "••••••••" or "••••••••<new text>" as the real value. Strip only
// the leading placeholder run; real credentials are preserved byte-for-byte.
function normalizeStoredCredential(value) {
  return typeof value === 'string' && value.startsWith('•') ? value.replace(/^•+/, '') : value;
}

function maskPreference(key, value) {
  if (!sensitive.has(key) || !value) return value;
  const actual = normalizeStoredCredential(value);
  return actual ? MASK : '';
}

// A masked credential is echoed only through explicit reads. Broadcasting it
// on preference:changed would overwrite the value currently being typed in an
// editable S3/WebDAV credential field with the mask placeholder.
function shouldBroadcastPreference(key) {
  return !sensitive.has(key);
}

// Null means "the displayed mask was left unchanged, keep the stored value".
// Any other bullet-prefixed value is the user editing on top of the masked
// display; only the newly entered text after the placeholder is a credential.
function resolveCredentialInput(value) {
  if (value === MASK) return null;
  return normalizeStoredCredential(value);
}

function backupCount(value) {
  if (value === undefined || value === null || value === '') return 0;
  if (typeof value === 'string' && /^[0-9]+$/.test(value)) value = Number(value);
  if (!Number.isSafeInteger(value) || value < 0 || value > 100000) invalid();
  return value;
}

function maskPreferences(values) {
  return Object.fromEntries(Object.entries(values || {}).map(([key, value]) => [key, maskPreference(key, value)]));
}

function invalid() { throw new HttpError(400, '远程备份配置或文件名无效'); }

function string(value, required = false, max = 2048) {
  if (value === undefined && !required) return '';
  if (typeof value !== 'string' || value.length > max || (required && !value.trim()) || /[\x00-\x1f\x7f]/.test(value)) invalid();
  return value;
}

function endpoint(value) {
  const address = string(value, true);
  let url;
  try { url = new URL(address); } catch { invalid(); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) invalid();
  return address;
}

function fileName(value, nested = false) {
  const name = string(value, true, 1024);
  if (!name.toLowerCase().endsWith('.zip') || /[\\:*?"<>|]/.test(name) ||
      name.split('/').some((part) => !part || part === '.' || part === '..' || /[. ]$/.test(part)) || (!nested && name.includes('/'))) invalid();
  return name;
}

async function credential(value, key, getPreference) {
  const actual = normalizeStoredCredential(value === MASK ? await getPreference(key) : value);
  return string(isPlaceholderCredential(actual) ? '' : actual);
}

async function prepareRemoteCommand(ch, args, getPreference) {
  if (!remoteCommands.has(ch)) invalid();
  const deleting = ch.startsWith('backup:delete');
  const input = args[deleting ? 1 : 0];
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid();
  const s3 = ch.endsWith('S3') || ch.includes('S3File');
  let config;
  if (s3) {
    config = {
      endpoint: endpoint(input.endpoint), region: string(input.region, true, 128), bucket: string(input.bucket, true, 255),
      root: string(input.root),
      accessKeyId: await credential(input.accessKeyId, 'data.backup.s3.access_key_id', getPreference),
      secretAccessKey: await credential(input.secretAccessKey, 'data.backup.s3.secret_access_key', getPreference)
    };
    if (!config.accessKeyId || !config.secretAccessKey) invalid();
  } else {
    config = {
      webdavHost: endpoint(input.webdavHost), webdavUser: string(input.webdavUser),
      webdavPass: await credential(input.webdavPass, 'data.backup.webdav.pass', getPreference),
      webdavPath: string(input.webdavPath), disableStream: input.disableStream === true,
      allowSelfSignedTls: input.allowSelfSignedTls === true
    };
  }
  config.maxBackups = backupCount(input.maxBackups);
  config.skipBackupFile = input.skipBackupFile === true;
  if (input.fileName) config.fileName = fileName(input.fileName, ch.includes('restore'));
  return deleting ? [fileName(args[0], true), config] : [config];
}

module.exports = { MASK, sensitive, backupPreference, remoteCommands, longCommands, maskPreference, maskPreferences, prepareRemoteCommand,
  isPlaceholderCredential, normalizeStoredCredential, shouldBroadcastPreference, resolveCredentialInput, backupCount };
