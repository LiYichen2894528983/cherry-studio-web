'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { mkdtemp, rm, readFile, stat } = require('node:fs/promises');

const { CHECK_INTERVAL_MS, KICK_DELAY_MS, createAutoArchive, selectCandidates } = require('../src/auto-archive.cjs');

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 22, 12, 0, 0);
const topic = (id, daysAgo) => ({ id, lastActivityAt: new Date(NOW - daysAgo * DAY).toISOString() });

function fakeTimers() {
  let nextId = 1;
  const timers = new Map();
  return {
    timers,
    setTimeoutFn(fn, ms) {
      const id = nextId++;
      timers.set(id, { fn, ms });
      return { id, unref() {} };
    },
    clearTimeoutFn(timer) {
      timers.delete(timer.id);
    },
    fireAll() {
      for (const [id, timer] of [...timers]) {
        timers.delete(id);
        timer.fn();
      }
    }
  };
}

async function fixture(t, overrides = {}) {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'cherry-auto-archive-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const archived = [];
  const topicsRef = { current: [] };
  const pinnedRef = { current: [] };
  const timers = fakeTimers();
  const service = createAutoArchive({
    folder,
    now: () => NOW,
    ...timers,
    listTopics: async () => topicsRef.current,
    listPinnedTopicIds: async () => pinnedRef.current,
    archiveTopic: async (id) => {
      if (overrides.onArchive) return overrides.onArchive(id);
      archived.push(id);
      return { ok: true };
    },
    logger: { warn() {}, error() {} }
  });
  t.after(() => service.close());
  return { folder, service, archived, topicsRef, pinnedRef, timers };
}

test('candidate selection archives only old unprotected and unpinned topics', () => {
  const topics = [topic('old', 40), topic('boundary', 30), topic('fresh', 29), topic('pinned-old', 90), topic('exempt-old', 60), { id: 'broken', lastActivityAt: 'not-a-date' }];
  const { candidates, skipped } = selectCandidates({
    topics,
    pinnedTopicIds: ['pinned-old'],
    protectedTopicIds: ['exempt-old'],
    idleDays: 30,
    now: NOW
  });
  assert.deepEqual(candidates.map((item) => item.id), ['old', 'boundary']);
  assert.deepEqual(skipped, { pinned: 1, protected: 1, recent: 1, invalid: 1 });
});

test('settings validation persists only supported idle ranges and re-arms the scheduler', async (t) => {
  const { folder, service, timers } = await fixture(t);
  assert.equal(service.status().enabled, false);
  assert.equal(service.status().nextRunAt, null);
  assert.throws(() => service.save({ enabled: true, idleDays: 0 }), { status: 400 });
  assert.throws(() => service.save({ enabled: true, idleDays: 1.5 }), { status: 400 });
  assert.throws(() => service.save({ enabled: 'yes', idleDays: 30 }), { status: 400 });
  const status = service.save({ enabled: true, idleDays: '14' });
  assert.equal(status.enabled, true);
  assert.equal(status.idleDays, 14);
  assert.equal(status.nextRunAt, NOW + KICK_DELAY_MS);
  assert.equal(timers.timers.size, 1);
  const stored = JSON.parse(await readFile(path.join(folder, 'auto-archive.json'), 'utf8'));
  assert.equal(stored.idleDays, 14);
  assert.equal(stored.enabled, true);
  assert.equal((await stat(path.join(folder, 'auto-archive.json'))).mode & 0o077, 0);
});

test('run archives eligible topics, skips pinned and exempted ones, and tolerates busy topics', async (t) => {
  const busy = '22222222-2222-4222-8222-222222222222';
  const { service, archived, topicsRef, pinnedRef } = await fixture(t, {
    onArchive: async (id) => id === busy ? { ok: false, code: 'TRASH_TOPIC_BUSY' } : (archived.push(id), { ok: true })
  });
  service.save({ enabled: true, idleDays: 30 });
  service.setProtected('exempt', true);
  assert.equal(service.status().protectedCount, 1);
  topicsRef.current = [
    { id: 'old-1', lastActivityAt: new Date(NOW - 31 * DAY).toISOString() },
    { id: 'old-2', lastActivityAt: new Date(NOW - 40 * DAY).toISOString() },
    { id: busy, lastActivityAt: new Date(NOW - 50 * DAY).toISOString() },
    { id: 'exempt', lastActivityAt: new Date(NOW - 90 * DAY).toISOString() },
    { id: 'pinned', lastActivityAt: new Date(NOW - 90 * DAY).toISOString() },
    { id: 'recent', lastActivityAt: new Date(NOW - 5 * DAY).toISOString() }
  ];
  pinnedRef.current = ['pinned'];
  const status = await service.runNow();
  assert.deepEqual(archived.sort(), ['old-1', 'old-2']);
  assert.equal(status.lastArchivedCount, 2);
  assert.equal(status.lastEligibleCount, 3);
  assert.equal(status.lastScannedCount, 6);
  assert.equal(status.lastBusyCount, 1);
  assert.equal(status.lastFailedCount, 0);
  assert.equal(status.running, false);
  // The live pin list is reflected as automatic exemption without adding pinned
  // topics to the manually persisted exemption list.
  assert.deepEqual(status.pinnedTopicIds, ['pinned']);
  assert.deepEqual(status.protectedTopicIds, ['exempt', 'pinned']);
  assert.deepEqual(status.manualProtectedTopicIds, ['exempt']);
  assert.equal(status.protectedCount, 2);
  assert.equal(status.pinnedAutoProtectedCount, 1);
  // After a completed run the next check is one interval later (not another kick delay).
  assert.equal(status.nextRunAt, NOW + CHECK_INTERVAL_MS);
});

test('run does not archive anything if reading pinned topics fails', async (t) => {
  const { service, archived, topicsRef, pinnedRef } = await fixture(t);
  service.save({ enabled: true, idleDays: 1 });
  topicsRef.current = [topic('old', 5)];
  pinnedRef.current = null;
  // The service validates the list type returned by the adapter callback.
  await assert.rejects(service.runNow(), { status: 502 });
  assert.deepEqual(archived, []);
  assert.match(service.status().lastError, /置顶/);
});

test('protection toggles are validated, persisted, and remove entries', async (t) => {
  const { folder, service } = await fixture(t);
  assert.throws(() => service.setProtected('../bad', true), { status: 400 });
  assert.throws(() => service.setProtected('topic-1', 'yes'), { status: 400 });
  service.setProtected('topic-1', true);
  service.setProtected('topic-1', true);
  assert.deepEqual(service.status().protectedTopicIds, ['topic-1']);
  const stored = JSON.parse(await readFile(path.join(folder, 'auto-archive.json'), 'utf8'));
  assert.deepEqual(stored.protectedTopicIds, ['topic-1']);
  const result = service.setProtected('topic-1', false);
  assert.equal(result.protected, false);
  assert.deepEqual(service.status().protectedTopicIds, []);
});

test('pinned topics are automatically exempt while pins stay separate from manual exemptions', async (t) => {
  const { folder, service } = await fixture(t);
  service.setPinnedTopics(['pin-1', 'pin-1', 'bad id', '../bad']);
  let status = service.status();
  assert.deepEqual(status.pinnedTopicIds, ['pin-1']);
  assert.deepEqual(status.manualProtectedTopicIds, []);
  assert.deepEqual(status.protectedTopicIds, ['pin-1']);
  assert.equal(status.protectedCount, 1);
  assert.equal(status.pinnedAutoProtectedCount, 1);
  assert.equal(status.manualProtectedCount, 0);
  assert.equal(fs.existsSync(path.join(folder, 'auto-archive.json')), false, 'pin sync must not write the manual settings file');

  service.setProtected('manual-1', true);
  status = service.status();
  assert.deepEqual(status.manualProtectedTopicIds, ['manual-1']);
  assert.deepEqual(status.pinnedTopicIds, ['pin-1']);
  assert.deepEqual(status.protectedTopicIds, ['manual-1', 'pin-1']);
  assert.equal(status.pinnedAutoProtectedCount, 1);
  assert.equal(status.manualProtectedCount, 1);
  assert.equal(status.protectedCount, 2);
  const stored = JSON.parse(await readFile(path.join(folder, 'auto-archive.json'), 'utf8'));
  assert.deepEqual(stored.protectedTopicIds, ['manual-1'], 'pin-derived exemptions stay derived, not persisted manually');

  // A pinned topic cannot be manually unprotected until it is unpinned.
  assert.throws(() => service.setProtected('pin-1', false), { status: 409, message: /置顶/ });
  assert.deepEqual(service.status().protectedTopicIds, ['manual-1', 'pin-1']);

  // Unpinning removes only the automatic protection; manual exemption survives.
  service.setPinnedTopics([]);
  status = service.status();
  assert.deepEqual(status.pinnedTopicIds, []);
  assert.deepEqual(status.manualProtectedTopicIds, ['manual-1']);
  assert.deepEqual(status.protectedTopicIds, ['manual-1']);
  assert.equal(status.pinnedAutoProtectedCount, 0);

  // A manual exemption that was already present remains a single entry when pinned later.
  service.setPinnedTopics(['manual-1']);
  status = service.status();
  assert.deepEqual(status.protectedTopicIds, ['manual-1']);
  assert.equal(status.pinnedAutoProtectedCount, 0);
  assert.equal(status.manualProtectedCount, 1);
  service.setPinnedTopics(['manual-1', 'pin-2']);
  status = service.status();
  assert.deepEqual(status.protectedTopicIds, ['manual-1', 'pin-2']);
  assert.equal(status.pinnedAutoProtectedCount, 1);
  const result = service.setProtected('pin-2', true);
  assert.equal(result.protected, true);
  assert.deepEqual(result.manualProtectedTopicIds, ['manual-1', 'pin-2']);
  service.setPinnedTopics([]);
  assert.deepEqual(service.status().protectedTopicIds, ['manual-1', 'pin-2']);
});

test('a topic exempted during a scan is skipped before archive', async (t) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const first = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const second = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const archived = [];
  const folder = await mkdtemp(path.join(os.tmpdir(), 'cherry-auto-archive-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  let scan;
  const service = createAutoArchive({
    folder, now: () => NOW, ...fakeTimers(),
    listTopics: async () => [topic(first, 90), topic(second, 90)],
    listPinnedTopicIds: async () => [],
    archiveTopic: async (id) => {
      if (id === first) await gate;
      archived.push(id);
      return { ok: true };
    },
    logger: { warn() {}, error() {} }
  });
  t.after(() => service.close());
  scan = service.runNow();
  await new Promise((resolve) => setImmediate(resolve));
  service.setProtected(second, true);
  release();
  const status = await scan;
  assert.deepEqual(archived, [first]);
  assert.equal(status.lastArchivedCount, 1);
});

test('a topic pinned during a scan is skipped before archive', async (t) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const first = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const second = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const archived = [];
  const folder = await mkdtemp(path.join(os.tmpdir(), 'cherry-auto-archive-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const service = createAutoArchive({
    folder, now: () => NOW, ...fakeTimers(),
    listTopics: async () => [topic(first, 90), topic(second, 90)],
    listPinnedTopicIds: async () => [],
    archiveTopic: async (id) => {
      if (id === first) await gate;
      archived.push(id);
      return { ok: true };
    },
    logger: { warn() {}, error() {} }
  });
  t.after(() => service.close());
  const scan = service.runNow();
  await new Promise((resolve) => setImmediate(resolve));
  service.setPinnedTopics([second]);
  release();
  const status = await scan;
  assert.deepEqual(archived, [first]);
  assert.equal(status.lastArchivedCount, 1);
  assert.deepEqual(status.protectedTopicIds, [second]);
});

test('scheduled timer runs only when enabled and stops when disabled', async (t) => {
  const { service, archived, topicsRef, timers } = await fixture(t);
  topicsRef.current = [topic('old', 60)];
  service.save({ enabled: true, idleDays: 30 });
  assert.equal(timers.timers.size, 1);
  timers.fireAll();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(archived, ['old']);
  assert.equal(timers.timers.size, 1);
  service.save({ enabled: false, idleDays: 30 });
  assert.equal(timers.timers.size, 0);
  assert.equal(service.status().nextRunAt, null);
});

test('corrupt settings files fall back to safe disabled defaults', async (t) => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'cherry-auto-archive-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  fs.writeFileSync(path.join(folder, 'auto-archive.json'), '{bad json');
  const service = createAutoArchive({
    folder, now: () => NOW, ...fakeTimers(),
    listTopics: async () => [], listPinnedTopicIds: async () => [], archiveTopic: async () => ({ ok: true }),
    logger: { warn() {}, error() {} }
  });
  t.after(() => service.close());
  assert.equal(service.status().enabled, false);
  assert.equal(service.status().idleDays, 30);
  assert.deepEqual(service.status().protectedTopicIds, []);
});
