'use strict';
// Built-in, read-only or UI-only tools that should run without an approval card.
// External MCP tools and side-effecting built-ins remain on per-call approval.
const SAFE_BUILTIN_TOOL_KEYS = new Set([
  'web-search/web_search',
  'web-search/web_fetch',
  'gen-ui/render_ui',
  'knowledge/kb_search',
  'knowledge/kb_read',
  'knowledge/kb_list'
]);
// Built-in read-only MCP tools that should not require a manual confirmation.
// Only named tools on bundled, known-safe servers are listed; all other
// external MCP tools and side-effecting built-ins remain approval-gated.
const SAFE_EXTERNAL_MCP_TOOLS = new Map([
  ['@cherry/fetch', new Set(['fetch_html', 'fetch_markdown', 'fetch_txt', 'fetch_json'])],
  ['@cherry/sequentialthinking', new Set(['sequentialthinking'])],
  ['@cherry/brave-search', new Set(['brave_web_search', 'brave_local_search'])],
  ['@cherry/memory', new Set(['read_graph', 'search_nodes', 'open_nodes'])]
]);
function isSafeExternalTool(server, tool) {
  const serverName = typeof server === 'string' ? server : server?.name;
  const toolName = typeof tool === 'string' ? tool : tool?.name;
  const allowed = SAFE_EXTERNAL_MCP_TOOLS.get(serverName);
  return Boolean(allowed && allowed.has(toolName));
}
module.exports = { SAFE_BUILTIN_TOOL_KEYS, isSafeExternalTool };
