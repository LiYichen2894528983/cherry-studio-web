'use strict';
const { promises: fs, constants } = require('node:fs');
const path = require('node:path');
const { HttpError } = require('./http.cjs');
const { ID } = require('./files.cjs');

const marker = 'web-read-v1';
const enabledKey = Symbol.for('cherry-web.agent-policy');
const maxBytes = 2 * 1024 * 1024;
const extensions = new Set(['.txt', '.md', '.csv', '.tsv', '.json', '.log']);

function managedAgent(agent) {
  return agent?.type === 'pi-durable' && agent.configuration?.web_workspace_policy === marker &&
    agent.configuration?.builtin_role === undefined;
}

function needManagedAgent(agent) {
  if (!managedAgent(agent)) throw new HttpError(403, '此会话需要 Web 受控 Agent');
  return agent;
}

function safePart(part) {
  return typeof part === 'string' && part.length > 0 && Buffer.byteLength(part) <= 180 &&
    !part.startsWith('.') && !/[\\/:*?"<>|\x00-\x1f\x7f]/.test(part) && !/[. ]$/.test(part);
}

function workspaceLayout(profile, session) {
  const created = new Date(session?.createdAt);
  if (!ID.test(session?.id || '') || !Number.isFinite(created.valueOf()) || session?.workspace?.type !== 'system') {
    throw new HttpError(403, '请选择系统工作区');
  }
  return path.join(profile, 'Data', 'Agents', 'system', created.toISOString().slice(0, 10), session.id);
}

async function makeDirectoryTree(parent, relative) {
  const root = await fs.realpath(parent);
  let current = root;
  for (const part of relative.split(path.sep)) {
    if (!safePart(part)) throw new HttpError(403, '工作区路径无效');
    current = path.join(current, part);
    let info = await fs.lstat(current).catch((error) => { if (error.code !== 'ENOENT') throw error; });
    if (!info) {
      await fs.mkdir(current, { mode: 0o700 }).catch((error) => { if (error.code !== 'EEXIST') throw error; });
      info = await fs.lstat(current);
    }
    if (!info.isDirectory() || info.isSymbolicLink() || await fs.realpath(current) !== current) {
      throw new HttpError(403, '工作区目录无效');
    }
  }
  return current;
}

async function prepareWorkspace(profile, session) {
  const target = workspaceLayout(profile, session);
  return makeDirectoryTree(profile, path.relative(profile, target));
}

async function safeReadPath(workspace, input) {
  const name = input?.path;
  if (typeof name !== 'string' || path.isAbsolute(name)) return null;
  const parts = name.split('/');
  if (parts.length > 8 || parts.some((part) => !safePart(part)) ||
      !extensions.has(path.extname(parts.at(-1)).toLowerCase())) return null;
  try {
    if (await fs.realpath(workspace) !== workspace) return null;
    let current = workspace;
    for (const [index, part] of parts.entries()) {
      current = path.join(current, part);
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink()) return null;
      if (index < parts.length - 1) {
        if (!stat.isDirectory()) return null;
      } else if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxBytes) return null;
    }
    return await fs.realpath(current) === current ? current : null;
  } catch { return null; }
}

function scopedRead(tool, workspace) {
  return {
    ...tool,
    description: 'Read a plain-text file in the current workspace. Use its relative path, for example uploads/note.txt. Each read requires user approval.',
    async execute(input) {
      const file = await safeReadPath(workspace, input);
      if (!file) throw new Error('只能读取当前工作区内的普通文本文件');
      const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxBytes) throw new Error('工作区文件超出读取范围');
        const bytes = Buffer.alloc(stat.size);
        let size = 0;
        while (size < bytes.length) {
          const { bytesRead } = await handle.read(bytes, size, bytes.length - size, size);
          if (!bytesRead) break;
          size += bytesRead;
        }
        const lines = bytes.subarray(0, size).toString('utf8').split(/\r?\n/);
        const offset = Number.isSafeInteger(input.offset) && input.offset > 0 ? input.offset - 1 : 0;
        const count = Number.isSafeInteger(input.limit) && input.limit > 0 ? Math.min(input.limit, 500) : 500;
        const text = lines.slice(offset, offset + count).join('\n').slice(0, 24000);
        return { output: [{ type: 'text', text }], isError: false };
      } finally {
        await handle.close();
      }
    }
  };
}

async function addMessageFiles(workspace, parts, files) {
  const uploaded = [];
  for (const part of parts || []) {
    if (part?.type !== 'file') continue;
    const id = part.providerMetadata?.cherry?.fileEntryId;
    if (!ID.test(id || '') || !safePart(part.filename) || Buffer.byteLength(part.filename) > 140 ||
        !extensions.has(path.extname(part.filename).toLowerCase())) continue;
    const source = await files.fromManaged(id);
    if (!source || (await fs.stat(source)).size > maxBytes) continue;
    const folder = await makeDirectoryTree(workspace, 'uploads');
    const name = id + '-' + part.filename;
    const output = path.join(folder, name);
    try { await fs.copyFile(source, output, constants.COPYFILE_EXCL); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    const relative = 'uploads/' + name;
    if (await safeReadPath(workspace, { path: relative })) uploaded.push(relative);
  }
  return uploaded;
}

const AGENT_PERMISSION_MODES = new Set(['default', 'acceptEdits', 'auto', 'bypassPermissions']);
function effectivePermissionMode(mode) {
  return typeof mode === 'string' && AGENT_PERMISSION_MODES.has(mode) ? mode : 'default';
}
// Web Agents only have the workspace-confined `read` tool. The explicit
// per-call confirmation stays on for the strict default mode; the user can
// opt into the upstream permissive modes for this safe read-only tool.
function readRequiresExplicitApproval(mode) {
  return effectivePermissionMode(mode) === 'default';
}
function mergeAgentPermissionPatch(currentConfiguration, patchBody) {
  const configuration = patchBody?.configuration;
  if (!configuration || typeof configuration !== 'object' || Array.isArray(configuration) ||
      Object.keys(configuration).some((key) => key !== 'permission_mode')) {
    throw new HttpError(403, 'Web Agent 只能修改权限模式');
  }
  if (!AGENT_PERMISSION_MODES.has(configuration.permission_mode)) throw new HttpError(400, '不支持的权限模式');
  // Preserve the Web ownership marker, built-in role/avatar and all other
  // existing configuration keys while changing only the permission mode.
  return { ...patchBody, configuration: { ...(currentConfiguration || {}), permission_mode: configuration.permission_mode } };
}

module.exports = { enabledKey, marker, managedAgent, needManagedAgent, workspaceLayout, prepareWorkspace, safeReadPath, scopedRead, addMessageFiles,
  AGENT_PERMISSION_MODES, effectivePermissionMode, readRequiresExplicitApproval, mergeAgentPermissionPatch };
