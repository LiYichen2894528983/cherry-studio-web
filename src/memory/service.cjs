'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {
  ensureScaffold, listPages, saveUserPage, deleteUserPage, readPageFile, listPageFiles, normalizeSummary, clipChars, localDate,
  renderPage
} = require('./scaffold.cjs');
const { searchMemory } = require('./retrieval.cjs');
const { renderMemoryInjection, touchInjectedPages } = require('./boot.cjs');
const { buildExtractionPrompt, parseModelOutput, applyOperations } = require('./writer.cjs');

const SETTINGS_FILE = '.settings.json';
const STATE_FILE = '.state.json';
const DEFAULT_TIMEOUT_MS = 30000;
const AGENT_TOPIC_PREFIX = 'agent-session:';

function extractTextFromMessage(message) {
  if (typeof message === 'string') return message;
  if (!message || typeof message !== 'object') return '';
  const parts = Array.isArray(message.parts) ? message.parts : Array.isArray(message.data?.parts) ? message.data.parts : null;
  if (parts) return parts.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text.trim()).filter(Boolean).join('\n\n');
  if (typeof message.content === 'string') return message.content;
  if (Array.isArray(message.content)) return message.content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text.trim()).filter(Boolean).join('\n\n');
  return '';
}
function extractLatestUserText(messages) {
  if (!Array.isArray(messages)) return '';
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message?.role === 'user') {
      const text = extractTextFromMessage(message);
      if (text.trim()) return clipChars(text.trim(), 4000);
    }
  }
  return '';
}
function isOrdinaryChatRequest(request) {
  if (!request || typeof request !== 'object') return false;
  if (request.contextOwner === 'caller' || request.utilityTask === true || request.runtime?.kind) return false;
  if (!request.messageId) return false;
  const topicId = request.conversation?.topicId || request.conversation?.id;
  if (typeof topicId !== 'string' || !topicId || topicId.startsWith(AGENT_TOPIC_PREFIX) || topicId.startsWith('one-shot:')) return false;
  return true;
}
function validModelPreference(value) {
  return typeof value === 'string' && /^.+::.+$/.test(value.trim()) ? value.trim() : '';
}
function friendlyError(error) {
  const message = error instanceof Error ? error.message : String(error);
  return clipChars(message.replace(/\s+/g, ' ').trim() || '未知错误', 300);
}

function createMemoryService(options = {}) {
  const dir = path.resolve(options.dir || '/data/profile/ChatMemory');
  const readPreference = options.readPreference || (() => undefined);
  const generateText = options.generateText;
  const logger = typeof options.logger === 'function' ? options.logger : () => {};
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const now = typeof options.now === 'function' ? options.now : () => new Date();
  ensureScaffold(dir);
  let queue = Promise.resolve();
  let active = 0;
  const touchedSeen = new Map();
  const settingsPath = path.join(dir, SETTINGS_FILE);
  const statePath = path.join(dir, STATE_FILE);

  function readJson(file, fallback) { try { const value = JSON.parse(fs.readFileSync(file, 'utf8')); return value && typeof value === 'object' ? value : fallback; } catch { return fallback; } }
  function writeJson(file, value) { const { atomicWrite } = require('./scaffold.cjs'); atomicWrite(file, JSON.stringify(value, null, 2) + '\n'); }
  function settings() { const value = readJson(settingsPath, {}); return { enabled: value.enabled === true }; }
  function isEnabled() { try { return settings().enabled === true; } catch { return false; } }
  function setEnabled(enabled) {
    if (typeof enabled !== 'boolean') throw new Error('enabled 必须是布尔值');
    ensureScaffold(dir); writeJson(settingsPath, { enabled });
    return { enabled };
  }
  function readState() { const raw = readJson(statePath, {}); return { turns: raw.turns && typeof raw.turns === 'object' ? raw.turns : {}, lastRun: raw.lastRun || null, lastInjection: raw.lastInjection || null, updatedAt: raw.updatedAt || null }; }
  function updateState(mutate) {
    const state = readState(); mutate(state); state.updatedAt = now().toISOString(); writeJson(statePath, state); return state;
  }
  function trimTurns(turns) {
    const entries = Object.entries(turns); if (entries.length <= 300) return turns;
    entries.sort((a, b) => String(a[1].updatedAt || '').localeCompare(String(b[1].updatedAt || '')));
    return Object.fromEntries(entries.slice(-300));
  }
  function recordTurn(key, patch) {
    return updateState(state => {
      const previous = state.turns[key] || {};
      state.turns[key] = { ...previous, ...patch, updatedAt: now().toISOString() };
      state.turns = trimTurns(state.turns);
      if (patch.lastRun !== undefined) state.lastRun = patch.lastRun;
    });
  }
  async function quickModelId() {
    let value;
    try { value = await Promise.resolve(readPreference('feature.quick_assistant.model_id')); } catch (error) { logger('memory: 读取快速模型配置失败', friendlyError(error)); return { id: '', reason: '读取快速模型配置失败' }; }
    const id = validModelPreference(value);
    return id ? { id, reason: '' } : { id: '', reason: '未配置可用的快速模型（请在设置 → 模型服务中配置快速模型）' };
  }
  async function callQuickModel(id, request) {
    if (typeof generateText !== 'function') throw new Error('快速模型调用器不可用');
    let timer;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => generateText({ uniqueModelId: id, ...request })),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`快速模型超时（${timeoutMs}ms）`)), timeoutMs); })
      ]);
      const text = typeof result === 'string' ? result : result?.text ?? result?.data?.text;
      if (typeof text !== 'string' || !text.trim()) throw new Error('快速模型返回为空');
      return text;
    } finally { if (timer) clearTimeout(timer); }
  }
  function candidatePages(userText, assistantText) {
    const query = `${userText}\n${clipChars(assistantText, 1000)}`;
    try { return searchMemory(dir, query, { limit: 5 }); } catch (error) { logger('memory: 读取候选页失败', friendlyError(error)); return []; }
  }
  async function runTurn(task, key) {
    const startedMs = Date.now();
    const startedAt = now().toISOString();
    let base = { startedAt, modelId: null, error: '', changes: [] };
    try {
      if (!isEnabled()) {
        const lastRun = { ...base, status: 'skipped', error: '对话记忆已关闭', finishedAt: now().toISOString(), durationMs: Date.now() - startedMs };
        recordTurn(key, { status: 'skipped', ...lastRun, lastRun }); return;
      }
      const model = await quickModelId();
      base.modelId = model.id || null;
      if (!model.id) {
        const lastRun = { ...base, status: 'failed', error: model.reason, finishedAt: now().toISOString(), durationMs: Date.now() - startedMs };
        recordTurn(key, { status: 'failed', error: model.reason, ...lastRun, lastRun });
        logger('memory: 跳过写入', model.reason); return;
      }
      recordTurn(key, { status: 'running', startedAt, modelId: model.id, error: '' });
      const candidates = candidatePages(task.userText, task.assistantText);
      const prompt = buildExtractionPrompt({ userText: task.userText, assistantText: task.assistantText, candidates, context: clipChars(task.context || '', 1200), source: task.source });
      const raw = await callQuickModel(model.id, { system: prompt.system, prompt: prompt.prompt, utilityTask: true, reasoningEffort: 'none' });
      if (!isEnabled()) {
        const lastRun = { ...base, status: 'skipped', error: '对话记忆已关闭', finishedAt: now().toISOString(), durationMs: Date.now() - startedMs };
        recordTurn(key, { status: 'skipped', ...lastRun, lastRun }); return;
      }
      const ops = parseModelOutput(raw);
      let result = { changed: false, changes: [], operations: [] };
      if (ops.length) result = applyOperations(dir, { operations: ops }, { date: localDate(now()), source: `chat:${task.topicId}:${task.userMessageId}` });
      const lastRun = { ...base, status: result.changed ? 'done' : 'noop', changes: result.changes, finishedAt: now().toISOString(), durationMs: Date.now() - startedMs };
      recordTurn(key, { status: lastRun.status, ...lastRun, lastRun });
      logger('memory: 提炼完成', JSON.stringify({ key, status: lastRun.status, changes: result.changes.length, durationMs: lastRun.durationMs }));
    } catch (error) {
      const message = friendlyError(error);
      const lastRun = { ...base, status: 'failed', error: message, finishedAt: now().toISOString(), durationMs: Date.now() - startedMs };
      try { recordTurn(key, { status: 'failed', error: message, ...lastRun, lastRun }); } catch {}
      logger('memory: 提炼失败', message);
    }
  }
  function onTurnPersisted(info) {
    try {
      if (!isEnabled()) return { scheduled: false, reason: 'disabled' };
      if (!info || typeof info !== 'object') return { scheduled: false, reason: 'invalid' };
      const topicId = info.topicId;
      if (typeof topicId !== 'string' || !topicId || topicId.startsWith(AGENT_TOPIC_PREFIX)) return { scheduled: false, reason: 'not-chat' };
      if (typeof info.userMessageId !== 'string' || !info.userMessageId || typeof info.assistantMessageId !== 'string' || !info.assistantMessageId) return { scheduled: false, reason: 'missing-id' };
      const assistantText = extractTextFromMessage(info.message).trim();
      const userText = extractTextFromMessage(info.userMessage).trim();
      if (!assistantText || !userText) return { scheduled: false, reason: 'empty-text' };
      const key = `${topicId}|${info.userMessageId}`;
      const state = readState();
      if (Object.hasOwn(state.turns, key)) return { scheduled: false, reason: 'duplicate', key };
      recordTurn(key, { status: 'queued', queuedAt: now().toISOString(), userTextChars: userText.length, assistantTextChars: assistantText.length });
      const task = { topicId, userMessageId: info.userMessageId, assistantMessageId: info.assistantMessageId, modelId: info.modelId || null,
        userText, assistantText, context: info.context || '', source: `${topicId}:${info.userMessageId}` };
      active += 1;
      queue = queue.then(() => runTurn(task, key)).catch(error => logger('memory: 后台任务异常', friendlyError(error))).finally(() => { active -= 1; });
      return { scheduled: true, key };
    } catch (error) { logger('memory: 调度失败', friendlyError(error)); return { scheduled: false, reason: 'error' }; }
  }
  function applySystem(system, request) {
    try {
      if (!isEnabled() || !isOrdinaryChatRequest(request)) return system;
      const query = extractLatestUserText(request.messages);
      if (!query) return system;
      const topicId = request.conversation.topicId || request.conversation.id;
      const injection = renderMemoryInjection(dir, query, { limit: 3 });
      if (!injection.text) return system;
      const date = localDate(now());
      try { touchInjectedPages(dir, injection.pages.map(page => page.path), date, topicId, touchedSeen); } catch (error) { logger('memory: 更新访问日期失败', friendlyError(error)); }
      if (touchedSeen.size > 8192) touchedSeen.delete(touchedSeen.keys().next().value);
      try {
        updateState(state => { state.lastInjection = { at: now().toISOString(), topicId, pages: injection.pages.map(({ path: p, title, score }) => ({ path: p, title, score })),
          bootChars: injection.bootChars, retrievalChars: injection.retrievalChars, injectedChars: injection.text.length }; });
      } catch (error) { logger('memory: 写入注入状态失败', friendlyError(error)); }
      return `${system || ''}${system ? '\n\n---\n\n' : ''}${injection.text}`;
    } catch (error) { logger('memory: 注入失败', friendlyError(error)); return system; }
  }
  async function status() {
    const state = readState(); const setting = settings(); const model = await quickModelId();
    let pageCount = 0; try { pageCount = listPageFiles(dir).length; } catch {}
    return { enabled: setting.enabled, dir, quickModel: model.id || null, quickModelError: model.reason || null, pageCount,
      activeTasks: active, busy: active > 0, lastRun: state.lastRun, lastInjection: state.lastInjection };
  }
  function afterRunSettled() { return queue; }
  function list(query) { return listPages(dir, query); }
  function read(rel) {
    const safe = require('./scaffold.cjs').safeRelative(rel); if (!safe) throw new Error('页面路径无效');
    const file = readPageFile(dir, rel); return { path: file.path, text: file.text };
  }
  function save(rel, content) { return saveUserPage(dir, rel, content); }
  function remove(rel) { return deleteUserPage(dir, rel); }
  return { dir, isEnabled, setEnabled, status, onTurnPersisted, applySystem, afterRunSettled, list, read, save, remove, extractTextFromMessage, extractLatestUserText };
}

module.exports = { createMemoryService, extractTextFromMessage, extractLatestUserText, isOrdinaryChatRequest, validModelPreference };
