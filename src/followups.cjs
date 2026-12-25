'use strict';
const { checkParts, forbidden } = require('./policy.cjs');

// Official composer follow-up queue routes exposed to the Web renderer. The
// main process owns ordering and dispatch; the browser only supplies drafts.
const ROUTES = new Set([
  'ai.followups.enqueue', 'ai.followups.remove', 'ai.followups.reorder', 'ai.followups.set_paused',
  'ai.followups.send', 'ai.followups.begin_edit', 'ai.followups.release_edit'
]);
const MAX_ITEMS = 256;
const MAX_ATTACHMENTS = 32;
const MAX_BYTES = 32 * 1024 * 1024;

const isId = (value) => typeof value === 'string' && value.length > 0 && value.length <= 200 &&
  !/[\\/%\s\x00-\x1f]/.test(value) && value !== '.' && value !== '..';

async function checkDraft(draft, files) {
  if (!draft || typeof draft !== 'object' || Array.isArray(draft) || typeof draft.text !== 'string' ||
      !Array.isArray(draft.tokens) || draft.tokens.length > MAX_ITEMS) throw forbidden();
  // Draft tokens are renderer-owned display state, but they travel through the
  // queue cache and must still be plain, bounded JSON-compatible values.
  await checkParts(draft.tokens, files);
}

async function checkPayload(payload, files) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
      typeof payload.text !== 'string' || !Array.isArray(payload.userMessageParts) ||
      payload.userMessageParts.length > MAX_ITEMS) throw forbidden();
  await checkParts(payload, files);
  if (payload.attachments === undefined) return;
  if (!Array.isArray(payload.attachments) || payload.attachments.length > MAX_ATTACHMENTS) throw forbidden();
  let total = 0;
  for (const attachment of payload.attachments) {
    if (!attachment || typeof attachment !== 'object' || Array.isArray(attachment)) throw forbidden();
    for (const key of ['fileTokenSourceId', 'name', 'origin_name', 'ext']) {
      if (attachment[key] !== undefined && typeof attachment[key] !== 'string') throw forbidden();
    }
    if (attachment.path !== undefined) {
      // Attachments may only reference files already uploaded or managed by
      // Cherry Studio, never arbitrary server paths supplied by the browser.
      if (typeof attachment.path !== 'string' || !await files.check(attachment.path)) throw forbidden();
    }
    if (attachment.data !== undefined) {
      if (!(attachment.data instanceof Uint8Array)) throw forbidden();
      total += attachment.data.byteLength;
      if (total > MAX_BYTES) throw forbidden();
    }
    if (attachment.size !== undefined &&
        (typeof attachment.size !== 'number' || !Number.isFinite(attachment.size) || attachment.size < 0)) throw forbidden();
  }
}

async function validateFollowup(route, input, files) {
  if (!ROUTES.has(route)) throw forbidden();
  if (!input || typeof input !== 'object' || Array.isArray(input) || !isId(input.topicId)) throw forbidden();
  if (route === 'ai.followups.set_paused') {
    if (typeof input.paused !== 'boolean') throw forbidden();
    return;
  }
  if (route === 'ai.followups.reorder') {
    if (!Array.isArray(input.before) || !Array.isArray(input.after) || input.before.length > MAX_ITEMS ||
        input.before.length !== input.after.length || !input.before.every(isId) || !input.after.every(isId) ||
        new Set(input.after).size !== input.after.length) throw forbidden();
    return;
  }
  if (route === 'ai.followups.enqueue') {
    if (input.statusTopicId !== undefined && !isId(input.statusTopicId)) throw forbidden();
    if (input.consumeEditId !== undefined && !isId(input.consumeEditId)) throw forbidden();
    await checkDraft(input.draft, files);
    await checkPayload(input.payload, files);
    return;
  }
  if (!isId(input.id)) throw forbidden();
  if (route === 'ai.followups.begin_edit') {
    if (input.outgoing !== undefined) {
      if (!input.outgoing || typeof input.outgoing !== 'object' || Array.isArray(input.outgoing) ||
          !isId(input.outgoing.id)) throw forbidden();
      await checkDraft(input.outgoing.draft, files);
      await checkPayload(input.outgoing.payload, files);
    }
  } else if (route === 'ai.followups.release_edit') {
    if (input.consume !== undefined && typeof input.consume !== 'boolean') throw forbidden();
  }
}

module.exports = { ROUTES, validateFollowup };
