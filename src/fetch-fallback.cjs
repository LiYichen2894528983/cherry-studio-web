'use strict';
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');

// Compatibility fallback for @cherry/fetch when a public website emits
// technically invalid HTTP headers or a mismatched Content-Length. Node's
// HTTP parser rejects those before the body is read; curl accepts them just
// as browsers do. The original remoteFetch path (including remoteUrlSafety)
// remains primary. Every redirect target is re-checked with the same safety
// callback before curl may request it.
const MAX_BYTES = 1024 * 1024;
const MAX_REDIRECTS = 5;
const RETRYABLE = /Parse Error|Invalid header|length does not match|HPE_[A-Z_]+|socket hang up|ECONNRESET|aborted before completion|closed before completion|unexpected end of file/i;

function shouldRetry(error) {
  const message = error && typeof error === 'object' && 'message' in error ? String(error.message) : String(error || '');
  return RETRYABLE.test(message);
}

function headerEntries(headers) {
  if (!headers) return [];
  if (typeof headers.entries === 'function') return [...headers.entries()];
  if (Array.isArray(headers)) return headers;
  return Object.entries(headers);
}

function runCurl(args, { signal, maxBytes }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason instanceof Error ? signal.reason : new Error('Remote fetch aborted')); return; }
    const marker = '__CHERRY_WEB_CURL_META_' + randomBytes(12).toString('hex') + '__';
    const childArgs = args.concat(['--write-out', '\n' + marker + '%{json}']);
    let child;
    try { child = spawn('curl', childArgs, { stdio: ['ignore', 'pipe', 'pipe'], signal }); }
    catch (error) { reject(error); return; }
    const output = []; const errorChunks = []; let total = 0; let settled = false;
    const fail = (error) => { if (settled) return; settled = true; try { child.kill('SIGKILL'); } catch {} reject(error); };
    child.stdout.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes + 65536) { fail(new Error('Remote response too large')); return; }
      output.push(chunk);
    });
    child.stderr.on('data', (chunk) => { if (errorChunks.reduce((n, item) => n + item.length, 0) < 2048) errorChunks.push(chunk); });
    child.on('error', (error) => { if (settled) return; settled = true; reject(signal?.aborted ? (signal.reason instanceof Error ? signal.reason : error) : error); });
    child.on('close', (code) => {
      if (settled) return;
      if (signal?.aborted) { settled = true; reject(signal.reason instanceof Error ? signal.reason : new Error('Remote fetch aborted')); return; }
      if (code !== 0) { settled = true; reject(new Error('Remote fetch fallback failed: ' + Buffer.concat(errorChunks).toString('utf8').trim().slice(0, 300))); return; }
      settled = true;
      const buffer = Buffer.concat(output);
      const at = buffer.lastIndexOf(marker);
      if (at < 0) { reject(new Error('Remote fetch fallback returned invalid metadata')); return; }
      let info;
      try { info = JSON.parse(buffer.subarray(at + marker.length).toString('utf8')); }
      catch { reject(new Error('Remote fetch fallback returned invalid metadata')); return; }
      let end = at;
      if (end > 0 && buffer[end - 1] === 0x0a) end -= 1;
      const body = buffer.subarray(0, end);
      if (body.length > maxBytes) { reject(new Error('Remote response too large')); return; }
      resolve({ info, body });
    });
  });
}

async function fetchWithCurl({ url, headers, allowPrivateNetwork, checkUrl, signal, maxBytes = MAX_BYTES, maxRedirects = MAX_REDIRECTS, timeoutMs = 25000 }) {
  if (typeof checkUrl !== 'function') throw new Error('Remote fetch safety check is unavailable');
  let current = new URL(String(url));
  const custom = headerEntries(headers).map(([key, value]) => [String(key), String(value)]);
  for (let redirects = 0; redirects <= maxRedirects; redirects += 1) {
    const safe = await checkUrl(current.href, signal);
    const target = new URL(safe && typeof safe === 'object' && typeof safe.url === 'string' ? safe.url : String(safe));
    if (target.protocol !== 'http:' && target.protocol !== 'https:') throw new Error('Invalid remote url: unsupported protocol');
    const args = ['--silent', '--show-error', '--globoff', '--compressed', '--max-redirs', '0', '--proto', '=http,https', '--proto-redir', '=http,https',
      '--connect-timeout', '10', '--max-time', String(Math.max(1, Math.ceil(timeoutMs / 1000))), '--max-filesize', String(maxBytes),
      ];
    for (const [key, value] of custom) {
      if (key.toLowerCase() === 'host') continue;
      if (/[\r\n]/.test(key) || /[\r\n]/.test(value)) throw new Error('Invalid request header');
      args.push('--header', key + ': ' + value);
    }
    args.push(target.href);
    const { info, body } = await runCurl(args, { signal, maxBytes });
    const status = Number(info.response_code);
    if ([301, 302, 303, 307, 308].includes(status)) {
      if (!info.redirect_url) throw new Error('HTTP error: ' + status);
      if (redirects === maxRedirects) throw new Error('Too many redirects');
      const next = new URL(info.redirect_url, target.href);
      if (next.origin !== target.origin) {
        for (let index = custom.length - 1; index >= 0; index -= 1) {
          if (['authorization', 'cookie', 'proxy-authorization'].includes(custom[index][0].toLowerCase())) custom.splice(index, 1);
        }
      }
      current = next;
      continue;
    }
    if (!(status >= 200 && status < 300)) throw new Error('HTTP error: ' + status);
    if (body.length > maxBytes) throw new Error('Remote response too large');
    return { body, contentType: typeof info.content_type === 'string' ? info.content_type : '', url: target.href };
  }
  throw new Error('Too many redirects');
}

fetchWithCurl.shouldRetry = shouldRetry;
module.exports = { fetchWithCurl, shouldRetry, MAX_BYTES, MAX_REDIRECTS };
