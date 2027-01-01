'use strict';
const { readFileSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const { promises: fs } = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, ipcMain, nativeImage } = require('electron');
const { HttpError, reply } = require('./http.cjs');
const { createBackupActions } = require('./backup.cjs');
const { MASK, sensitive, backupPreference, remoteCommands, longCommands, maskPreference, maskPreferences, prepareRemoteCommand,
  isPlaceholderCredential, normalizeStoredCredential, shouldBroadcastPreference, resolveCredentialInput } = require('./remote-backup.cjs');
const agentScope = require('./agent-workspace.cjs');
const webSearch = require('./web-search.cjs');
const fileProcessingAuth = require('./file-processing-auth.cjs');
const { resolveBundledCatalog } = require('./bundled-resources.cjs');
const { SAFE_BUILTIN_TOOL_KEYS, isSafeExternalTool } = require('./safe-builtin-tools.cjs');
const { canRespondApproval } = require('./approval-policy.cjs');
const { createMemoryService } = require('./memory/service.cjs');
const { createTopicNamingService } = require('./topic-naming.cjs');
const { patchRendererAsset, bustRendererReferences } = require('./web-renderer.cjs');
const { createUnreadSharedCache, isIgnoredUnreadCacheSync } = require('./web-cache-sync.cjs');
const webPackageVersion = require('../package.json').version;
const { maskProviderAuth, resolveProviderAuth } = require('./provider-auth.cjs');
const { createMcpPolicy, promptRule } = require('./mcp-policy.cjs');
const { pack, unpack } = require('./codec.cjs');
const { createFiles } = require('./files.cjs');
const { createAutoArchive } = require('./auto-archive.cjs');
const { ROUTES: FOLLOWUP_ROUTES, validateFollowup } = require('./followups.cjs');
const fetchFallback = require('./fetch-fallback.cjs');
const { createStaticCache } = require('./static-cache.cjs');
const { enforceRetention } = require('./s3-retention.cjs');
const { IPC, NOOP, LOCAL_CLOUD, PREF, KEY_PREFIX, dataPath, redact, channelReadback, checkParts, checkKnowledgeItems, forbidden } = require('./policy.cjs');

const mainPage = 'windows/main/index.html';
const root = path.join(process.resourcesPath, 'app.asar', 'out');
const renderer = path.join(root, 'renderer');
const publicFiles = path.join(__dirname, '..', 'public');
const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.avif': 'image/avif', '.ico': 'image/x-icon', '.ttf': 'font/ttf', '.woff': 'font/woff', '.woff2': 'font/woff2', '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json' };
const safeEvents = new Set(['data-api:data-changed', 'preference:changed', 'cache:sync', 'cache:sync-batch']);
const safeIpcEvents = /^(ai\.(?:stream\.(?:chunk|done|error)|projection\.changed|text\.delta|followups\.changed|agent\.session\.auto_renamed|topic\.auto_renamed)|mcp\.(?:catalog\.changed|resource\.changed)|plugin\.access_changed|cherry_cloud\.status_changed|web_search\.fallback|system\.native_theme\.changed)$/;
const files = createFiles(() => app.getPath('userData'));
const tabCache = (key) => typeof key === 'string' && key.startsWith('ui.tab.');
const readyChannels = ['data-api:request', 'ipc-api:request', 'preference:get-all', 'backup:backup', 'backup:restore'];
const entityId = (id) => typeof id === 'string' && id.length > 0 && id.length <= 200 &&
  !/[\\/%\s\x00-\x1f]/.test(id) && id !== '.' && id !== '..';
const agentPrefix = 'agent-session:';
const agentTopic = (id) => typeof id === 'string' && id.startsWith(agentPrefix);
const agentSessionId = (id) => id.slice(agentPrefix.length).split('/context/', 1)[0];

function contents() {
  return BrowserWindow.getAllWindows().map((window) => window.webContents)
    .find((wc) => !wc.isDestroyed() && new URL(wc.getURL() || 'about:blank').pathname.endsWith('/' + mainPage));
}

function createAdapter() {
  const handlers = new Map();
  const agentEnabled = globalThis[agentScope.enabledKey] === 1;
  const mcp = createMcpPolicy(process.env.CHERRY_MCP_HTTP_URLS, process.env.CHERRY_MCP_STDIO);
  globalThis[Symbol.for('cherry-web.mcp-allowed')] = mcp.allowed;
  globalThis[Symbol.for('cherry-web.safe-builtin-tools')] = SAFE_BUILTIN_TOOL_KEYS;
  globalThis[Symbol.for('cherry-web.safe-external-tools')] = isSafeExternalTool;
  globalThis[Symbol.for('cherry-web.fetch-fallback')] = fetchFallback.fetchWithCurl;
  const configuredMemoryDir = process.env.CHERRY_CHAT_MEMORY_DIR;
  const memoryDir = configuredMemoryDir ? (path.isAbsolute(configuredMemoryDir) ? configuredMemoryDir : path.join(app.getPath('userData'), configuredMemoryDir)) : path.join(app.getPath('userData'), 'ChatMemory');
  async function generateWebQuickText(input) {
    const result = await call(invokeEvent(), 'ipc-api:request', 'ai.text.generate', input);
    if (result?.ok === false) throw new Error(result?.error?.message || '快速模型请求失败');
    const text = result?.data?.text ?? result?.text ?? (typeof result?.data === 'string' ? result.data : '');
    if (typeof text !== 'string' || !text.trim()) throw new Error('快速模型返回为空');
    return text;
  }
  const memory = createMemoryService({
    dir: memoryDir,
    readPreference: (key) => call(invokeEvent(), 'preference:get', key),
    generateText: generateWebQuickText,
    logger: (...args) => console.warn('[chat-memory]', ...args)
  });
  globalThis[Symbol.for('cherry-web.memory')] = memory;
  const temporaryTopics = new Map();
  let sendEvent = () => {};
  const unreadSharedCache = createUnreadSharedCache();
  // Web-only per-turn title service. It replaces the official summary hook so
  // normal Chat topics can be renamed from the whole branch on every reply.
  const topicNaming = createTopicNamingService({
    readPreference: (key) => call(invokeEvent(), 'preference:get', key),
    generateText: generateWebQuickText,
    request: (method, pathname, extra = {}) => data(invokeEvent(), { id: randomUUID(), method, path: pathname, ...extra }),
    notifyTopicRenamed: (topicId) => {
      try { sendEvent('ipc-api:event', pack(['ai.topic.auto_renamed', { topicId }])); } catch {}
    },
    logger: (...args) => console.warn('[topic-naming]', ...args)
  });
  globalThis[Symbol.for('cherry-web.topic-naming')] = topicNaming;
  let webPreload;
  let page;
  let webMain;
  const webAssets = new Map();
  const icons = new Map();
  let retentionChain = Promise.resolve();
  let retentionPrimed = false;
  async function currentS3RetentionConfig(event) {
    const read = (key) => call(event, 'preference:get', 'data.backup.s3.' + key);
    const [endpoint, region, bucket, accessKeyId, secretAccessKey, root, maxBackups] = await Promise.all(
      ['endpoint', 'region', 'bucket', 'access_key_id', 'secret_access_key', 'root', 'max_backups'].map(read));
    if (typeof endpoint !== 'string' || !endpoint.trim() || typeof bucket !== 'string' || !bucket.trim() ||
        typeof accessKeyId !== 'string' || !accessKeyId || typeof secretAccessKey !== 'string' || !secretAccessKey) return null;
    return { endpoint, region: typeof region === 'string' && region ? region : 'auto', bucket,
      accessKeyId, secretAccessKey, root: typeof root === 'string' ? root : '', maxBackups };
  }
  function scheduleS3Retention(event, config) {
    const run = retentionChain.then(async () => {
      try {
        const s3 = config || await currentS3RetentionConfig(event);
        if (!s3) return;
        const result = await enforceRetention({
          listFiles: () => call(event, 'backup:listS3Files', s3),
          deleteFile: (fileName) => call(event, 'backup:deleteS3File', fileName, s3),
          maxBackups: s3.maxBackups,
          logger: console
        });
        if (result?.deleted?.length) console.info('[s3-retention] applied whole-bucket limit', { limit: result.limit, deleted: result.deleted.length });
      } catch (error) {
        console.warn('[s3-retention] cleanup failed:', error?.message || error);
      }
    });
    retentionChain = run;
    return run;
  }
  // Bounded cache for public files and upstream renderer assets. Compression is
  // done once per representation; clients decompress locally and reuse ETags.
  const cacheMiB = Number(process.env.CHERRY_STATIC_CACHE_MB);
  const staticFiles = createStaticCache({ maxBytes: Number.isFinite(cacheMiB) && cacheMiB > 0 ? Math.min(cacheMiB, 128) * 1024 * 1024 : 24 * 1024 * 1024 });
  const coreReady = () => readyChannels.every((channel) => handlers.has(channel));
  const html = () => page ??= readFileSync(path.join(renderer, mainPage), 'utf8');
  const mainAsset = () => html().match(/<script\b[^>]*type="module"[^>]*src="(?:\.\.\/)*\/?(assets\/[^"]+)"/)?.[1];
  const rendererCacheNames = () => [path.basename(mainAsset() || ''), 'useNativeFullscreen-CGrr8ZRm.js', 'ResourceViewSourceProvider-CaA-bdTY.js', 'tokenView-BpPdGhKa.js', 'tokenView-BepZpRx6.js'].filter(Boolean);
  async function readInitialThemeMode() {
    if (!coreReady()) return 'system';
    let timer;
    try {
      const value = await Promise.race([
        call(invokeEvent(), 'preference:get', 'ui.theme_mode'),
        new Promise((resolve) => { timer = setTimeout(() => resolve('system'), 150); if (timer.unref) timer.unref(); })
      ]);
      return value === 'dark' || value === 'light' ? value : 'system';
    } catch { return 'system'; }
    finally { if (timer) clearTimeout(timer); }
  }
  function applyInitialTheme(source, mode) {
    let document = source;
    if (mode === 'dark' || mode === 'light') {
      document = document.replace(/<html\b([^>]*)>/i, (match, attributes) =>
        '<html' + attributes.replace(/\sclass\s*=\s*(?:"[^"]*"|'[^']*')/i, '') + ' class="' + mode + '">');
    }
    const systemScript = mode === 'system'
      ? '<script>(function(){try{var d=document.documentElement;d.classList.add(window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light");}catch(e){}})();</script>'
      : '';
    const bootStyle = '<style id="cherry-web-boot-theme">html.dark:has(#spinner){background-color:#161719;color-scheme:dark}html.light:has(#spinner){background-color:#f6f7f8;color-scheme:light}</style>';
    return document.replace(/<head>/i, '<head>' + systemScript + bootStyle);
  }
  const originalHandle = ipcMain.handle.bind(ipcMain);
  const originalRemove = ipcMain.removeHandler.bind(ipcMain);
  ipcMain.handle = (channel, handler) => {
    originalHandle(channel, handler);
    handlers.set(channel, handler);
  };
  ipcMain.removeHandler = (channel) => {
    handlers.delete(channel);
    return originalRemove(channel);
  };
  app.on('web-contents-created', (_event, wc) => {
    const send = wc.send.bind(wc);
    wc.send = (channel, ...args) => {
      if (['backup-progress', 'restore-progress'].includes(channel) && contents() === wc) backups.progress.native(channel, args[0]);
      if (channel === 'ipc-api:event' && args[0] === 'backup.auto_sync_state_changed' && args[1]?.type === 's3' &&
          ['succeeded', 'warning'].includes(args[1]?.status)) {
        try { void scheduleS3Retention(invokeEvent()); } catch {}
      }
      if (safeEvents.has(channel) || (channel === 'ipc-api:event' && safeIpcEvents.test(args[0]))) {
        try {
          const values = channel === 'cache:sync-batch' && Array.isArray(args[0])
            ? [args[0].filter((message) => !tabCache(message?.key))] : args;
          if (contents() === wc && !(channel === 'cache:sync' && tabCache(args[0]?.key)) &&
              (channel !== 'preference:changed' || shouldBroadcastPreference(values[0]))) {
            const safeValues = channel === 'preference:changed' ? [values[0], readPreference(values[0], values[1]), ...redact(values.slice(2))] : redact(values);
            sendEvent(channel, pack(safeValues));
          }
        } catch {}
      }
      return send(channel, ...args);
    };
  });

  async function call(event, ch, ...args) {
    const handler = handlers.get(ch);
    if (!handler) throw forbidden();
    return handler(event, ...args);
  }

  function invokeEvent() {
    const wc = contents();
    if (!wc || !coreReady()) throw new HttpError(503, 'Cherry Studio 正在启动，请稍后重试');
    return { sender: wc, senderFrame: wc.mainFrame, frameId: wc.mainFrame.routingId,
      processId: wc.mainFrame.processId, ports: [], reply: () => {} };
  }

  const backups = createBackupActions(() => app.getPath('userData'), (ch, ...args) => call(invokeEvent(), ch, ...args));
  globalThis[Symbol.for('cherry-web.backup-transfer')] = (phase, loaded, total) => backups.progress.update(phase, loaded, total);
  globalThis[Symbol.for('cherry-web.restore-relaunch')] = (restart) => backups.progress.deferRestart(restart);
  const preferenceAllowed = (key) => typeof key === 'string' && (PREF.test(key) || backupPreference.test(key));
  function readPreference(key, value) {
    // The embedded Electron browser pane is desktop-only. Keep its link-routing
    // preference off in the Web renderer so Agent links open in the browser.
    if (key === 'app.browser.open_links_in_browser') return false;
    if (key === webSearch.preference) return webSearch.maskSearchOverrides(value);
    if (key === fileProcessingAuth.preference) return fileProcessingAuth.maskOverrides(value);
    return redact(maskPreference(key, value));
  }
  function readPreferences(values) {
    const result = redact(maskPreferences(values));
    if (Object.hasOwn(values || {}, 'app.browser.open_links_in_browser')) result['app.browser.open_links_in_browser'] = false;
    if (Object.hasOwn(values || {}, webSearch.preference)) result[webSearch.preference] = webSearch.maskSearchOverrides(values[webSearch.preference]);
    if (Object.hasOwn(values || {}, fileProcessingAuth.preference)) result[fileProcessingAuth.preference] = fileProcessingAuth.maskOverrides(values[fileProcessingAuth.preference]);
    return result;
  }
  async function savePreference(event, key, value) {
    if (key === fileProcessingAuth.preference) {
      return fileProcessingAuth.resolveOverrides(value, await call(event, 'preference:get', key));
    }
    if (key === webSearch.preference) {
      const overrides = webSearch.resolveSearchOverrides(value, await call(event, 'preference:get', key));
      const keys = overrides.deepseek?.apiKeys;
      // The official DeepSeek search settings can copy keys from Model Services.
      if (keys?.some(key => typeof key === 'string' && key.startsWith(KEY_PREFIX))) {
        const existing = await call(event, 'data-api:request', { id: randomUUID(), method: 'GET', path: '/providers/deepseek/api-keys' });
        const byId = new Map((existing?.data?.keys || []).map(entry => [KEY_PREFIX + entry.id, entry.key]));
        overrides.deepseek.apiKeys = keys.map(key => {
          if (typeof key !== 'string' || !key.startsWith(KEY_PREFIX)) return key;
          if (!byId.has(key)) throw new HttpError(409, '已保存的模型密钥已变更，请刷新设置后重试');
          return byId.get(key);
        });
      }
      return overrides;
    }
    if (sensitive.has(key)) {
      const normalized = resolveCredentialInput(value);
      if (normalized === null) {
        const stored = normalizeStoredCredential(await call(event, 'preference:get', key));
        return isPlaceholderCredential(stored) ? '' : stored;
      }
      return isPlaceholderCredential(normalized) ? '' : normalized;
    }
    return value;
  }


  async function entity(event, collection, id) {
    if (!entityId(id)) throw forbidden();
    const result = await call(event, 'data-api:request', { method: 'GET', path: '/' + collection + '/' + encodeURIComponent(id) });
    if (!result?.data || result.status >= 400) throw new HttpError(404, '资源不存在');
    return result.data;
  }

  const mcpServer = (event, id) => entity(event, 'mcp-servers', id);

  function mustEnableAgent() {
    if (!agentEnabled) throw new HttpError(503, '受控 Agent 需要重新构建 Web 镜像');
  }

  async function managedSession(event, id) {
    mustEnableAgent();
    const session = await entity(event, 'agent-sessions', id);
    agentScope.needManagedAgent(await entity(event, 'agents', session.agentId));
    agentScope.workspaceLayout(app.getPath('userData'), session);
    return session;
  }

  async function newAgentSession(event, body) {
    mustEnableAgent();
    if (body?.workspace?.type !== 'system' || Object.keys(body.workspace).length !== 1) {
      throw new HttpError(403, '请选择系统工作区');
    }
    agentScope.needManagedAgent(await entity(event, 'agents', body.agentId));
  }

  async function agentDataWrite(event, request, pathname) {
    if (pathname === '/agent-sessions' && request.method === 'POST') {
      await newAgentSession(event, request.body);
      return;
    }
    const [, collection, id] = pathname.split('/');
    if (collection === 'agents' && request.method === 'PATCH' && /^\/agents\/[^/]+$/.test(pathname)) {
      mustEnableAgent();
      const current = agentScope.needManagedAgent(await entity(event, 'agents', id));
      if (!request.body || Object.keys(request.body).some((key) => !['name', 'description', 'instructions', 'model', 'configuration'].includes(key))) {
        throw new HttpError(403, '可修改名称、描述、指令、模型和权限模式');
      }
      if (request.body.configuration !== undefined) request.body = agentScope.mergeAgentPermissionPatch(current.configuration, request.body);
      return;
    }
    if (collection === 'agent-sessions' && request.method === 'PATCH' && /^\/agent-sessions\/[^/]+$/.test(pathname)) {
      await managedSession(event, id);
      if (!request.body || Object.keys(request.body).some((key) => !['name', 'isNameManuallyEdited', 'description', 'model', 'groupId'].includes(key))) {
        throw forbidden();
      }
      return;
    }
    throw forbidden();
  }

  function newAgent(input) {
    mustEnableAgent();
    if (input?.type !== 'pi-durable' || !input.model || input.localRuntime || input.channels?.length ||
        input.mcps?.length || input.skillIds?.length || input.knowledgeBaseIds?.length) {
      throw new HttpError(400, '请选择 Pi Agent 和模型，工作区文件通过会话上传');
    }
    const { name, model, description, instructions, avatarImage } = input;
    const avatar = typeof input.configuration?.avatar === 'string' ? input.configuration.avatar : undefined;
    return { name, model, description, instructions, avatarImage, type: 'pi-durable',
      configuration: { ...(avatar ? { avatar } : {}), permission_mode: 'default', web_workspace_policy: agentScope.marker } };
  }

  async function agentMessage(event, input, sessionId) {
    const session = await managedSession(event, sessionId);
    await checkParts(input, files);
    if (!Array.isArray(input.userMessageParts)) return;
    const incoming = input.userMessageParts.filter((part) => part.type === 'file');
    if (incoming.length === 0) return;
    const workspace = await agentScope.prepareWorkspace(app.getPath('userData'), session);
    const allowed = await agentScope.addMessageFiles(workspace, incoming, files);
    if (allowed.length !== incoming.length) throw new HttpError(400, 'Agent 支持每份不超过 2 MiB 的普通文本附件');
    input.userMessageParts = [...input.userMessageParts.filter((part) => part.type !== 'file'),
      { type: 'text', text: '工作区附件（读取须审批）:\n' + allowed.join('\n') }];
  }

  function requireMcpApproval(server, body) {
    const approval = promptRule(server.name);
    if (!approval) throw forbidden();
    const current = server.toolSettings;
    if (current !== undefined && (!current || typeof current !== 'object' || Array.isArray(current))) throw forbidden();
    body.toolSettings = { ...(body.toolSettings && typeof body.toolSettings === 'object' && !Array.isArray(body.toolSettings) ? body.toolSettings : {}),
      [approval]: { ...(current?.[approval] || {}), autoApprove: false } };
  }

  async function checkMcpChange(event, request, pathname) {
    if (request.method === 'GET') return;
    if (pathname === '/mcp-servers' && request.method === 'POST') {
      mcp.enforce(request.body);
      requireMcpApproval(request.body, request.body);
      return;
    }
    if (pathname === '/mcp-servers' && request.method === 'PATCH' && Array.isArray(request.body?.orderedIds)) return;
    if (request.method === 'PATCH' && /^\/mcp-servers\/[^/]+\/tool-access$/.test(pathname)) {
      const id = pathname.split('/')[2];
      if (!entityId(id)) throw forbidden();
      const current = await mcpServer(event, id);
      const change = request.body;
      if (!change || typeof change !== 'object' || Array.isArray(change) || change.kind !== 'tool' ||
          change.server !== current.name || typeof change.name !== 'string' || !change.name.length || change.name.length > 256 ||
          !['enabled', 'autoApprove'].includes(change.field) ||
          !(typeof change.value === 'boolean' || change.value === null)) throw forbidden();
      if (change.field === 'autoApprove') request.body = { ...change, value: false };
      return;
    }
    if (request.method === 'PATCH' && /^\/mcp-servers\/[^/]+$/.test(pathname)) {
      const current = await mcpServer(event, pathname.split('/').at(-1));
      const updated = { ...current, ...request.body };
      if (request.body?.isActive === false && Object.keys(request.body).length === 1) return;
      mcp.enforce(updated);
      requireMcpApproval(updated, request.body);
      return;
    }
    throw forbidden();
  }

  function checkMcpLinks(ids) {
    if (ids === undefined) return;
    if (!Array.isArray(ids) || ids.length > 64 || ids.some((id) => !entityId(id))) throw forbidden();
  }

  async function checkTopicMcp(event, id, assistantOverride) {
    const selected = id ? (temporaryTopics.get(id) || await entity(event, 'topics', id)).assistantId : assistantOverride;
    if (!selected) return;
    const assistant = await entity(event, 'assistants', selected);
    if (assistant.settings?.mcpMode !== 'disabled') checkMcpLinks(assistant.mcpServerIds);
  }

  async function checkApproval(event, input) {
    if (!entityId(input?.topicId) || !entityId(input?.anchorId) ||
        typeof input.approvalId !== 'string' || typeof input.approved !== 'boolean') throw forbidden();
    const message = await entity(event, 'messages', input.anchorId);
    const approval = message.data?.parts?.find((part) => typeof part.type === 'string' &&
      (part.type === 'dynamic-tool' || part.type.startsWith('tool-')) && part.approval?.id === input.approvalId);
    if (message.topicId !== input.topicId || message.role !== 'assistant' || !canRespondApproval(approval, input.approved)) {
      throw forbidden();
    }
    await checkTopicMcp(event, input.topicId);
    await checkParts(input.updatedInput, files);
  }

  async function data(event, request) {
    const pathname = dataPath(request);
    if (request.method !== 'GET' && /^\/(?:agents|agent-sessions)(?:\/|$)/.test(pathname)) {
      await agentDataWrite(event, request, pathname);
    }
    if (/^\/mcp-servers(?:\/|$)/.test(pathname)) await checkMcpChange(event, request, pathname);
    const providerAuth = /^\/providers\/[^/]+\/auth-config$/.test(pathname);
    const keys = /^\/providers\/[^/]+\/api-keys(?:\/[^/]+)?$/.test(pathname);
    if (request.method !== 'GET') {
      if (request.method === 'PATCH' && /^\/providers\/[^/]+$/.test(pathname) && request.body?.authConfig) {
        const stored = await call(event, 'data-api:request', { id: randomUUID(), method: 'GET', path: pathname + '/auth-config' });
        request.body.authConfig = resolveProviderAuth(request.body.authConfig, stored?.data);
      }
      if (/^\/paintings(?:\/|$)/.test(pathname) && request.body?.files) {
        const ids = [...(request.body.files.input || []), ...(request.body.files.output || [])];
        if (ids.some(id => !entityId(id)) || (await Promise.all(ids.map(files.fromManaged))).some(file => !file)) throw forbidden();
      }
      if (request.body && (pathname === '/assistants' && request.method === 'POST' ||
          /^\/assistants\/[^/]+$/.test(pathname) && request.method === 'PATCH')) {
        const { mcpServerIds, ...fields } = request.body;
        checkMcpLinks(mcpServerIds);
        await checkParts(fields, files);
      } else await checkParts(request.body, files);
      if (keys && (request.method === 'PATCH' || request.method === 'PUT')) {
        const entries = request.method === 'PUT' ? request.body?.keys : [request.body];
        const masked = Array.isArray(entries) && entries.filter((entry) => entry?.key?.startsWith(KEY_PREFIX));
        if (masked?.length) {
          const base = request.path.match(/^\/providers\/[^/]+\/api-keys/)?.[0];
          const current = await call(event, 'data-api:request', { id: request.id, method: 'GET', path: base });
          const byId = new Map((current.data?.keys || []).map((entry) => [entry.id, entry.key]));
          for (const entry of masked) {
            const id = entry.key.slice(KEY_PREFIX.length);
            if (!byId.has(id) || (request.method === 'PUT' ? entry.id !== id : !pathname.endsWith('/' + id))) throw forbidden();
            entry.key = byId.get(id);
          }
        }
      }
    }
    const result = await call(event, 'data-api:request', request);
    if (!result || result.status >= 400) {
      if (pathname.startsWith('/providers')) {
        return { id: result?.id, status: result?.status || 500, metadata: result?.metadata,
          error: { code: result?.error?.code || 'INTERNAL_ERROR', message: '供应商配置请求失败' } };
      }
      return redact(result);
    }
    if (pathname === '/pins' && request.method === 'GET' && request.params?.entityType === 'topic' && Array.isArray(result.data)) {
      autoArchive.setPinnedTopics(result.data.map((pin) => pin?.entityId).filter((id) => typeof id === 'string' && id));
    }
    if (request.method !== 'GET' && (pathname === '/pins' || pathname.startsWith('/pins/'))) {
      try { autoArchive.setPinnedTopics(await rawPinnedTopicIds(event)); } catch {}
    }
    if (request.method === 'GET' && pathname === '/agents') {
      const list = Array.isArray(result.data) ? result.data : Array.isArray(result.data?.items) ? result.data.items : null;
      if (list) {
        const managed = list.filter((agent) => agentScope.managedAgent(agent));
        if (Array.isArray(result.data)) result.data = managed; else result.data.items = managed;
      }
    }
    if (request.method === 'GET' && pathname === '/agent-sessions') {
      const list = Array.isArray(result.data) ? result.data : Array.isArray(result.data?.items) ? result.data.items : null;
      if (list) {
        const agents = await call(event, 'data-api:request', { id: request.id, method: 'GET', path: '/agents' });
        const ids = new Set((Array.isArray(agents?.data) ? agents.data : agents?.data?.items || [])
          .filter((agent) => agentScope.managedAgent(agent)).map((agent) => agent.id));
        const managed = list.filter((session) => ids.has(session.agentId));
        if (Array.isArray(result.data)) result.data = managed; else result.data.items = managed;
      }
    }
    if (providerAuth) return { ...result, data: maskProviderAuth(result.data) };
    const readable = redact(/^\/agent-channels(?:\/|$)/.test(pathname) ? channelReadback(result) : result, keys);
    if (/^\/providers(?:\/|$)/.test(pathname)) rewriteProviderLogos(readable);
    return readable;
  }

  function rewriteProviderLogos(value) {
    if (!value || typeof value !== 'object') return;
    for (const [key, item] of Object.entries(value)) {
      if (key === 'logoSrc' && typeof item === 'string' && item.startsWith('file:')) {
        const local = files.localPath(item);
        const id = local && path.basename(local).split('.')[0];
        if (/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id || '')) value[key] = '/api/files/' + id + '?inline=1';
      } else if (item && typeof item === 'object') rewriteProviderLogos(item);
    }
  }

  async function checkFileHandle(handle) {
    if (handle?.kind === 'path') return files.check(handle.path);
    if (handle?.kind === 'entry') return Boolean(await files.fromManaged(handle.entryId));
    return false;
  }

  async function legacyMetadata(event, file) {
    const result = await call(event, 'ipc-api:request', 'file.get_metadata', { kind: 'path', path: file });
    const metadata = result?.data;
    if (!result?.ok || metadata?.kind !== 'file') throw new HttpError(404, '上传文件不存在');
    const name = path.basename(file);
    return { id: randomUUID(), origin_name: name, name, path: file, created_at: new Date(metadata.createdAt).toISOString(),
      size: metadata.size, ext: path.extname(name), type: metadata.type, count: 1 };
  }

  async function ipc(event, route, input, context) {
    if (NOOP.has(route)) return { ok: true };
    // The Web server cannot enumerate the visitor's computer. Keep these scan
    // routes inert instead of exposing server directories or throwing errors;
    // the Extensions page renders its normal empty state.
    if (['plugin.discover_local', 'mcp.server.discover_local', 'skill.discover_system'].includes(route)) return { ok: true, data: [] };
    if (route === 'file.read_text') {
      const catalog = resolveBundledCatalog(input?.path, path.join(app.getAppPath(), 'resources'));
      if (catalog) {
        try { return { ok: true, data: readFileSync(catalog.absolutePath, 'utf8') }; }
        catch { return { ok: false, error: { code: 'NOT_FOUND', message: '内置资源不存在' } }; }
      }
    }
    // The renderer asks for these two values when it opens a backup filename
    // dialog. Keep the defaults generic and client-side-friendly instead of
    // leaking the container hostname; resolving them here also prevents the
    // upstream dialog setup from stalling on a blocked IPC request.
    if (route === 'system.get_device_type') return { ok: true, data: 'Web' };
    if (route === 'system.get_hostname') return { ok: true, data: 'browser' };
    if (LOCAL_CLOUD.has(route) && !context?.localDesktop) {
      return { ok: false, error: { code: 'WEB_DESKTOP_CALLBACK_REQUIRED',
        message: 'Cherry 账号授权需要在运行 Cherry Studio 的同一台电脑上完成。请使用桌面端登录。' } };
    }
    if (route?.startsWith?.('channel.')) {
      return { ok: false, error: { code: 'WEB_CHANNEL_READ_ONLY', message: 'Web 可查看频道。连接、编辑和扫码授权请在桌面端完成。' } };
    }
    if (!IPC.has(route)) return { ok: false, error: { code: 'FORBIDDEN_SENDER', message: '当前 Web 版本未开放此操作' } };
    if (FOLLOWUP_ROUTES.has(route)) await validateFollowup(route, input, files);
    if (route.startsWith('trash.topic.') && (!Array.isArray(input?.topicIds) || !input.topicIds.length ||
        input.topicIds.length > 200 || !input.topicIds.every(entityId))) throw forbidden();
    if (route === 'skill.marketplace.list') {
      const offset = input?.offset, limit = input?.limit;
      if (!Number.isInteger(offset) || offset < 0 || offset > 1000000 || !Number.isInteger(limit) || limit < 1 || limit > 100) throw forbidden();
    }
    if (route === 'skill.marketplace.detail' || route === 'skill.marketplace.install') {
      if (typeof input?.id !== 'string' || !input.id.trim() || input.id.length > 256 || /[\/\\\x00-\x1f\x7f]/.test(input.id) || input.id.includes('..')) throw forbidden();
      if (route === 'skill.marketplace.install' && input.memberPaths !== undefined &&
          (!Array.isArray(input.memberPaths) || input.memberPaths.length < 1 || input.memberPaths.length > 64 ||
           input.memberPaths.some(member => typeof member !== 'string' || !member.trim() || member.length > 512 || member.includes('\\') || member.startsWith('/') || member.split('/').some(part => part === '..' || part === '.')))) throw forbidden();
    }
    if (route === 'plugin.access.get') {
      if (!input || typeof input.pluginId !== 'string' || !entityId(input.pluginId) || input.pluginId.length > 128) throw forbidden();
    }
    if (route === 'plugin.access.patch') {
      const change = input?.change;
      if (!input || typeof input.pluginId !== 'string' || !entityId(input.pluginId) || input.pluginId.length > 128 ||
          !change || typeof change !== 'object' || Array.isArray(change)) throw forbidden();
      const name = (value) => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value);
      if (change.kind === 'skill' && name(change.name) && typeof change.enabled === 'boolean') { /* allowed */ }
      else if (change.kind === 'server' && name(change.server) && typeof change.enabled === 'boolean') { /* allowed */ }
      else if (change.kind === 'tool' && name(change.server) && name(change.name) &&
          ['enabled', 'autoApprove'].includes(change.field) && (typeof change.value === 'boolean' || change.value === null)) {
        // Built-in MCP tools must stay on per-call approval in the Web build.
        if (change.field === 'autoApprove') input = { ...input, change: { ...change, value: false } };
      } else throw forbidden();
    }
    if (route === 'skill.list_for_agent') {
      if (!input || typeof input.agentId !== 'string' || !entityId(input.agentId) ||
          (input.search !== undefined && (typeof input.search !== 'string' || input.search.length > 200))) throw forbidden();
    }
    if (route === 'ai.agent.create') input = newAgent(input);
    if (route === 'ai.agent.session.reuse_or_create') await newAgentSession(event, input);
    if (route === 'ai.agent.delete') {
      mustEnableAgent();
      agentScope.needManagedAgent(await entity(event, 'agents', input?.agentId));
    }
    if (route === 'ai.agent.session.delete') {
      if (!Array.isArray(input?.sessionIds) || input.sessionIds.length > 100) throw forbidden();
      for (const id of input.sessionIds) await managedSession(event, id);
    }
    if (route.startsWith('ai.projection.') && input?.target && input.target.kind !== 'topic') throw forbidden();
    if (route === 'knowledge.add_items') await checkKnowledgeItems(input?.items, files);
    if (route.startsWith('mcp.') && !['mcp.request.cancel', 'mcp.server.stop', 'mcp.server.remove', 'mcp.tool.abort_call', 'mcp.protocol_install.list_pending'].includes(route)) {
      mcp.enforce(await mcpServer(event, input?.serverId));
    }
    if (route === 'skill.install_from_zip' &&
        (typeof input?.zipFilePath !== 'string' || !input.zipFilePath.toLowerCase().endsWith('.zip') ||
          !await files.check(input.zipFilePath))) throw forbidden();
    const topic = input?.topicId || input?.target?.topicId;
    const agentTurn = agentTopic(topic);
    if (agentTurn) {
      if (!['ai.stream.open', 'ai.stream.attach', 'ai.stream.abort', 'ai.projection.attach', 'ai.projection.detach',
        'ai.tool.get_result', 'ai.tool.respond_approval', ...FOLLOWUP_ROUTES].includes(route)) throw forbidden();
      await managedSession(event, agentSessionId(topic));
    }
    if (route === 'ai.stream.open' || route === 'ai.text.generate') {
      if (agentTurn) await agentMessage(event, input, agentSessionId(topic));
      else {
        await checkParts(input, files);
        await checkTopicMcp(event, route === 'ai.stream.open' ? input?.topicId : undefined, input?.assistantId);
      }
    }
    if (route === 'ai.tool.respond_approval') {
      if (!agentTurn) await checkApproval(event, input);
      else if (typeof input.approved !== 'boolean' || input.updatedInput !== undefined) throw forbidden();
    }
    if (route === 'ai.image.generate') {
      const payload = input?.payload;
      const images = [...(Array.isArray(payload?.inputImages) ? payload.inputImages : []), ...(payload?.mask ? [payload.mask] : [])];
      if (!payload || images.some(value => typeof value !== 'string' || !/^data:image\/(?:png|jpe?g|webp|gif|avif);base64,/i.test(value))) throw forbidden();
    }
    if (route === 'ai.embedding.embed_many' && (!Array.isArray(input?.values) || input.values.length === 0 ||
        input.values.length > 32 || input.values.some((value) => typeof value !== 'string' || value.length > 12000))) throw forbidden();
    if (route === 'ai.provider.model.check' && typeof input?.apiKeyOverride === 'string' &&
      input.apiKeyOverride.split(/[,\s]+/).filter(Boolean).every((key) => key.startsWith(KEY_PREFIX))) delete input.apiKeyOverride;
    if (route === 'file.get_metadata' && !await checkFileHandle(input)) throw forbidden();
    if (route === 'file.read' && !await checkFileHandle(input?.handle)) throw forbidden();
    if (['file.read_text', 'file.extract_text'].includes(route) && !await files.check(input?.path)) throw forbidden();
    if (route === 'file.batch_get_metadata' && (!Array.isArray(input?.items) || input.items.length > 100 ||
        (await Promise.all(input.items.map((item) => checkFileHandle(item?.handle)))).some((allowed) => !allowed))) throw forbidden();
    if (route === 'file.get_physical_path' && !await files.fromManaged(input?.id)) throw forbidden();
    if (route === 'file.create_internal_entry') {
      if (input?.source !== 'path' || !await files.check(input.path)) throw forbidden();
      input = { source: 'path', path: input.path, cleanupPolicy: 'delete_when_unreferenced' };
    }
    if (route === 'file.batch_get_physical_paths' || route === 'file.batch_get_dangling_states') {
      if (!Array.isArray(input?.ids) || input.ids.length > 100 ||
        (await Promise.all(input.ids.map(files.fromManaged))).some((item) => !item)) throw forbidden();
    }
    const result = await call(event, 'ipc-api:request', route, input);
    if (result?.ok && route === 'ai.temporary_topic.create' && result.data?.id) {
      if (temporaryTopics.size >= 256) temporaryTopics.delete(temporaryTopics.keys().next().value);
      temporaryTopics.set(result.data.id, result.data);
    }
    if (result?.ok && ['ai.temporary_topic.persist', 'ai.temporary_topic.delete'].includes(route)) temporaryTopics.delete(input.id);
    if (route === 'app.get_info' && result?.ok) {
      const { version, isPackaged, arch } = result.data;
      return { ok: true, data: { version, isPackaged, arch, isPortable: false, homePath: '/workspace', appDataPath: '/workspace',
        resourcesPath: path.join(app.getAppPath(), 'resources') } };
    }
    if (route.startsWith('ai.') && result?.ok === false && result.error) {
      return { ok: false, error: { code: result.error.code, message: route === 'ai.provider.model.check'
        ? '模型连通性测试失败，请检查地址、模型和密钥。' : '模型请求失败，请检查模型配置或稍后重试。' } };
    }
    if (route.startsWith('web_search.') && result?.ok === false && result.error) {
      return { ok: false, error: { code: result.error.code, message: '网络搜索服务检测失败，请检查 API 地址、密钥和网络连接。' } };
    }
    return redact(result);
  }


  async function autoArchiveTopics(requestEvent) {
    const topics = [];
    let cursor;
    for (let page = 0; page < 500; page += 1) {
      const params = { limit: 200, sortBy: 'lastActivityAt', sortOrder: 'asc' };
      if (cursor) params.cursor = cursor;
      const response = await data(requestEvent, { id: randomUUID(), method: 'GET', path: '/topics', params });
      if (!response || response.status >= 400 || !response.data || !Array.isArray(response.data.items)) throw new Error('Unable to list topics');
      topics.push(...response.data.items);
      cursor = response.data.nextCursor;
      if (!cursor) return topics;
    }
    throw new Error('Too many topic pages');
  }

  async function rawPinnedTopicIds(requestEvent) {
    const response = await call(requestEvent, 'data-api:request', { id: randomUUID(), method: 'GET', path: '/pins', params: { entityType: 'topic' } });
    if (!response || response.status >= 400 || !Array.isArray(response.data)) throw new Error('Unable to list pinned topics');
    return response.data.map((pin) => pin?.entityId).filter((id) => typeof id === 'string' && id);
  }

  async function archiveTopicForAutoArchive(requestEvent, topicId) {
    const result = await ipc(requestEvent, 'trash.topic.archive', { topicIds: [topicId] }, { localDesktop: false });
    if (result?.ok) return { ok: true };
    return { ok: false, code: result?.error?.code || 'UNKNOWN', message: result?.error?.message || 'archive failed' };
  }

  const autoArchive = createAutoArchive({
    folder: path.join(app.getPath('userData'), 'web'),
    listTopics: async () => autoArchiveTopics(invokeEvent()),
    listPinnedTopicIds: async () => rawPinnedTopicIds(invokeEvent()),
    archiveTopic: async (topicId) => archiveTopicForAutoArchive(invokeEvent(), topicId)
  });
  app.once('will-quit', () => autoArchive.close());
  let pinsPrimed = false;
  let pinsPriming = null;
  function primePinnedTopics() {
    if (pinsPrimed || pinsPriming || !coreReady()) return;
    pinsPriming = rawPinnedTopicIds(invokeEvent()).then((ids) => {
      autoArchive.setPinnedTopics(ids);
      pinsPrimed = true;
    }).catch(() => {}).finally(() => { pinsPriming = null; });
  }
  let credentialsRepaired = false;
  let credentialsRepairing = null;
  async function isManagedAgentSession(sessionId) {
    if (typeof sessionId !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(sessionId)) return false;
    let event;
    try { event = invokeEvent(); } catch { return null; }
    try {
      const session = await call(event, 'data-api:request', { id: randomUUID(), method: 'GET', path: '/agent-sessions/' + encodeURIComponent(sessionId) });
      if (!session || session.status >= 400 || !session.data?.agentId) return false;
      const agent = await call(event, 'data-api:request', { id: randomUUID(), method: 'GET', path: '/agents/' + encodeURIComponent(session.data.agentId) });
      return Boolean(agent && agent.status < 400 && agent.data && agentScope.managedAgent(agent.data));
    } catch { return null; }
  }

  function repairBackupCredentials() {
    if (credentialsRepaired || credentialsRepairing || !coreReady()) return;
    credentialsRepairing = (async () => {
      const event = invokeEvent();
      for (const key of sensitive) {
        const stored = await call(event, 'preference:get', key);
        const cleaned = normalizeStoredCredential(stored);
        if (cleaned !== stored) await call(event, 'preference:set', key, isPlaceholderCredential(cleaned) ? '' : cleaned);
      }
      credentialsRepaired = true;
    })().catch(() => {}).finally(() => { credentialsRepairing = null; });
  }

  // Raw, server-only readers for the credentials reveal registry. These never
  // cross the RPC boundary: normal settings reads keep returning masks/handles.
  const credentialPreferences = new Set([webSearch.preference, fileProcessingAuth.preference, ...sensitive]);
  const credentialSource = {
    async listProviders() {
      const result = await call(invokeEvent(), 'data-api:request', { id: randomUUID(), method: 'GET', path: '/providers' });
      if (!result || result.status >= 400) throw new HttpError(503, '无法读取模型服务配置');
      const data = result.data;
      return Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : [];
    },
    async getProviderApiKeys(providerId) {
      if (!entityId(providerId)) throw new HttpError(400, '服务商标识无效');
      const result = await call(invokeEvent(), 'data-api:request', { id: randomUUID(), method: 'GET', path: '/providers/' + encodeURIComponent(providerId) + '/api-keys' });
      if (!result || result.status >= 400) throw new HttpError(404, '模型服务密钥不存在');
      return { keys: Array.isArray(result.data?.keys) ? result.data.keys : [] };
    },
    async getProviderAuthConfig(providerId) {
      if (!entityId(providerId)) throw new HttpError(400, '服务商标识无效');
      const result = await call(invokeEvent(), 'data-api:request', { id: randomUUID(), method: 'GET', path: '/providers/' + encodeURIComponent(providerId) + '/auth-config' });
      if (!result || result.status >= 400) return null;
      return result.data || null;
    },
    async readPreference(key) {
      if (typeof key !== 'string' || !credentialPreferences.has(key)) throw new HttpError(400, '凭据配置项无效');
      return await call(invokeEvent(), 'preference:get', key);
    },
    async listChannels() {
      const result = await call(invokeEvent(), 'data-api:request', { id: randomUUID(), method: 'GET', path: '/agent-channels' });
      if (!result || result.status >= 400) return [];
      const data = result.data;
      return Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : [];
    }
  };

  return {
    ...backups,
    memory,
    credentialSource,
    isManagedAgentSession,
    autoArchive: {
      status: () => autoArchive.status(),
      save: (input) => autoArchive.save(input),
      runNow: () => autoArchive.runNow(),
      protect: (topicId, protectedFlag) => autoArchive.setProtected(topicId, protectedFlag)
    },
    onEvent(callback) { sendEvent = callback; },
    ready() {
      const ok = coreReady() && Boolean(contents());
      if (ok) {
        primePinnedTopics();
        repairBackupCredentials();
        if (credentialsRepaired && !retentionPrimed) {
          retentionPrimed = true;
          void scheduleS3Retention(invokeEvent());
        }
      }
      return ok;
    },
    async invoke(ch, wire, context) {
      let args;
      try { args = unpack(wire); } catch { throw new HttpError(400, 'RPC 参数无效'); }
      const event = invokeEvent();
      const [input] = args;
      if (ch === 'data-api:request') return pack(await data(event, input));
      if (ch === 'ipc-api:request') return pack(await ipc(event, input, args[1], context));
      if (remoteCommands.has(ch)) {
        const normalized = await prepareRemoteCommand(ch, args, (key) => call(event, 'preference:get', key));
        if (longCommands.has(ch)) {
          const { result, restart } = await backups.remoteBackup(ch, normalized[0], context?.operationId);
          if (restart) context?.afterResponse(restart);
          if (ch === 'backup:backupToS3') await scheduleS3Retention(event, normalized[0]);
          return pack(redact(result));
        }
        try { return pack(redact(await call(event, ch, ...normalized))); }
        catch { throw new HttpError(502, '远程存储请求失败，请检查连接和凭据。'); }
      }
      if (ch === 'preference:get-all') return pack(readPreferences(await call(event, ch, ...args)));
      if (ch === 'preference:get' && typeof input === 'string') return pack(readPreference(input, await call(event, ch, ...args)));
      if (['preference:get-multiple-raw', 'preference:subscribe'].includes(ch) && Array.isArray(input) &&
          input.length <= 800 && input.every((key) => typeof key === 'string')) {
        const result = await call(event, ch, ...args);
        return pack(result && typeof result === 'object' && !Array.isArray(result) ? readPreferences(result) : redact(result));
      }
      if (ch === 'preference:set' && preferenceAllowed(input)) {
        const result = pack(await call(event, ch, input, await savePreference(event, input, args[1])));
        if (input === 'data.backup.s3.max_backups') void scheduleS3Retention(invokeEvent());
        return result;
      }
      if (ch === 'preference:set-multiple' && input && typeof input === 'object' && Object.keys(input).length === 1 &&
          input['feature.notes.path'] === undefined) {
        // The desktop notes page initializes its local working directory through
        // app.get_info(). Web intentionally has no local-directory bridge, so its
        // missing notesPath makes the page send an undefined reset. Accept that
        // one initialization as a no-op instead of showing a settings-save error.
        return pack(await call(event, ch, {}));
      }
      if (ch === 'preference:set-multiple' && input && typeof input === 'object' && Object.keys(input).every(preferenceAllowed)) {
        const safe = Object.fromEntries(await Promise.all(Object.entries(input).map(async ([key, value]) => [key, await savePreference(event, key, value)])));
        const result = pack(await call(event, ch, safe));
        if (Object.hasOwn(input, 'data.backup.s3.max_backups')) void scheduleS3Retention(invokeEvent());
        return result;
      }
      if (ch === 'cache:get-all-shared') {
        let cache = await call(event, ch);
        unreadSharedCache.seedFromShared(cache);
        cache = unreadSharedCache.merge(cache);
        return pack(redact(Object.fromEntries(Object.entries(cache || {}).filter(([key]) => !tabCache(key)))));
      }
      if (ch === 'cache:sync' && args.length === 1) {
        // The renderer marks a completed chat as read through
        // ipcRenderer.send('cache:sync'). Web has no direct IPC; accept only the
        // unread marker, merge it into the shared-cache snapshot and forward it
        // to every tab so reloads (and other tabs) keep the seen state.
        if (isIgnoredUnreadCacheSync(input)) return pack(true);
        const entry = unreadSharedCache.apply(input);
        if (!entry) throw forbidden();
        try { sendEvent('cache:sync', pack([entry])); } catch {}
        return pack(true);
      }
      if (ch === 'web:file-get') {
        const file = await files.fromStage(input);
        if (!file) throw new HttpError(404, '上传文件不存在');
        return pack(await legacyMetadata(event, file));
      }
      if (ch === 'file:get' && await files.check(input)) return pack(await legacyMetadata(event, input));
      throw forbidden();
    },
    upload: files.upload,
    download: files.download,
    logo(res, size) {
      const logo = html().match(/<img src="(?:\.\.\/)*\/?(assets\/[\w/.-]+\.png)"/i)?.[1];
      if (!logo) throw new HttpError(404, '资源不存在');
      if (!icons.has(size)) {
        const bytes = readFileSync(path.join(renderer, logo));
        icons.set(size, size ? nativeImage.createFromBuffer(bytes).resize({ width: size, height: size }).toPNG() : bytes);
      }
      return reply(res, 200, icons.get(size), { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' });
    },
    staticSite(req, res, name) {
      let source;
      if (name === 'preload.js') {
        webPreload ??= readFileSync(path.join(publicFiles, 'preload.js'), 'utf8')
          .replace('/* WEB_VERSIONS */ {}', JSON.stringify(process.versions))
          .replace('/* WEB_ARCH */ null', JSON.stringify(process.arch))
          .replace('/* WEB_DESKTOP_PRELOAD */', () => readFileSync(path.join(root, 'preload', 'preload.js'), 'utf8'));
        source = webPreload;
      } else {
        source = readFileSync(path.join(publicFiles, name));
      }
      const type = mime[path.extname(name)];
      return staticFiles.respond(req, res, {
        key: 'site/' + name,
        body: Buffer.isBuffer(source) ? source : Buffer.from(source),
        type: (type || 'application/octet-stream') + '; charset=utf-8',
        cacheControl: name === 'sw.js' ? 'no-cache' : 'private, max-age=300'
      });
    },
    async staticRenderer(req, res, pathname) {
      let decoded;
      try { decoded = decodeURIComponent(pathname); } catch { throw new HttpError(400, '无效路径'); }
      if (/[\\\x00]/.test(decoded) || decoded.split('/').some((part) => part === '..' || part === '.')) throw new HttpError(404, '页面不存在');
      const entry = decoded === '/' || decoded === '/' + mainPage || /^\/(?:app|settings)(?:\/|$)/.test(decoded);
      const mainModule = decoded.startsWith('/assets/index-') && decoded === '/' + mainAsset();
      const uiIcon = decoded.startsWith('/ui-icons/');
      if (!entry && !uiIcon && decoded !== '/release-metadata.js' && !/^\/(?:assets|locales|images|fonts|pdfjs|monaco|static)\//.test(decoded)) {
        throw new HttpError(404, '页面不存在');
      }
      const file = path.join(uiIcon ? root : renderer, entry ? mainPage : decoded.slice(1));
      const type = mime[path.extname(file).toLowerCase()];
      if (!type) throw new HttpError(404, '资源不存在');
      let bytes;
      try { bytes = readFileSync(file); } catch { throw new HttpError(404, '资源不存在'); }
      if (entry) {
        const themeMode = await readInitialThemeMode();
        let document = html().replace(/(?:\.\.\/){2}(?=assets\/|release-metadata\.js)/g, '/')
          .replace(/<link\b[^>]*\brel=["']modulepreload["'][^>]*>\s*/gi, '')
          .replace(/<head>/i, '<head><link rel="manifest" href="/manifest.webmanifest"><link rel="stylesheet" href="/web/workspace.css"><script src="/web/install.js" defer></script><script src="/web/transfer.js" defer></script><script src="/web/browser-compat.js"></script><script src="/web/preload.js"></script><script src="/web/auto-archive.js" defer></script>');
        document = applyInitialTheme(document, themeMode);
        bytes = Buffer.from(bustRendererReferences(document, webPackageVersion, rendererCacheNames()));
      } else if (mainModule) {
        webMain ??= Buffer.from(patchRendererAsset(bytes.toString('utf8'), { main: true }));
        bytes = webMain;
      } else if (type === 'text/javascript' && ((bytes.includes('ui.tab.normal_tabs') && bytes.includes('restorableNormalTabs')) ||
        bytes.includes('else return R(a.data,r||null)}') || bytes.includes('dragCapabilities:{groups:Ur&&(U||Xn.length>0)'))) {
        if (!webAssets.has(decoded)) webAssets.set(decoded, Buffer.from(patchRendererAsset(bytes.toString('utf8'))));
        bytes = webAssets.get(decoded);
      }
      if (type === 'text/javascript' && rendererCacheNames().some((name) => bytes.includes(name))) {
        bytes = Buffer.from(bustRendererReferences(bytes.toString('utf8'), webPackageVersion, rendererCacheNames()));
      }
      return staticFiles.respond(req, res, {
        key: 'renderer/' + pathname,
        body: bytes,
        type,
        cacheControl: entry || mainModule ? 'no-store' : 'private, max-age=3600',
        headers: entry ? { 'Content-Security-Policy': "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'" } : {}
      });
    }
  };
}

module.exports = { createAdapter };
