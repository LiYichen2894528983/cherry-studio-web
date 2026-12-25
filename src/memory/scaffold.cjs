'use strict';
// Markdown memory store compatible with dsh-plugin-memory v0.22.3 (MIT).
// This is a separate store for ordinary Web Chat; it never touches Agent memory.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const CATEGORY_DIRS = ['identity', 'user', 'skills', 'decisions', 'projects/active', 'projects/archive', 'concepts', 'raw'];
const ROOT_FILES = ['SOUL.md', 'MEMORY.md', 'BOOTSTRAP.md', 'index.md', 'log.md'];
const META_FILES = new Set(['SOUL.md', 'MEMORY.md', 'BOOTSTRAP.md', 'index.md', 'log.md']);
const USER_EDITABLE = new Set(['SOUL.md', 'MEMORY.md', 'BOOTSTRAP.md']);
const EDITABLE_ROOTS = ['identity', 'user', 'skills', 'decisions', 'projects', 'concepts'];
const SUMMARY_MAX = 48;
const PAGE_TYPES = ['identity', 'user', 'fact', 'decision', 'skill', 'concept', 'project'];
const SECTIONS = [
  ['identity', 'identity（自我）'], ['user', 'user（关于用户）'], ['decisions', 'decisions（决策）'],
  ['projects', 'projects（项目）'], ['skills', 'skills（程序性记忆）'], ['concepts', 'concepts（概念）']
];

const SOUL_TEMPLATE = `# SOUL — 人格与灵魂

> 本文件由用户手动管理，对话记忆整理不会修改它。它描述长期对话中助手的称呼、语气、原则与边界。

## 身份

- **名字**：_（由用户在对话记忆页面填写）_
- **角色**：_（由用户填写）_

## 性格特质

- _（由用户填写）_

## 核心价值观

- _（由用户填写）_

## 沟通风格

- **语言**：_（由用户填写）_
- **长度与结构**：_（由用户填写）_

## 边界

- _（由用户填写）_
`;

const MEMORY_TEMPLATE = `# MEMORY — 对话记忆库说明

> 本目录是一套可移植的 markdown 记忆库，格式兼容 dsh-plugin-memory。助手在需要时先读 \`index.md\` 定位页面。

## 目录

- \`SOUL.md\`：用户手动管理的人格与回答风格。
- \`MEMORY.md\`：本说明。
- \`BOOTSTRAP.md\`：用户初始设定清单。
- \`index.md\`：每页一行的目录，由各页 frontmatter 的 \`summary\` 派生。
- \`log.md\`：只在记忆真实变更时追加的时间线。
- \`identity/\`、\`user/\`、\`skills/\`、\`decisions/\`、\`projects/active/\`、\`projects/archive/\`、\`concepts/\`：普通记忆页。
- \`raw/\`：只读源材料，不参与自动检索。

## 页面 frontmatter

\`\`\`yaml
---
title: 页面标题
summary: 不超过 48 字的一句话摘要
type: identity | user | fact | decision | skill | concept | project
salience: 2
last_access: 2026-01-01
tags: []
sources: []
---
\`\`\`

\`salience\`：1 热、2 温、3 冷。页面正文记录稳定事实、偏好的细节与来源；被实际注入后才更新 \`last_access\`。
`;

const BOOTSTRAP_TEMPLATE = `---
status: pending
---

# BOOTSTRAP — 用户可选手动设定

> 本清单仅供用户在对话记忆管理页自行完善，对话模型不会自动改写 SOUL.md。

- [ ] 助手称呼与语气
- [ ] 用户偏好称呼
- [ ] 回答语言、长度与边界
`;

const INDEX_TEMPLATE = `# Memory Index

> 内容目录 / 路由表：每页一行，摘要来自页面的 frontmatter \`summary:\`。

## 元记忆

- [SOUL.md](SOUL.md) — 人格与灵魂，由用户手动管理。
- [BOOTSTRAP.md](BOOTSTRAP.md) — 用户可选手动设定。
- [MEMORY.md](MEMORY.md) — 记忆库说明。
- [log.md](log.md) — 时间线（append-only）。

## identity（自我）

_（暂无）_

## user（关于用户）

_（暂无）_

## decisions（决策）

_（暂无）_

## projects（项目）

_（暂无）_

## skills（程序性记忆）

_（暂无）_

## concepts（概念）

_（暂无）_
`;

const LOG_TEMPLATE = `# Memory Log

> append-only 时间线。每条：\`## [YYYY-MM-DD] <kind> | <title>\`，仅记录真实记忆变更。
`;

function ensureScaffold(dir) {
  const created = [];
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const sub of CATEGORY_DIRS) {
    const target = path.join(dir, sub);
    if (!fs.existsSync(target)) { fs.mkdirSync(target, { recursive: true, mode: 0o700 }); created.push(sub); }
  }
  const templates = { 'SOUL.md': SOUL_TEMPLATE, 'MEMORY.md': MEMORY_TEMPLATE, 'BOOTSTRAP.md': BOOTSTRAP_TEMPLATE, 'index.md': INDEX_TEMPLATE, 'log.md': LOG_TEMPLATE };
  for (const [name, template] of Object.entries(templates)) {
    const target = path.join(dir, name);
    if (fs.existsSync(target)) continue;
    try { fs.writeFileSync(target, template, { encoding: 'utf8', flag: 'wx', mode: 0o600 }); created.push(name); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  return created;
}

function atomicWrite(target, content) {
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = path.join(dir, '.' + path.basename(target) + '.' + process.pid + '.' + crypto.randomBytes(5).toString('hex') + '.tmp');
  try {
    fs.writeFileSync(temp, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, target);
  } catch (error) { try { fs.unlinkSync(temp); } catch {} throw error; }
}

function normalizeNewlines(text) { return String(text ?? '').replace(/\r\n?/g, '\n'); }
function clipChars(text, max) { const chars = Array.from(String(text ?? '')); return chars.length <= max ? chars.join('') : chars.slice(0, Math.max(0, max - 1)).join('') + '…'; }
function normalizeSummary(text) { return clipChars(String(text ?? '').replace(/\s+/g, ' ').trim(), SUMMARY_MAX); }

function parseScalar(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return '';
  if (value.startsWith('[') && value.endsWith(']')) {
    const inner = value.slice(1, -1);
    const items = [];
    let current = '', quote = null;
    for (let i = 0; i < inner.length; i++) {
      const ch = inner[i];
      if (quote) { if (ch === quote) quote = null; else current += ch; continue; }
      if (ch === '"' || ch === "'") { quote = ch; continue; }
      if (ch === ',') { if (current.trim()) items.push(current.trim()); current = ''; continue; }
      current += ch;
    }
    if (current.trim()) items.push(current.trim());
    return items;
  }
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) return value.slice(1, -1);
  if (/^-?\d+$/.test(value)) return Number(value);
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (value === 'null') return null;
  return value;
}

function parseFrontmatter(text) {
  const source = normalizeNewlines(text);
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(source);
  if (!match) return { frontmatter: {}, body: source, hasFrontmatter: false };
  const frontmatter = {};
  let key = null;
  for (const line of match[1].split('\n')) {
    if (!line.trim()) continue;
    if (/^\s+-\s+/.test(line) && key) {
      if (!Array.isArray(frontmatter[key])) frontmatter[key] = [];
      frontmatter[key].push(String(line.replace(/^\s+-\s+/, '').trim().replace(/^["']|["']$/g, '')));
      continue;
    }
    const pair = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (!pair) continue;
    key = pair[1];
    frontmatter[key] = pair[2] === '' ? [] : parseScalar(pair[2]);
  }
  return { frontmatter, body: source.slice(match[0].length), hasFrontmatter: true };
}

function yamlValue(value) {
  if (Array.isArray(value)) return '[' + value.map(item => JSON.stringify(String(item))).join(', ') + ']';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(String(value ?? '').replace(/\s+/g, ' ').trim());
}

function renderPage({ title, summary, type, salience, tags = [], sources = [], date, last_access, body }) {
  const fm = [
    ['title', clipChars(String(title).replace(/\s+/g, ' ').trim(), 80)],
    ['summary', normalizeSummary(summary)],
    ['type', type],
    ['salience', Math.min(3, Math.max(1, Number(salience) || 2))],
    ['date', date || new Date().toISOString().slice(0, 10)],
    ['last_access', last_access || date || new Date().toISOString().slice(0, 10)],
    ['tags', Array.isArray(tags) ? tags : []],
    ['sources', Array.isArray(sources) ? sources : []]
  ];
  return '---\n' + fm.map(([k, v]) => `${k}: ${yamlValue(v)}`).join('\n') + '\n---\n\n' + normalizeNewlines(body).replace(/^\n+/, '').trimEnd() + '\n';
}

function safeRelative(rel) {
  if (typeof rel !== 'string' || !rel || rel.length > 160 || rel.includes('\\') || rel.includes('\0')) return null;
  if (path.isAbsolute(rel)) return null;
  const parts = rel.split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || part.startsWith('.'))) return null;
  if (!rel.endsWith('.md')) return null;
  if (META_FILES.has(rel)) return rel;
  if (!EDITABLE_ROOTS.includes(parts[0]) || parts[0] === 'raw') return null;
  if (parts.length > 4) return null;
  if (parts.some(part => !/^[\p{L}\p{N}][\p{L}\p{N}_.-]*$/u.test(part))) return null;
  if (parts[0] === 'projects' && parts.length > 1 && !['active', 'archive'].includes(parts[1]) && parts.length > 2) return null;
  return rel;
}

function resolvePagePath(dir, rel) {
  const safe = safeRelative(rel);
  if (!safe) throw new Error('记忆页面路径无效');
  const absolute = path.resolve(dir, safe);
  if (!absolute.startsWith(path.resolve(dir) + path.sep)) throw new Error('记忆页面路径无效');
  return { rel: safe, absolute };
}

function readPageFile(dir, rel) {
  const { rel: safe, absolute } = resolvePagePath(dir, rel);
  const text = normalizeNewlines(fs.readFileSync(absolute, 'utf8'));
  return { path: safe, text, ...parseFrontmatter(text) };
}

function listPageFiles(dir) {
  const out = [];
  const walk = (absolute, relative) => {
    let entries;
    try { entries = fs.readdirSync(absolute, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const rel = relative ? relative + '/' + entry.name : entry.name;
      const abs = path.join(absolute, entry.name);
      if (entry.isDirectory()) {
        if (relative === '' && (entry.name === 'raw' || !EDITABLE_ROOTS.includes(entry.name))) continue;
        walk(abs, rel); continue;
      }
      if (entry.isFile() && entry.name.endsWith('.md') && !META_FILES.has(rel) && safeRelative(rel)) out.push(rel);
    }
  };
  walk(dir, '');
  return out.sort();
}

function regenerateIndex(dir) {
  const pages = listPageFiles(dir).map(rel => {
    try {
      const file = readPageFile(dir, rel);
      const fm = file.frontmatter;
      return { path: rel, body: file.body, title: String(fm.title || path.basename(rel, '.md')), summary: normalizeSummary(fm.summary || ''), salience: Number(fm.salience) || 2 };
    } catch { return null; }
  }).filter(Boolean);
  const lines = ['# Memory Index', '', '> 内容目录 / 路由表：每页一行，摘要来自页面的 frontmatter `summary:`。', '', '## 元记忆', '',
    '- [SOUL.md](SOUL.md) — 人格与灵魂，由用户手动管理。',
    '- [BOOTSTRAP.md](BOOTSTRAP.md) — 用户可选手动设定。',
    '- [MEMORY.md](MEMORY.md) — 记忆库说明。',
    '- [log.md](log.md) — 时间线（append-only）。'];
  for (const [prefix, title] of SECTIONS) {
    lines.push('', `## ${title}`, '');
    const items = pages.filter(page => page.path.startsWith(prefix + '/'));
    if (!items.length) { lines.push('_（暂无）_'); continue; }
    for (const page of items) {
      const label = clipChars(page.title.replace(/\s+/g, ' '), 32);
      lines.push(`- [${label}](${page.path}) — ${page.summary} \`salience:${page.salience}\``);
    }
  }
  const content = lines.join('\n') + '\n';
  const target = path.join(dir, 'index.md');
  let previous = null;
  try { previous = fs.readFileSync(target, 'utf8'); } catch {}
  if (previous !== content) atomicWrite(target, content);
  return content;
}

function appendLog(dir, kind, title, detail = '', date = localDate()) {
  const line = `## [${date}] ${String(kind).replace(/[|\n\r]/g, ' ').trim()} | ${String(title).replace(/[\n\r]/g, ' ').trim()}`;
  const target = path.join(dir, 'log.md');
  let previous = '';
  try { previous = normalizeNewlines(fs.readFileSync(target, 'utf8')); } catch {}
  const entry = `${line}\n${detail ? '\n' + normalizeNewlines(detail).trim() + '\n' : ''}`;
  atomicWrite(target, (previous.trimEnd() + '\n\n' + entry).replace(/^\n+/, ''));
}

function localDate(now = new Date()) {
  const offset = now.getTimezoneOffset() * 60000;
  return new Date(now.getTime() - offset).toISOString().slice(0, 10);
}

function touchLastAccess(dir, paths, date = localDate()) {
  const touched = [];
  for (const rel of [...new Set(paths)]) {
    try {
      const file = readPageFile(dir, rel);
      if (META_FILES.has(file.path) || file.frontmatter.last_access === date) continue;
      file.frontmatter.last_access = date;
      atomicWrite(path.join(dir, file.path), renderPage({
        title: file.frontmatter.title || path.basename(file.path, '.md'), summary: file.frontmatter.summary || '',
        type: file.frontmatter.type || 'fact', salience: file.frontmatter.salience, tags: file.frontmatter.tags,
        sources: file.frontmatter.sources, date: file.frontmatter.date || date, last_access: date, body: file.body
      }));
      touched.push(file.path);
    } catch {}
  }
  return touched;
}

function listPages(dir, query = '') {
  const q = String(query || '').trim().toLowerCase();
  const pages = [];
  for (const rel of ['SOUL.md', 'BOOTSTRAP.md', 'MEMORY.md', ...listPageFiles(dir)]) {
    let file;
    try { file = readPageFile(dir, rel); } catch { continue; }
    const fm = file.frontmatter;
    const title = String(fm.title || (rel === 'SOUL.md' ? 'SOUL — 人格与灵魂' : rel === 'MEMORY.md' ? 'MEMORY — 记忆库说明' : rel === 'BOOTSTRAP.md' ? 'BOOTSTRAP — 手动设定' : path.basename(rel, '.md')));
    const summary = normalizeSummary(fm.summary || clipChars(file.body.replace(/[#>*_`-]+/g, ' ').replace(/\s+/g, ' ').trim(), SUMMARY_MAX));
    if (q && !`${rel}\n${title}\n${summary}\n${file.text}`.toLowerCase().includes(q)) continue;
    pages.push({ path: rel, title, summary, type: fm.type || (META_FILES.has(rel) ? 'meta' : 'fact'), salience: Number(fm.salience) || 2,
      last_access: fm.last_access || fm.date || '', tags: Array.isArray(fm.tags) ? fm.tags : [], editable: true,
      deletable: !META_FILES.has(rel), meta: META_FILES.has(rel) });
  }
  return pages;
}

function saveUserPage(dir, rel, content) {
  const { rel: safe, absolute } = resolvePagePath(dir, rel);
  if (!USER_EDITABLE.has(safe) && META_FILES.has(safe)) throw new Error('该文件不可编辑');
  if (typeof content !== 'string' || content.length > 65536 || content.includes('\0')) throw new Error('页面内容无效或过大');
  ensureScaffold(dir);
  const normalized = normalizeNewlines(content);
  let previous = null;
  try { previous = fs.readFileSync(absolute, 'utf8'); } catch {}
  if (previous === normalized) return { ok: true, changed: false, path: safe };
  atomicWrite(absolute, normalized);
  if (!META_FILES.has(safe)) regenerateIndex(dir);
  appendLog(dir, 'edit', safe === 'SOUL.md' ? '更新 SOUL.md' : '编辑 ' + (parseFrontmatter(normalized).frontmatter.title || safe), '用户在 Web 设置中手动编辑。');
  return { ok: true, changed: true, path: safe };
}

function deleteUserPage(dir, rel) {
  const { rel: safe, absolute } = resolvePagePath(dir, rel);
  if (META_FILES.has(safe)) throw new Error('元记忆文件不可删除');
  let title = path.basename(safe, '.md'), existed = false;
  try { const file = readPageFile(dir, safe); title = String(file.frontmatter.title || title); fs.unlinkSync(absolute); existed = true; } catch (error) { if (error.code !== 'ENOENT') throw error; }
  regenerateIndex(dir);
  if (existed) appendLog(dir, 'forget', title, '用户在 Web 设置中删除页面。');
  return { ok: true, changed: existed, path: safe };
}

module.exports = {
  CATEGORY_DIRS, ROOT_FILES, META_FILES, USER_EDITABLE, SUMMARY_MAX, PAGE_TYPES,
  SOUL_TEMPLATE, MEMORY_TEMPLATE, BOOTSTRAP_TEMPLATE, INDEX_TEMPLATE, LOG_TEMPLATE,
  ensureScaffold, atomicWrite, normalizeNewlines, clipChars, normalizeSummary, parseFrontmatter,
  renderPage, safeRelative, resolvePagePath, readPageFile, listPageFiles, regenerateIndex, appendLog,
  localDate, touchLastAccess, listPages, saveUserPage, deleteUserPage
};
