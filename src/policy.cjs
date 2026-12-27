'use strict';
const { HttpError } = require('./http.cjs');

const DATA = new Set(['groups', 'notifications', 'assistants', 'topics', 'messages', 'providers', 'models', 'prompts', 'prompt-bindings', 'topic-folders', 'tags', 'quick-phrases', 'preset-assistants', 'presets', 'histories', 'usage', 'knowledge-bases', 'mcp-servers', 'agents', 'agent-sessions', 'paintings', 'translate', 'pins']);
const READ_ONLY = new Set(['files', 'pins', 'notifications', 'knowledge-bases', 'knowledge-items', 'agent-workspaces', 'agent-channels', 'mini-apps', 'mcp-servers', 'web-search-providers', 'skills', 'builtin-knowledge', 'resource-catalog', 'archives', 'ai-usage-records', 'search', 'agent-tasks', 'agent-task-runs', 'agent-task-conversations', 'mcp-tasks', 'mcp-event-subscriptions', 'notes']);
const LOCAL_CLOUD = new Set(['cherry_cloud.login.start', 'cherry_cloud.login.cancel', 'cherry_cloud.session.revoke']);
const IPC = new Set([
  'app.get_info', 'app.edition.get', 'app.mobile.get_android_download_url',
  'ai.provider.model.list', 'ai.provider.model.check', 'ai.embedding.embed_many', 'ai.stream.open', 'ai.stream.attach', 'ai.stream.abort',
  'ai.text.abort', 'ai.text.generate', 'ai.temporary_topic.create', 'ai.temporary_topic.delete', 'ai.temporary_topic.persist',
  'web_search.search_keywords', 'web_search.fetch_urls', 'ai.image.generate', 'ai.image.abort',
  'system.get_fonts', 'system.get_device_type', 'system.get_hostname', 'app.adjust_zoom', 'selection.get_linux_env_info', 'local_model.list', 'local_model.get_status', 'local_model.get_acceleration_capability',
  'ai.voice.models.list', 'ai.voice.model.describe', 'ai.voice.model.status', 'ai.voice.microphone.status', 'ai.speech.voices.list', 'ai.transcription.locales.list',
  'plugin.list', 'plugin.catalog', 'plugin.get', 'plugin.access.get', 'plugin.access.patch', 'binary.get_tool_snapshots', 'binary.get_latest_versions',
  'file_processing.list_available_processors', 'file_processing.get_task', 'file_processing.open_mineru.check_connectivity', 'app.cache_cleanup.inspect', 'api_gateway.models', 'computer_use.get_permission_status',
  'ovms.is_supported', 'mcp.protocol_install.list_pending',
  'backup.get_auto_sync_state', 'backup.manual_completion.record', 'backup.acknowledge_auto_sync_notification', 'window.is_maximized', 'window.is_full_screen', 'window.get_init_data',
  'cherry_cloud.account.get', 'cherry_cloud.account.refresh', 'cherry_cloud.status.get',
  ...LOCAL_CLOUD, 'ai.voice.session.state', 'system.get_native_theme',
  'ai.projection.attach', 'ai.projection.detach', 'ai.followups.enqueue', 'ai.followups.remove', 'ai.followups.reorder',
  'ai.followups.set_paused', 'ai.followups.send', 'ai.followups.begin_edit', 'ai.followups.release_edit',
  'ai.tool.get_result', 'ai.tool.respond_approval', 'mcp.tool.abort_call',
  'ai.agent.create', 'ai.agent.delete', 'ai.agent.session.reuse_or_create', 'ai.agent.session.delete',
  'trash.topic.archive', 'trash.topic.delete_permanently', 'trash.assistant_topics.archive',
  'trash.assistant.archive', 'trash.assistant.delete_permanently',
  'file.get_metadata', 'file.batch_get_metadata', 'file.batch_get_physical_paths', 'file.batch_get_dangling_states',
  'file.get_physical_path', 'file.create_internal_entry', 'file.read', 'file.read_text', 'file.extract_text',
  'knowledge.create_base', 'knowledge.restore_base', 'knowledge.delete_base', 'knowledge.add_items',
  'knowledge.delete_items', 'knowledge.reindex_items', 'knowledge.enable_embedding_model',
  'knowledge.search', 'knowledge.list_item_chunks',
  'mcp.server.restart', 'mcp.server.stop', 'mcp.server.remove', 'mcp.server.refresh_tools',
  'mcp.server.list_prompts', 'mcp.server.list_resources', 'mcp.server.list_resource_templates',
  'mcp.server.get_instructions', 'mcp.server.get_prompt', 'mcp.server.read_resource_preview',
  'mcp.server.get_version', 'mcp.catalog.observe', 'mcp.resource.observe', 'mcp.request.cancel',
  'skill.list_catalog', 'skill.list_for_agent', 'skill.install_from_zip', 'skill.marketplace.list', 'skill.marketplace.detail', 'skill.marketplace.install'
]);
const NOOP = new Set([
  'window.main.report_startup_state', 'window.main.set_minimum_size', 'window.main.reset_minimum_size', 'window.main.use_system_title_bar',
  'window.close', 'window.minimize', 'window.maximize', 'window.unmaximize', 'window.set_full_screen',
  'navigation.protocol_dispatch_ready', 'cherry_cloud.analytics.track', 'app.updater.check_for_update',
  'file.reveal_in_folder', 'system.shell.open_path', 'ai.stream.detach'
]);
const PREF = /^(?:app\.(?:language|onboarding\.provider_setup\.status|privacy\.(?:data_collection\.enabled|policy_version)|spell_check\.(?:enabled|languages)|user\.(?:name|avatar)|zoom_factor)|ui\.[a-z0-9_.]+|chat\.(?!code\.execution)[a-z0-9_.]+|topic\.(?:tab\.(?:show|position)|naming(?:\.enabled|_prompt))|assistant\.(?:icon_type|tab\.sort_type|archive\.related_topics)|agent\.(?:language|icon_type|session\.position|input\.suggestions\.enabled|commit_attribution\.enabled)|menu\.presentation_mode|image\.retry\.max_attempts|data\.(?:trash\.retention_days|export\.markdown\.(?:exclude_citations|force_dollar_math|show_model_name|show_model_provider|standardize_citations|use_topic_naming_for_message_title))|feature\.translate\.[a-z0-9_.]+|feature\.quick_assistant\.model_id|feature\.paintings\.default_model_id|model\.[a-z0-9_.]+|feature\.(?:(?:chat|translation|file_processing)\.[a-z0-9_.]+|notes\.(?:default_edit_mode|default_view_mode|font_family|font_size|full_width|line_breaks|show_tab_status|show_table_of_contents|show_workspace|sort_type)))$/;
const SECRET = /(?:^|[.])(?:api[_-]?keys?|access[_-]?token|refresh[_-]?token|session[_-]?token|password|private[_-]?key|client[_-]?secret|authorization|secret|credentials|extraHeaders|headers|env(?:[_-]?vars)?|cookie)$/i;
const KEY_PREFIX = 'cherry-web-stored-';
const forbidden = () => new HttpError(403, '当前 Web 版本未开放此操作');

function dataPath(request) {
  if (!request || !['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method) || typeof request.path !== 'string') throw forbidden();
  let pathname;
  try { pathname = decodeURIComponent(request.path.split('?')[0]); }
  catch { throw forbidden(); }
  if (!/^\/[a-z][a-z-]*(?:[:/]|$)/.test(pathname) || /[\\\x00-\x20]/.test(pathname) || pathname.includes('//') ||
      pathname.split('/').some((segment) => segment === '.' || segment === '..')) throw forbidden();
  const root = pathname.split(/[:/]/)[1];
  if (!DATA.has(root) && !(request.method === 'GET' && (READ_ONLY.has(root) || pathname === '/api-gateway/paired-devices'))) throw forbidden();
  if (pathname.endsWith('/auth-config') && !(request.method === 'GET' && /^\/providers\/[^/]+\/auth-config$/.test(pathname))) throw forbidden();
  return pathname;
}

function redact(value, providerKeys = false) {
  if (Array.isArray(value)) return value.map((item) => redact(item, providerKeys));
  if (!value || typeof value !== 'object' || ArrayBuffer.isView(value) || value instanceof Date) return value;
  const fields = Object.entries(value);
  return Object.fromEntries(fields.map(([key, item]) => {
    if (key === 'apiKeys' && Array.isArray(item)) {
      // The upstream provider list carries these fields for the settings UI.
      // Only the separate API-key editor receives masked key handles.
      return [key, item.filter((entry) => typeof entry?.id === 'string').map((entry) => ({
        id: entry.id,
        isEnabled: entry.isEnabled === true,
        ...(typeof entry.label === 'string' ? { label: entry.label } : {})
      }))];
    }
    if (providerKeys && key === 'key' && typeof item === 'string' && typeof value.id === 'string') {
      return [key, KEY_PREFIX + value.id];
    }
    return [key, SECRET.test(key) && item ? (typeof item === 'string' ? '••••••••' : null) : redact(item, providerKeys)];
  }));
}

function channelReadback(value) {
  if (Array.isArray(value)) return value.map(channelReadback);
  if (!value || typeof value !== 'object') return value;
  const publicKeys = new Set(['app_id', 'client_id', 'bot_id', 'domain', 'mention_only', 'allowed_chat_ids', 'allowed_channel_ids']);
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => {
    if (key !== 'config') return [key, channelReadback(entry)];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [key, {}];
    return [key, Object.fromEntries(Object.entries(entry).flatMap(([field, item]) => publicKeys.has(field)
      ? [[field, item]] : typeof item === 'string' ? [[field, item ? '••••••••' : '']] : []))];
  }));
}

function filterPreferences(value) {
  return Object.fromEntries(Object.entries(value || {}).filter(([key]) => PREF.test(key)));
}

async function checkParts(value, files, depth = 0) {
  if (!value || typeof value !== 'object' || ArrayBuffer.isView(value)) return;
  if (depth > 40) throw forbidden();
  if (typeof value.type === 'string' && (value.type === 'dynamic-tool' || value.type.startsWith('tool-')) &&
      (value.approval || ['approval-requested', 'approval-responded'].includes(value.state))) throw forbidden();
  if (value.type === 'file' && !(typeof value.url === 'string' && value.url.startsWith('file:') &&
      await files.check(files.localPath(value.url), false))) throw forbidden();
  if (value.type === 'file' && value.providerMetadata?.cherry?.fileEntryId &&
      !await files.fromManaged(value.providerMetadata.cherry.fileEntryId)) throw forbidden();
  const blocked = ['tool', 'toolsets', 'mcpServers', 'mcpServerIds', 'mcpToolIds', 'workspacePath', 'workspaceRoot', 'agentSessionId'];
  for (const [key, item] of Object.entries(value)) {
    if (blocked.includes(key) && item && (!Array.isArray(item) || item.length)) throw forbidden();
    await checkParts(item, files, depth + 1);
  }
}

async function checkKnowledgeItems(items, files) {
  if (!Array.isArray(items) || items.length === 0 || items.length > 50) throw forbidden();
  for (const item of items) {
    if (item?.type === 'note') continue;
    const { path, indexedPath, relativePath } = item?.data ?? {};
    if (item?.type !== 'file' || indexedPath || relativePath || !await files.check(path)) throw forbidden();
  }
}

module.exports = { DATA, READ_ONLY, IPC, NOOP, LOCAL_CLOUD, PREF, KEY_PREFIX, dataPath, redact, channelReadback, filterPreferences, checkParts, checkKnowledgeItems, forbidden };
