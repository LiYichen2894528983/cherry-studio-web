'use strict';
const { createServer } = require('node:http');
const { createHash, randomBytes, randomUUID, scrypt, scryptSync, timingSafeEqual } = require('node:crypto');
const { readFileSync, writeFileSync, renameSync, mkdirSync, unlinkSync } = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');
const { WebSocketServer } = require('ws');
const { HttpError, reply, json, read, readJson } = require('./http.cjs');
const { loginPage, accountPage, memoryPage, credentialsPage } = require('./pages.cjs');
const { shouldRedirectLegacyAgent } = require('./legacy-agent.cjs');
const { createCredentialRegistry } = require('./credentials/registry.cjs');
const { createCredentialSecurity } = require('./credentials/security.cjs');

const COOKIE = 'cherry_web_session';
const REVEAL_COOKIE = 'cherry_web_reveal';
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const derivePassword = promisify(scrypt);
const RPC_LIMIT = 2 * 1024 * 1024;
// Long reasoning turns emit many stream chunks. Keep enough replay history for
// a WebSocket that briefly drops/reconnects during a long turn, so it can
// resume instead of falling back to a full page reload.
const HISTORY_MAX_ENTRIES = 32768;
const HISTORY_MAX_BYTES = 32 * 1024 * 1024;
const SOCKET_BUFFER_LIMIT = 16 * 1024 * 1024;
const HEARTBEAT_INTERVAL_MS = 20_000;
const HEARTBEAT_MAX_MISSES = 2;

function safeTarget(value) {
  if (typeof value !== 'string' || !/^\/(?!\/)[^\\\r\n\t]*$/.test(value) || value.length > 2048) return '/';
  if (value.startsWith('/api/') || value.startsWith('/login')) return '/';
  return value;
}

function restartAfterResponse(res, restart) {
  let scheduled = false;
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    clearTimeout(fallback);
    setTimeout(restart, 1000);
  };
  const fallback = setTimeout(schedule, 15_000);
  if (res.writableFinished || res.destroyed) schedule();
  else {
    res.once('finish', schedule);
    res.once('close', schedule);
  }
}

function createGateway({ adapter, versions, password, publicOrigin, localDesktop = false, ttl = 30 * 24 * 60 * 60 * 1000, sessionFile = '', credentials: credentialOptions = null }) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 256) {
    throw new Error('请先通过 CHERRY_PASSWORD 或 CHERRY_PASSWORD_FILE 设置 8–256 字符的登录密码');
  }
  const origin = publicOrigin ? new URL(publicOrigin) : null;
  if (origin && (!['http:', 'https:'].includes(origin.protocol) || origin.href !== origin.origin + '/')) {
    throw new Error('CHERRY_ORIGIN 必须为 HTTP(S) origin，且仅包含协议、主机与端口');
  }
  const salt = randomBytes(16);
  const expected = scryptSync(password, salt, 32);
  const flags = 'Path=/; HttpOnly; SameSite=Strict' + (origin?.protocol === 'https:' ? '; Secure' : '');
  const sessions = new Map();
  const sessionStoreTag = createHash('sha256').update('cherry-web-session-store:' + password).digest('hex');
  function sessionKey(id) { return createHash('sha256').update(String(id)).digest('hex'); }
  function dropSessionKey(key) {
    const session = sessions.get(key);
    if (!session) return;
    for (const socket of session.sockets) socket.close(4001, 'Session expired');
    sessions.delete(key);
  }
  function persistSessions() {
    if (!sessionFile) return;
    let temporary = '';
    try {
      mkdirSync(path.dirname(sessionFile), { recursive: true, mode: 0o700 });
      temporary = sessionFile + '.' + randomUUID() + '.tmp';
      writeFileSync(temporary, JSON.stringify({ version: 1, tag: sessionStoreTag, sessions: [...sessions].map(([key, session]) => ({ key, expires: session.expires })) }), { mode: 0o600, flag: 'wx' });
      renameSync(temporary, sessionFile);
    } catch (error) {
      console.warn('[web] failed to persist login sessions:', error?.message || error);
      try { if (temporary) unlinkSync(temporary); } catch {}
    }
  }
  function loadSessions() {
    if (!sessionFile) return;
    try {
      const saved = JSON.parse(readFileSync(sessionFile, 'utf8'));
      if (!saved || saved.version !== 1 || saved.tag !== sessionStoreTag || !Array.isArray(saved.sessions)) return;
      const now = Date.now();
      const valid = saved.sessions.filter((item) => item && /^[0-9a-f]{64}$/.test(item.key) && Number.isFinite(item.expires) && item.expires > now).slice(-64);
      for (const item of valid) sessions.set(item.key, { expires: item.expires, sockets: new Set(), tabs: new Map() });
    } catch (error) {
      if (error?.code !== 'ENOENT') console.warn('[web] failed to load login sessions:', error?.message || error);
    }
  }
  const calls = new Map();
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: false });
  const epoch = randomUUID();
  const history = [];
  let historyBytes = 0;
  let sequence = 0;
  let verifying = false;
  let failures = 0;
  let nextAttempt = 0;

  function expire(id) {
    const key = sessionKey(id);
    if (!sessions.has(key)) return;
    dropSessionKey(key);
    persistSessions();
  }

  function sessionFor(req) {
    const match = req.headers.cookie?.match(/(?:^|;\s*)cherry_web_session=([0-9a-f]{64})(?:;|$)/);
    const id = match?.[1];
    const key = id ? sessionKey(id) : '';
    const session = sessions.get(key);
    if (session && session.expires <= Date.now()) {
      dropSessionKey(key);
      persistSessions();
      return null;
    }
    return session && { id, session };
  }


  function originFor(req) {
    if (!req.headers.host || !/^(?:\[[a-f0-9:]+\]|[a-z0-9.-]+)(?::[0-9]{1,5})?$/i.test(req.headers.host)) {
      throw new HttpError(400, 'Host 无效');
    }
    if (origin && req.headers.host !== origin.host) throw new HttpError(421, 'Host 与 CHERRY_ORIGIN 不符');
    return origin?.origin || 'http://' + req.headers.host;
  }

  function deliver(socket, { ch, args, message }) {
    if (socket.readyState !== socket.OPEN) return;
    const [route, payload] = args;
    if (socket.tab && ch === 'ipc-api:event' && typeof route === 'string') {
      if (route.startsWith('ai.stream.') && !socket.tab.topics.has(payload?.topicId) &&
          ![...socket.tab.projections.values()].includes(payload?.topicId)) return;
      if (route === 'ai.projection.changed' && !socket.tab.projections.has(payload?.subscriptionId)) return;
      if (route === 'ai.text.delta' && !socket.tab.text.has(payload?.requestId)) return;
    }
    if (socket.bufferedAmount > SOCKET_BUFFER_LIMIT) socket.close(4008, 'Reconnect for current state');
    else socket.send(message);
  }

  function publish(ch, args) {
    const seq = ++sequence;
    const message = JSON.stringify({ seq, ch, args });
    const bytes = Buffer.byteLength(message);
    const entry = { seq, ch, args, message, bytes };
    history.push(entry);
    historyBytes += bytes;
    while (history.length > HISTORY_MAX_ENTRIES || historyBytes > HISTORY_MAX_BYTES) historyBytes -= history.shift().bytes;
    for (const socket of sockets.clients) deliver(socket, entry);
  }
  adapter.onEvent(publish);

  function findTab(session, id) {
    if (!id) return null;
    if (!UUID.test(id)) throw new HttpError(400, '浏览器标签页标识无效');
    let tab = session.tabs.get(id);
    if (!tab) {
      if (session.tabs.size >= 64) session.tabs.delete(session.tabs.keys().next().value);
      tab = { topics: new Map(), projections: new Map(), text: new Map() };
      session.tabs.set(id, tab);
    }
    return tab;
  }

  function subscribe(tab, route, input) {
    if (!tab || !input) return;
    const add = (map, key, value) => {
      if (typeof key !== 'string') return;
      if (map.size >= 128) map.delete(map.keys().next().value);
      map.set(key, value);
    };
    if (['ai.stream.open', 'ai.stream.attach', 'ai.tool.respond_approval'].includes(route)) add(tab.topics, input.topicId, true);
    if (route === 'ai.stream.detach') tab.topics.delete(input.topicId);
    if (route === 'ai.projection.attach') add(tab.projections, input.subscriptionId, input.target?.topicId);
    if (route === 'ai.projection.detach') tab.projections.delete(input.subscriptionId);
    if (route === 'ai.text.generate' && input.streamDeltas) add(tab.text, input.requestId, true);
  }

  const tick = setInterval(() => {
    for (const [id, session] of sessions) if (session.expires <= Date.now()) expire(id);
    for (const [id, call] of calls) if (call.done && call.expires <= Date.now()) calls.delete(id);
    for (const socket of sockets.clients) {
      if (socket.alive) { socket.alive = false; socket.missedPongs = 0; socket.ping(); }
      else if ((socket.missedPongs = (socket.missedPongs ?? 0) + 1) >= HEARTBEAT_MAX_MISSES) socket.terminate();
      else socket.ping();
    }
  }, HEARTBEAT_INTERVAL_MS);
  tick.unref();

  const htmlHeaders = {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
  };
  // Only validated embedded views may be framed, and only by our own origin.
  const embedHtmlHeaders = {
    ...htmlHeaders,
    'Content-Security-Policy': htmlHeaders['Content-Security-Policy'].replace("frame-ancestors 'none'", "frame-ancestors 'self'"),
    'X-Frame-Options': 'SAMEORIGIN'
  };

  loadSessions();

  async function login(req, res) {
    const isForm = /^application\/x-www-form-urlencoded(?:;|$)/i.test(req.headers['content-type'] || '');
    const body = isForm ? Object.fromEntries(new URLSearchParams((await read(req, 8192)).toString('utf8'))) : await readJson(req, 8192);
    const next = safeTarget(body?.next);
    const reject = (status, error, headers) => isForm
      ? reply(res, status, loginPage(next, error), { ...htmlHeaders, ...headers })
      : json(res, status, { ok: false, error }, headers);
    if (verifying || Date.now() < nextAttempt) {
      return reject(429, '尝试次数过多，请稍后再试。', { 'Retry-After': String(Math.max(1, Math.ceil((nextAttempt - Date.now()) / 1000))) });
    }
    if (typeof body?.password !== 'string' || !body.password || body.password.length > 256) {
      return reject(400, '请输入有效的访问密码。');
    }
    verifying = true;
    try {
      const actual = await derivePassword(body.password, salt, expected.length);
      if (!timingSafeEqual(actual, expected)) {
        nextAttempt = Date.now() + Math.min(30_000, 600 * 2 ** Math.min(failures++, 6));
        return reject(401, '访问密码错误。');
      }
      failures = 0;
      nextAttempt = 0;
      const previous = sessionFor(req);
      if (previous) expire(previous.id);
      while (sessions.size >= 64) dropSessionKey(sessions.keys().next().value);
      const id = randomBytes(32).toString('hex');
      sessions.set(sessionKey(id), { expires: Date.now() + ttl, sockets: new Set(), tabs: new Map() });
      persistSessions();
      const headers = { 'Set-Cookie': COOKIE + '=' + id + '; Max-Age=' + Math.ceil(ttl / 1000) + '; ' + flags };
      return isForm ? reply(res, 303, '', { ...headers, Location: next }) : json(res, 200, { ok: true, next }, headers);
    } finally {
      verifying = false;
    }
  }

  async function verifyLoginCandidate(candidate) {
    if (typeof candidate !== 'string' || !candidate || candidate.length > 256) return false;
    if (verifying || Date.now() < nextAttempt) {
      const error = new HttpError(429, '尝试次数过多，请稍后再试');
      error.headers = { 'Retry-After': String(Math.max(1, Math.ceil((nextAttempt - Date.now()) / 1000))) };
      throw error;
    }
    verifying = true;
    try {
      const actual = await derivePassword(candidate, salt, expected.length);
      return timingSafeEqual(actual, expected);
    } finally { verifying = false; }
  }

  function readCookie(req, name) {
    for (const part of String(req.headers.cookie || '').split(';')) {
      const separator = part.indexOf('=');
      if (separator < 0) continue;
      if (part.slice(0, separator).trim() === name) return part.slice(separator + 1).trim();
    }
    return '';
  }
  function revealCookie(token, maxAge) {
    return REVEAL_COOKIE + '=' + token + '; Path=/api/credentials; HttpOnly; SameSite=Strict' +
      (origin?.protocol === 'https:' ? '; Secure' : '') + '; Max-Age=' + maxAge;
  }
  function credentialSessionKey(auth) { return createHash('sha256').update(String(auth.id)).digest('hex'); }
  function credentialContext(req, auth) {
    const remote = String(req.socket.remoteAddress || '');
    const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote);
    const forwarded = typeof req.headers['x-real-ip'] === 'string' && /^[0-9a-fA-F:.]{2,64}$/.test(req.headers['x-real-ip']) ? req.headers['x-real-ip'] : '';
    return {
      sessionKey: credentialSessionKey(auth),
      ip: loopback && forwarded ? forwarded : remote,
      uaHash: createHash('sha256').update(String(req.headers['user-agent'] || '')).digest('hex').slice(0, 16),
      grantToken: readCookie(req, REVEAL_COOKIE)
    };
  }

  const credentialRegistry = credentialOptions && adapter.credentialSource ? createCredentialRegistry(adapter.credentialSource) : null;
  const credentialSecurity = credentialOptions && credentialRegistry
    ? createCredentialSecurity({ ...credentialOptions, verifyLoginPassword: verifyLoginCandidate })
    : null;
  const credentialHttpsRequired = credentialOptions?.requireHttps !== false;

  function credentialRpcMatchesLoginPassword(ch, args) {
    const matches = (value) => typeof value === 'string' && value.length > 0 && value === password;
    const checkWebSearch = (value) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
      for (const config of Object.values(value)) {
        if (!config || typeof config !== 'object') continue;
        if (Array.isArray(config.apiKeys) && config.apiKeys.some(matches)) return true;
        if (matches(config.basicAuthPassword)) return true;
      }
      return false;
    };
    const checkFileProcessing = (value) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
      for (const config of Object.values(value)) {
        if (config && typeof config === 'object' && Array.isArray(config.apiKeys) && config.apiKeys.some(matches)) return true;
      }
      return false;
    };
    const sensitiveKeys = new Set(['data.backup.s3.access_key_id', 'data.backup.s3.secret_access_key', 'data.backup.webdav.pass']);
    const checkPreference = (key, value) => {
      if (key === 'chat.web_search.provider_overrides') return checkWebSearch(value);
      if (key === 'feature.file_processing.overrides') return checkFileProcessing(value);
      if (sensitiveKeys.has(key)) return matches(value);
      return false;
    };
    if (ch === 'preference:set') return checkPreference(args[0], args[1]);
    if (ch === 'preference:set-multiple' && args[0] && typeof args[0] === 'object' && !Array.isArray(args[0])) {
      return Object.entries(args[0]).some(([key, value]) => checkPreference(key, value));
    }
    if (ch === 'data-api:request' && args[0] && typeof args[0] === 'object' && typeof args[0].path === 'string' &&
        /^\/providers\/[^/]+\/api-keys(?:\/|$)/.test(args[0].path) && args[0].body && typeof args[0].body === 'object') {
      const entries = Array.isArray(args[0].body.keys) ? args[0].body.keys : [args[0].body];
      return entries.some((entry) => entry && typeof entry.key === 'string' && entry.key === password);
    }
    return false;
  }

  async function rpc(req, res, auth, requestOrigin) {
    const body = await readJson(req, RPC_LIMIT);
    if (!body || typeof body.ch !== 'string' || !Array.isArray(body.args) || body.args.length > 8) {
      throw new HttpError(400, 'RPC 参数无效');
    }
    if (credentialRpcMatchesLoginPassword(body.ch, body.args)) {
      const error = new HttpError(400, 'API 密钥不能与 WebUI 登录密码相同，请检查浏览器自动填充。');
      error.code = 'CREDENTIAL_EQUALS_LOGIN_PASSWORD';
      throw error;
    }
    const context = {
      operationId: body.id,
      afterResponse: (restart) => restartAfterResponse(res, restart),
      localDesktop: localDesktop && ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(requestOrigin).hostname) &&
        ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
    };
    if (body.ch === 'data-api:request' && body.args[0]?.method === 'GET') {
      return json(res, 200, { ok: true, v: await adapter.invoke(body.ch, body.args, context) });
    }
    if (!UUID.test(body.id || '')) throw new HttpError(400, '请求 ID 无效');
    const key = auth.id + ':' + body.id;
    const signature = createHash('sha256').update(JSON.stringify([body.ch, body.args])).digest('hex');
    let call = calls.get(key);
    if (call && call.signature !== signature) throw new HttpError(409, '请求 ID 已使用');
    if (!call) {
      if (calls.size >= 2048) {
        const evict = [...calls].find(([, candidate]) => candidate.done);
        if (!evict) throw new HttpError(503, '请求繁忙，请稍后再试');
        calls.delete(evict[0]);
      }
      call = { signature, done: false };
      if (body.ch === 'ipc-api:request') subscribe(findTab(auth.session, body.client), body.args[0], body.args[1]);
      calls.set(key, call);
      call.response = Promise.resolve().then(() => adapter.invoke(body.ch, body.args, context)).finally(() => {
        call.done = true;
        call.expires = Date.now() + 5 * 60_000;
      });
    }
    json(res, 200, { ok: true, v: await call.response });
  }

  const server = createServer({ requestTimeout: 0, headersTimeout: 15_000, maxHeaderSize: 16_384 }, async (req, res) => {
    try {
      if (!req.url?.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\')) throw new HttpError(400, '无效路径');
      const url = new URL(req.url, 'http://localhost');
      const { pathname } = url;
      const deadline = setTimeout(() => { if (!req.complete) req.destroy(); }, 90_000);
      deadline.unref();
      for (const event of ['end', 'close']) req.once(event, () => clearTimeout(deadline));
      if (req.method === 'GET' && pathname === '/healthz') {
        const ready = adapter.ready();
        return json(res, ready ? 200 : 503, { ready });
      }
      const expectedOrigin = originFor(req);
      if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers.origin !== expectedOrigin) {
        throw new HttpError(403, '请求来源不符');
      }
      if (req.method === 'GET' && ['/manifest.webmanifest', '/sw.js', '/web/site.css', '/web/install.js'].includes(pathname)) {
        return adapter.staticSite(req, res, pathname.split('/').at(-1));
      }
      if (req.method === 'GET' && ['/web/logo.png', '/favicon.ico'].includes(pathname)) return adapter.logo(res);
      if (req.method === 'GET' && /^\/web\/icon-(?:192|512)\.png$/.test(pathname)) return adapter.logo(res, Number(pathname.match(/\d+/)[0]));
      const auth = sessionFor(req);
      if (req.method === 'GET' && pathname === '/login') {
        const next = safeTarget(url.searchParams.get('next'));
        if (auth) return reply(res, 303, '', { Location: next });
        return reply(res, 200, loginPage(next), htmlHeaders);
      }
      if (req.method === 'POST' && ['/api/auth/login', '/login'].includes(pathname)) return await login(req, res);
      if (!auth) {
        if (req.method === 'GET' && (pathname === '/' || pathname === '/windows/main/index.html' ||
          !pathname.includes('.') && !pathname.startsWith('/api/'))) {
          return reply(res, 303, '', { Location: '/login?next=' + encodeURIComponent(safeTarget(req.url)) });
        }
        throw new HttpError(401, '请先登录');
      }
      if (req.method === 'POST' && pathname === '/api/auth/logout') {
        credentialSecurity?.invalidateSession(credentialSessionKey(auth));
        expire(auth.id);
        const headers = { 'Set-Cookie': COOKIE + '=; Max-Age=0; ' + flags };
        return req.headers['content-type']?.startsWith('application/json')
          ? json(res, 200, { ok: true }, headers)
          : reply(res, 303, '', { ...headers, Location: '/login' });
      }
      if (req.method === 'GET' && pathname === '/account') { const embed = url.searchParams.get('embed') || ''; const theme = ['dark', 'light'].includes(url.searchParams.get('theme')) ? url.searchParams.get('theme') : ''; return reply(res, 200, accountPage(embed, theme), ['backup', 'service'].includes(embed) ? embedHtmlHeaders : htmlHeaders); }
      if (req.method === 'GET' && pathname === '/memory') { const embed = url.searchParams.get('embed') === '1'; const theme = ['dark', 'light'].includes(url.searchParams.get('theme')) ? url.searchParams.get('theme') : ''; return reply(res, 200, memoryPage(embed, theme), embed ? embedHtmlHeaders : htmlHeaders); }
      if (req.method === 'GET' && pathname === '/credentials') { const embed = url.searchParams.get('embed') === '1'; const theme = ['dark', 'light'].includes(url.searchParams.get('theme')) ? url.searchParams.get('theme') : ''; return reply(res, 200, credentialsPage(embed, theme), embed ? embedHtmlHeaders : htmlHeaders); }
      // The Web 设置 panel renders account and credential pages inside a
      // same-origin iframe. Only explicit ?embed=1 requests may be framed.

      if (req.method === 'GET' && pathname === '/app/agents' && url.searchParams.has('sessionId') && adapter.isManagedAgentSession) {
        const sessionId = url.searchParams.get('sessionId');
        const managed = await adapter.isManagedAgentSession(sessionId);
        if (shouldRedirectLegacyAgent(pathname, sessionId, managed)) return reply(res, 303, '', { Location: '/app/agents?legacy=1' });
      }
      if (req.method === 'GET' && ['/web/account.js', '/web/auto-archive.js', '/web/preload.js', '/web/workspace.css', '/web/transfer.js', '/web/browser-compat.js', '/web/memory.js', '/web/memory.css', '/web/credentials.js', '/web/credentials.css'].includes(pathname)) {
        return adapter.staticSite(req, res, pathname.slice('/web/'.length));
      }
      if (req.method === 'GET' && pathname === '/api/auth/session') return json(res, 200, { ok: true, expires: auth.session.expires });
      if (pathname === '/api/credentials' || pathname.startsWith('/api/credentials/')) {
        if (!credentialSecurity || !credentialRegistry) throw new HttpError(503, '凭据安全服务未启用');
        if (credentialHttpsRequired && origin?.protocol !== 'https:') {
          const error = new HttpError(403, '真实密钥查看仅支持 HTTPS');
          error.code = 'HTTPS_REQUIRED';
          throw error;
        }
        const context = credentialContext(req, auth);
        if (req.method === 'GET' && pathname === '/api/credentials/items') {
          return json(res, 200, { ok: true, items: await credentialRegistry.list(), status: credentialSecurity.getStatus(context) });
        }
        if (req.method === 'GET' && pathname === '/api/credentials/security') {
          return json(res, 200, { ok: true, ...credentialSecurity.getStatus(context) });
        }
        if (req.method === 'POST' && pathname === '/api/credentials/security/password') {
          const body = await readJson(req, 8192);
          return json(res, 200, { ok: true, ...await credentialSecurity.setPassword(body, context) });
        }
        if (req.method === 'POST' && pathname === '/api/credentials/security/mode') {
          const error = new HttpError(403, '显示模式由服务器环境变量 CHERRY_REVEAL_MODE 控制');
          error.code = 'MODE_MANAGED_BY_ENV';
          throw error;
        }
        if (req.method === 'POST' && pathname === '/api/credentials/step-up/password') {
          const body = await readJson(req, 2048);
          const result = await credentialSecurity.authenticatePassword(body?.password, context);
          return json(res, 200, { ok: true, expiresAt: result.expiresAt, ttlSeconds: result.ttlSeconds },
            { 'Set-Cookie': revealCookie(result.token, result.ttlSeconds) });
        }
        if (req.method === 'POST' && pathname === '/api/credentials/step-up/lock') {
          await readJson(req, 1024);
          credentialSecurity.lock(context);
          return json(res, 200, { ok: true }, { 'Set-Cookie': revealCookie('', 0) });
        }
        if (req.method === 'POST' && pathname === '/api/credentials/reveal') {
          const body = await readJson(req, 32768);
          const result = await credentialSecurity.reveal(body?.items, context, credentialRegistry);
          return json(res, 200, { ok: true, ...result }, {
            'Cache-Control': 'no-store, no-cache, must-revalidate',
            'Pragma': 'no-cache',
            'Vary': 'Cookie'
          });
        }
        if (req.method === 'GET' && pathname === '/api/credentials/audit') {
          return json(res, 200, { ok: true, entries: credentialSecurity.readAudit(Number(url.searchParams.get('limit')) || 50) });
        }
        throw new HttpError(404, '接口不存在');
      }
      if (req.method === 'POST' && pathname === '/api/rpc') return await rpc(req, res, auth, expectedOrigin);
      if (pathname.startsWith('/api/backup/')) {
        const id = url.searchParams.get('id');
        if (id && !UUID.test(id)) throw new HttpError(400, '备份任务 ID 无效');
        if (req.method === 'GET' && pathname === '/api/backup/status') {
          return json(res, 200, id ? adapter.progress.status(id) : adapter.progress.activeStatus());
        }
        if (req.method === 'POST' && pathname === '/api/backup/export') return await adapter.exportBackup(res, id);
        if (req.method === 'POST' && pathname === '/api/backup/restore') {
          clearTimeout(deadline);
          const result = await adapter.restoreBackup(req, id);
          if (result?.restart) restartAfterResponse(res, result.restart);
          return json(res, 202, { ok: true, restarting: Boolean(result?.restart) });
        }
      }
      if (req.method === 'POST' && pathname === '/api/files') {
        clearTimeout(deadline);
        return json(res, 201, await adapter.upload(req, url));
      }
      if (req.method === 'GET' && pathname.startsWith('/api/files/')) return await adapter.download(res, pathname.slice(11), url);
      if (pathname === '/api/auto-archive' || pathname.startsWith('/api/auto-archive/')) {
        if (!adapter.autoArchive) throw new HttpError(404, '接口不存在');
        if (req.method === 'GET' && pathname === '/api/auto-archive') return json(res, 200, await adapter.autoArchive.status());
        if (req.method === 'POST' && pathname === '/api/auto-archive/settings') {
          const body = await readJson(req, 8192);
          return json(res, 200, await adapter.autoArchive.save(body));
        }
        if (req.method === 'POST' && pathname === '/api/auto-archive/run') {
          await readJson(req, 4096);
          return json(res, 200, await adapter.autoArchive.runNow());
        }
        if (req.method === 'POST' && pathname === '/api/auto-archive/protect') {
          const body = await readJson(req, 4096);
          if (!UUID.test(body?.topicId)) throw new HttpError(400, '对话 ID 无效');
          return json(res, 200, await adapter.autoArchive.protect(body.topicId, body.protected));
        }
        throw new HttpError(404, '接口不存在');
      }
      if (pathname === '/api/memory' || pathname.startsWith('/api/memory/')) {
        if (!adapter.memory) throw new HttpError(404, '接口不存在');
        try {
          if (req.method === 'GET' && pathname === '/api/memory') return json(res, 200, await adapter.memory.status());
          if (req.method === 'POST' && pathname === '/api/memory/settings') {
            const body = await readJson(req, 1024);
            if (typeof body?.enabled !== 'boolean') throw new HttpError(400, 'enabled 必须是布尔值');
            return json(res, 200, { ok: true, ...adapter.memory.setEnabled(body.enabled) });
          }
          if (req.method === 'GET' && pathname === '/api/memory/pages') return json(res, 200, { ok: true, pages: adapter.memory.list(url.searchParams.get('q') || '') });
          if (req.method === 'GET' && pathname === '/api/memory/page') return json(res, 200, { ok: true, ...adapter.memory.read(url.searchParams.get('path') || '') });
          if (req.method === 'POST' && pathname === '/api/memory/page') {
            const body = await readJson(req, 240000);
            return json(res, 200, { ok: true, ...adapter.memory.save(body?.path, body?.content) });
          }
          if (req.method === 'POST' && pathname === '/api/memory/delete') {
            const body = await readJson(req, 4096);
            return json(res, 200, { ok: true, ...adapter.memory.remove(body?.path) });
          }
          throw new HttpError(404, '接口不存在');
        } catch (error) {
          if (error instanceof HttpError) throw error;
          throw new HttpError(400, error instanceof Error ? error.message : '对话记忆操作失败');
        }
      }
      if (req.method === 'GET' && pathname === '/api/version') return json(res, 200, await versions.status(url.searchParams.has('refresh')));
      if (req.method === 'POST' && pathname === '/api/version/settings') {
        const body = await readJson(req, 8192);
        return json(res, 200, body?.test === true ? await versions.test(body) : await versions.save(body));
      }
      if (pathname.startsWith('/api/') || !['HEAD', 'GET'].includes(req.method)) throw new HttpError(404, '接口不存在');
      return await adapter.staticRenderer(req, res, pathname);
    } catch (error) {
      if (res.headersSent) return res.destroy();
      if (error instanceof HttpError) return json(res, error.status, { ok: false, e: error.message, ...(error.code ? { code: error.code } : {}) }, error.headers);
      json(res, 500, { ok: false, e: '服务端请求失败' });
    }
  });

  server.on('upgrade', (req, socket, head) => {
    try {
      const auth = sessionFor(req);
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname !== '/api/events' || !auth || req.headers.origin !== originFor(req) || sockets.clients.size >= 32) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        return;
      }
      const tabId = url.searchParams.get('client');
      const knownTab = auth.session.tabs.has(tabId);
      const tab = findTab(auth.session, tabId);
      const after = url.searchParams.get('after');
      const cursor = after !== null && /^\d{1,15}$/.test(after) ? Number(after) : null;
      const canResume = Boolean(knownTab && url.searchParams.get('epoch') === epoch && cursor !== null &&
        cursor <= sequence && cursor >= (history[0]?.seq ?? sequence + 1) - 1);
      sockets.handleUpgrade(req, socket, head, (ws) => {
        ws.tab = tab;
        ws.alive = true;
        auth.session.sockets.add(ws);
        ws.on('pong', () => { ws.alive = true; ws.missedPongs = 0; });
        ws.on('message', () => ws.close(1008, 'Read-only'));
        ws.on('close', () => auth.session.sockets.delete(ws));
        ws.on('error', () => ws.terminate());
        ws.send(JSON.stringify({ seq: canResume ? cursor : sequence, ready: true, epoch, resumed: canResume }));
        if (canResume) {
          for (const entry of history) if (entry.seq > cursor) deliver(ws, entry);
          if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ seq: sequence, synced: true }));
        }
      });
    } catch {
      socket.destroy();
    }
  });
  server.on('close', () => { clearInterval(tick); sockets.close(); });
  return { server, close() { for (const socket of sockets.clients) socket.terminate(); server.close(); } };
}

function configuredPassword(env) {
  if (env.CHERRY_PASSWORD_FILE) return readFileSync(env.CHERRY_PASSWORD_FILE, 'utf8').replace(/\r?\n$/, '');
  return env.CHERRY_PASSWORD;
}

module.exports = { createGateway, configuredPassword };
