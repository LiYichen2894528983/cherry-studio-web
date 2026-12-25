'use strict';
// BM25F retrieval adapted from dsh-plugin-memory v0.22.3 (MIT).
const fs = require('node:fs');
const path = require('node:path');
const { parseFrontmatter, normalizeNewlines } = require('./scaffold.cjs');
const META = new Set(['SOUL.md', 'MEMORY.md', 'BOOTSTRAP.md', 'index.md', 'log.md']);
const STOPWORDS = new Set(['的','了','是','在','和','与','及','或','我','你','他','她','它','这','那','一个','我们','你们','他们','就','都','也','还','很','非常','然后','因为','所以','但是','如果','可以','需要','什么','怎么','如何','时候','现在','以后','之前','之后','还是','没有','不是','就是','这个','那个','一下','有些','一些']);
const SYNONYMS = [
  ['sidebar', ['侧栏','侧边栏','右侧栏','sidebar']], ['timeline', ['时间轴','timeline']], ['memory', ['记忆','memory']],
  ['graph', ['图谱','graph']], ['plugin', ['插件','plugin']], ['export', ['导出','export']], ['desktop', ['桌面端','desktop']],
  ['settings', ['设置','settings']], ['deploy', ['部署','deploy']], ['test', ['测试','test']], ['docs', ['文档','docs','documentation']],
  ['release', ['发布','release','publish']], ['config', ['配置','config','configuration']], ['search', ['检索','搜索','search','retrieval']],
  ['decision', ['决策','decision']], ['preference', ['偏好','preference']], ['project', ['项目','project']],
  ['concept', ['概念','concept']], ['skill', ['技能','skill']], ['memoryStore', ['记忆库','memory store']]
];
const CJK = /[\u3400-\u4dbf\u4e00-\u9fff]/;
const FIELD_WEIGHT = { title: 3, tags: 2, body: 1 }, K1 = 1.2, B = 0.75;
function tokenize(text) {
  if (typeof text !== 'string' || !text) return [];
  const tokens = [];
  for (const word of text.toLowerCase().match(/[a-z][a-z0-9_-]{1,}/g) || []) tokens.push(word);
  for (const run of text.match(/[\u3400-\u4dbf\u4e00-\u9fff]+/g) || []) {
    if (run.length === 1) { if (!STOPWORDS.has(run)) tokens.push(run); continue; }
    for (let i = 0; i < run.length - 1; i++) { const gram = run.slice(i, i + 2); if (!STOPWORDS.has(gram)) tokens.push(gram); }
    for (const size of [3, 4]) for (let i = 0; i + size <= run.length; i++) { const term = run.slice(i, i + size); if (!STOPWORDS.has(term)) tokens.push(term); }
    if (run.length <= 6 && !STOPWORDS.has(run)) tokens.push(run);
  }
  return tokens;
}
function expandSynonyms(tokens) {
  const out = new Set(tokens), lower = tokens.map(t => t.toLowerCase());
  for (const [key, aliases] of SYNONYMS) {
    const present = aliases.some(alias => {
      const a = alias.toLowerCase();
      if (a === key) return lower.includes(key);
      if (CJK.test(a)) return tokens.includes(a) || tokens.some(t => t.includes(a));
      return lower.includes(a);
    });
    if (!present) continue;
    for (const alias of aliases) out.add(alias.toLowerCase());
    out.add(key);
  }
  return [...out];
}
function countTokens(tokens) { const map = new Map(); for (const token of tokens) map.set(token, (map.get(token) || 0) + 1); return map; }
function readPages(memoryDir) {
  const docs = [];
  const walk = dir => {
    let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== 'raw' && !entry.name.startsWith('.')) walk(absolute); continue; }
      if (!entry.isFile() || !entry.name.endsWith('.md') || META.has(entry.name)) continue;
      let text; try { text = normalizeNewlines(fs.readFileSync(absolute, 'utf8')); } catch { continue; }
      const { frontmatter, body } = parseFrontmatter(text);
      const tags = Array.isArray(frontmatter.tags) ? frontmatter.tags.join(' ') : String(frontmatter.tags || '');
      docs.push({ path: path.relative(memoryDir, absolute).split(path.sep).join('/'), title: String(frontmatter.title || entry.name.replace(/\.md$/, '')), tags, body, name: entry.name.replace(/\.md$/, ''), summary: String(frontmatter.summary || ''), frontmatter });
    }
  };
  walk(memoryDir);
  return docs;
}
function buildMemoryIndex(memoryDir) {
  if (typeof memoryDir !== 'string' || !fs.existsSync(memoryDir)) return { docs: [], df: new Map(), avgLen: 1 };
  const docs = [], df = new Map(); let total = 0;
  for (const raw of readPages(memoryDir)) {
    const titleTokens = tokenize(raw.title), tagTokens = tokenize(raw.tags), bodyTokens = tokenize(raw.body);
    const all = new Set([...titleTokens, ...tagTokens, ...bodyTokens]);
    for (const token of all) df.set(token, (df.get(token) || 0) + 1);
    total += all.size;
    docs.push({ ...raw, tf: { title: countTokens(titleTokens), tags: countTokens(tagTokens), body: countTokens(bodyTokens) }, fieldLen: bodyTokens.length });
  }
  return { docs, df, avgLen: docs.length ? Math.max(1, total / docs.length) : 1 };
}
function idf(df, total) { return Math.log(1 + (total - df + 0.5) / (df + 0.5)); }
function snippetFor(body, tokens, width = 160) {
  const lines = String(body).split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  let best = null, bestScore = 0;
  for (const line of lines) { const lower = line.toLowerCase(); let score = 0; for (const token of tokens) if (lower.includes(token.toLowerCase())) score++; if (score > bestScore) { best = line; bestScore = score; } }
  const text = best || lines[0] || '';
  const chars = Array.from(text); return chars.length > width ? chars.slice(0, width - 1).join('') + '…' : text;
}
function searchMemory(memoryDir, query, options = {}) {
  const limit = Number.isFinite(options.limit) && options.limit > 0 ? Math.trunc(options.limit) : 5;
  const baseTokens = tokenize(String(query || '')); if (!baseTokens.length) return [];
  const tokens = expandSynonyms(baseTokens), index = options.index || buildMemoryIndex(memoryDir), total = index.docs.length;
  if (!total) return [];
  const avgLen = index.avgLen || 1, includeSnippet = options.includeSnippet !== false, scored = [];
  for (const doc of index.docs) {
    let score = 0;
    for (const token of tokens) {
      const tf = (doc.tf.title.get(token) || 0) * FIELD_WEIGHT.title + (doc.tf.tags.get(token) || 0) * FIELD_WEIGHT.tags + (doc.tf.body.get(token) || 0) * FIELD_WEIGHT.body;
      if (!tf) continue;
      const lenNorm = 1 - B + B * (doc.fieldLen / avgLen);
      score += idf(index.df.get(token) || 0, total) * (tf * (K1 + 1)) / (K1 * lenNorm + tf);
    }
    if (score > 0) scored.push({ doc, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map(({ doc, score }) => ({ path: doc.path, title: doc.title, summary: doc.summary, score: Math.round(score * 1000) / 1000, snippet: includeSnippet ? snippetFor(doc.body, tokens) : '', body: doc.body }));
}
function renderRetrievalBlock(hits, maxChars = 900) {
  if (!Array.isArray(hits) || !hits.length) return '';
  const lines = ['### 相关记忆（按当前问题检索）']; let used = 0;
  for (const hit of hits) {
    let line = `- ${hit.title}（${hit.path}）：${hit.snippet}`;
    if (used + line.length > maxChars) {
      const room = maxChars - used - 1; if (room < 60) break;
      line = Array.from(line).slice(0, room - 1).join('') + '…';
    }
    lines.push(line); used += line.length;
  }
  return used === 0 ? '' : lines.join('\n');
}
module.exports = { tokenize, expandSynonyms, buildMemoryIndex, searchMemory, renderRetrievalBlock, readPages, META };
