'use strict';
const { createHmac, randomBytes } = require('node:crypto');
const { HttpError } = require('./http.cjs');

const preference = 'chat.web_search.provider_overrides';
const marker = 'cherry-web-search-stored-';
const tokenKey = randomBytes(32);

function handle(provider, field, value) {
  return marker + createHmac('sha256', tokenKey).update(JSON.stringify([provider, field, value])).digest('hex');
}

function maskSearchOverrides(overrides) {
  return Object.fromEntries(Object.entries(overrides || {}).map(([provider, config]) => {
    const { apiKeys, basicAuthPassword, capabilities, engines, basicAuthUsername } = config;
    return [provider, {
      ...(Array.isArray(apiKeys) ? { apiKeys: apiKeys.map(key => handle(provider, 'apiKeys', key)) } : {}),
      ...(typeof basicAuthPassword === 'string' ? { basicAuthPassword: basicAuthPassword ? handle(provider, 'basicAuthPassword', basicAuthPassword) : '' } : {}),
      ...(capabilities === undefined ? {} : { capabilities }),
      ...(engines === undefined ? {} : { engines }),
      ...(basicAuthUsername === undefined ? {} : { basicAuthUsername })
    }];
  }));
}

function resolveSearchOverrides(overrides, stored) {
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) throw new HttpError(400, '网络搜索配置无效');
  function resolve(provider, field, candidate, values) {
    if (typeof candidate !== 'string' || !candidate.startsWith(marker)) return candidate;
    const value = values.find(value => handle(provider, field, value) === candidate);
    if (value === undefined) throw new HttpError(409, '已保存的搜索密钥已变更，请刷新设置后重试');
    return value;
  }
  return Object.fromEntries(Object.entries(overrides).map(([provider, config]) => {
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new HttpError(400, '网络搜索服务商配置无效');
    const previous = stored?.[provider] || {};
    const result = { ...config };
    if (Array.isArray(config.apiKeys)) {
      result.apiKeys = config.apiKeys.map(key => resolve(provider, 'apiKeys', key, previous.apiKeys || []));
    }
    if (typeof config.basicAuthPassword === 'string') {
      result.basicAuthPassword = resolve(provider, 'basicAuthPassword', config.basicAuthPassword, [previous.basicAuthPassword || '']);
    }
    return [provider, result];
  }));
}

module.exports = { preference, maskSearchOverrides, resolveSearchOverrides };
