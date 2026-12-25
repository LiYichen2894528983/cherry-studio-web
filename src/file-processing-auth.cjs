'use strict';
const { createHmac, randomBytes } = require('node:crypto');
const { HttpError } = require('./http.cjs');

// File-processing API keys are stored inside a single preference object. The
// browser only ever sees stable handles, which are resolved back to the saved
// values when the settings page writes the object again.
const preference = 'feature.file_processing.overrides';
const marker = 'cherry-web-file-processing-stored-';
const tokenKey = randomBytes(32);

function handle(processorId, field, value) {
  return marker + createHmac('sha256', tokenKey).update(JSON.stringify([processorId, field, value])).digest('hex');
}

function maskOverrides(overrides) {
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) return overrides;
  return Object.fromEntries(Object.entries(overrides).map(([processorId, config]) => {
    if (!config || typeof config !== 'object' || Array.isArray(config)) return [processorId, config];
    const { apiKeys, ...rest } = config;
    return [processorId, {
      ...rest,
      ...(Array.isArray(apiKeys) ? { apiKeys: apiKeys.map(key => typeof key === 'string' && key ? handle(processorId, 'apiKeys', key) : key) } : {})
    }];
  }));
}

function resolveOverrides(overrides, stored) {
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) {
    throw new HttpError(400, '文件处理配置无效');
  }
  return Object.fromEntries(Object.entries(overrides).map(([processorId, config]) => {
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new HttpError(400, '文件处理配置无效');
    if (!Array.isArray(config.apiKeys)) return [processorId, config];
    const previous = Array.isArray(stored?.[processorId]?.apiKeys) ? stored[processorId].apiKeys : [];
    const apiKeys = config.apiKeys.map(candidate => {
      if (typeof candidate !== 'string' || !candidate.startsWith(marker)) return candidate;
      const value = previous.find(value => typeof value === 'string' && handle(processorId, 'apiKeys', value) === candidate);
      if (value === undefined) throw new HttpError(409, '已保存的文件处理密钥已变更，请刷新设置后重试');
      return value;
    });
    return [processorId, { ...config, apiKeys }];
  }));
}

module.exports = { preference, maskOverrides, resolveOverrides };
