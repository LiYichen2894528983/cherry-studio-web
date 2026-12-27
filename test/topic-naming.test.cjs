'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createTopicNamingService, cleanGeneratedTitle, buildConversationPrompt
} = require('../src/topic-naming.cjs');

function message(id, role, text) {
  return { id, topicId: 'topic-1', role, createdAt: `2026-01-01T00:00:0${id.slice(-1)}.000Z`, data: { parts: [{ type: 'text', text }] } };
}

function harness(overrides = {}) {
  const state = {
    prefs: { 'feature.quick_assistant.model_id': 'mock::quick', 'topic.naming.enabled': true, ...(overrides.prefs || {}) },
    topic: { id: 'topic-1', name: '原标题', isNameManuallyEdited: false, activeNodeId: 'a2', ...(overrides.topic || {}) },
    path: overrides.path || [message('u1', 'user', '第一轮：苹果的营养'), message('a1', 'assistant', '苹果富含膳食纤维'), message('u2', 'user', '第二轮：橙子的维生素C'), message('a2', 'assistant', '橙子含有丰富的维生素C')],
    generated: [], patches: [], notifications: [], requests: [], logs: [],
    generatedResult: overrides.generatedResult ?? '「苹果与橙子的营养对比」\n解释文字',
    generate: overrides.generate,
    timeoutMs: overrides.timeoutMs,
    active: 0, maxActive: 0
  };
  const service = createTopicNamingService({
    readPreference: (key) => key === 'feature.quick_assistant.model_id' && overrides.delayQuickConfig ? new Promise(resolve => setTimeout(() => resolve(state.prefs[key]), overrides.delayQuickConfig)) : state.prefs[key],
    generateText: async (input) => {
      state.generated.push(input);
      state.active += 1; state.maxActive = Math.max(state.maxActive, state.active);
      try { return state.generate ? await state.generate(input, state) : state.generatedResult; }
      finally { state.active -= 1; }
    },
    request: async (method, pathname, extra = {}) => {
      state.requests.push({ method, pathname, extra });
      if (method === 'GET' && pathname === '/topics/topic-1') return { status: 200, data: { ...state.topic } };
      if (method === 'GET' && pathname === '/topics/topic-1/path') return { status: 200, data: state.path.map(item => ({ ...item })) };
      if (method === 'PATCH' && pathname === '/topics/topic-1') {
        state.patches.push({ ...extra.body });
        state.topic = { ...state.topic, ...extra.body };
        return { status: 200, data: { ...state.topic } };
      }
      return { status: 404, error: { message: 'not found' } };
    },
    notifyTopicRenamed: (topicId) => state.notifications.push(topicId),
    logger: (...args) => state.logs.push(args.map(arg => typeof arg === 'string' ? arg : JSON.stringify(arg))),
    timeoutMs: overrides.timeoutMs
  });
  return { service, state };
}

function turn(assistantMessageId = 'a2') {
  return { topicId: 'topic-1', assistantId: 'assistant-1', userMessageId: 'u2', assistantMessageId, modelId: 'chat::model' };
}

test('every persisted turn regenerates title from the whole branch with the quick model', async () => {
  const { service, state } = harness();
  service.onTurnPersisted(turn('a2'));
  await service.afterRunSettled();
  assert.equal(state.generated.length, 1);
  assert.equal(state.generated[0].uniqueModelId, 'mock::quick');
  assert.equal(state.generated[0].utilityTask, true);
  assert.equal(state.generated[0].reasoningEffort, 'none');
  assert.equal(state.generated[0].conversation, undefined, 'the Web quick-model gateway rejects an extra conversation field');
  assert.match(state.generated[0].prompt, /第一轮：苹果的营养/);
  assert.match(state.generated[0].prompt, /苹果富含膳食纤维/);
  assert.match(state.generated[0].prompt, /第二轮：橙子的维生素C/);
  assert.match(state.generated[0].prompt, /橙子含有丰富的维生素C/);
  assert.ok(state.generated[0].prompt.indexOf('第一轮：苹果的营养') < state.generated[0].prompt.indexOf('第二轮：橙子的维生素C'));
  assert.equal(state.topic.name, '苹果与橙子的营养对比');
  assert.deepEqual(state.patches, [{ name: '苹果与橙子的营养对比', isNameManuallyEdited: false }]);
  assert.deepEqual(state.notifications, ['topic-1']);
  assert.ok(state.requests.some(r => r.method === 'GET' && r.pathname === '/topics/topic-1/path' && r.extra.params.nodeId === 'a2'));

  // Next completed turn generates again and replaces the old generated title.
  state.path.push(message('u3', 'user', '第三轮：要不要放冰箱'), message('a3', 'assistant', '柑橘类可以冷藏保存'));
  state.generatedResult = '柑橘保存与营养指南';
  service.onTurnPersisted(turn('a3'));
  await service.afterRunSettled();
  assert.equal(state.generated.length, 2);
  assert.match(state.generated[1].prompt, /第三轮：要不要放冰箱/);
  assert.match(state.generated[1].prompt, /第一轮：苹果的营养/);
  assert.equal(state.topic.name, '柑橘保存与营养指南');
  assert.equal(state.patches.length, 2);
});

test('disabled setting neither calls the quick model nor changes the title', async () => {
  const { service, state } = harness({ prefs: { 'topic.naming.enabled': false } });
  service.onTurnPersisted(turn());
  await service.afterRunSettled();
  assert.equal(state.generated.length, 0);
  assert.equal(state.patches.length, 0);
  assert.equal(state.topic.name, '原标题');
  assert.equal(state.notifications.length, 0);
});

test('missing or malformed quick model keeps the old title without calling generateText', async () => {
  for (const model of [undefined, '', 'not-a-unique-model']) {
    const { service, state } = harness({ prefs: { 'feature.quick_assistant.model_id': model } });
    service.onTurnPersisted(turn());
    await service.afterRunSettled();
    assert.equal(state.generated.length, 0);
    assert.equal(state.patches.length, 0);
    assert.equal(state.topic.name, '原标题');
    assert.ok(state.logs.some(args => args.join(' ').includes('未配置可用的快速模型')));
  }
});

test('timeout, thrown errors and empty output all retain the previous title', async () => {
  const timeout = harness({ timeoutMs: 25, generate: () => new Promise(() => {}) });
  timeout.service.onTurnPersisted(turn());
  await timeout.service.afterRunSettled();
  assert.equal(timeout.state.topic.name, '原标题');
  assert.equal(timeout.state.patches.length, 0);
  assert.equal(timeout.state.notifications.length, 0);
  assert.ok(timeout.state.logs.some(args => args.join(' ').includes('超时')));

  const failed = harness({ generate: async () => { throw new Error('上游 502'); } });
  failed.service.onTurnPersisted(turn());
  await failed.service.afterRunSettled();
  assert.equal(failed.state.topic.name, '原标题');
  assert.equal(failed.state.patches.length, 0);
  assert.ok(failed.state.logs.some(args => args.join(' ').includes('上游 502')));

  for (const empty of ['', '   \n\t ', '   ', '。', '```\n```']) {
    const blank = harness({ generatedResult: empty });
    blank.service.onTurnPersisted(turn());
    await blank.service.afterRunSettled();
    assert.equal(blank.state.topic.name, '原标题');
    assert.equal(blank.state.patches.length, 0);
  }
});

test('manually named topics are never overwritten, including a rename during generation', async () => {
  const manual = harness({ topic: { isNameManuallyEdited: true } });
  manual.service.onTurnPersisted(turn());
  await manual.service.afterRunSettled();
  assert.equal(manual.state.generated.length, 0);
  assert.equal(manual.state.topic.name, '原标题');

  let release;
  const deferred = new Promise(resolve => { release = resolve; });
  const raced = harness({ generate: async (_input, state) => { await deferred; return '模型生成的标题'; } });
  raced.service.onTurnPersisted(turn());
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(raced.state.generated.length, 1);
  raced.state.topic = { ...raced.state.topic, name: '用户手动改为的标题', isNameManuallyEdited: false };
  release();
  await raced.service.afterRunSettled();
  assert.equal(raced.state.topic.name, '用户手动改为的标题');
  assert.equal(raced.state.patches.length, 0);
  assert.equal(raced.state.notifications.length, 0);
});

test('turning the setting off during generation prevents the write', async () => {
  let release;
  const deferred = new Promise(resolve => { release = resolve; });
  const { service, state } = harness({ generate: async () => { await deferred; return '不应写回的标题'; } });
  service.onTurnPersisted(turn());
  await new Promise(resolve => setTimeout(resolve, 10));
  state.prefs['topic.naming.enabled'] = false;
  release();
  await service.afterRunSettled();
  assert.equal(state.patches.length, 0);
  assert.equal(state.topic.name, '原标题');
});

test('rapid turns on the same topic are serialized and the final run uses the latest branch', async () => {
  let release;
  const deferred = new Promise(resolve => { release = resolve; });
  let calls = 0;
  const { service, state } = harness({
    generate: async (_input, s) => {
      calls += 1;
      if (calls === 1) await deferred;
      return `第${calls}次生成的标题`;
    }
  });
  service.onTurnPersisted(turn('a2'));
  await new Promise(resolve => setTimeout(resolve, 10));
  state.path.push(message('u3', 'user', '第三轮的新问题'), message('a3', 'assistant', '第三轮的新回答'));
  service.onTurnPersisted(turn('a3'));
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(state.generated.length, 1, 'second turn waits for the first quick-model call');
  release();
  await service.afterRunSettled();
  assert.equal(state.generated.length, 2);
  assert.equal(state.maxActive, 1);
  assert.equal(state.generated[1].conversation, undefined);
  assert.match(state.generated[1].prompt, /第三轮的新问题/);
  assert.equal(state.topic.name, '第2次生成的标题');
});

test('title sanitizer removes wrappers and enforces a single bounded line', () => {
  assert.equal(cleanGeneratedTitle('「苹果与橙子的营养对比」\n解释文字'), '苹果与橙子的营养对比');
  assert.equal(cleanGeneratedTitle('标题： **Python 海象运算符**'), 'Python 海象运算符');
  assert.equal(cleanGeneratedTitle('## 对话主题\n更多'), '对话主题');
  assert.equal(cleanGeneratedTitle('`Excel 公式技巧`。'), 'Excel 公式技巧');
  assert.equal(cleanGeneratedTitle('   \n '), '');
  assert.ok(Array.from(cleanGeneratedTitle('长'.repeat(100))).length <= 60);
});

test('conversation prompt keeps all normal messages within budget and clips very long branches from the oldest side', () => {
  const prompt = buildConversationPrompt([
    message('u1', 'user', '第一轮'), message('a1', 'assistant', '答一'), message('u2', 'user', '第二轮'), message('a2', 'assistant', '答二')
  ]);
  for (const text of ['第一轮', '答一', '第二轮', '答二']) assert.ok(prompt.includes(text));
  const long = [];
  for (let i = 0; i < 12; i += 1) long.push(message('u' + (i % 10), 'user', `旧消息${i}-` + '甲'.repeat(4000)));
  long.push(message('u9', 'user', '最新一轮的关键问题'));
  const clipped = buildConversationPrompt(long);
  assert.match(clipped, /最新一轮的关键问题/);
  assert.ok(clipped.length < 24000 + 500);
  assert.doesNotMatch(clipped, /旧消息0-/);
});

test('Agent sessions and utility one-shot topics are ignored', async () => {
  for (const topicId of ['agent-session:abc', 'one-shot:abc', '']) {
    const { service, state } = harness();
    service.onTurnPersisted({ ...turn(), topicId });
    await service.afterRunSettled();
    assert.equal(state.requests.length, 0);
    assert.equal(state.generated.length, 0);
  }
});
