'use strict';

function pack(value, depth = 0) {
  if (depth > 70) return null;
  if (value === undefined) return { __u: 1 };
  if (typeof value === 'bigint') return { __big: String(value) };
  if (typeof value === 'number' && !Number.isFinite(value)) return { __n: String(value) };
  if (value === null || typeof value !== 'object') return value;
  if (ArrayBuffer.isView(value)) return { __b64: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64') };
  if (value instanceof ArrayBuffer) return { __b64: Buffer.from(value).toString('base64') };
  if (value instanceof Date) return { __date: value.toISOString() };
  if (Array.isArray(value)) return value.map((item) => pack(item, depth + 1));
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, pack(item, depth + 1)]));
}

function unpack(value, depth = 0) {
  if (depth > 70) throw new Error('RPC nesting limit');
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => unpack(item, depth + 1));
  if (Object.keys(value).length === 1) {
    if (value.__u === 1) return undefined;
    if (typeof value.__big === 'string') return BigInt(value.__big);
    if (typeof value.__date === 'string') return new Date(value.__date);
    if (typeof value.__n === 'string') return Number(value.__n);
    if (typeof value.__b64 === 'string') return Uint8Array.from(Buffer.from(value.__b64, 'base64'));
  }
  if (Object.hasOwn(value, '__proto__') || Object.hasOwn(value, 'constructor') || Object.hasOwn(value, 'prototype')) {
    throw new Error('Reserved field');
  }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, unpack(item, depth + 1)]));
}

module.exports = { pack, unpack };
