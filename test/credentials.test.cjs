'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { createHash, randomUUID } = require('node:crypto');
const { createCredentialRegistry } = require('../src/credentials/registry.cjs');
const { createCredentialSecurity } = require('../src/credentials/security.cjs');
const { createAuditLog } = require('../src/credentials/audit.cjs');
const { createGateway } = require('../src/gateway.cjs');

const TEST_LOGIN_PASSWORD = 'test-login-password-123';
function fakeDigest(password) { return createHash('sha256').update(password).digest('hex'); }
const fakeArgon2 = {
  async hash(password, options) { return 'fake$' + options.memoryCost + '$' + fakeDigest(password); },
  async verify(hash, password) { return hash === 'fake$19456$' + fakeDigest(password); }
};
function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cherry-credentials-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  return dir;
}
function fakeAudit() {
  return { entries: [], write(entry) { this.entries.push(entry); return entry; }, readRecent(limit) { return this.entries.slice(-limit); } };
}
function fakeRegistry() {
  return { async reveal(items) { return items.map((ref, index) => ({ index, value: 'real-secret-value-' + index, meta: { source: ref.source || 'test', credentialId: 'cred-' + index } })); } };
}
function securityOptions(dir, extra = {}) {
  const audit = fakeAudit();
  return {
    dir, mode: 'step-up', grantTtlSeconds: 300, argon2: fakeArgon2, audit,
    verifyLoginPassword: async (password) => password === TEST_LOGIN_PASSWORD,
    now: () => Date.now(), ...extra
  };
}
const sessionContext = { sessionKey: 'a'.repeat(64), ip: '127.0.0.1', uaHash: 'ua-test' };

function fakeSource() {
  const prefs = {
    'chat.web_search.provider_overrides': { tavily: { apiKeys: ['tvly-real-key'], basicAuthPassword: 'search-basic-pw' } },
    'feature.file_processing.overrides': { mineru: { apiKeys: ['mineru-real-key'] } },
    'data.backup.s3.access_key_id': 'AKIA-TEST', 'data.backup.s3.secret_access_key': 's3-secret-test', 'data.backup.webdav.pass': ''
  };
  return {
    async listProviders() {
      return [
        { id: 'bailian', name: '阿里云百炼（plan）', authType: 'api-key', apiKeys: [{ id: 'key-1', key: 'sk-bailian-real', isEnabled: true }] },
        { id: 'aws', name: 'AWS Bedrock', authType: 'iam-aws', authConfig: { type: 'iam-aws', region: 'us-east-1', accessKeyId: 'AKIA-AWS', secretAccessKey: 'aws-secret-key' } }
      ];
    },
    async getProviderApiKeys(id) { return { keys: id === 'bailian' ? [{ id: 'key-1', key: 'sk-bailian-real', isEnabled: true }] : [] }; },
    async getProviderAuthConfig(id) { return id === 'aws' ? { type: 'iam-aws', region: 'us-east-1', accessKeyId: 'AKIA-AWS', secretAccessKey: 'aws-secret-key' } : null; },
    async readPreference(key) { return prefs[key]; },
    async listChannels() { return [{ id: 'channel-1', type: 'qq', name: 'QQ', config: { app_id: 'public-app-id', client_secret: 'qq-client-secret', allowed_chat_ids: '12345' } }]; }
  };
}

test('credential registry covers every masked source and only resolves whitelisted references', async () => {
  const registry = createCredentialRegistry(fakeSource());
  const items = await registry.list();
  const bySource = (source) => items.filter((item) => item.source === source);
  assert.equal(bySource('provider-api-key').length, 1);
  assert.equal(bySource('provider-auth').length, 2);
  assert.equal(bySource('web-search').length, 2);
  assert.equal(bySource('file-processing').length, 1);
  assert.equal(bySource('backup').length, 2);
  assert.deepEqual(bySource('channel').map((item) => item.field), ['client_secret']);
  assert.equal(new Set(items.map((item) => item.id)).size, items.length, 'item ids are unique');
  assert.ok(!JSON.stringify(items).includes('sk-bailian-real'), 'list metadata never contains real values');
  assert.ok(!JSON.stringify(items).includes('qq-client-secret'));

  const resolved = new Map((await registry.reveal(items.map((item) => item.ref))).map((entry) => [entry.meta.source + ':' + (entry.meta.providerId || entry.meta.ownerId || ''), entry.value]));
  assert.equal(resolved.get('provider-api-key:bailian'), 'sk-bailian-real');
  assert.equal(resolved.get('provider-auth:aws'), 'aws-secret-key');
  assert.equal(resolved.get('web-search:tavily'), 'search-basic-pw');
  assert.equal(resolved.get('file-processing:mineru'), 'mineru-real-key');
  assert.equal(resolved.get('channel:channel-1'), 'qq-client-secret');
  assert.ok([...resolved.values()].includes('s3-secret-test'));
  await assert.rejects(registry.resolve({ source: 'channel', channelId: 'channel-1', field: 'app_id' }), { status: 400 });
  await assert.rejects(registry.resolve({ source: 'backup', key: 'data.backup.s3.endpoint' }), { status: 400 });
  await assert.rejects(registry.resolve({ source: 'provider-api-key', providerId: 'bailian', keyId: 'missing' }), { status: 404 });
  await assert.rejects(registry.reveal(Array.from({ length: 21 }, () => ({ source: 'backup', key: 'data.backup.s3.secret_access_key' }))), { status: 400 });
});

test('step-up Argon2id vault enforces setup, grants, lockout, expiry and password rotation', async (t) => {
  const dir = tempDir(t);
  let clock = Date.now();
  const options = securityOptions(dir, { now: () => clock });
  const security = createCredentialSecurity(options);
  const registry = fakeRegistry();
  const ref = { source: 'test' };

  assert.equal(security.getStatus(sessionContext).passwordConfigured, false);
  await assert.rejects(security.reveal([ref], sessionContext, registry), (error) => error.status === 409 && error.code === 'SETUP_REQUIRED');
  await assert.rejects(security.setPassword({ loginPassword: 'wrong-login', newPassword: 'new-step-up-password-123' }, sessionContext), { status: 401 });
  await security.setPassword({ loginPassword: TEST_LOGIN_PASSWORD, newPassword: 'new-step-up-password-123' }, sessionContext);
  assert.equal(security.getStatus(sessionContext).passwordConfigured, true);
  assert.equal(fs.statSync(security._debug.credentialsFile).mode & 0o777, 0o600);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  const saved = fs.readFileSync(security._debug.credentialsFile, 'utf8');
  assert.ok(!saved.includes('new-step-up-password-123'), 'plaintext step-up password is never stored');
  assert.ok(JSON.parse(saved).password.hash.startsWith('fake$19456$'));

  for (let attempt = 1; attempt <= 4; attempt++) {
    await assert.rejects(security.authenticatePassword('wrong-password', sessionContext), { status: 401 });
  }
  await assert.rejects(security.authenticatePassword('wrong-password', sessionContext), (error) => error.status === 429 && error.code === 'TOO_MANY_ATTEMPTS' && Number(error.headers['Retry-After']) > 0);
  await assert.rejects(security.authenticatePassword('new-step-up-password-123', sessionContext), { status: 429 });
  clock += 15 * 60 * 1000 + 1;
  const grant = await security.authenticatePassword('new-step-up-password-123', sessionContext);
  assert.equal(grant.expiresAt, clock + 300_000);
  assert.equal(security.getStatus({ ...sessionContext, grantToken: grant.token }).grant.active, true);
  await assert.rejects(security.reveal([ref], { ...sessionContext, grantToken: '0'.repeat(64) }, registry), (error) => error.status === 403 && error.code === 'STEP_UP_REQUIRED');
  const revealed = await security.reveal([ref], { ...sessionContext, grantToken: grant.token }, registry);
  assert.equal(revealed.method, 'password');
  assert.equal(revealed.items[0].value, 'real-secret-value-0');
  assert.ok(options.audit.entries.some((entry) => entry.action === 'reveal' && entry.result === 'ok'));
  assert.ok(!JSON.stringify(options.audit.entries).includes('real-secret-value-0'), 'audit never records values');

  clock += 300_001;
  await assert.rejects(security.reveal([ref], { ...sessionContext, grantToken: grant.token }, registry), { status: 403 });

  const second = await security.authenticatePassword('new-step-up-password-123', sessionContext);
  await assert.rejects(security.setPassword({ loginPassword: TEST_LOGIN_PASSWORD, currentPassword: 'wrong-current', newPassword: 'another-password-12345' }, sessionContext), { status: 401 });
  await security.setPassword({ loginPassword: TEST_LOGIN_PASSWORD, currentPassword: 'new-step-up-password-123', newPassword: 'another-password-12345' }, sessionContext);
  await assert.rejects(security.reveal([ref], { ...sessionContext, grantToken: second.token }, registry), { status: 403 }, 'password change revokes existing grants');
  const third = await security.authenticatePassword('another-password-12345', sessionContext);
  security.lock({ ...sessionContext, grantToken: third.token });
  await assert.rejects(security.reveal([ref], { ...sessionContext, grantToken: third.token }, registry), { status: 403 });
});

test('direct mode works without a password and audit failure blocks reveal', async (t) => {
  const dir = tempDir(t);
  let auditWrites = 0;
  const security = createCredentialSecurity({
    ...securityOptions(dir, { mode: 'direct' }),
    audit: { write() { auditWrites++; throw new Error('disk full'); }, readRecent() { return []; } }
  });
  await assert.rejects(security.reveal([{ source: 'test' }], sessionContext, fakeRegistry()), (error) => error.status === 503 && error.code === 'AUDIT_UNAVAILABLE');
  assert.equal(auditWrites, 1);
  const okAudit = fakeAudit();
  const direct = createCredentialSecurity({ ...securityOptions(tempDir(t), { mode: 'direct' }), audit: okAudit });
  const result = await direct.reveal([{ source: 'test' }], sessionContext, fakeRegistry());
  assert.equal(result.method, 'direct');
  assert.equal(result.items[0].value, 'real-secret-value-0');
});

test('real Argon2id stores an Argon2id PHC hash with the low-memory parameters', async (t) => {
  const security = createCredentialSecurity(securityOptions(tempDir(t), { argon2: require('@node-rs/argon2') }));
  await security.setPassword({ loginPassword: TEST_LOGIN_PASSWORD, newPassword: 'long passphrase for argon2 test' }, sessionContext);
  const stored = JSON.parse(fs.readFileSync(security._debug.credentialsFile, 'utf8'));
  assert.match(stored.password.hash, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  assert.ok(!JSON.stringify(stored).includes('long passphrase for argon2 test'));
  const grant = await security.authenticatePassword('long passphrase for argon2 test', sessionContext);
  assert.match(grant.token, /^[0-9a-f]{64}$/);
});

test('audit log rotates, gzips old files and enforces retention', async (t) => {
  const dir = tempDir(t);
  const start = Date.now();
  let clock = start;
  const audit = createAuditLog({ dir, maxBytes: 70, totalBytes: 100000, retainDays: 90, compressAfterDays: 7, now: () => new Date(clock) });
  audit.write({ action: 'a', result: 'ok' });
  audit.write({ action: 'b', result: 'ok' });
  let rotated = audit._rotatedFiles();
  assert.equal(rotated.length, 1, 'size limit rotates the current log');
  assert.equal(rotated.filter((entry) => entry.name.endsWith('.gz')).length, 0);
  clock += 8 * 24 * 60 * 60 * 1000;
  audit.write({ action: 'c', result: 'ok' });
  rotated = audit._rotatedFiles();
  assert.ok(rotated.some((entry) => entry.name.endsWith('.log.gz')), 'old rotated log is compressed');
  clock += 100 * 24 * 60 * 60 * 1000;
  audit.write({ action: 'd', result: 'ok' });
  rotated = audit._rotatedFiles();
  assert.equal(rotated.length, 0, 'files older than 90 days are deleted');
  assert.equal(fs.readdirSync(dir).filter((name) => name.startsWith('audit-')).length, 0);
  assert.match(fs.readFileSync(path.join(dir, 'audit.log'), 'utf8'), /"action":"d"/);
});

test('gateway credential routes enforce login, origin, step-up cookie and audit without leaking keys', async (t) => {
  const dir = tempDir(t);
  const audit = fakeAudit();
  const { server, close } = createGateway({
    password: TEST_LOGIN_PASSWORD,
    credentials: { dir: path.join(dir, 'WebSecurity'), mode: 'step-up', grantTtlSeconds: 300, requireHttps: false, argon2: fakeArgon2, audit },
    adapter: { ready: () => true, onEvent() {}, credentialSource: fakeSource(), async invoke() { throw new Error('unused'); } },
    versions: {}
  });
  t.after(close);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const query = (url, options = {}) => fetch(origin + url, { redirect: 'manual', ...options });
  const post = (url, value, extra = {}) => query(url, { method: 'POST', body: JSON.stringify(value), headers: { Origin: origin, 'Content-Type': 'application/json', ...extra } });
  assert.equal((await query('/api/credentials/items')).status, 401);
  assert.equal((await post('/api/auth/login', { password: TEST_LOGIN_PASSWORD }, { Origin: 'http://wrong.example' })).status, 403);
  const login = await post('/api/auth/login', { password: TEST_LOGIN_PASSWORD });
  assert.equal(login.status, 200);
  const sessionCookie = login.headers.get('set-cookie').split(';')[0];
  const auth = { Cookie: sessionCookie };
  const blockedSearch = await post('/api/rpc', { id: randomUUID(), ch: 'preference:set', args: ['chat.web_search.provider_overrides', { tavily: { apiKeys: [TEST_LOGIN_PASSWORD] } }] }, auth);
  assert.equal(blockedSearch.status, 400);
  assert.equal((await blockedSearch.json()).code, 'CREDENTIAL_EQUALS_LOGIN_PASSWORD');
  const blockedBackup = await post('/api/rpc', { id: randomUUID(), ch: 'preference:set-multiple', args: [{ 'data.backup.webdav.pass': TEST_LOGIN_PASSWORD }] }, auth);
  assert.equal(blockedBackup.status, 400);
  const blockedProvider = await post('/api/rpc', { id: randomUUID(), ch: 'data-api:request', args: [{ id: randomUUID(), method: 'PUT', path: '/providers/p1/api-keys', body: { keys: [{ key: TEST_LOGIN_PASSWORD }] } }] }, auth);
  assert.equal(blockedProvider.status, 400);
  const items = await query('/api/credentials/items', { headers: auth });
  assert.equal(items.status, 200);
  const listed = await items.json();
  assert.equal(listed.status.passwordConfigured, false);
  assert.ok(listed.items.length >= 8);
  assert.ok(!JSON.stringify(listed).includes('sk-bailian-real'));
  const accountEmbed = await query('/account?embed=backup', { headers: auth });
  assert.equal(accountEmbed.status, 200);
  assert.ok(!(await accountEmbed.text()).includes('credentials-link'), 'embedded Web 设置 uses the panel tab instead of a nested navigation link');
  const accountStandalone = await query('/account', { headers: auth });
  assert.equal(accountStandalone.status, 200);
  assert.match(await accountStandalone.text(), /href="\/credentials"/);
  const embedded = await query('/credentials?embed=1', { headers: auth });
  assert.equal(embedded.status, 200);
  assert.match(embedded.headers.get('content-security-policy'), /frame-ancestors 'self'/);
  assert.equal(embedded.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.match(await embedded.text(), /class="credentials embedded"/);
  const standalone = await query('/credentials', { headers: auth });
  assert.equal(standalone.status, 200);
  assert.match(standalone.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(standalone.headers.get('x-frame-options'), 'DENY');

  await post('/api/credentials/security/password', { loginPassword: 'wrong-login', newPassword: 'new-step-up-password-123' }, auth).then((r) => assert.equal(r.status, 401));
  let response = await post('/api/credentials/security/password', { loginPassword: TEST_LOGIN_PASSWORD, newPassword: 'new-step-up-password-123' }, auth);
  assert.equal(response.status, 200);
  response = await post('/api/credentials/step-up/password', { password: 'wrong' }, auth);
  assert.equal(response.status, 401);
  response = await post('/api/credentials/step-up/password', { password: 'new-step-up-password-123' }, auth);
  assert.equal(response.status, 200);
  const revealCookie = response.headers.get('set-cookie');
  assert.match(revealCookie, /^cherry_web_reveal=[0-9a-f]{64}; Path=\/api\/credentials; HttpOnly; SameSite=Strict; Max-Age=300$/);
  const cookie = sessionCookie + '; ' + revealCookie.split(';')[0];
  const ref = listed.items.find((item) => item.source === 'channel').ref;
  response = await post('/api/credentials/reveal', { items: [ref] }, { Cookie: cookie });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.match(response.headers.get('cache-control'), /must-revalidate/);
  assert.equal(response.headers.get('pragma'), 'no-cache');
  assert.match(response.headers.get('vary'), /Cookie/i);
  const revealed = await response.json();
  assert.equal(revealed.items[0].value, 'qq-client-secret');
  assert.equal(revealed.method, 'password');
  const auditResponse = await query('/api/credentials/audit?limit=20', { headers: auth });
  const auditBody = await auditResponse.json();
  assert.ok(auditBody.entries.some((entry) => entry.action === 'reveal' && entry.result === 'ok'));
  assert.ok(!JSON.stringify(auditBody).includes('qq-client-secret'));

  assert.equal((await post('/api/credentials/reveal', { items: [ref] }, { Cookie: sessionCookie })).status, 403);
  assert.equal((await post('/api/credentials/security/mode', {}, auth)).status, 403);
  assert.equal((await post('/api/credentials/step-up/lock', {}, { Cookie: cookie })).status, 200);
  assert.equal((await post('/api/credentials/reveal', { items: [ref] }, { Cookie: cookie })).status, 403);
  await post('/api/auth/logout', {}, { Cookie: cookie });
  assert.equal((await query('/api/credentials/items', { headers: { Cookie: cookie } })).status, 401);
});

test('credential endpoints are refused until the public origin is HTTPS', async (t) => {
  const dir = tempDir(t);
  const { server, close } = createGateway({
    password: TEST_LOGIN_PASSWORD,
    credentials: { dir: path.join(dir, 'WebSecurity'), mode: 'step-up', requireHttps: true, argon2: fakeArgon2, audit: fakeAudit() },
    adapter: { ready: () => true, onEvent() {}, credentialSource: fakeSource(), async invoke() { throw new Error('unused'); } },
    versions: {}
  });
  t.after(close);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const login = await fetch(origin + '/api/auth/login', { method: 'POST', body: JSON.stringify({ password: TEST_LOGIN_PASSWORD }), headers: { Origin: origin, 'Content-Type': 'application/json' } });
  assert.equal(login.status, 200);
  const body = await login.json();
  const response = await fetch(origin + '/api/credentials/items', { headers: { Cookie: login.headers.get('set-cookie').split(';')[0] } });
  assert.equal(response.status, 403);
  const json = await response.json();
  assert.equal(json.code, 'HTTPS_REQUIRED');
  assert.equal(body.ok, true);
});

test('Web preload adds the credentials tab and a visible API-key secondary-verification hint', () => {
  const preload = fs.readFileSync(path.join(__dirname, '../public/preload.js'), 'utf8');
  assert.match(preload, /\{ id: 'credentials', label: '真实密钥', icon: '🔑', src: '\/credentials\?embed=1' \}/);
  assert.match(preload, /function installRealKeyHints\(\)/);
  assert.match(preload, /真实 API Key 需完成二级验证后才能查看或复制/);
  assert.match(preload, /查看真实 Key（需二级验证）/);
  assert.match(preload, /openStudioWebPanel\('credentials'\)/);
  assert.match(preload, /installRealKeyHints\(\);\n  \}/);
  assert.match(preload, /data-ui="ui\.setting-row"/);
  assert.match(preload, /input\[type="password"\]\[aria-label="API 密钥"\]|input\.type === 'password'/);
  assert.match(preload, /row\.insertAdjacentElement\('afterend', createRealKeyHint\(scope\)\)/);
  assert.match(preload, /function openQuickReveal\(scope\)/);
  assert.match(preload, /function currentProviderScope\(\)/);
  assert.match(preload, /data-testid/);
  assert.match(preload, /data\.backup\.s3\.access_key_id/);
  assert.match(preload, /data\.backup\.s3\.secret_access_key/);
  assert.match(preload, /data\.backup\.webdav\.pass/);
  assert.match(preload, /filterQuickItems/);
  assert.match(preload, /function protectCredentialInputs\(\)/);
  assert.match(preload, /autocomplete', 'new-password'/);
  assert.match(preload, /data-lpignore/);
  assert.match(preload, /data-1p-ignore/);
  assert.match(preload, /-webkit-text-security/);
  assert.match(preload, /data-cherry-web-credential-guard/);
  const pages = fs.readFileSync(path.join(__dirname, '../src/pages.cjs'), 'utf8');
  const credentials = fs.readFileSync(path.join(__dirname, '../public/credentials.js'), 'utf8');
  assert.match(pages, /id="cred-search"/);
  assert.match(pages, /id="cred-category-filters"/);
  assert.match(credentials, /itemMatchesQuery/);
  assert.match(credentials, /cred-category-filters/);
  assert.match(credentials, /\$\('cred-search'\)\.addEventListener\('input'/);
});

test('step-up password accepts 6 characters and rejects 5 characters', async (t) => {
  const security = createCredentialSecurity(securityOptions(tempDir(t), { argon2: require('@node-rs/argon2') }));
  await assert.rejects(security.setPassword({ loginPassword: TEST_LOGIN_PASSWORD, newPassword: '12345' }, sessionContext), (error) => error.status === 400 && error.code === 'WEAK_PASSWORD');
  await security.setPassword({ loginPassword: TEST_LOGIN_PASSWORD, newPassword: 'abc123' }, sessionContext);
  assert.equal(security.getStatus(sessionContext).passwordConfigured, true);
  const grant = await security.authenticatePassword('abc123', sessionContext);
  assert.match(grant.token, /^[0-9a-f]{64}$/);
  const pages = fs.readFileSync(path.join(__dirname, '../src/pages.cjs'), 'utf8');
  assert.equal((pages.match(/minlength="6"/g) || []).length >= 2, true);
  assert.ok(!pages.includes('minlength="12"'));
});
