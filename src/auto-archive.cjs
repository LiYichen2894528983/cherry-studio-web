'use strict';

const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { HttpError } = require('./http.cjs');

const STORE_VERSION = 1;
const CHECK_INTERVAL_MS = 60 * 60 * 1000;
const KICK_DELAY_MS = 15 * 1000;
const DEFAULT_IDLE_DAYS = 30;
const MIN_IDLE_DAYS = 1;
const MAX_IDLE_DAYS = 3650;
const MAX_PROTECTED_TOPICS = 5000;
const DAY_MS = 24 * 60 * 60 * 1000;
const TOPIC_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/;
const FILE_NAME = 'auto-archive.json';

function validTopicId(value) {
  return typeof value === 'string' && TOPIC_ID.test(value);
}

function validIdleDays(value) {
  return Number.isInteger(value) && value >= MIN_IDLE_DAYS && value <= MAX_IDLE_DAYS;
}

function safeCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function safeTimestamp(value) {
  return Number.isFinite(value) && value > 0 ? value : null;
}

function normalizeState(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const protectedIds = Array.isArray(source.protectedTopicIds)
    ? [...new Set(source.protectedTopicIds.filter(validTopicId))].slice(0, MAX_PROTECTED_TOPICS)
    : [];
  return {
    version: STORE_VERSION,
    enabled: source.enabled === true,
    idleDays: validIdleDays(source.idleDays) ? source.idleDays : DEFAULT_IDLE_DAYS,
    protectedTopicIds: protectedIds,
    lastRunAt: safeTimestamp(source.lastRunAt),
    lastRunStartedAt: safeTimestamp(source.lastRunStartedAt),
    lastDurationMs: safeCount(source.lastDurationMs),
    lastScannedCount: safeCount(source.lastScannedCount),
    lastEligibleCount: safeCount(source.lastEligibleCount),
    lastArchivedCount: safeCount(source.lastArchivedCount),
    lastBusyCount: safeCount(source.lastBusyCount),
    lastFailedCount: safeCount(source.lastFailedCount),
    lastError: typeof source.lastError === 'string' ? source.lastError.slice(0, 500) : null
  };
}

function timestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return NaN;
}

/**
 * Pure candidate selection used by each scan. The caller supplies the active
 * topic list and the current pin/protection sets so this stays easy to verify.
 */
function selectCandidates({ topics, pinnedTopicIds = [], protectedTopicIds = [], idleDays, now }) {
  const cutoff = now - idleDays * DAY_MS;
  const pinned = new Set(pinnedTopicIds);
  const protectedIds = new Set(protectedTopicIds);
  const candidates = [];
  const skipped = { pinned: 0, protected: 0, recent: 0, invalid: 0 };
  for (const topic of Array.isArray(topics) ? topics : []) {
    if (!topic || !validTopicId(topic.id) || topic.deletedAt !== undefined && topic.deletedAt !== null) {
      skipped.invalid += 1;
      continue;
    }
    if (pinned.has(topic.id)) {
      skipped.pinned += 1;
      continue;
    }
    if (protectedIds.has(topic.id)) {
      skipped.protected += 1;
      continue;
    }
    const lastActivity = timestampMs(topic.lastActivityAt);
    if (!Number.isFinite(lastActivity)) {
      skipped.invalid += 1;
      continue;
    }
    if (lastActivity > cutoff) {
      skipped.recent += 1;
      continue;
    }
    candidates.push(topic);
  }
  return { candidates, skipped };
}

function createAutoArchive({
  folder,
  listTopics,
  listPinnedTopicIds,
  archiveTopic,
  now = () => Date.now(),
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
  logger = console
}) {
  if (typeof folder !== 'string' || !folder) throw new TypeError('folder is required');
  for (const [name, fn] of [['listTopics', listTopics], ['listPinnedTopicIds', listPinnedTopicIds], ['archiveTopic', archiveTopic]]) {
    if (typeof fn !== 'function') throw new TypeError(name + ' must be a function');
  }
  const file = path.join(folder, FILE_NAME);
  let data = load();
  // Pins live in the official pin table. This runtime cache mirrors them so a
  // pinned topic is reported and enforced as automatically exempt right away,
  // without persisting pin state a second time in the auto-archive file.
  let pinnedTopicIds = [];
  let running = null;
  let timer = null;
  let nextRunAt = null;
  let closed = false;

  function load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      return normalizeState(parsed);
    } catch (error) {
      if (error?.code !== 'ENOENT') logger.warn?.('[auto-archive] failed to read settings, using defaults:', error?.message || error);
      return normalizeState(null);
    }
  }

  function persist() {
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    const temporary = file + '.' + randomUUID() + '.tmp';
    try {
      fs.writeFileSync(temporary, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
      fs.renameSync(temporary, file);
    } catch (error) {
      try { fs.unlinkSync(temporary); } catch {}
      throw error;
    }
  }

  function persistQuietly() {
    try { persist(); } catch (error) { logger.error?.('[auto-archive] failed to persist state:', error?.message || error); }
  }

  function setPinnedTopics(ids) {
    if (!Array.isArray(ids)) return;
    pinnedTopicIds = [...new Set(ids.filter(validTopicId))].slice(0, MAX_PROTECTED_TOPICS);
  }

  function isPinned(topicId) {
    return pinnedTopicIds.includes(topicId);
  }

  function effectiveProtection() {
    const protectedTopicIds = [...new Set([...data.protectedTopicIds, ...pinnedTopicIds])];
    const autoProtected = pinnedTopicIds.filter((id) => !data.protectedTopicIds.includes(id));
    return { protectedTopicIds, autoProtected };
  }

  function nextTimestamp() {
    if (!data.enabled) return null;
    const candidate = data.lastRunAt ? data.lastRunAt + CHECK_INTERVAL_MS : 0;
    return Math.max(now() + KICK_DELAY_MS, candidate);
  }

  function cancelTimer() {
    if (timer !== null) {
      try { clearTimeoutFn(timer); } catch {}
      timer = null;
    }
    nextRunAt = null;
  }

  function armTimer(delay) {
    cancelTimer();
    if (!data.enabled || closed) return;
    const wait = Math.max(1, Math.round(delay));
    nextRunAt = now() + wait;
    timer = setTimeoutFn(() => {
      timer = null;
      nextRunAt = null;
      if (closed || !data.enabled) return;
      void runScan('scheduled').catch(() => {});
    }, wait);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  function scheduleNext() {
    if (!data.enabled || closed) { cancelTimer(); return; }
    const target = nextTimestamp() ?? (now() + KICK_DELAY_MS);
    armTimer(Math.max(1, target - now()));
  }

  function snapshot() {
    const { protectedTopicIds, autoProtected } = effectiveProtection();
    return {
      ok: true,
      enabled: data.enabled,
      idleDays: data.idleDays,
      protectedTopicIds,
      protectedCount: protectedTopicIds.length,
      manualProtectedTopicIds: [...data.protectedTopicIds],
      manualProtectedCount: data.protectedTopicIds.length,
      pinnedTopicIds: [...pinnedTopicIds],
      pinnedAutoProtectedCount: autoProtected.length,
      running: Boolean(running),
      checkIntervalMs: CHECK_INTERVAL_MS,
      nextRunAt: data.enabled ? (nextRunAt ?? nextTimestamp()) : null,
      lastRunAt: data.lastRunAt,
      lastRunStartedAt: data.lastRunStartedAt,
      lastDurationMs: data.lastDurationMs,
      lastScannedCount: data.lastScannedCount,
      lastEligibleCount: data.lastEligibleCount,
      lastArchivedCount: data.lastArchivedCount,
      lastBusyCount: data.lastBusyCount,
      lastFailedCount: data.lastFailedCount,
      lastError: data.lastError
    };
  }

  async function runScan(trigger = 'scheduled') {
    if (running) return running;
    if (trigger === 'scheduled' && !data.enabled) return snapshot();
    if (closed) throw new HttpError(503, '自动归档服务正在关闭');
    const startedAt = now();
    const idleDays = data.idleDays;
    const protectedIds = [...data.protectedTopicIds];
    running = (async () => {
      let pinnedIds;
      try {
        pinnedIds = await listPinnedTopicIds();
        if (!Array.isArray(pinnedIds)) throw new Error('invalid pinned topic list');
      } catch (error) {
        throw new HttpError(502, '无法读取置顶对话，已停止自动归档，请稍后重试');
      }
      setPinnedTopics(pinnedIds);
      let topics;
      try {
        topics = await listTopics();
        if (!Array.isArray(topics)) throw new Error('invalid topic list');
      } catch (error) {
        throw new HttpError(502, '无法读取对话列表，请稍后重试');
      }
      const { candidates } = selectCandidates({ topics, pinnedTopicIds: pinnedIds, protectedTopicIds: protectedIds, idleDays, now: startedAt });
      const result = { scanned: topics.length, eligible: candidates.length, archived: 0, busy: 0, failed: 0, errors: [] };
      for (const topic of candidates) {
        if (closed) break;
        // Re-check the live configuration before every write so a topic exempted
        // while a scan is running is never archived by that scan.
        if (!data.protectedTopicIds.includes(topic.id) && !isPinned(topic.id)) {
          try {
            const outcome = await archiveTopic(topic.id);
            if (outcome?.ok) result.archived += 1;
            else if (outcome?.code === 'TRASH_TOPIC_BUSY' || outcome?.code === 'TRASH_TARGET_NOT_FOUND') result.busy += 1;
            else {
              // Fall back to classifying adapter errors that predate normalized results.
              result.failed += 1;
              result.errors.push(`${topic.id}: ${outcome?.code || 'UNKNOWN'}`);
            }
          } catch (error) {
            result.failed += 1;
            result.errors.push(`${topic.id}: ${error?.message || error}`);
          }
        }
      }
      data.lastRunStartedAt = startedAt;
      data.lastRunAt = now();
      data.lastDurationMs = Math.max(0, data.lastRunAt - startedAt);
      data.lastScannedCount = result.scanned;
      data.lastEligibleCount = result.eligible;
      data.lastArchivedCount = result.archived;
      data.lastBusyCount = result.busy;
      data.lastFailedCount = result.failed;
      data.lastError = result.errors.length ? `${result.failed} 个对话归档失败` : null;
      persistQuietly();
      scheduleNext();
      return snapshot();
    })();
    const active = running;
    try {
      return { ...(await active), running: false };
    } catch (error) {
      if (error instanceof HttpError) {
        data.lastRunStartedAt = startedAt;
        data.lastRunAt = now();
        data.lastDurationMs = Math.max(0, data.lastRunAt - startedAt);
        data.lastError = error.message;
        data.lastScannedCount = 0;
        data.lastEligibleCount = 0;
        data.lastArchivedCount = 0;
        data.lastBusyCount = 0;
        data.lastFailedCount = 0;
        persistQuietly();
        scheduleNext();
      }
      throw error;
    } finally {
      if (running === active) running = null;
    }
  }

  function save(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, '自动归档设置无效');
    if (!Object.hasOwn(input, 'enabled') && !Object.hasOwn(input, 'idleDays')) throw new HttpError(400, '请提供有效的自动归档设置');
    const nextEnabled = Object.hasOwn(input, 'enabled') ? input.enabled : data.enabled;
    if (typeof nextEnabled !== 'boolean') throw new HttpError(400, '启用状态必须为布尔值');
    const rawDays = Object.hasOwn(input, 'idleDays') ? input.idleDays : data.idleDays;
    const nextDays = typeof rawDays === 'string' && /^\d+$/.test(rawDays.trim()) ? Number(rawDays) : rawDays;
    if (!validIdleDays(nextDays)) throw new HttpError(400, `闲置天数需为 ${MIN_IDLE_DAYS}–${MAX_IDLE_DAYS} 的整数`);
    data.enabled = nextEnabled;
    data.idleDays = nextDays;
    try { persist(); } catch (error) { throw new HttpError(500, '无法保存自动归档设置'); }
    scheduleNext();
    return snapshot();
  }

  function setProtected(topicId, shouldProtect) {
    if (!validTopicId(topicId)) throw new HttpError(400, '对话 ID 无效');
    if (typeof shouldProtect !== 'boolean') throw new HttpError(400, '保护状态必须为布尔值');
    if (!shouldProtect && isPinned(topicId)) {
      throw new HttpError(409, '置顶的对话会自动保留，请先取消置顶后再取消保留');
    }
    if (shouldProtect) {
      if (!data.protectedTopicIds.includes(topicId)) {
        if (data.protectedTopicIds.length >= MAX_PROTECTED_TOPICS) throw new HttpError(400, '豁免列表已达到上限');
        data.protectedTopicIds.push(topicId);
      }
    } else {
      data.protectedTopicIds = data.protectedTopicIds.filter((id) => id !== topicId);
    }
    try { persist(); } catch (error) { throw new HttpError(500, '无法保存保留设置'); }
    return { ...snapshot(), topicId, protected: effectiveProtection().protectedTopicIds.includes(topicId) };
  }

  function start() {
    closed = false;
    scheduleNext();
  }

  function close() {
    closed = true;
    cancelTimer();
  }

  start();

  return {
    snapshot,
    status: snapshot,
    save,
    setProtected,
    setPinnedTopics,
    runNow: () => runScan('manual'),
    runScan,
    close
  };
}

module.exports = {
  CHECK_INTERVAL_MS,
  DEFAULT_IDLE_DAYS,
  KICK_DELAY_MS,
  MAX_IDLE_DAYS,
  MAX_PROTECTED_TOPICS,
  MIN_IDLE_DAYS,
  normalizeState,
  selectCandidates,
  createAutoArchive,
  validIdleDays,
  validTopicId
};
