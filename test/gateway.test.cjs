'use strict';
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { mkdtemp, rm, mkdir, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { WebSocket } = require('ws');
const { createGateway } = require('../src/gateway.cjs');
const { createFiles } = require('../src/files.cjs');
const { createVersions } = require('../src/version.cjs');
const { dataPath, redact, channelReadback, checkParts } = require('../src/policy.cjs');
const { createMcpPolicy, promptRule } = require('../src/mcp-policy.cjs');
const { createBackupActions } = require('../src/backup.cjs');
const { managedAgent, prepareWorkspace, safeReadPath, scopedRead } = require('../src/agent-workspace.cjs');
const { Writable } = require('node:stream');

const password = 'test-only-cherry-password';

test('gateway protects private pages and writes, deduplicates RPC and revokes live sessions', async (t) => {
  let count = 0;
  let publish;
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cherry-web-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { server, close } = createGateway({
    password,
    adapter: {
      ready: () => true,
      onEvent(fn) { publish = fn; },
      async invoke() { return ++count; },
      ...createFiles(() => directory)
    },
    versions: {}
  });
  t.after(close);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const query = (url, options = {}) => fetch(origin + url, { redirect: 'manual', ...options });
  const post = (url, value, extra) => query(url, { method: 'POST', body: JSON.stringify(value),
    headers: { Origin: origin, 'Content-Type': 'application/json', ...extra } });

  assert.equal((await query('/healthz')).status, 200);
  assert.equal((await query('/app/chat')).headers.get('location'), '/login?next=%2Fapp%2Fchat');
  assert.equal((await query('/api/version')).status, 401);
  assert.equal((await post('/api/auth/login', { password }, { Origin: 'http://wrong.example' })).status, 403);
  assert.equal((await post('/api/auth/login', { password: 'incorrect' })).status, 401);
  assert.equal((await post('/api/auth/login', { password })).status, 429);
  await new Promise((resolve) => setTimeout(resolve, 650));

  const login = await post('/api/auth/login', { password, next: '//wrong.example' });
  assert.equal(login.status, 200);
  assert.equal((await login.json()).next, '/');
  assert.match(login.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  const Cookie = login.headers.get('set-cookie').split(';')[0];
  const auth = { Cookie };

  const tab = randomUUID();
  const endpoint = origin.replace('http:', 'ws:') + '/api/events?client=' + tab;
  const ws = new WebSocket(endpoint, { origin, headers: auth });
  t.after(() => ws.terminate());
  const [ready] = await once(ws, 'message');
  const event = once(ws, 'message');
  publish('data-api:data-changed', [{ path: '/topics' }]);
  const handshake = JSON.parse(ready);
  assert.deepEqual({ ...handshake, epoch: undefined }, { seq: 0, ready: true, epoch: undefined, resumed: false });
  assert.match(handshake.epoch, /^[a-f0-9-]{36}$/);
  assert.equal(JSON.parse((await event)[0]).seq, 1);

  const body = { id: randomUUID(), ch: 'data-api:request', args: [{ method: 'POST', path: '/topics' }] };
  const pair = await Promise.all([post('/api/rpc', body, auth), post('/api/rpc', body, auth)]);
  for (const response of pair) assert.deepEqual(await response.json(), { ok: true, v: 1 });
  assert.equal((await post('/api/rpc', { ...body, ch: 'other' }, auth)).status, 409);
  assert.equal((await post('/api/rpc', { ...body, id: '' }, auth)).status, 400);

  const upload = await query('/api/files?name=notes.txt', { method: 'POST', body: 'sample', headers: { Origin: origin, ...auth } });
  assert.equal(upload.status, 201);
  const file = await upload.json();
  assert.deepEqual(Object.keys(file), ['id', 'name', 'size']);
  assert.equal(await (await query('/api/files/' + file.id + '?stage=1', { headers: auth })).text(), 'sample');
  assert.equal((await query('/api/files/' + file.id + '?stage=1')).status, 401);
  assert.equal((await query('/api/files?name=..%2Fnotes', { method: 'POST', body: 'sample', headers: { Origin: origin, ...auth } })).status, 400);

  const disconnected = once(ws, 'close');
  ws.terminate();
  await disconnected;
  publish('data-api:data-changed', [{ path: '/topics/second' }]);
  publish('data-api:data-changed', [{ path: '/topics/third' }]);
  const restored = new WebSocket(endpoint + '&epoch=' + handshake.epoch + '&after=1', { origin, headers: auth });
  t.after(() => restored.terminate());
  const replayed = [];
  await new Promise((resolve, reject) => {
    restored.on('error', reject);
    restored.on('message', (body) => {
      const value = JSON.parse(body);
      replayed.push(value);
      if (value.synced) resolve();
    });
  });
  assert.equal(replayed[0].resumed, true);
  assert.deepEqual(replayed.slice(1, -1).map((packet) => packet.seq), [2, 3]);
  assert.equal(replayed.at(-1).seq, 3);
  const finished = once(restored, 'close');
  assert.equal((await post('/api/auth/logout', {}, auth)).status, 200);
  assert.equal((await finished)[0], 4001);
  assert.equal((await query('/api/auth/session', { headers: auth })).status, 401);
});

test('provider data never returns raw keys and sensitive routes are closed', () => {
  const secret = 'a-real-secret';
  const response = redact({ data: { keys: [{ id: 'id', key: secret }], accessToken: secret } }, true);
  assert.equal(response.data.keys[0].key, 'cherry-web-stored-id');
  assert.equal(JSON.stringify(response).includes(secret), false);
  assert.equal(dataPath({ method: 'POST', path: '/assistants:import' }), '/assistants:import');
  assert.equal(dataPath({ method: 'GET', path: '/providers/openai/auth-config' }), '/providers/openai/auth-config');
  assert.throws(() => dataPath({ method: 'PUT', path: '/providers/openai/auth-config' }), { status: 403 });
  assert.equal(dataPath({ method: 'POST', path: '/agent-sessions' }), '/agent-sessions');
  assert.throws(() => dataPath({ method: 'GET', path: '/topics/%2e%2e/credentials' }), { status: 403 });
});

test('provider list preserves the key metadata array consumed by Model Services', () => {
  const row = { id: 'key-id', label: 'Default', isEnabled: true };
  const data = redact({ data: { items: [{ id: 'configured', apiKeys: [{ ...row, key: 'fixture-secret' }] },
    { id: 'unconfigured', apiKeys: [] }] } });
  assert.deepEqual(data.data.items.map((provider) => provider.apiKeys), [[row], []]);
  assert.equal(data.data.items[0].apiKeys.some((key) => key.isEnabled), true);
  assert.equal(JSON.stringify(data).includes('fixture-secret'), false);
});

test('channel readback keeps settings readable without exposing stored bot credentials', () => {
  assert.equal(dataPath({ method: 'GET', path: '/agent-channels' }), '/agent-channels');
  assert.throws(() => dataPath({ method: 'POST', path: '/agent-channels' }), { status: 403 });
  const channel = { id: 'channel-id', config: { bot_token: 'fixture-secret', token_path: 'private-path', allowed_chat_ids: ['one'] } };
  assert.deepEqual(channelReadback({ data: [channel] }).data, [
    { id: 'channel-id', config: { bot_token: '••••••••', token_path: '••••••••', allowed_chat_ids: ['one'] } }
  ]);
});

test('MCP configuration only permits named endpoints and exact server-installed command arguments', () => {
  const command = path.resolve('managed', 'catalog');
  const policy = createMcpPolicy('https://catalog.example/mcp', JSON.stringify([{ command, args: ['--read-only'] }]));
  assert.equal(policy.allowed({ type: 'streamableHttp', baseUrl: 'https://catalog.example/mcp' }), true);
  assert.throws(() => policy.enforce({ type: 'streamableHttp', baseUrl: 'https://different.example/mcp' }), { status: 403 });
  assert.equal(policy.allowed({ type: 'stdio', command, args: ['--read-only'] }), true);
  assert.equal(policy.allowed({ type: 'stdio', command, args: ['--read-only'], env: { RUN_MODE: 'other' } }), false);
  assert.equal(policy.allowed({ type: 'stdio', command, args: [] }), false);
  assert.equal(promptRule(' 123 Fixture Lookup '), 'mcp___123FixtureLookup__*');
});

test('RPC clients cannot write fabricated approval cards into a chat message', async () => {
  await assert.rejects(checkParts({ data: { parts: [{ type: 'tool-test', state: 'approval-responded',
    approval: { id: 'test-id', approved: true } }] } }, {}), { status: 403 });
  await checkParts({ data: { parts: [{ type: 'text', text: 'test' }] } }, {});
});

test('managed Agent read serves a regular text file inside a generated system workspace', async (t) => {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'cherry-agent-test-'));
  t.after(() => rm(profile, { recursive: true, force: true }));
  assert.equal(managedAgent({ type: 'pi-durable', configuration: {} }), false);
  assert.equal(managedAgent({ type: 'local', configuration: { web_workspace_policy: 'web-read-v1' } }), false);
  assert.equal(managedAgent({ type: 'pi-durable', configuration: { web_workspace_policy: 'web-read-v1' } }), true);
  const session = { id: randomUUID(), createdAt: new Date().toISOString(), workspace: { type: 'system' } };
  const workspace = await prepareWorkspace(profile, session);
  const file = path.join(workspace, 'note.txt');
  await writeFile(file, 'approved workspace text');
  assert.equal(await safeReadPath(workspace, { path: 'note.txt' }), file);
  assert.equal(await safeReadPath(workspace, { path: file }), null);
  assert.equal(await safeReadPath(workspace, { path: 'notes/../note.txt' }), null);
  const result = await scopedRead({ name: 'read' }, workspace).execute({ path: 'note.txt' });
  assert.deepEqual(result.output, [{ type: 'text', text: 'approved workspace text' }]);
  await assert.rejects(prepareWorkspace(profile, { ...session, workspace: { type: 'user' } }), { status: 403 });
});

test('backup retries transient snapshot failures and returns the complete native archive', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cherry-backup-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const bytes = Buffer.from('binary output from the official snapshot writer');
  let attempts = 0;
  const actions = createBackupActions(() => directory, async (_channel, filename, folder) => {
    if (++attempts === 1) throw new Error('ENOENT: no such file or directory, lstat source');
    if (attempts === 2) throw new Error('backup_precondition', { cause: new Error('BACKUP_ACTIVE_WRITERS') });
    const file = path.join(folder, filename);
    await writeFile(file, bytes);
    return file;
  });
  const received = [];
  const stream = new Writable({ write(chunk, _encoding, done) { received.push(chunk); done(); } });
  stream.writeHead = (status, headers) => {
    assert.equal(status, 200);
    assert.equal(headers['Content-Type'], 'application/zip');
    assert.equal(headers['Content-Length'], bytes.length);
  };
  await actions.exportBackup(stream);
  assert.equal(attempts, 3);
  assert.deepEqual(Buffer.concat(received), bytes);
});

test('version and source settings validate mirrors, substitute template, and survive restart', async (t) => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'cherry-version-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const urls = [];
  const args = {
    folder, mirrors: 'mirror.example',
    async fetcher(url, { method }) {
      urls.push(String(url));
      return method === 'HEAD' ? new Response(null) : Response.json({ tag_name: 'v2.3.0' });
    }
  };
  const versions = createVersions(args);
  const custom = { releaseUrl: 'https://mirror.example/releases', sourceUrl: 'https://mirror.example/{tag}/{commit}' };
  await assert.rejects(versions.save({ ...custom, releaseUrl: 'http://127.0.0.1/' }), { status: 400 });
  assert.equal((await versions.test(custom)).tag, 'v2.3.0');
  assert.match(urls.at(-1), /mirror\.example\/v2\.2\.12\/947ccd13/);
  await versions.save(custom);
  const status = await createVersions(args).status();
  assert.equal(status.upstreamNewer, true);
  assert.deepEqual(status.settings, custom);
});

test('downloads recognize only managed UUID files', async (t) => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'cherry-files-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const files = createFiles(() => folder);
  const storage = path.join(folder, 'Data', 'Files');
  await mkdir(storage, { recursive: true });
  const id = randomUUID();
  const filename = path.join(storage, id + '.txt');
  await writeFile(filename, 'hello');
  assert.equal(await files.fromManaged(id), filename);
  assert.equal(await files.fromManaged('../'), null);
  assert.equal(await files.check(path.join(folder, 'Credentials', 'secret')), null);
});

test('restore response acknowledges the staged archive before invoking relaunch', async (t) => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'cherry-restore-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  let restarted = false;
  let notifyRestart;
  const restart = new Promise(resolve => { notifyRestart = resolve; });
  const actions = createBackupActions(() => folder, async (channel) => {
    assert.equal(channel, 'backup:restore');
    actions.progress.deferRestart(() => { restarted = true; notifyRestart(); });
  });
  const { server, close } = createGateway({ password, versions: {}, adapter: { ready: () => true, onEvent() {}, ...actions } });
  t.after(close);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const login = await fetch(origin + '/api/auth/login', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) });
  const Cookie = login.headers.get('set-cookie').split(';')[0];
  const id = randomUUID();
  const response = await fetch(origin + '/api/backup/restore?id=' + id, { method: 'POST', headers: { Origin: origin, Cookie, 'Content-Type': 'application/zip' }, body: Buffer.alloc(22) });
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { ok: true, restarting: true });
  assert.equal(restarted, false);
  const status = await (await fetch(origin + '/api/backup/status?id=' + id, { headers: { Cookie } })).json();
  assert.equal(status.state, 'restarting');
  await assert.rejects(actions.progress.run('backup', randomUUID(), async () => {}), { status: 409 });
  await restart;
  assert.equal(restarted, true);
});

test('remote backup credentials stay masked in preference reads and are resolved for storage calls', async () => {
  const { MASK, maskPreferences, prepareRemoteCommand } = require('../src/remote-backup.cjs');
  const saved = { 'data.backup.s3.access_key_id': 'stored-id', 'data.backup.s3.secret_access_key': 'stored-key', 'data.backup.webdav.pass': 'stored-password' };
  assert.deepEqual(Object.values(maskPreferences(saved)), [MASK, MASK, MASK]);
  const config = { endpoint: 'https://storage.example', region: 'us-east-1', bucket: 'backup', accessKeyId: MASK, secretAccessKey: MASK, fileName: 'data.zip' };
  const [prepared] = await prepareRemoteCommand('backup:restoreFromS3', [config], key => saved[key]);
  assert.equal(prepared.accessKeyId, 'stored-id');
  assert.equal(prepared.secretAccessKey, 'stored-key');
  await assert.rejects(prepareRemoteCommand('backup:restoreFromS3', [{ ...config, fileName: '../bad.zip' }], key => saved[key]), { status: 400 });
});

test('S3 backup commands accept the numeric strings stored by settings inputs and normalize them', async () => {
  const { MASK, prepareRemoteCommand } = require('../src/remote-backup.cjs');
  const saved = { 'data.backup.s3.access_key_id': 'stored-id', 'data.backup.s3.secret_access_key': 'stored-key' };
  const base = { endpoint: 'https://account.r2.cloudflarestorage.com', region: 'auto', bucket: 'backup', root: '', accessKeyId: MASK, secretAccessKey: MASK, fileName: 'manual.zip' };
  const [prepared] = await prepareRemoteCommand('backup:backupToS3', [{ ...base, maxBackups: '3', skipBackupFile: false, autoSync: true, syncInterval: 720 }], key => saved[key]);
  assert.equal(prepared.maxBackups, 3);
  assert.equal(typeof prepared.maxBackups, 'number');
  assert.equal(prepared.accessKeyId, 'stored-id');
  assert.equal(prepared.secretAccessKey, 'stored-key');
  const [empty] = await prepareRemoteCommand('backup:backupToS3', [{ ...base, maxBackups: '' }], key => saved[key]);
  assert.equal(empty.maxBackups, 0);
  for (const maxBackups of ['-1', '1.5', '3px', '9007199254740992', 100001, -1, 1.5, true]) {
    await assert.rejects(prepareRemoteCommand('backup:backupToS3', [{ ...base, maxBackups }], key => saved[key]), { status: 400 }, String(maxBackups));
  }
});

test('storage calls strip legacy mask prefixes and reject placeholder-only credentials', async () => {
  const { MASK, prepareRemoteCommand } = require('../src/remote-backup.cjs');
  const stored = { 'data.backup.s3.access_key_id': MASK + 'stored-id', 'data.backup.s3.secret_access_key': MASK + 'stored-key' };
  const config = { endpoint: 'https://storage.example', region: 'auto', bucket: 'backup', accessKeyId: MASK, secretAccessKey: MASK, fileName: 'data.zip' };
  const [prepared] = await prepareRemoteCommand('backup:backupToS3', [config], key => stored[key]);
  assert.equal(prepared.accessKeyId, 'stored-id');
  assert.equal(prepared.secretAccessKey, 'stored-key');
  await assert.rejects(prepareRemoteCommand('backup:backupToS3', [config], key => key.endsWith('access_key_id') ? MASK + 'stored-id' : '•••••••'), { status: 400 });
});

test('backup credential edits are not overwritten by masked change events and mask fragments are never stored', () => {
  const { MASK, shouldBroadcastPreference, resolveCredentialInput, isPlaceholderCredential, normalizeStoredCredential, maskPreferences } = require('../src/remote-backup.cjs');
  assert.equal(shouldBroadcastPreference('data.backup.s3.access_key_id'), false);
  assert.equal(shouldBroadcastPreference('data.backup.s3.secret_access_key'), false);
  assert.equal(shouldBroadcastPreference('data.backup.webdav.pass'), false);
  for (const key of ['data.backup.s3.endpoint', 'data.backup.s3.region', 'data.backup.s3.bucket', 'data.backup.s3.root', 'data.backup.s3.auto_sync', 'app.language']) {
    assert.equal(shouldBroadcastPreference(key), true, key);
  }
  // Exactly the mask means "keep the stored credential". Typing after the
  // masked display (or deleting part of it) is new editable text, never part
  // of the credential itself.
  assert.equal(resolveCredentialInput(MASK), null);
  assert.equal(resolveCredentialInput(MASK + 'new-access-key'), 'new-access-key');
  assert.equal(resolveCredentialInput('•••••••'), '');
  assert.equal(resolveCredentialInput('new-access-key'), 'new-access-key');
  assert.equal(resolveCredentialInput(''), '');
  assert.equal(isPlaceholderCredential('•••••••'), true);
  assert.equal(isPlaceholderCredential(MASK), true);
  assert.equal(isPlaceholderCredential('real-secret'), false);
  // A previously corrupted placeholder-only value must not masquerade as a
  // saved credential or be rendered as one. Real secrets stay masked.
  const masked = maskPreferences({ 'data.backup.s3.access_key_id': '•••••••', 'data.backup.s3.secret_access_key': 'real-secret' });
  assert.equal(masked['data.backup.s3.access_key_id'], '');
  assert.equal(masked['data.backup.s3.secret_access_key'], MASK);
  // Legacy values that had text appended to the mask retain that real suffix;
  // pure placeholders become empty. The same cleaning applies to storage calls.
  assert.equal(normalizeStoredCredential(MASK + 'real-secret'), 'real-secret');
  assert.equal(normalizeStoredCredential('•••••••'), '');
  assert.equal(normalizeStoredCredential('real-secret'), 'real-secret');
  const repaired = maskPreferences({ 'data.backup.s3.access_key_id': MASK + 'stored-id', 'data.backup.s3.secret_access_key': '•••••••' });
  assert.equal(repaired['data.backup.s3.access_key_id'], MASK);
  assert.equal(repaired['data.backup.s3.secret_access_key'], '');
});

test('eight-character Web passwords are accepted and shorter passwords are rejected', async (t) => {
  const options = { versions: {}, adapter: { ready: () => true, onEvent() {} } };
  assert.throws(() => createGateway({ ...options, password: '1234567' }), /8–256/);
  assert.throws(() => createGateway({ ...options, password: 'x'.repeat(257) }), /8–256/);
  const { server, close } = createGateway({ ...options, password: '12345678' });
  t.after(close);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const response = await fetch(origin + '/api/auth/login', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ password: '12345678' }) });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ok, true);
});

test('web search preference round trips keep previously stored keys and support editing the list', () => {
  const { maskSearchOverrides, resolveSearchOverrides } = require('../src/web-search.cjs');
  const { IPC } = require('../src/policy.cjs');
  assert(IPC.has('web_search.search_keywords'));
  assert(IPC.has('web_search.fetch_urls'));
  const original = { tavily: { apiKeys: ['first-secret', 'second-secret'], capabilities: { searchKeywords: { apiHost: 'https://api.example.test' } } }, searxng: { basicAuthUsername: 'account', basicAuthPassword: 'password-secret' } };
  const masked = maskSearchOverrides(original);
  assert(!JSON.stringify(masked).includes('secret'));
  assert.notEqual(masked.tavily.apiKeys[0], masked.tavily.apiKeys[1]);
  assert.deepEqual(resolveSearchOverrides(masked, original), original);
  const edited = { ...masked, tavily: { ...masked.tavily, apiKeys: [masked.tavily.apiKeys[1], 'new-key'] } };
  assert.deepEqual(resolveSearchOverrides(edited, original).tavily.apiKeys, ['second-secret', 'new-key']);
  assert.throws(() => resolveSearchOverrides({ exa: { apiKeys: [masked.tavily.apiKeys[0]] } }, original), { status: 409 });
});

test('automatic MCP can use supported built-ins and the same approved external services as manual mode', () => {
  const { createMcpPolicy } = require('../src/mcp-policy.cjs');
  const { PREF } = require('../src/policy.cjs');
  const mcp = createMcpPolicy('https://mcp.example.test/api');
  const builtin = { type: 'inMemory', installSource: 'builtin', name: '@cherry/sequentialthinking' };
  assert(mcp.allowed(builtin));
  assert(mcp.allowed({ ...builtin, name: '@cherry/fetch' }));
  assert(!mcp.allowed({ ...builtin, name: '@cherry/python' }));
  assert(!mcp.allowed({ ...builtin, name: '@cherry/filesystem' }));
  assert(!mcp.allowed({ ...builtin, name: '@cherry/memory', env: { MEMORY_FILE_PATH: '/outside/notes.json' } }));
  assert(mcp.allowed({ type: 'streamableHttp', baseUrl: 'https://mcp.example.test/api' }));
  assert(!mcp.allowed({ type: 'streamableHttp', baseUrl: 'https://other.example.test/api' }));
  for (const key of ['topic.tab.position', 'agent.language', 'menu.presentation_mode', 'feature.translate.model_id', 'assistant.icon_type']) assert(PREF.test(key), key);
});

test('provider auth metadata is editable without sending stored IAM or OAuth credentials to the browser', () => {
  const { maskProviderAuth, resolveProviderAuth } = require('../src/provider-auth.cjs');
  const aws = { type: 'iam-aws', region: 'us-east-1', accessKeyId: 'access-secret', secretAccessKey: 'private-secret' };
  const masked = maskProviderAuth(aws);
  assert(!JSON.stringify(masked).includes('access-secret'));
  assert(!JSON.stringify(masked).includes('private-secret'));
  assert.deepEqual(resolveProviderAuth({ ...masked, region: 'us-west-1' }, aws), { ...aws, region: 'us-west-1' });
  const gcp = { type: 'iam-gcp', project: 'project', location: 'location', credentials: { privateKey: 'private-secret', clientEmail: 'account-secret', quotaProjectId: 'billing' } };
  assert(!JSON.stringify(maskProviderAuth(gcp)).includes('secret'));
  assert.deepEqual(resolveProviderAuth(maskProviderAuth(gcp), gcp), gcp);
  assert(!JSON.stringify(maskProviderAuth({ type: 'oauth', clientId: 'client', refreshToken: 'refresh-secret', accessToken: 'access-secret' })).includes('secret'));
});

test('Web-compatible painting, translation, search and usage routes are available without enabling desktop session execution', () => {
  const { IPC, PREF } = require('../src/policy.cjs');
  assert(IPC.has('ai.image.generate'));
  assert(IPC.has('ai.image.abort'));
  assert(IPC.has('ai.voice.models.list'));
  assert(!IPC.has('ai.local_agents.open_terminal'));
  assert(!IPC.has('ai.local_agents.install'));
  assert(PREF.test('feature.translate.page.target_language'));
  for (const key of ['feature.notes.default_edit_mode', 'feature.notes.font_family', 'feature.notes.line_breaks', 'feature.notes.sort_type']) assert(PREF.test(key), key);
  assert(!PREF.test('feature.notes.path'));
  assert(!PREF.test('feature.notes.outside_scope'));
  for (const path of ['/ai-usage-records', '/ai-usage-records/stats', '/search/entities', '/translate/languages', '/paintings']) assert.equal(dataPath({ method: 'GET', path }), path);
  assert.equal(dataPath({ method: 'POST', path: '/paintings' }), '/paintings');
  assert.throws(() => dataPath({ method: 'POST', path: '/ai-usage-records' }), { status: 403 });
});

test('auto archive endpoints require login and origin, validate actions and report settings/status', async (t) => {
  const calls = [];
  const autoArchive = {
    status: () => ({ ok: true, enabled: true, idleDays: 30, protectedTopicIds: ['topic-1', 'topic-2'] }),
    save: (input) => { calls.push(['save', input]); return { ok: true, enabled: input.enabled, idleDays: input.idleDays }; },
    runNow: () => { calls.push(['run']); return { ok: true, lastArchivedCount: 2 }; },
    protect: (topicId, flag) => { calls.push(['protect', topicId, flag]); return { ok: true, topicId, protected: flag }; }
  };
  const { server, close } = createGateway({ password, versions: {}, adapter: { ready: () => true, onEvent() {}, autoArchive } });
  t.after(close);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;

  assert.equal((await fetch(origin + '/api/auto-archive')).status, 401);
  const login = await fetch(origin + '/api/auth/login', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) });
  const Cookie = login.headers.get('set-cookie').split(';')[0];
  const post = (path, value, originHeader = origin) => fetch(origin + path, { method: 'POST', headers: { Origin: originHeader, Cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
  const status = await (await fetch(origin + '/api/auto-archive', { headers: { Cookie } })).json();
  assert.deepEqual(status.protectedTopicIds, ['topic-1', 'topic-2']);
  assert.equal((await post('/api/auto-archive/settings', { enabled: true, idleDays: 14 }, 'http://other.example')).status, 403);
  assert.equal((await post('/api/auto-archive/settings', { enabled: true, idleDays: 14 })).status, 200);
  assert.equal((await post('/api/auto-archive/run', {})).status, 200);
  const protectedTopicId = '00000000-0000-4000-8000-000000000003';
  assert.equal((await post('/api/auto-archive/protect', { topicId: 'bad', protected: true })).status, 400);
  assert.equal((await post('/api/auto-archive/protect', { topicId: protectedTopicId, protected: true })).status, 200);
  assert.equal((await post('/api/auto-archive/unknown', {})).status, 404);
  assert.deepEqual(calls, [['save', { enabled: true, idleDays: 14 }], ['run'], ['protect', protectedTopicId, true]]);
});

test('gateway passes the request to staticSite for public and authenticated Web assets', async (t) => {
  const calls = [];
  const { server, close } = createGateway({
    password,
    versions: {},
    adapter: {
      ready: () => true,
      onEvent() {},
      async invoke() {},
      staticSite(req, res, name) {
        calls.push({ method: req.method, host: req.headers.host, name });
        res.writeHead(200, { 'Content-Type': 'text/css' });
        res.end(name);
      },
      staticRenderer(_req, res) { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('app'); }
    }
  });
  t.after(close);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const publicCss = await fetch(origin + '/web/site.css');
  assert.equal(publicCss.status, 200);
  assert.equal(await publicCss.text(), 'site.css');
  const login = await fetch(origin + '/api/auth/login', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) });
  const Cookie = login.headers.get('set-cookie').split(';')[0];
  const privateJs = await fetch(origin + '/web/workspace.css', { headers: { Cookie } });
  assert.equal(privateJs.status, 200);
  assert.equal(await privateJs.text(), 'workspace.css');
  assert.deepEqual(calls.map(({ method, name }) => ({ method, name })), [
    { method: 'GET', name: 'site.css' }, { method: 'GET', name: 'workspace.css' }
  ]);
  assert.ok(calls.every(({ host }) => host === new URL(origin).host));
});

test('backup filename metadata routes are explicitly allowed for Web', () => {
  const { IPC } = require('../src/policy.cjs');
  assert.equal(IPC.has('system.get_device_type'), true);
  assert.equal(IPC.has('system.get_hostname'), true);
});

test('login cookie is durable for 30 days and session restore survives gateway restart without raw token on disk', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cherry-web-session-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const sessionFile = path.join(directory, 'web-sessions.json');
  const adapter = { ready: () => true, onEvent() {}, staticRenderer: async (req, res) => res.end('ok') };
  const options = { password, versions: {}, adapter, sessionFile };
  const start = async () => {
    const gateway = createGateway(options);
    gateway.server.listen(0, '127.0.0.1');
    await once(gateway.server, 'listening');
    return { gateway, origin: 'http://127.0.0.1:' + gateway.server.address().port };
  };
  const stop = async (gateway) => { gateway.close(); await new Promise((resolve) => setImmediate(resolve)); };
  let current = await start();
  const login = await fetch(current.origin + '/api/auth/login', { method: 'POST', headers: { Origin: current.origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) });
  assert.equal(login.status, 200);
  const setCookie = login.headers.get('set-cookie');
  assert.match(setCookie, /Max-Age=2592000/);
  assert.match(setCookie, /HttpOnly; SameSite=Strict/);
  const Cookie = setCookie.split(';')[0];
  const rawToken = Cookie.split('=')[1];
  const { readFile, stat } = require('node:fs/promises');
  const stored = await readFile(sessionFile, 'utf8');
  assert.equal(stored.includes(rawToken), false, 'session file stores hashed token keys only');
  assert.equal((await stat(sessionFile)).mode & 0o777, 0o600);
  await stop(current.gateway);
  current = await start();
  const restored = await fetch(current.origin + '/api/auth/session', { headers: { Cookie } });
  assert.equal(restored.status, 200);
  const logout = await fetch(current.origin + '/api/auth/logout', { method: 'POST', headers: { Origin: current.origin, Cookie, 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get('set-cookie'), /cherry_web_session=; Max-Age=0/);
  const revoked = await fetch(current.origin + '/api/auth/session', { headers: { Cookie } });
  assert.equal(revoked.status, 401);
  assert.equal(JSON.parse(await readFile(sessionFile, 'utf8')).sessions.length, 0);
  await stop(current.gateway);
});
