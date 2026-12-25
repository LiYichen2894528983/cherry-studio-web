'use strict';
const { mkdir, readFile, rename, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const upstream = require('../upstream.json');
const { version } = require('../package.json');
const { HttpError } = require('./http.cjs');

const defaults = {
  releaseUrl: 'https://api.github.com/repos/CherryHQ/cherry-studio/releases/latest',
  sourceUrl: 'https://codeload.github.com/CherryHQ/cherry-studio/tar.gz/{commit}'
};
const stableTag = /^v(\d+)\.(\d+)\.(\d+)$/;

function newer(left, right) {
  const a = left.match(stableTag).slice(1).map(Number);
  const b = right.match(stableTag).slice(1).map(Number);
  for (const [index, part] of a.entries()) if (part !== b[index]) return part > b[index];
  return false;
}

function sourceFor(value) {
  return (value || defaults.sourceUrl).replaceAll('{tag}', upstream.tag).replaceAll('{commit}', upstream.commit);
}

function createVersions({ folder, releaseUrl = '', sourceUrl = '', mirrors = '', fetcher = fetch }) {
  const allowed = new Set(['api.github.com', 'github.com', 'codeload.github.com', ...mirrors.toLowerCase().split(',').map((item) => item.trim()).filter(Boolean)]);
  const file = path.join(folder, 'web-sources.json');
  let cache;
  let pending;
  let revision = 0;

  function checkedUrl(value) {
    let url;
    try { url = new URL(value); } catch { throw new HttpError(400, '请输入完整的 HTTPS 地址'); }
    if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.port || !allowed.has(url.hostname)) {
      throw new HttpError(400, '更新来源域名未授权，请在 CHERRY_MIRROR_HOSTS 中配置');
    }
    return url;
  }

  function validate(input) {
    const normalized = {};
    for (const key of ['releaseUrl', 'sourceUrl']) {
      if (typeof input?.[key] !== 'string' || input[key].length > 2048) throw new HttpError(400, '更新来源参数无效');
      normalized[key] = input[key].trim();
    }
    checkedUrl(normalized.releaseUrl || defaults.releaseUrl);
    checkedUrl(sourceFor(normalized.sourceUrl));
    return normalized;
  }

  function configured() {
    return validate({ releaseUrl, sourceUrl });
  }

  async function current() {
    try { return validate(JSON.parse(await readFile(file, 'utf8'))); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return configured();
    }
  }

  async function fetchFrom(value, method, accept) {
    let url = checkedUrl(value);
    const signal = AbortSignal.timeout(9000);
    for (let hops = 0; hops <= 3; hops++) {
      const response = await fetcher(url, { method, redirect: 'manual', signal, headers: { Accept: accept, 'User-Agent': 'Cherry-Studio-Web/' + version } });
      const location = response.headers.get('location');
      if ([301, 302, 303, 307, 308].includes(response.status) && location) {
        await response.body?.cancel();
        url = checkedUrl(new URL(location, url));
        continue;
      }
      if (response.ok) return response;
      await response.body?.cancel();
      throw new HttpError(502, '更新来源返回 HTTP ' + response.status);
    }
    throw new HttpError(502, '更新来源重定向过多');
  }

  async function latest(settings) {
    const response = await fetchFrom(settings.releaseUrl || defaults.releaseUrl, 'GET', 'application/json');
    if (!response.body) throw new HttpError(502, '版本响应为空');
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 2 * 1024 * 1024) throw new HttpError(502, '版本响应过大');
        chunks.push(Buffer.from(value));
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    const release = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (typeof release.tag_name !== 'string' || !stableTag.test(release.tag_name) || release.prerelease || release.draft) {
      throw new HttpError(502, '来源未返回有效的稳定版');
    }
    return release.tag_name;
  }

  return {
    async status(force) {
      const settings = await current();
      if (cache && Date.now() < cache.until && (!force || Date.now() < cache.checked + 10_000)) return cache.value;
      if (pending) return pending;
      const started = revision;
      pending = (async () => {
        const value = { baseline: upstream.tag, commit: upstream.commit, web: 'v' + version, latest: null,
          available: 'v' + version + '（源码构建）', notes: null, settings };
        try {
          value.latest = await latest(settings);
          value.notes = upstream.repository + '/releases/tag/' + value.latest;
          value.upstreamNewer = newer(value.latest, upstream.tag);
          value.message = value.upstreamNewer ? '官方有新版本，Web 适配版待发布。' : '当前基线已是官方最新稳定版。';
        } catch {
          value.message = '暂时无法查询官方版本。可以测试来源或稍后重试。';
        }
        const checked = Date.now();
        if (started === revision) cache = { value, checked, until: checked + (value.latest ? 60 * 60_000 : 30_000) };
        return value;
      })();
      const task = pending;
      try { return await task; }
      finally { if (pending === task) pending = undefined; }
    },
    async test(input) {
      const settings = validate(input);
      try {
        const tag = await latest(settings);
        const response = await fetchFrom(sourceFor(settings.sourceUrl), 'HEAD', 'application/octet-stream');
        await response.body?.cancel();
        return { ok: true, tag };
      } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(502, '连接测试失败，请检查地址和服务端网络');
      }
    },
    async save(input) {
      const settings = validate(input);
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const temporary = file + '.' + randomUUID() + '.tmp';
      await writeFile(temporary, JSON.stringify(settings, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
      await rename(temporary, file);
      revision++;
      cache = undefined;
      pending = undefined;
      return { ok: true, settings };
    }
  };
}

module.exports = { createVersions, sourceFor };
