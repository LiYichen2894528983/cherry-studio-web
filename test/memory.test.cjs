'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const scaffold = require('../src/memory/scaffold.cjs');
const { renderBootBlock, allocateBootBudget } = require('../src/memory/boot.cjs');
const { searchMemory, tokenize } = require('../src/memory/retrieval.cjs');
const { applyOperations, normalizeOutput, parseModelOutput } = require('../src/memory/writer.cjs');
const { createMemoryService } = require('../src/memory/service.cjs');

function tempDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'cherry-memory-')); }
function cleanup(dir) { fs.rmSync(dir, { recursive: true, force: true }); }
function page(overrides = {}) {
  return { op: 'add', target: 'user/preferences.md', title: '用户偏好', summary: '喜欢喝不加糖的美式咖啡', type: 'user', salience: 2,
    tags: ['咖啡', '偏好'], sources: ['chat:test'], content: '用户喜欢喝不加糖的美式咖啡。', ...overrides };
}
function snapshot(dir) {
  const files = {};
  const walk = d => { for (const entry of fs.readdirSync(d, { withFileTypes: true })) { const abs = path.join(d, entry.name); if (entry.isDirectory()) walk(abs); else if (!entry.name.startsWith('.') || entry.name === 'SOUL.md') files[path.relative(dir, abs)] = fs.readFileSync(abs, 'utf8'); } };
  walk(dir); return files;
}
function snapshotIncludingState(dir) {
  const { execFileSync } = require('node:child_process');
  const files = {};
  const walk = d => { for (const entry of fs.readdirSync(d, { withFileTypes: true })) { const abs = path.join(d, entry.name); if (entry.isDirectory()) walk(abs); else files[path.relative(dir, abs)] = fs.readFileSync(abs, 'utf8'); } };
  walk(dir); return JSON.parse(JSON.stringify(files)).sort ? files : files;
}
function turn({ topicId = 'topic-1', userId = 'user-1', assistantId = 'assistant-1', userText = '我喜欢喝不加糖的美式咖啡', assistantText = '记住了，你喜欢不加糖的美式咖啡。' } = {}) {
  return { topicId, assistantId: 'assistant-id', userMessageId: userId, assistantMessageId: assistantId, modelId: 'mock::quick',
    userMessage: { id: userId, data: { parts: [{ type: 'text', text: userText }] } },
    message: { id: assistantId, role: 'assistant', parts: [{ type: 'text', text: assistantText }] } };
}
function request(userText, topicId = 'topic-1') {
  return { messageId: 'assistant-placeholder', conversation: { id: topicId, topicId }, contextOwner: 'main', utilityTask: false,
    messages: [{ role: 'user', parts: [{ type: 'text', text: userText }] }] };
}

test('scaffold creates DSH-compatible files and never overwrites existing data', () => {
  const dir = tempDir();
  try {
    fs.writeFileSync(path.join(dir, 'SOUL.md'), 'my existing soul');
    const created = scaffold.ensureScaffold(dir);
    assert.equal(scaffold.ensureScaffold(dir).length, 0);
    assert.equal(fs.readFileSync(path.join(dir, 'SOUL.md'), 'utf8'), 'my existing soul');
    for (const sub of scaffold.CATEGORY_DIRS) assert.equal(fs.statSync(path.join(dir, sub)).isDirectory(), true);
    for (const name of ['MEMORY.md', 'BOOTSTRAP.md', 'index.md', 'log.md']) assert.equal(fs.existsSync(path.join(dir, name)), true);
    assert.equal(created.includes('SOUL.md'), false);
    const rendered = scaffold.renderPage({ title: '偏好', summary: '一句话摘要', type: 'user', salience: 2, tags: ['a'], sources: ['chat:1'], body: '正文' });
    const parsed = scaffold.parseFrontmatter(rendered);
    assert.equal(parsed.frontmatter.summary, '一句话摘要'); assert.deepEqual(parsed.frontmatter.tags, ['a']); assert.deepEqual(parsed.frontmatter.sources, ['chat:1']);
  } finally { cleanup(dir); }
});

test('boot budget keeps SOUL, MEMORY and index within budget and protects the directory', () => {
  const dir = tempDir();
  try {
    scaffold.ensureScaffold(dir);
    fs.writeFileSync(path.join(dir, 'SOUL.md'), '# Soul\n\n冷静友善。\n');
    fs.writeFileSync(path.join(dir, 'MEMORY.md'), '# Memory\n\n维护说明。\n');
    fs.writeFileSync(path.join(dir, 'index.md'), '# Index\n' + '- page\n'.repeat(500));
    const caps = allocateBootBudget(dir, { files: ['SOUL.md', 'MEMORY.md', 'index.md'], total: 1200 });
    assert.ok(caps.get('SOUL.md') > 0 && caps.get('index.md') > 0);
    assert.ok([...caps.values()].reduce((a, b) => a + b, 0) <= 1200);
    assert.ok(caps.get('index.md') > caps.get('MEMORY.md'));
    const block = renderBootBlock(dir);
    assert.match(block, /长期记忆/); assert.match(block, /不是用户本轮发言/); assert.match(block, /冷静友善/); assert.match(block, /维护说明/);
    assert.ok(block.length <= 12000);
  } finally { cleanup(dir); }
});

test('index.md is derived from page summaries and BM25F retrieves the right Chinese page', () => {
  const dir = tempDir();
  try {
    scaffold.ensureScaffold(dir);
    applyOperations(dir, { operations: [page()] });
    applyOperations(dir, { operations: [page({ target: 'projects/active/cherry-web.md', title: 'Cherry Studio Web 适配', summary: 'Cherry Studio Web 是自托管适配项目', type: 'project', tags: ['项目', 'Web'], content: '用户维护 Cherry Studio Web，需要升级适配并测试部署。', sources: ['chat:2'] })] });
    const index = fs.readFileSync(path.join(dir, 'index.md'), 'utf8');
    assert.match(index, /\[用户偏好\]\(user\/preferences\.md\) — 喜欢喝不加糖的美式咖啡 `salience:2`/);
    assert.match(index, /\[Cherry Studio Web 适配\]\(projects\/active\/cherry-web\.md\) — Cherry Studio Web 是自托管适配项目/);
    assert.equal(scaffold.listPages(dir).filter(p => p.path.startsWith('user/')).length, 1);
    assert.ok(tokenize('Hello 世界').includes('hello') && tokenize('Hello 世界').includes('世界'));
    const coffee = searchMemory(dir, '我喜欢喝什么咖啡？', { limit: 3 });
    assert.equal(coffee[0].path, 'user/preferences.md');
    assert.match(coffee[0].snippet, /咖啡/);
    const project = searchMemory(dir, 'Cherry Web 这个项目要部署测试', { limit: 3 });
    assert.equal(project[0].path, 'projects/active/cherry-web.md');
  } finally { cleanup(dir); }
});

test('writer supports add/update/delete/noop, deduplicates facts and logs only real changes', () => {
  const dir = tempDir();
  try {
    scaffold.ensureScaffold(dir);
    const first = applyOperations(dir, { operations: [page()] }, { date: '2026-12-23', source: 'chat:t:u1' });
    assert.equal(first.changed, true); assert.equal(first.operations[0].kind, 'remember');
    const log1 = fs.readFileSync(path.join(dir, 'log.md'), 'utf8'); assert.equal((log1.match(/^## \[/gm) || []).length, 1);
    const again = applyOperations(dir, { operations: [page()] }, { date: '2026-12-23' });
    assert.equal(again.changed, false); assert.equal(fs.readFileSync(path.join(dir, 'log.md'), 'utf8'), log1);
    // same fact emitted as add with a different target still updates the existing page instead of duplicating
    applyOperations(dir, { operations: [page({ target: 'user/coffee-again.md' })] }, { date: '2026-12-23' });
    assert.equal(fs.existsSync(path.join(dir, 'user/coffee-again.md')), false);
    const contradiction = applyOperations(dir, { operations: [page({ op: 'update', summary: '现在改喝无糖拿铁', content: '用户现在改喝无糖拿铁，不再喝美式咖啡。' })] }, { date: '2026-12-23' });
    assert.equal(contradiction.changed, true); assert.equal(contradiction.operations[0].kind, 'update');
    assert.match(fs.readFileSync(path.join(dir, 'user/preferences.md'), 'utf8'), /无糖拿铁/);
    const noop = applyOperations(dir, { action: 'noop' }, { date: '2026-12-23' }); assert.equal(noop.changed, false);
    const deleted = applyOperations(dir, { operations: [{ op: 'delete', target: 'user/preferences.md', reason: '用户要求忘记' }] }, { date: '2026-12-23' });
    assert.equal(deleted.changed, true); assert.equal(deleted.operations[0].kind, 'forget');
    assert.equal(fs.existsSync(path.join(dir, 'user/preferences.md')), false);
    assert.doesNotMatch(fs.readFileSync(path.join(dir, 'index.md'), 'utf8'), /preferences\.md/);
    const log = fs.readFileSync(path.join(dir, 'log.md'), 'utf8');
    assert.match(log, /^## \[2026-12-23\] remember \| 用户偏好$/m); assert.match(log, /^## \[2026-12-23\] update \| 用户偏好$/m); assert.match(log, /^## \[2026-12-23\] forget \| 用户偏好$/m);
  } finally { cleanup(dir); }
});

test('writer rejects SOUL/meta paths, traversal, invalid JSON and oversized fields without touching the store', () => {
  const dir = tempDir(); scaffold.ensureScaffold(dir);
  try {
    const before = snapshot(dir);
    for (const target of ['SOUL.md', 'MEMORY.md', 'index.md', 'log.md', 'raw/source.md', '../escape.md', '/etc/passwd.md', 'user/../x.md']) {
      assert.throws(() => applyOperations(dir, { operations: [page({ target })] }));
    }
    assert.throws(() => applyOperations(dir, { operations: [page({ summary: '超'.repeat(49) })] }));
    for (const raw of ['not json', '[]', '{"operations": "x"}', '{"action":"eval"}', '{"operations":[{"op":"add"}]}']) assert.throws(() => parseModelOutput(raw));
    assert.throws(() => applyOperations(dir, { operations: [page({ op: 'update', target: 'user/missing.md' })] }));
    assert.deepEqual(snapshot(dir), before);
  } finally { cleanup(dir); }
});

test('disabled memory performs zero injection, zero quick-model calls and zero writes', async () => {
  const dir = tempDir();
  try {
    let calls = 0;
    const service = createMemoryService({ dir, readPreference: () => 'mock::quick', generateText: () => { calls++; return '{"operations":[]}'; } });
    assert.deepEqual(service.setEnabled(false), { enabled: false });
    const before = snapshot(dir);
    assert.equal(service.onTurnPersisted(turn()).scheduled, false);
    const original = 'BASE SYSTEM PROMPT';
    assert.equal(service.applySystem(original, request('我喜欢喝什么咖啡')), original);
    await service.afterRunSettled();
    assert.equal(calls, 0); assert.deepEqual(snapshot(dir), before);
  } finally { cleanup(dir); }
});

test('enabled memory injects boot/retrieval into the model prompt, updates last_access only for injected pages and writes after reply', async () => {
  const dir = tempDir();
  try {
    let mode = 'add'; const requests = [];
    const service = createMemoryService({ dir, readPreference: () => 'mock::quick', generateText: req => {
      requests.push(req);
      if (mode === 'add') return JSON.stringify({ operations: [page({ content: '用户喜欢喝不加糖的美式咖啡。', sources: ['chat:topic-1:u1'] })] });
      return JSON.stringify({ operations: [] });
    } });
    service.setEnabled(true);
    const added = service.onTurnPersisted(turn()); assert.equal(added.scheduled, true);
    assert.equal(service.onTurnPersisted(turn({ assistantId: 'assistant-regenerated' })).scheduled, false);
    await service.afterRunSettled();
    assert.equal(requests.length, 1); assert.equal(requests[0].uniqueModelId, 'mock::quick'); assert.equal(requests[0].utilityTask, true);
    assert.ok(fs.existsSync(path.join(dir, 'user/preferences.md')));
    const status = await service.status(); assert.equal(status.lastRun.status, 'done'); assert.equal(status.lastRun.changes.length, 1); assert.ok(status.lastRun.durationMs >= 0);
    // Another page does not match the coffee question and must not have its last_access changed.
    scaffold.atomicWrite(path.join(dir, 'projects/active/unrelated.md'), scaffold.renderPage({ title: '无关项目', summary: '一个完全无关的项目', type: 'project', salience: 2, tags: ['其他'], sources: [], date: '2020-01-01', last_access: '2020-01-01', body: '只有部署脚本。' }));
    scaffold.regenerateIndex(dir);
    const system = 'BASE SYSTEM PROMPT';
    const injected = service.applySystem(system, request('我喜欢喝什么咖啡？', 'topic-inject'));
    assert.match(injected, /BASE SYSTEM PROMPT/); assert.match(injected, /长期记忆/); assert.match(injected, /相关记忆/); assert.match(injected, /美式咖啡/);
    const updated = scaffold.readPageFile(dir, 'user/preferences.md'); assert.equal(updated.frontmatter.last_access, scaffold.localDate());
    const unrelated = scaffold.readPageFile(dir, 'projects/active/unrelated.md'); assert.equal(unrelated.frontmatter.last_access, '2020-01-01');
    // Same session same day does not stamp again; disabled stops injection.
    service.applySystem(system, request('再问一次咖啡', 'topic-inject'));
    service.setEnabled(false); assert.equal(service.applySystem(system, request('咖啡', 'topic-2')), system);
    // A later distinct turn can write again.
    mode = 'add';
    service.setEnabled(true); assert.equal(service.onTurnPersisted(turn({ userId: 'u2', assistantId: 'a2', userText: '记住我不吃香菜', assistantText: '好的，你不吃香菜。' })).scheduled, true);
    await service.afterRunSettled();
    assert.equal(requests.length, 2);
  } finally { cleanup(dir); }
});

test('quick-model failures, timeout and invalid writes only update status, never corrupt memory or fail chat', async () => {
  for (const [name, generate, timeoutMs] of [
    ['invalid-json', () => 'I think this is not json', 1000],
    ['invalid-path', () => JSON.stringify({ operations: [page({ target: '../../etc/passwd.md' })] }), 1000],
    ['timeout', () => new Promise(() => {}), 30]
  ]) {
    const dir = tempDir();
    try {
      const service = createMemoryService({ dir, timeoutMs, readPreference: () => 'mock::quick', generateText: generate });
      service.setEnabled(true);
      const before = snapshot(dir);
      assert.equal(service.onTurnPersisted(turn()).scheduled, true);
      await service.afterRunSettled();
      assert.deepEqual(snapshot(dir), before, name + ' should not write memory files');
      const status = await service.status(); assert.equal(status.lastRun.status, 'failed', name); assert.ok(status.lastRun.error);
      if (name === 'timeout') assert.match(status.lastRun.error, /超时/);
      assert.equal(service.applySystem('chat still works', request('你好')), 'chat still works\n\n---\n\n' + renderBootBlock(dir));
    } finally { cleanup(dir); }
  }
});

test('missing quick model records a failure without calling the model', async () => {
  const dir = tempDir();
  try {
    let calls = 0;
    const service = createMemoryService({ dir, readPreference: () => undefined, generateText: () => { calls++; return '{}'; } });
    service.setEnabled(true);
    assert.equal(service.onTurnPersisted(turn()).scheduled, true);
    await service.afterRunSettled();
    assert.equal(calls, 0); const status = await service.status(); assert.equal(status.lastRun.status, 'failed'); assert.match(status.lastRun.error, /未配置.*快速模型/);
  } finally { cleanup(dir); }
});

test('consecutive rapid replies are serialized and keep the store valid', async () => {
  const dir = tempDir();
  try {
    let active = 0, maxActive = 0;
    const service = createMemoryService({ dir, timeoutMs: 2000, readPreference: () => 'mock::quick', generateText: async req => {
      active++; maxActive = Math.max(maxActive, active);
      await new Promise(resolve => setTimeout(resolve, 8));
      active--;
      const marker = /<用户消息>\n([^\n]+)\n<\/用户消息>/.exec(req.prompt)?.[1] || 'x';
      return JSON.stringify({ operations: [page({ target: `user/fact-${marker}.md`, title: `事实 ${marker}`, summary: `关于 ${marker} 的稳定事实`, content: `用户记住了事实 ${marker}。` })] });
    } });
    service.setEnabled(true);
    for (let i = 1; i <= 5; i++) assert.equal(service.onTurnPersisted(turn({ topicId: `topic-${i}`, userId: `u${i}`, assistantId: `a${i}`, userText: `fact${i}`, assistantText: `好的 ${i}` })).scheduled, true);
    await service.afterRunSettled();
    assert.equal(maxActive, 1);
    for (let i = 1; i <= 5; i++) assert.equal(fs.existsSync(path.join(dir, `user/fact-fact${i}.md`)), true);
    const index = fs.readFileSync(path.join(dir, 'index.md'), 'utf8');
    for (let i = 1; i <= 5; i++) assert.match(index, new RegExp(`fact-fact${i}\\.md`));
    const status = await service.status(); assert.equal(status.lastRun.status, 'done');
  } finally { cleanup(dir); }
});
