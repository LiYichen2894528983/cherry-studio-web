'use strict';

const { createHash } = require('node:crypto');
const { brotliCompressSync, constants: zlibConstants, gzipSync } = require('node:zlib');

const DEFAULT_MAX_BYTES = 24 * 1024 * 1024;
const MIN_COMPRESS_BYTES = 1024;
const COMPRESSIBLE = /^(?:text\/|application\/(?:javascript|json|xml|x-javascript|manifest\+json)|image\/svg\+xml)/i;

function acceptsEncoding(header, coding) {
  if (typeof header !== 'string' || !header) return false;
  let wildcard = false;
  for (const token of header.split(',')) {
    const [rawName, ...parameters] = token.trim().toLowerCase().split(';');
    if (!rawName) continue;
    let quality = 1;
    for (const parameter of parameters) {
      const match = parameter.trim().match(/^q=([0-9.]+)$/);
      if (match) quality = Number(match[1]);
    }
    if (rawName === coding) return quality > 0;
    if (rawName === '*') wildcard = quality > 0;
  }
  return wildcard;
}

function matchesEtag(header, etag) {
  if (typeof header !== 'string' || !header) return false;
  return header.split(',').some((candidate) => candidate.trim() === etag || candidate.trim() === '*');
}

/**
 * Cache static response representations (identity, gzip or brotli) in a
 * bounded LRU. Compression happens once per (asset, encoding); browsers then
 * reuse the ETag / cached bytes and decompress locally instead of the weak
 * server repeating compression work on every request.
 */
function createStaticCache({ maxBytes = DEFAULT_MAX_BYTES, minCompressBytes = MIN_COMPRESS_BYTES } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new RangeError('maxBytes must be a non-negative safe integer');
  const entries = new Map();
  let bytes = 0;
  let hits = 0;
  let misses = 0;

  function drop(key) {
    const entry = entries.get(key);
    if (!entry) return;
    entries.delete(key);
    bytes -= entry.data.length;
  }

  function store(key, entry) {
    drop(key);
    if (entry.data.length > maxBytes) return;
    while (entries.size && bytes + entry.data.length > maxBytes) {
      drop(entries.keys().next().value);
    }
    entries.set(key, entry);
    bytes += entry.data.length;
  }

  function respond(req, res, { key, body, type, cacheControl = 'no-store', headers = {} }) {
    const source = Buffer.isBuffer(body) ? body : Buffer.from(body);
    const etag = '"' + createHash('sha256').update(source).digest('base64url').slice(0, 22) + '"';
    const baseHeaders = {
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
      ...headers,
      ETag: etag,
      Vary: 'Accept-Encoding'
    };
    if (matchesEtag(req.headers['if-none-match'], etag)) {
      hits += 1;
      res.writeHead(304, { ...baseHeaders, 'Cache-Control': cacheControl });
      res.end();
      return;
    }
    let encoding = null;
    if (source.length >= minCompressBytes && COMPRESSIBLE.test(type) && !req.headers.range) {
      if (acceptsEncoding(req.headers['accept-encoding'], 'br')) encoding = 'br';
      else if (acceptsEncoding(req.headers['accept-encoding'], 'gzip')) encoding = 'gzip';
    }
    const cacheKey = key + '\0' + (encoding || 'identity');
    let entry = entries.get(cacheKey);
    if (entry && entry.etag === etag) {
      hits += 1;
      entries.delete(cacheKey);
      entries.set(cacheKey, entry);
    } else {
      misses += 1;
      let data = source;
      if (encoding === 'br') {
        data = brotliCompressSync(source, {
          params: {
            [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
            [zlibConstants.BROTLI_PARAM_QUALITY]: 4
          }
        });
      } else if (encoding === 'gzip') {
        data = gzipSync(source, { level: 4 });
      }
      entry = { etag, data };
      store(cacheKey, entry);
    }
    const responseHeaders = {
      ...baseHeaders,
      'Content-Type': type,
      'Content-Length': String(entry.data.length),
      'Cache-Control': cacheControl
    };
    if (encoding) responseHeaders['Content-Encoding'] = encoding;
    res.writeHead(200, responseHeaders);
    res.end(req.method === 'HEAD' ? undefined : entry.data);
  }

  return {
    respond,
    stats: () => ({ entries: entries.size, bytes, hits, misses })
  };
}

module.exports = { acceptsEncoding, createStaticCache, COMPRESSIBLE, DEFAULT_MAX_BYTES };
