'use strict';

// Regenerate a normal Chat topic title after every persisted assistant reply.
// The official renderer only triggers the naming service on the first turn and
// only from the latest user/assistant pair. This Web service deliberately reads
// the active branch (or the branch that just finished persisting), uses the
// user's configured "quick model", and leaves the old title untouched on any
// failure, timeout, empty result or manual rename.

const DEFAULT_TIMEOUT_MS = 30000;
const MAX_CONVERSATION_CHARS = 24000;
const MAX_MESSAGE_CHARS = 4000;
const MAX_TITLE_CHARS = 60;
const AGENT_PREFIX = 'agent-session:';

const DEFAULT_SYSTEM = [
  '你是对话标题生成器。请根据同一对话分支的全部内容，生成一个简洁、具体、准确的中文标题。',
  '要求：概括整段对话的核心主题；不超过 20 个汉字；不要引号、序号、前缀、Markdown、解释或换行；只输出标题本身。'
].join('\n');
const OUTPUT_RULE = '只输出标题本身：不超过 20 个汉字，不要引号、序号、前缀、Markdown、解释或换行。';

function clipChars(value, max) {
  if (typeof value !== 'string') return '';
  const chars = Array.from(value);
  return chars.length > max ? chars.slice(0, max).join('') : value;
}

function friendlyError(error) {
  const message = error instanceof Error ? error.message : String(error);
  return clipChars(message.replace(/\s+/g, ' ').trim() || '未知错误', 300);
}

function validQuickModel(value) {
  return typeof value === 'string' && /^.+::.+$/.test(value.trim()) ? value.trim() : '';
}

function isOrdinaryTopic(topicId) {
  return typeof topicId === 'string' && topicId.length > 0 && !topicId.startsWith(AGENT_PREFIX) && !topicId.startsWith('one-shot:');
}

function cleanGeneratedTitle(raw) {
  if (typeof raw !== 'string') return '';
  let text = raw.replace(/\r/g, '').trim();
  if (!text) return '';
  // Models sometimes add a heading, bullet, JSON-ish prefix or explanation on
  // follow-up lines. Keep the first non-empty line and remove common wrappers.
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  text = lines[0] || '';
  text = text.replace(/^```[a-zA-Z0-9_-]*\s*/, '').replace(/^#{1,6}\s*/, '').replace(/^[-*]\s+/, '');
  text = text.replace(/^(?:标题|title)\s*[:：]\s*/i, '').trim();
  for (let pass = 0; pass < 2; pass += 1) {
    text = text.replace(/[。.!！]+$/u, '').trim();
    text = text.replace(/^(?:\*\*|__|`)(.*?)(?:\*\*|__|`)$/u, '$1').trim();
    text = text.replace(/^["'`“”‘’「」『』]+|["'`“”‘’「」『』]+$/g, '').trim();
  }
  text = text.replace(/\s+/g, ' ');
  text = clipChars(text, MAX_TITLE_CHARS).trim();
  return text;
}

function extractMessageText(message) {
  if (!message || typeof message !== 'object') return '';
  const parts = message.data?.parts ?? message.parts ?? message.data?.content ?? message.content;
  if (Array.isArray(parts)) {
    return parts
      .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text.trim())
      .filter(Boolean)
      .join('\n\n');
  }
  if (typeof parts === 'string') return parts.trim();
  return '';
}

function buildConversationPrompt(messages) {
  const items = [];
  let total = 0;
  // Walk from the latest turn backwards so a very long branch keeps the most
  // recent context within the budget, then restore chronological order.
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    const role = message?.role;
    if (role !== 'user' && role !== 'assistant') continue;
    const raw = extractMessageText(message);
    if (!raw) continue;
    const text = clipChars(raw, MAX_MESSAGE_CHARS);
    const rendered = `[${role === 'user' ? '用户' : '助手'}]\n${text}`;
    if (total + rendered.length > MAX_CONVERSATION_CHARS) break;
    items.unshift(rendered);
    total += rendered.length;
  }
  if (!items.length) return '';
  return `以下是当前对话分支的全部消息（从旧到新，单条或总长度超出预算时保留最近内容）：\n<conversation>\n${items.join('\n\n')}\n</conversation>`;
}

function createTopicNamingService(options = {}) {
  const readPreference = options.readPreference || (() => undefined);
  const generateText = options.generateText;
  const request = options.request;
  const notifyTopicRenamed = typeof options.notifyTopicRenamed === 'function' ? options.notifyTopicRenamed : () => {};
  const logger = typeof options.logger === 'function' ? options.logger : () => {};
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const pending = new Map();
  const running = new Map();

  async function callData(method, pathname, extra = {}) {
    if (typeof request !== 'function') throw new Error('数据接口不可用');
    const response = await request(method, pathname, extra);
    if (!response || (typeof response.status === 'number' && response.status >= 400)) {
      const error = new Error(response?.error?.message || response?.metadata?.message || `数据请求失败（${response?.status ?? '未知状态'}）`);
      error.status = response?.status;
      throw error;
    }
    return response.data;
  }

  async function readPreferenceSafe(key) {
    try { return await Promise.resolve(readPreference(key)); } catch { return undefined; }
  }

  async function quickModelId() {
    let value;
    try { value = await Promise.resolve(readPreference('feature.quick_assistant.model_id')); }
    catch (error) { logger('topic-naming: 读取快速模型配置失败', friendlyError(error)); return { id: '', reason: '读取快速模型配置失败' }; }
    const id = validQuickModel(value);
    return id ? { id, reason: '' } : { id: '', reason: '未配置可用的快速模型（请在设置 → 模型与服务中配置快速模型）' };
  }

  async function callQuickModel(id, system, prompt) {
    if (typeof generateText !== 'function') throw new Error('快速模型调用器不可用');
    let timer;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => generateText({
          uniqueModelId: id,
          system,
          prompt,
          utilityTask: true,
          reasoningEffort: 'none'
        })),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`快速模型超时（${timeoutMs}ms）`)), timeoutMs); })
      ]);
      const text = typeof result === 'string' ? result : result?.text ?? result?.data?.text;
      if (typeof text !== 'string' || !text.trim()) throw new Error('快速模型返回为空');
      return text;
    } finally { if (timer) clearTimeout(timer); }
  }
  async function processTurn(info) {
    const topicId = info?.topicId;
    if (!isOrdinaryTopic(topicId)) return;
    const enabled = await readPreferenceSafe('topic.naming.enabled');
    if (enabled === false) return;
    const topic = await callData('GET', `/topics/${encodeURIComponent(topicId)}`);
    if (!topic || topic.deletedAt || topic.isNameManuallyEdited) return;
    const previousName = typeof topic.name === 'string' ? topic.name : '';
    const nodeId = info.assistantMessageId || topic.activeNodeId;
    if (!nodeId) return;
    const path = await callData('GET', `/topics/${encodeURIComponent(topicId)}/path`, { params: { nodeId } });
    if (!Array.isArray(path) || path.length === 0) return;
    const prompt = buildConversationPrompt(path);
    if (!prompt) return;
    const model = await quickModelId();
    if (!model.id) { logger('topic-naming: 跳过更新', model.reason); return; }
    const customPrompt = await readPreferenceSafe('topic.naming_prompt');
    const configured = typeof customPrompt === 'string' ? customPrompt.trim() : '';
    const system = configured ? `${configured}\n\n${OUTPUT_RULE}` : DEFAULT_SYSTEM;
    const raw = await callQuickModel(model.id, system, prompt);
    const title = cleanGeneratedTitle(raw);
    if (!title) return;
    // Re-check immediately before writing so a manual rename or turning the
    // setting off during the async model call is never overwritten.
    if (await readPreferenceSafe('topic.naming.enabled') === false) return;
    const latest = await callData('GET', `/topics/${encodeURIComponent(topicId)}`);
    if (!latest || latest.deletedAt || latest.isNameManuallyEdited || latest.name !== previousName) return;
    if (title === previousName) return;
    await callData('PATCH', `/topics/${encodeURIComponent(topicId)}`, { body: { name: title, isNameManuallyEdited: false } });
    logger('topic-naming: 已更新标题', { topicId, modelId: model.id });
    try { notifyTopicRenamed(topicId); } catch {}
  }

  function pump(topicId) {
    if (running.has(topicId)) return;
    const task = (async () => {
      try {
        while (pending.has(topicId)) {
          const info = pending.get(topicId);
          pending.delete(topicId);
          try { await processTurn(info); }
          catch (error) { logger('topic-naming: 保留原标题', { topicId, error: friendlyError(error) }); }
        }
      } finally {
        running.delete(topicId);
        if (pending.has(topicId)) pump(topicId);
      }
    })();
    running.set(topicId, task);
  }

  function onTurnPersisted(info) {
    const topicId = info?.topicId;
    if (!isOrdinaryTopic(topicId)) return;
    pending.set(topicId, info);
    pump(topicId);
  }

  async function afterRunSettled(topicId) {
    for (;;) {
      const tasks = topicId
        ? (running.has(topicId) ? [running.get(topicId)] : [])
        : [...running.values()];
      if (tasks.length) { await Promise.allSettled(tasks); continue; }
      if (topicId) {
        if (!pending.has(topicId)) return;
        pump(topicId);
      } else {
        const ids = [...pending.keys()];
        if (!ids.length) return;
        ids.forEach(pump);
      }
    }
  }

  return { onTurnPersisted, afterRunSettled, cleanGeneratedTitle, extractMessageText, buildConversationPrompt };
}

module.exports = { createTopicNamingService, cleanGeneratedTitle, extractMessageText, buildConversationPrompt, validQuickModel, isOrdinaryTopic, DEFAULT_TIMEOUT_MS };
