'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { parseRetentionLimit, selectBackupsToDelete, enforceRetention } = require('../src/s3-retention.cjs');

const files = [
  { fileName: 'cherry-studio.20261222233144.browser.Web.zip', modifiedTime: '2026-12-22T15:40:35.712Z' },
  { fileName: 'cherry-studio.20261222103012367.LiYichen.windows.zip', modifiedTime: '2026-12-22T02:31:47.750Z' },
  { fileName: 'cherry-studio.20261221234409761.LiYichen.windows.zip', modifiedTime: '2026-12-21T15:46:04.209Z' },
  { fileName: 'cherry-studio.20261221002343617.LiYichen.windows.zip', modifiedTime: '2026-12-20T16:25:08.701Z' },
  { fileName: 'unrelated.zip', modifiedTime: '2026-12-22T16:00:00.000Z' },
  { fileName: 'cherry-studio.notes.txt', modifiedTime: '2026-12-22T16:00:00.000Z' }
];

test('retention limit parsing accepts integers and numeric settings strings', () => {
  assert.equal(parseRetentionLimit(3), 3);
  assert.equal(parseRetentionLimit('3'), 3);
  assert.equal(parseRetentionLimit('0'), 0);
  assert.equal(parseRetentionLimit(0), 0);
  assert.equal(parseRetentionLimit(undefined), 0);
  assert.equal(parseRetentionLimit(''), 0);
  for (const invalid of ['-1', '1.5', '3px', -1, 1.5, true, {}, 100001]) assert.equal(parseRetentionLimit(invalid), null, String(invalid));
});

test('all Web and desktop cherry-studio backups share one newest-first retention pool', () => {
  assert.deepEqual(selectBackupsToDelete(files, 3), ['cherry-studio.20261221002343617.LiYichen.windows.zip']);
  assert.deepEqual(selectBackupsToDelete(files, 2), [
    'cherry-studio.20261221234409761.LiYichen.windows.zip',
    'cherry-studio.20261221002343617.LiYichen.windows.zip'
  ]);
  assert.deepEqual(selectBackupsToDelete(files, 10), []);
  assert.deepEqual(selectBackupsToDelete(files, 0), []);
  assert.deepEqual(selectBackupsToDelete(files, 1).includes('unrelated.zip'), false);
  assert.deepEqual(selectBackupsToDelete(files, 1).includes('cherry-studio.notes.txt'), false);
});

test('tie-breaking is deterministic and malformed list entries are ignored', () => {
  const sameTime = '2026-12-22T10:00:00.000Z';
  const tied = [
    { fileName: 'cherry-studio.20261222100000000.hostA.linux.zip', modifiedTime: sameTime },
    { fileName: 'cherry-studio.20261222100000001.hostA.linux.zip', modifiedTime: sameTime },
    { fileName: null, modifiedTime: sameTime },
    null
  ];
  assert.deepEqual(selectBackupsToDelete(tied, 1), ['cherry-studio.20261222100000000.hostA.linux.zip']);
});

test('enforcement keeps the newest N total backups and deletes the rest of the matching pool', async () => {
  const deleted = [];
  const logs = [];
  const result = await enforceRetention({
    listFiles: async () => files,
    deleteFile: async (name) => { deleted.push(name); },
    maxBackups: '3',
    logger: { info: (...args) => logs.push(args), warn: (...args) => logs.push(args) }
  });
  assert.deepEqual(deleted, ['cherry-studio.20261221002343617.LiYichen.windows.zip']);
  assert.deepEqual(result, { limit: 3, deleted, remaining: 3, skipped: false });
  assert.equal(logs.length, 1);
});

test('zero means unlimited and invalid limits skip all deletion', async () => {
  let called = 0;
  const result = await enforceRetention({
    listFiles: async () => { called += 1; return files; },
    deleteFile: async () => { throw new Error('must not delete'); },
    maxBackups: 0
  });
  assert.equal(called, 0);
  assert.deepEqual(result, { limit: 0, deleted: [], remaining: null, skipped: false });
  const invalid = await enforceRetention({
    listFiles: async () => { called += 1; return files; },
    deleteFile: async () => { throw new Error('must not delete'); },
    maxBackups: 'bogus',
    logger: { warn() {} }
  });
  assert.equal(called, 0);
  assert.equal(invalid.skipped, true);
  assert.deepEqual(invalid.deleted, []);
});

test('deletion retries transient failures and reports persistent cleanup errors after deleting what it could', async () => {
  const attempts = new Map();
  const waits = [];
  const result = await enforceRetention({
    listFiles: async () => files,
    deleteFile: async (name) => {
      const count = (attempts.get(name) || 0) + 1;
      attempts.set(name, count);
      if (count < 2) throw new Error('temporary network error');
    },
    maxBackups: 2,
    wait: async (ms) => { waits.push(ms); },
    logger: { info() {} }
  });
  assert.equal(result.deleted.length, 2);
  assert.deepEqual(waits, [500, 500]);

  const persistentAttempts = [];
  await assert.rejects(enforceRetention({
    listFiles: async () => files,
    deleteFile: async (name) => {
      persistentAttempts.push(name);
      if (!name.includes('.20261221002343617.')) return;
      throw new Error('persistent error');
    },
    maxBackups: 2,
    wait: async () => {},
    logger: { info() {} }
  }), (error) => error.message.includes('cherry-studio.20261221002343617.LiYichen.windows.zip')
    && error.deleted.length === 1 && error.deleted[0].includes('.20261221234409761.'));
  assert.equal(persistentAttempts.filter((name) => name.includes('.20261221002343617.')).length, 3);
});

test('listing failures abort without attempting deletion', async () => {
  let deletes = 0;
  await assert.rejects(enforceRetention({
    listFiles: async () => { throw new Error('S3 unavailable'); },
    deleteFile: async () => { deletes += 1; },
    maxBackups: 1
  }), /S3 unavailable/);
  assert.equal(deletes, 0);
});
