'use strict';

// The renderer persists "this completed chat has been read" in the shared cache
// under topic.stream.last_seen_completion.<topicId>. Electron delivers those
// updates over ipcRenderer.send('cache:sync'); the Web preload has no direct
// IPC, so the adapter keeps a small shared-cache overlay and forwards changes
// over the WebSocket. Only this unread marker is accepted here.

const UNREAD_PREFIX = 'topic.stream.last_seen_completion.';
const STATUS_PREFIX = 'topic.stream.statuses.';
const TOPIC_ID = /^[A-Za-z0-9:_-]{1,200}$/;

function isFiniteTimestamp(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function isUnreadCacheEntry(entry) {
  return Boolean(entry && entry.type === 'shared' && typeof entry.key === 'string' && entry.key.startsWith(UNREAD_PREFIX) &&
    TOPIC_ID.test(entry.key.slice(UNREAD_PREFIX.length)));
}

// Renderer hooks initialize an unseen key to null on first mount. That is not a
// user-cleared read marker; ignore it so it can never overwrite persisted seen
// state (or the one-time legacy migration) during startup.
function isIgnoredUnreadCacheSync(entry) {
  return isUnreadCacheEntry(entry) && (entry.value === null || entry.value === undefined);
}

function normalizeCacheSync(entry) {
  if (!isUnreadCacheEntry(entry)) return null;
  if (!isFiniteTimestamp(entry.value)) return null;
  if (entry.expireAt !== undefined && entry.expireAt !== null && !isFiniteTimestamp(entry.expireAt)) return null;
  const clean = { type: 'shared', key: entry.key, value: entry.value };
  if (isFiniteTimestamp(entry.expireAt)) clean.expireAt = entry.expireAt;
  return clean;
}

function createUnreadSharedCache() {
  const entries = new Map();
  let seeded = false;

  // One-time migration for existing read state that was lost on earlier Web
  // versions: mark already-finished topics as read so stale green dots vanish
  // on the first refresh. Topics that finish after this migration start with no
  // read marker and therefore still become unread until the user opens them.
  function seedFromShared(shared) {
    if (seeded) return;
    seeded = true;
    for (const [key, record] of Object.entries(shared || {})) {
      if (!key.startsWith(STATUS_PREFIX)) continue;
      const topicId = key.slice(STATUS_PREFIX.length);
      if (!TOPIC_ID.test(topicId)) continue;
      const status = record && typeof record === 'object' && 'value' in record ? record.value : record;
      if (!status || status.status !== 'done' || !isFiniteTimestamp(status.lastCompletedAt)) continue;
      const readKey = UNREAD_PREFIX + topicId;
      const existingRead = entries.get(readKey)?.value ?? shared?.[readKey]?.value;
      if (isFiniteTimestamp(existingRead)) continue;
      entries.set(readKey, { value: status.lastCompletedAt });
    }
  }

  function apply(entry) {
    const clean = normalizeCacheSync(entry);
    if (!clean) return null;
    entries.set(clean.key, clean.expireAt === undefined ? { value: clean.value } : { value: clean.value, expireAt: clean.expireAt });
    return clean;
  }

  function merge(shared) {
    const now = Date.now();
    const merged = { ...(shared || {}) };
    for (const [key, record] of entries) {
      if (record.expireAt !== undefined && record.expireAt <= now) { entries.delete(key); continue; }
      merged[key] = record.expireAt === undefined ? { value: record.value } : { value: record.value, expireAt: record.expireAt };
    }
    return merged;
  }

  return { seedFromShared, apply, merge, entries };
}

module.exports = { UNREAD_PREFIX, STATUS_PREFIX, isUnreadCacheEntry, isIgnoredUnreadCacheSync, normalizeCacheSync, createUnreadSharedCache };
