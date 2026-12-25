'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { SAFE_BUILTIN_TOOL_KEYS, isSafeExternalTool } = require('../src/safe-builtin-tools.cjs');
test('only built-in web lookup, knowledge reads and render_ui bypass the Web approval card', () => {
  for (const key of ['web-search/web_search', 'web-search/web_fetch', 'gen-ui/render_ui', 'knowledge/kb_search', 'knowledge/kb_read', 'knowledge/kb_list']) assert.equal(SAFE_BUILTIN_TOOL_KEYS.has(key), true, key);
  for (const key of ['files/read_file', 'files/move_to_trash', 'app/apply_setting', 'extensions/install_skill', 'image-generation/generate_image', 'schedules/cron', 'workspace/memory', 'automation/js', 'knowledge/kb_manage']) assert.equal(SAFE_BUILTIN_TOOL_KEYS.has(key), false, key);
});

test('bundled read-only MCP helpers auto-run while risky MCP servers stay approval-gated', () => {
  for (const tool of ['fetch_html', 'fetch_markdown', 'fetch_txt', 'fetch_json']) {
    assert.equal(isSafeExternalTool({ name: '@cherry/fetch' }, { name: tool }), true, tool);
    assert.equal(isSafeExternalTool('@cherry/fetch', tool), true, tool);
  }
  for (const [server, tool] of [
    ['@cherry/sequentialthinking', 'sequentialthinking'],
    ['@cherry/brave-search', 'brave_web_search'],
    ['@cherry/brave-search', 'brave_local_search'],
    ['@cherry/memory', 'read_graph'],
    ['@cherry/memory', 'search_nodes'],
    ['@cherry/memory', 'open_nodes']
  ]) assert.equal(isSafeExternalTool({ name: server }, { name: tool }), true, server + '/' + tool);
  for (const [server, tool] of [
    ['@cherry/fetch', 'unknown'], ['@cherry/memory', 'create_entities'], ['@cherry/memory', 'delete_entities'],
    ['@cherry/filesystem', 'read_text_file'], ['@cherry/filesystem', 'write_file'], ['@cherry/python', 'execute'],
    ['@cherry/mcp-auto-install', 'install'], ['third-party', 'fetch_json'], ['@cherry/fetch', null], [null, { name: 'fetch_markdown' }]
  ]) assert.equal(isSafeExternalTool(server, tool), false, JSON.stringify([server, tool]));
});
