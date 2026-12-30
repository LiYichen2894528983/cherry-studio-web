'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { normalizeCacheSync, createUnreadSharedCache, isIgnoredUnreadCacheSync, UNREAD_PREFIX, STATUS_PREFIX } = require('../src/web-cache-sync.cjs');

const root = path.join(__dirname, '..');

test('cache sync accepts only shared unread read-markers', () => {
  assert.equal(normalizeCacheSync({ type: 'persist', key: UNREAD_PREFIX + 't1', value: 1 }), null);
  assert.equal(normalizeCacheSync({ type: 'shared', key: 'topic.stream.statuses.t1', value: 1 }), null);
  assert.equal(normalizeCacheSync({ type: 'shared', key: UNREAD_PREFIX + 'bad/id', value: 1 }), null);
  assert.equal(normalizeCacheSync({ type: 'shared', key: UNREAD_PREFIX + 't1', value: 'not-a-time' }), null);
  assert.equal(normalizeCacheSync({ type: 'shared', key: UNREAD_PREFIX + 't1', value: Infinity }), null);
  assert.deepEqual(normalizeCacheSync({ type: 'shared', key: UNREAD_PREFIX + 't1', value: 1798368737154 }), {
    type: 'shared', key: UNREAD_PREFIX + 't1', value: 1798368737154
  });
  assert.equal(normalizeCacheSync({ type: 'shared', key: UNREAD_PREFIX + 't1', value: null }), null);
  assert.equal(isIgnoredUnreadCacheSync({ type: 'shared', key: UNREAD_PREFIX + 't1', value: null }), true);
  assert.equal(isIgnoredUnreadCacheSync({ type: 'shared', key: UNREAD_PREFIX + 't1', value: undefined }), true);
  assert.equal(isIgnoredUnreadCacheSync({ type: 'shared', key: UNREAD_PREFIX + 't1', value: 123 }), false);
  assert.equal(isIgnoredUnreadCacheSync({ type: 'shared', key: 'topic.stream.statuses.t1', value: null }), false);
});

test('legacy completed topics are seeded as read once and later completions stay unread', () => {
  const cache = createUnreadSharedCache();
  const shared = {
    [STATUS_PREFIX + 't1']: { value: { status: 'done', lastCompletedAt: 101 } },
    [STATUS_PREFIX + 't2']: { value: { status: 'done', lastCompletedAt: 202 } },
    [STATUS_PREFIX + 't3']: { value: { status: 'streaming', lastCompletedAt: 303 } },
    [UNREAD_PREFIX + 't2']: { value: 50 }
  };
  cache.seedFromShared(shared);
  const merged = cache.merge(shared);
  assert.equal(merged[UNREAD_PREFIX + 't1'].value, 101, 'legacy finished topic without seen state gets the migration marker');
  assert.equal(merged[UNREAD_PREFIX + 't2'].value, 50, 'existing read state is not overwritten');
  assert.equal(merged[UNREAD_PREFIX + 't3'], undefined, 'live streams are not marked read');

  // A topic that completes after the one-time migration must stay unread until marked seen.
  shared[STATUS_PREFIX + 't4'] = { value: { status: 'done', lastCompletedAt: 404 } };
  cache.seedFromShared(shared);
  const mergedAgain = cache.merge(shared);
  assert.equal(mergedAgain[UNREAD_PREFIX + 't1'].value, 101);
  assert.equal(mergedAgain[UNREAD_PREFIX + 't4'], undefined);
  assert.equal(mergedAgain[STATUS_PREFIX + 't4'].value.status, 'done');
});

test('renderer markSeen writes update the overlay and merge into subsequent shared-cache snapshots', () => {
  const cache = createUnreadSharedCache();
  const shared = { [STATUS_PREFIX + 't1']: { value: { status: 'done', lastCompletedAt: 500 } } };
  cache.seedFromShared(shared);
  const marker = { type: 'shared', key: UNREAD_PREFIX + 't1', value: 500 };
  assert.equal(cache.apply({ ...marker, value: 600 }).value, 600);
  assert.equal(cache.apply({ ...marker, value: 500 }).value, 500);
  assert.equal(cache.merge(shared)[UNREAD_PREFIX + 't1'].value, 500);
  assert.equal(cache.merge(shared)[STATUS_PREFIX + 't1'].value.lastCompletedAt, 500);
  assert.equal(cache.apply({ ...marker, value: 700 }).value, 700);
  assert.equal(cache.merge({})[UNREAD_PREFIX + 't1'].value, 700);
  assert.equal(cache.apply({ ...marker, value: null }), null, 'default null writes are ignored');
  assert.equal(cache.merge(shared)[UNREAD_PREFIX + 't1'].value, 700);
});

test('Web preload forwards cache:sync and adapter owns the read-marker overlay', () => {
  const preload = fs.readFileSync(path.join(root, 'public/preload.js'), 'utf8');
  assert.match(preload, /if \(ch !== 'cache:sync' \|\| args\.length !== 1\) return;/);
  assert.match(preload, /typeof entry\.value === 'number' && Number\.isFinite\(entry\.value\)/);
  assert.match(preload, /void rpc\('cache:sync', args\)\.catch/);
  const adapter = fs.readFileSync(path.join(root, 'src/electron-adapter.cjs'), 'utf8');
  assert.match(adapter, /const unreadSharedCache = createUnreadSharedCache\(\);/);
  assert.match(adapter, /unreadSharedCache\.seedFromShared\(cache\)/);
  assert.match(adapter, /ch === 'cache:sync' && args\.length === 1/);
  assert.match(adapter, /if \(isIgnoredUnreadCacheSync\(input\)\) return pack\(true\);/);
  assert.match(adapter, /sendEvent\('cache:sync', pack\(\[entry\]\)\)/);
});
