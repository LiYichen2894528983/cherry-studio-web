'use strict';
const path = require('node:path');
const { mkdirSync } = require('node:fs');
const { app } = require('electron');
const { createAdapter } = require('./electron-adapter.cjs');
const { configuredPassword, createGateway } = require('./gateway.cjs');
const { createVersions } = require('./version.cjs');

const env = process.env;
const profile = path.resolve(env.CHERRY_PROFILE || '/data/profile');
mkdirSync(profile, { recursive: true, mode: 0o700 });
app.setPath('userData', profile);
// The container restart policy starts a fresh process with its original environment.
if (env.CHERRY_RESTART_BY_CONTAINER === '1') app.relaunch = () => {};
const password = configuredPassword(env);
delete env.CHERRY_PASSWORD;
const securityDir = env.CHERRY_SECURITY_DIR
  ? (path.isAbsolute(env.CHERRY_SECURITY_DIR) ? env.CHERRY_SECURITY_DIR : path.join(profile, env.CHERRY_SECURITY_DIR))
  : path.join(profile, 'WebSecurity');
const securityOptions = {
  dir: securityDir,
  mode: env.CHERRY_REVEAL_MODE === 'direct' ? 'direct' : 'step-up',
  grantTtlSeconds: Number(env.CHERRY_REVEAL_GRANT_TTL_SECONDS || 300),
  requireHttps: env.CHERRY_SECURITY_REQUIRE_HTTPS !== '0'
};
const port = Number(env.CHERRY_PORT || '8080');
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('CHERRY_PORT 无效');
const adapter = createAdapter();
const versions = createVersions({
  folder: path.join(profile, 'web'),
  releaseUrl: env.CHERRY_RELEASE_URL, sourceUrl: env.CHERRY_SOURCE_URL, mirrors: env.CHERRY_MIRROR_HOSTS
});
const gateway = createGateway({
  adapter, versions, password, publicOrigin: env.CHERRY_ORIGIN,
  localDesktop: env.CHERRY_RESTART_BY_CONTAINER !== '1' && ['127.0.0.1', '::1'].includes(env.CHERRY_BIND),
  sessionFile: path.join(profile, 'web-sessions.json'),
  credentials: securityOptions
});
gateway.server.on('error', (error) => { console.error('Web 监听失败', error.code); app.exit(1); });
gateway.server.listen(port, env.CHERRY_BIND || '0.0.0.0', () => console.log('Cherry Studio Web is listening on port', port));
app.once('will-quit', () => gateway.close());
