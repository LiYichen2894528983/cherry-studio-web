'use strict';
const path = require('node:path');
const { HttpError } = require('./http.cjs');

function endpoint(value) {
  let url;
  try { url = new URL(value); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash || url.search) return null;
  return url.href;
}

// Keep the rule identical to v2.2.9's buildMcpWireWildcard.
function promptRule(name) {
  if (typeof name !== 'string') return null;
  let slug = name.trim().toLowerCase().replace(/[^a-z0-9]+(.)/g, (_, char) => char.toUpperCase()).replace(/[^a-zA-Z0-9]/g, '');
  if (slug && !/^[a-zA-Z_]/.test(slug)) slug = '_' + slug;
  return `mcp__${slug}__*`;
}

function createMcpPolicy(http = '', stdio = '') {
  const urls = new Set(http.split(',').map((item) => endpoint(item.trim())).filter(Boolean));
  let commands = [];
  if (stdio) {
    commands = JSON.parse(stdio);
    if (!Array.isArray(commands) || commands.some((item) => !path.isAbsolute(item?.command || '') ||
        !Array.isArray(item.args) || item.args.some((arg) => typeof arg !== 'string'))) {
      throw new Error('CHERRY_MCP_STDIO 必须是绝对可执行文件和固定参数的 JSON 数组');
    }
  }
  function allowed(server) {
    if (!server || server.dxtPath || server.dxtVersion || server.registryUrl) return false;
    if (server.type === 'inMemory' && server.installSource === 'builtin' && !server.command && !server.baseUrl && !server.args?.length) {
      const env = Object.entries(server.env || {});
      if (['@cherry/sequentialthinking', '@cherry/fetch'].includes(server.name)) return env.length === 0;
      if (server.name === '@cherry/memory') return env.every(([key, value]) => key === 'MEMORY_FILE_PATH' && !value);
    }
    if (Object.keys(server.env || {}).length) return false;
    if (server.type === 'streamableHttp' || server.type === 'sse') {
      return !server.command && !server.args?.length && urls.has(endpoint(server.baseUrl));
    }
    return server.type === 'stdio' && !server.baseUrl && commands.some((item) =>
      item.command === server.command && JSON.stringify(item.args) === JSON.stringify(server.args || []));
  }
  return {
    allowed,
    enforce(server) {
      if (!allowed(server)) throw new HttpError(403, 'MCP 端点或 stdio 命令未在服务端授权');
    }
  };
}

module.exports = { createMcpPolicy, promptRule };
