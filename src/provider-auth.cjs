'use strict';
const { HttpError } = require('./http.cjs');
const MASK = '••••••••';

function maskProviderAuth(config) {
  if (!config) return config;
  const { type } = config;
  switch (type) {
    case 'iam-aws': return { type, region: config.region,
      ...(config.accessKeyId ? { accessKeyId: MASK } : {}),
      ...(config.secretAccessKey ? { secretAccessKey: MASK } : {}) };
    case 'iam-gcp': return { type, project: config.project, location: config.location,
      ...(config.credentials ? { credentials: { clientEmail: config.credentials.clientEmail ? MASK : '', privateKey: config.credentials.privateKey ? MASK : '' } } : {}) };
    case 'oauth': return { type, clientId: config.clientId, expiresAt: config.expiresAt, accountId: config.accountId };
    case 'api-key-aws': return { type, region: config.region };
    case 'iam-azure': return { type, apiVersion: config.apiVersion, deploymentId: config.deploymentId };
    case 'api-key': return { type };
    default: return null;
  }
}

function resolveProviderAuth(next, previous) {
  if (!next || typeof next !== 'object') return next;
  function resolve(value, stored) {
    if (value !== MASK) return value;
    if (typeof stored !== 'string' || !stored) throw new HttpError(409, '已保存的供应商凭据已变更，请刷新设置');
    return stored;
  }
  if (next.type === 'iam-aws') return { ...next,
    accessKeyId: resolve(next.accessKeyId, previous?.type === next.type ? previous.accessKeyId : undefined),
    secretAccessKey: resolve(next.secretAccessKey, previous?.type === next.type ? previous.secretAccessKey : undefined) };
  if (next.type === 'iam-gcp' && next.credentials) {
    const stored = previous?.type === next.type ? previous.credentials : undefined;
    const { clientEmail, privateKey } = next.credentials;
    return { ...next, credentials: { ...(clientEmail === MASK || privateKey === MASK ? stored : {}), ...next.credentials,
      clientEmail: resolve(clientEmail, stored?.clientEmail), privateKey: resolve(privateKey, stored?.privateKey) } };
  }
  return next;
}

module.exports = { maskProviderAuth, resolveProviderAuth };
