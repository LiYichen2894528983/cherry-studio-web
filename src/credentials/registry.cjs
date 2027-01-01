'use strict';
const { HttpError } = require('../http.cjs');

const CHANNEL_PUBLIC_FIELDS = new Set(['app_id', 'client_id', 'bot_id', 'domain', 'mention_only', 'allowed_chat_ids', 'allowed_channel_ids']);
const AUTH_FIELDS = {
  'iam-aws': ['accessKeyId', 'secretAccessKey'],
  'iam-gcp': ['credentials.clientEmail', 'credentials.privateKey']
};
const AUTH_TYPES = new Set(Object.keys(AUTH_FIELDS));
const BACKUP_FIELDS = new Set(['data.backup.s3.access_key_id', 'data.backup.s3.secret_access_key', 'data.backup.webdav.pass']);
const SEARCH_PREFERENCE = 'chat.web_search.provider_overrides';
const FILE_PROCESSING_PREFERENCE = 'feature.file_processing.overrides';

function plainObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function id(value, field) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 200 || /[\x00-\x1f\x7f]/.test(value)) {
    throw new HttpError(400, `凭据引用字段 ${field} 无效`);
  }
  return value;
}
function index(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 999) throw new HttpError(400, '凭据索引无效');
  return value;
}
function nonEmptyString(value) { return typeof value === 'string' && value.length > 0 && !/^•+$/.test(value); }
function notFound() { return new HttpError(404, '凭据不存在或尚未配置'); }

function createCredentialRegistry(source) {
  if (!source || typeof source.readPreference !== 'function' || typeof source.listProviders !== 'function') {
    throw new Error('凭据源未配置');
  }

  async function providerList() {
    const providers = await source.listProviders();
    return Array.isArray(providers) ? providers.filter(plainObject) : [];
  }

  async function providersWithKeys() {
    const providers = await providerList();
    for (const provider of providers) {
      if (!Array.isArray(provider.apiKeys) || !provider.apiKeys.length) continue;
      if (!provider.apiKeys.some((entry) => nonEmptyString(entry?.key)) && typeof source.getProviderApiKeys === 'function') {
        try { const raw = await source.getProviderApiKeys(provider.id); provider.apiKeys = Array.isArray(raw?.keys) ? raw.keys : []; }
        catch { /* a provider whose key list cannot be read is simply not listed */ }
      }
    }
    return providers;
  }

  async function providerAuth(provider, { fetch = false } = {}) {
    if (!provider || typeof provider !== 'object') return null;
    let config = provider.authConfig;
    if ((!plainObject(config) || !config.type) && fetch && AUTH_TYPES.has(provider.authType) && typeof source.getProviderAuthConfig === 'function') {
      try { config = await source.getProviderAuthConfig(provider.id); } catch { return null; }
    }
    return plainObject(config) ? config : null;
  }

  function authValues(config) {
    if (!config || !AUTH_TYPES.has(config.type)) return [];
    const values = [];
    for (const field of AUTH_FIELDS[config.type]) {
      const value = field.split('.').reduce((current, part) => plainObject(current) ? current[part] : undefined, config);
      if (nonEmptyString(value)) values.push({ field, value });
    }
    return values;
  }

  async function list() {
    const items = [];
    const add = (item) => {
      const owner = item.providerId || item.processorId || item.channelId || item.key || '';
      const detail = item.keyId || item.field || '';
      const suffix = item.index !== undefined ? ':' + item.index : '';
      items.push({ id: [item.source, owner, detail].filter(Boolean).join(':') + suffix, ...item });
    };
    const providers = await providersWithKeys();
    for (const provider of providers) {
      const providerId = typeof provider.id === 'string' ? provider.id : '';
      if (!providerId) continue;
      const name = typeof provider.name === 'string' && provider.name ? provider.name : providerId;
      if (Array.isArray(provider.apiKeys)) {
        for (const entry of provider.apiKeys) {
          if (!plainObject(entry) || !nonEmptyString(entry.key) || typeof entry.id !== 'string' || !entry.id) continue;
          add({ source: 'provider-api-key', category: 'llm', ownerName: name, providerId, keyId: entry.id,
            label: typeof entry.label === 'string' && entry.label ? entry.label : 'API Key', enabled: entry.isEnabled === true,
            ref: { source: 'provider-api-key', providerId, keyId: entry.id } });
        }
      }
      const config = await providerAuth(provider, { fetch: true });
      for (const entry of authValues(config)) {
        add({ source: 'provider-auth', category: 'llm-auth', ownerName: name, providerId, field: entry.field,
          label: entry.field, authType: config.type, ref: { source: 'provider-auth', providerId, field: entry.field } });
      }
    }
    const search = await source.readPreference(SEARCH_PREFERENCE);
    if (plainObject(search)) {
      for (const [providerId, config] of Object.entries(search)) {
        if (!plainObject(config)) continue;
        if (Array.isArray(config.apiKeys)) config.apiKeys.forEach((value, position) => {
          if (!nonEmptyString(value)) return;
          add({ source: 'web-search', category: 'web-search', ownerName: providerId, providerId, field: 'apiKeys', index: position,
            label: `API Key ${position + 1}`, ref: { source: 'web-search', providerId, field: 'apiKeys', index: position } });
        });
        if (nonEmptyString(config.basicAuthPassword)) add({ source: 'web-search', category: 'web-search', ownerName: providerId, providerId,
          field: 'basicAuthPassword', label: 'Basic Auth 密码', ref: { source: 'web-search', providerId, field: 'basicAuthPassword' } });
      }
    }
    const processing = await source.readPreference(FILE_PROCESSING_PREFERENCE);
    if (plainObject(processing)) {
      for (const [processorId, config] of Object.entries(processing)) {
        if (!plainObject(config) || !Array.isArray(config.apiKeys)) continue;
        config.apiKeys.forEach((value, position) => {
          if (!nonEmptyString(value)) return;
          add({ source: 'file-processing', category: 'file-processing', ownerName: processorId, processorId, field: 'apiKeys', index: position,
            label: `API Key ${position + 1}`, ref: { source: 'file-processing', processorId, field: 'apiKeys', index: position } });
        });
      }
    }
    for (const key of BACKUP_FIELDS) {
      const value = await source.readPreference(key);
      if (!nonEmptyString(value)) continue;
      const label = key === 'data.backup.s3.access_key_id' ? 'S3 Access Key ID' : key === 'data.backup.s3.secret_access_key' ? 'S3 Secret Access Key' : 'WebDAV 密码';
      add({ source: 'backup', category: 'backup', ownerName: '远程备份', key, label, ref: { source: 'backup', key } });
    }
    if (typeof source.listChannels === 'function') {
      let channels = [];
      try { channels = await source.listChannels(); } catch { channels = []; }
      for (const channel of Array.isArray(channels) ? channels : []) {
        if (!plainObject(channel) || typeof channel.id !== 'string' || !channel.id || !plainObject(channel.config)) continue;
        for (const [field, value] of Object.entries(channel.config)) {
          if (CHANNEL_PUBLIC_FIELDS.has(field) || !nonEmptyString(value)) continue;
          add({ source: 'channel', category: 'channel', ownerName: typeof channel.name === 'string' && channel.name ? channel.name : (channel.type || '消息通道'),
            channelId: channel.id, field, label: field, ref: { source: 'channel', channelId: channel.id, field } });
        }
      }
    }
    const order = { llm: 0, 'llm-auth': 1, 'web-search': 2, 'file-processing': 3, backup: 4, channel: 5 };
    return items.sort((a, b) => (order[a.category] ?? 9) - (order[b.category] ?? 9) || a.ownerName.localeCompare(b.ownerName) || a.label.localeCompare(b.label));
  }

  async function resolve(ref) {
    if (!plainObject(ref) || typeof ref.source !== 'string') throw new HttpError(400, '凭据引用无效');
    switch (ref.source) {
      case 'provider-api-key': {
        const providerId = id(ref.providerId, 'providerId'); const keyId = id(ref.keyId, 'keyId');
        const raw = await source.getProviderApiKeys(providerId);
        const entry = (Array.isArray(raw?.keys) ? raw.keys : []).find((item) => item?.id === keyId);
        if (!entry || !nonEmptyString(entry.key)) throw notFound();
        return { value: entry.key, meta: { source: ref.source, providerId, credentialId: keyId } };
      }
      case 'provider-auth': {
        const providerId = id(ref.providerId, 'providerId');
        if (typeof ref.field !== 'string' || !Object.values(AUTH_FIELDS).flat().includes(ref.field)) throw new HttpError(400, '凭据字段不允许');
        const config = await source.getProviderAuthConfig(providerId);
        if (!plainObject(config) || !AUTH_TYPES.has(config.type) || !AUTH_FIELDS[config.type].includes(ref.field)) throw notFound();
        const value = ref.field.split('.').reduce((current, part) => plainObject(current) ? current[part] : undefined, config);
        if (!nonEmptyString(value)) throw notFound();
        return { value, meta: { source: ref.source, providerId, credentialId: ref.field } };
      }
      case 'web-search': {
        const providerId = id(ref.providerId, 'providerId'); const raw = await source.readPreference(SEARCH_PREFERENCE);
        const config = plainObject(raw) ? raw[providerId] : null;
        if (ref.field === 'basicAuthPassword') {
          if (!plainObject(config) || !nonEmptyString(config.basicAuthPassword)) throw notFound();
          return { value: config.basicAuthPassword, meta: { source: ref.source, providerId, credentialId: 'basicAuthPassword' } };
        }
        if (ref.field !== 'apiKeys') throw new HttpError(400, '凭据字段不允许');
        const position = index(ref.index); const value = plainObject(config) && Array.isArray(config.apiKeys) ? config.apiKeys[position] : undefined;
        if (!nonEmptyString(value)) throw notFound();
        return { value, meta: { source: ref.source, providerId, credentialId: 'apiKeys[' + position + ']' } };
      }
      case 'file-processing': {
        const processorId = id(ref.processorId, 'processorId'); if (ref.field !== 'apiKeys') throw new HttpError(400, '凭据字段不允许');
        const position = index(ref.index); const raw = await source.readPreference(FILE_PROCESSING_PREFERENCE);
        const config = plainObject(raw) ? raw[processorId] : null; const value = plainObject(config) && Array.isArray(config.apiKeys) ? config.apiKeys[position] : undefined;
        if (!nonEmptyString(value)) throw notFound();
        return { value, meta: { source: ref.source, providerId: processorId, credentialId: 'apiKeys[' + position + ']' } };
      }
      case 'backup': {
        if (typeof ref.key !== 'string' || !BACKUP_FIELDS.has(ref.key)) throw new HttpError(400, '凭据字段不允许');
        const value = await source.readPreference(ref.key);
        if (!nonEmptyString(value)) throw notFound();
        return { value, meta: { source: ref.source, credentialId: ref.key } };
      }
      case 'channel': {
        const channelId = id(ref.channelId, 'channelId'); if (typeof ref.field !== 'string' || CHANNEL_PUBLIC_FIELDS.has(ref.field) || ref.field === '__proto__') throw new HttpError(400, '凭据字段不允许');
        const channels = await source.listChannels(); const channel = (Array.isArray(channels) ? channels : []).find((item) => item?.id === channelId);
        const value = plainObject(channel?.config) ? channel.config[ref.field] : undefined;
        if (!nonEmptyString(value)) throw notFound();
        return { value, meta: { source: ref.source, ownerId: channelId, credentialId: ref.field } };
      }
      default: throw new HttpError(400, '凭据来源不支持');
    }
  }

  async function reveal(items) {
    if (!Array.isArray(items) || items.length < 1 || items.length > 20) throw new HttpError(400, '每次可查看的凭据数量为 1 到 20 项');
    const results = await Promise.all(items.map(async (ref, position) => {
      const resolved = await resolve(ref);
      return { index: position, ...resolved };
    }));
    return results;
  }

  return { list, resolve, reveal, source };
}

module.exports = { createCredentialRegistry, CHANNEL_PUBLIC_FIELDS, AUTH_FIELDS, BACKUP_FIELDS };
