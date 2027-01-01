'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { HttpError } = require('../http.cjs');
const { createAuditLog } = require('./audit.cjs');

const ARGON_OPTIONS = Object.freeze({ algorithm: 2 /* Argon2id */, memoryCost: 19456, timeCost: 2, parallelism: 1, outputLen: 32 });
const SESSION_WINDOW_MS = 15 * 60 * 1000;
const SESSION_MAX_FAILURES = 5;
const SESSION_BASE_LOCK_MS = 15 * 60 * 1000;
const SESSION_MAX_LOCK_MS = 60 * 60 * 1000;
const IP_WINDOW_MS = 60 * 60 * 1000;
const IP_MAX_FAILURES = 20;
const IP_LOCK_MS = 60 * 60 * 1000;
const MAX_GRANTS = 128;

function fail(status, message, code, headers) {
  const error = new HttpError(status, message);
  if (code) error.code = code;
  if (headers) error.headers = headers;
  return error;
}
function hashToken(value) { return createHash('sha256').update(String(value)).digest('hex'); }
function plainObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function normalizeMode(value) { return value === 'direct' ? 'direct' : 'step-up'; }
function retryError(until, now) {
  const retryAfter = Math.max(1, Math.ceil((until - now) / 1000));
  return fail(429, '验证失败或尝试次数过多，请稍后再试', 'TOO_MANY_ATTEMPTS', { 'Retry-After': String(retryAfter) });
}

function createCredentialSecurity(options = {}) {
  const dir = path.resolve(options.dir || '/data/profile/WebSecurity');
  const mode = normalizeMode(options.mode);
  const grantTtlSeconds = Math.min(900, Math.max(60, Number.isFinite(options.grantTtlSeconds) ? Math.floor(options.grantTtlSeconds) : 300));
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const verifyLoginPassword = options.verifyLoginPassword;
  const argon = options.argon2 || require('@node-rs/argon2');
  const audit = options.audit || createAuditLog({ dir, now: () => new Date(now()) });
  const credentialsFile = path.join(dir, 'credentials.json');
  const stateFile = path.join(dir, 'state.json');
  const grants = new Map();
  let state = { version: 1, sessions: {}, ips: {} };
  let credentials = { version: 1, password: null, totp: null, updatedAt: null };
  let serial = Promise.resolve();

  function runSerial(task) {
    const result = serial.then(task, task);
    serial = result.catch(() => {});
    return result;
  }

  function prepareDir() {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(dir, 0o700); } catch {}
  }

  function readJson(file, fallback) {
    try {
      const value = JSON.parse(fs.readFileSync(file, 'utf8'));
      return plainObject(value) ? value : fallback;
    } catch { return fallback; }
  }

  function writeJson(file, value) {
    prepareDir();
    const temporary = file + '.' + randomUUID() + '.tmp';
    try {
      fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
      fs.renameSync(temporary, file);
      try { fs.chmodSync(file, 0o600); } catch {}
    } catch (error) {
      try { fs.unlinkSync(temporary); } catch {}
      throw error;
    }
  }

  function load() {
    prepareDir();
    const loadedCredentials = readJson(credentialsFile, null);
    if (loadedCredentials && loadedCredentials.version === 1 && typeof loadedCredentials.password?.hash === 'string') {
      credentials = { version: 1, password: loadedCredentials.password, totp: loadedCredentials.totp || null, updatedAt: loadedCredentials.updatedAt || null };
    }
    const loadedState = readJson(stateFile, null);
    if (loadedState && loadedState.version === 1 && plainObject(loadedState.sessions) && plainObject(loadedState.ips)) {
      state = { version: 1, sessions: loadedState.sessions, ips: loadedState.ips };
    }
    pruneState();
  }

  function pruneState() {
    const at = now();
    for (const [key, record] of Object.entries(state.sessions)) {
      if (!plainObject(record) || (record.lockedUntil <= at && at - record.windowStart > 24 * 60 * 60 * 1000)) delete state.sessions[key];
    }
    for (const [key, record] of Object.entries(state.ips)) {
      if (!plainObject(record) || (record.lockedUntil <= at && at - record.windowStart > IP_WINDOW_MS)) delete state.ips[key];
    }
    for (const [key, record] of Object.entries(state.sessions).slice(0, Math.max(0, Object.keys(state.sessions).length - 1024))) delete state.sessions[key];
    for (const [key, record] of Object.entries(state.ips).slice(0, Math.max(0, Object.keys(state.ips).length - 1024))) delete state.ips[key];
  }

  function saveState() {
    pruneState();
    writeJson(stateFile, state);
  }

  function auditContext(context, extra) {
    return {
      sessionHash: context.sessionKey ? context.sessionKey.slice(0, 16) : null,
      ip: context.ip || null,
      uaHash: context.uaHash || null,
      ...extra
    };
  }

  function auditWrite(entry) {
    try { audit.write(entry); }
    catch (error) {
      console.warn('[credentials] audit write failed:', error?.message || error);
      throw fail(503, '安全审计不可用，操作已中止', 'AUDIT_UNAVAILABLE');
    }
  }

  function activeGrant(context) {
    const token = typeof context.grantToken === 'string' && /^[0-9a-f]{64}$/.test(context.grantToken) ? context.grantToken : '';
    if (!token) return null;
    const key = hashToken(token);
    const grant = grants.get(key);
    if (!grant) return null;
    if (grant.sessionKey !== context.sessionKey || grant.expiresAt <= now()) { grants.delete(key); return null; }
    return { key, grant };
  }

  function remainingLock(context) {
    const at = now();
    let until = 0;
    const session = state.sessions[context.sessionKey];
    if (session?.lockedUntil > at) until = Math.max(until, session.lockedUntil);
    const ip = state.ips[context.ip];
    if (ip?.lockedUntil > at) until = Math.max(until, ip.lockedUntil);
    return until;
  }

  function resetFailures(context) {
    delete state.sessions[context.sessionKey];
    delete state.ips[context.ip];
    saveState();
  }

  function recordFailure(context) {
    const at = now();
    let lockUntil = 0;
    let session = state.sessions[context.sessionKey];
    if (!plainObject(session)) session = { windowStart: at, failures: 0, strikes: 0, lockedUntil: 0 };
    if (!plainObject(state.sessions) || typeof state.sessions !== 'object') state.sessions = {};
    if (at >= session.windowStart + SESSION_WINDOW_MS && at >= session.lockedUntil) { session.windowStart = at; session.failures = 0; }
    session.failures += 1;
    if (session.failures >= SESSION_MAX_FAILURES) {
      session.strikes = Math.min(4, (session.strikes || 0) + 1);
      session.lockedUntil = at + Math.min(SESSION_MAX_LOCK_MS, SESSION_BASE_LOCK_MS * 2 ** (session.strikes - 1));
      session.failures = 0;
      session.windowStart = at;
      lockUntil = Math.max(lockUntil, session.lockedUntil);
    }
    state.sessions[context.sessionKey] = session;
    let ip = state.ips[context.ip];
    if (!plainObject(ip)) ip = { windowStart: at, failures: 0, lockedUntil: 0 };
    if (at >= ip.windowStart + IP_WINDOW_MS && at >= ip.lockedUntil) { ip.windowStart = at; ip.failures = 0; }
    ip.failures += 1;
    if (ip.failures >= IP_MAX_FAILURES) { ip.lockedUntil = at + IP_LOCK_MS; ip.failures = 0; ip.windowStart = at; lockUntil = Math.max(lockUntil, ip.lockedUntil); }
    state.ips[context.ip] = ip;
    try { saveState(); } catch (error) { console.warn('[credentials] rate-limit state save failed:', error?.message || error); }
    return lockUntil;
  }

  function getStatus(context = {}) {
    const active = activeGrant(context);
    return {
      mode, modeManagedByEnv: true, passwordConfigured: Boolean(credentials.password), totpEnabled: Boolean(credentials.totp?.secret),
      grantTtlSeconds, grant: active ? { active: true, expiresAt: active.grant.expiresAt, method: active.grant.method } : { active: false, expiresAt: null, method: null },
      passwordUpdatedAt: credentials.password?.updatedAt || null
    };
  }

  async function verifyPasswordHash(password) {
    const stored = credentials.password?.hash;
    if (typeof stored !== 'string') return false;
    return await runSerial(() => argon.verify(stored, password, ARGON_OPTIONS));
  }

  async function hashPassword(password) {
    return await runSerial(() => argon.hash(password, ARGON_OPTIONS));
  }

  async function setPassword(input, context) {
    const loginPassword = typeof input?.loginPassword === 'string' ? input.loginPassword : '';
    const newPassword = typeof input?.newPassword === 'string' ? input.newPassword : '';
    const currentPassword = typeof input?.currentPassword === 'string' ? input.currentPassword : '';
    if (typeof verifyLoginPassword !== 'function') throw fail(503, '登录密码校验不可用', 'LOGIN_VERIFY_UNAVAILABLE');
    if (!loginPassword || loginPassword.length > 256) throw fail(400, '请输入登录密码', 'INVALID_INPUT');
    if (newPassword.length < 6 || newPassword.length > 256 || /[\x00-\x1f\x7f]/.test(newPassword)) throw fail(400, '二级密码需为 6–256 个字符且不含控制字符', 'WEAK_PASSWORD');
    if (newPassword === loginPassword) throw fail(400, '二级密码不能与登录密码相同', 'WEAK_PASSWORD');
    const lockedUntil = remainingLock(context);
    if (lockedUntil) {
      auditWrite(auditContext(context, { action: credentials.password ? 'password_change' : 'password_set', result: 'locked', method: 'login-password' }));
      throw retryError(lockedUntil, now());
    }
    let loginOk = false;
    try { loginOk = await verifyLoginPassword(loginPassword); }
    catch (error) { auditWrite(auditContext(context, { action: credentials.password ? 'password_change' : 'password_set', result: 'error' })); throw error; }
    if (!loginOk) {
      const lockUntil = recordFailure(context);
      auditWrite(auditContext(context, { action: credentials.password ? 'password_change' : 'password_set', result: 'denied', method: 'login-password' }));
      if (lockUntil) throw retryError(lockUntil, now());
      throw fail(401, '登录密码错误', 'INVALID_LOGIN_PASSWORD');
    }
    const changing = Boolean(credentials.password);
    if (changing) {
      if (!currentPassword) throw fail(400, '请输入当前二级密码', 'CURRENT_PASSWORD_REQUIRED');
      const currentOk = await verifyPasswordHash(currentPassword);
      if (!currentOk) {
        recordFailure(context);
        auditWrite(auditContext(context, { action: 'password_change', result: 'denied', method: 'current-step-up-password' }));
        throw fail(401, '当前二级密码错误', 'INVALID_CURRENT_PASSWORD');
      }
    }
    const hash = await hashPassword(newPassword);
    credentials = { version: 1, password: { hash, updatedAt: new Date(now()).toISOString() }, totp: null, updatedAt: new Date(now()).toISOString() };
    writeJson(credentialsFile, credentials);
    grants.clear();
    resetFailures(context);
    auditWrite(auditContext(context, { action: changing ? 'password_change' : 'password_set', result: 'ok', method: 'login-password' }));
    return getStatus(context);
  }

  async function authenticatePassword(password, context) {
    if (mode !== 'step-up') throw fail(400, '当前为直接显示模式，不需要二级验证', 'STEP_UP_DISABLED');
    if (!credentials.password) throw fail(409, '尚未设置二级密码', 'SETUP_REQUIRED');
    const until = remainingLock(context);
    if (until) {
      auditWrite(auditContext(context, { action: 'step_up', result: 'locked', method: 'password' }));
      throw retryError(until, now());
    }
    if (typeof password !== 'string' || !password || password.length > 256) {
      recordFailure(context);
      auditWrite(auditContext(context, { action: 'step_up', result: 'fail', method: 'password' }));
      throw fail(401, '验证失败', 'INVALID_STEP_UP');
    }
    const ok = await verifyPasswordHash(password);
    if (!ok) {
      const lockUntil = recordFailure(context);
      auditWrite(auditContext(context, { action: 'step_up', result: 'fail', method: 'password' }));
      if (lockUntil) throw retryError(lockUntil, now());
      throw fail(401, '验证失败', 'INVALID_STEP_UP');
    }
    resetFailures(context);
    if (grants.size >= MAX_GRANTS) {
      const oldest = [...grants].sort((a, b) => a[1].createdAt - b[1].createdAt)[0];
      if (oldest) grants.delete(oldest[0]);
    }
    const token = randomBytes(32).toString('hex');
    const createdAt = now();
    const expiresAt = createdAt + grantTtlSeconds * 1000;
    grants.set(hashToken(token), { sessionKey: context.sessionKey, createdAt, expiresAt, method: 'password' });
    auditWrite(auditContext(context, { action: 'step_up', result: 'ok', method: 'password' }));
    return { token, expiresAt, ttlSeconds: grantTtlSeconds };
  }

  function lock(context) {
    let cleared = 0;
    for (const [key, grant] of grants) if (grant.sessionKey === context.sessionKey) { grants.delete(key); cleared++; }
    auditWrite(auditContext(context, { action: 'step_up_lock', result: 'ok', cleared }));
    return { ok: true, cleared };
  }

  function invalidateSession(sessionKey) {
    for (const [key, grant] of grants) if (grant.sessionKey === sessionKey) grants.delete(key);
  }

  async function reveal(items, context, registry) {
    if (!registry || typeof registry.reveal !== 'function') throw fail(503, '凭据注册表不可用', 'REGISTRY_UNAVAILABLE');
    let method = 'direct';
    let grant = null;
    if (mode === 'step-up') {
      if (!credentials.password) throw fail(409, '尚未设置二级密码，请先完成安全设置', 'SETUP_REQUIRED');
      grant = activeGrant(context);
      if (!grant) throw fail(403, '需要二级验证', 'STEP_UP_REQUIRED');
      method = grant.grant.method;
    }
    let resolved;
    try { resolved = await registry.reveal(items); }
    catch (error) {
      try { auditWrite(auditContext(context, { action: 'reveal', result: error instanceof HttpError ? 'invalid' : 'error', method })); } catch {}
      throw error;
    }
    for (const entry of resolved) {
      auditWrite(auditContext(context, {
        action: 'reveal', result: 'ok', method,
        source: entry.meta?.source || null,
        ownerId: entry.meta?.providerId || entry.meta?.ownerId || null,
        credentialId: entry.meta?.credentialId || null
      }));
    }
    return {
      method,
      expiresAt: grant ? grant.grant.expiresAt : null,
      items: resolved.map((entry) => ({ ref: items[entry.index], value: entry.value }))
    };
  }

  load();
  return {
    dir, mode, audit, getStatus, setPassword, authenticatePassword, lock, reveal,
    invalidateSession, readAudit: (limit) => audit.readRecent(limit),
    _debug: { credentialsFile, stateFile, grants, argonOptions: ARGON_OPTIONS }
  };
}

module.exports = { createCredentialSecurity, ARGON_OPTIONS, normalizeMode };
