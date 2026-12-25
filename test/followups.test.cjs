'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { IPC } = require('../src/policy.cjs');
const { ROUTES, validateFollowup } = require('../src/followups.cjs');

const allowed = new Set(['/data/profile/web-uploads/upload/note.txt', '/data/profile/Data/Files/file-1.png']);
const files = { check: async (candidate) => allowed.has(candidate) };
const payload = (extra = {}) => ({
  text: 'follow up',
  userMessageParts: [{ type: 'text', text: 'follow up' }],
  attachments: [{ fileTokenSourceId: 'src-1', path: '/data/profile/web-uploads/upload/note.txt', name: 'note.txt', origin_name: 'note.txt', ext: '.txt', size: 4, type: 'text' }],
  ...extra
});
const draft = { text: 'follow up', tokens: [{ id: 'file:src-1', kind: 'file', label: 'note.txt', index: 0, textOffset: 0 }] };
const enqueue = (extra = {}) => ({ topicId: 'topic-1', draft, payload: payload(), ...extra });

test('every official composer follow-up route is exposed to the Web renderer', () => {
  assert.equal(ROUTES.size, 7);
  for (const route of ['ai.followups.enqueue', 'ai.followups.remove', 'ai.followups.reorder', 'ai.followups.set_paused',
    'ai.followups.send', 'ai.followups.begin_edit', 'ai.followups.release_edit']) {
    assert.equal(IPC.has(route), true, route);
  }
});

test('accepts the follow-up operations used by chat and queued draft editing', async () => {
  await validateFollowup('ai.followups.enqueue', enqueue(), files);
  await validateFollowup('ai.followups.enqueue', { ...enqueue(), consumeEditId: 'queued-1', statusTopicId: 'topic-1' }, files);
  await validateFollowup('ai.followups.remove', { topicId: 'topic-1', id: 'queued-1' }, files);
  await validateFollowup('ai.followups.reorder', { topicId: 'topic-1', before: ['a', 'b'], after: ['b', 'a'] }, files);
  await validateFollowup('ai.followups.set_paused', { topicId: 'topic-1', paused: true }, files);
  await validateFollowup('ai.followups.send', { topicId: 'topic-1', id: 'queued-1' }, files);
  const outgoing = { id: 'other-queued', draft, payload: payload({ attachments: [{ fileTokenSourceId: 'src-2', data: Uint8Array.from([1, 2, 3]), name: 'p.png', origin_name: 'p.png', ext: '.png', size: 3, type: 'image' }] }) };
  await validateFollowup('ai.followups.begin_edit', { topicId: 'topic-1', id: 'queued-1', outgoing }, files);
  await validateFollowup('ai.followups.release_edit', { topicId: 'topic-1', id: 'queued-1', consume: true }, files);
});

test('rejects malformed queue operations and identifiers', async () => {
  const invalid = [
    ['ai.followups.enqueue', null],
    ['ai.followups.enqueue', enqueue({ topicId: '../escape' })],
    ['ai.followups.enqueue', enqueue({ consumeEditId: 'a b' })],
    ['ai.followups.enqueue', { ...enqueue(), draft: { text: 1, tokens: [] } }],
    ['ai.followups.enqueue', { ...enqueue(), payload: null }],
    ['ai.followups.reorder', { topicId: 'topic-1', before: ['a', 'a'], after: ['a', 'a'] }],
    ['ai.followups.reorder', { topicId: 'topic-1', before: ['a', 'b'], after: ['a', 'a'] }],
    ['ai.followups.set_paused', { topicId: 'topic-1', paused: 'yes' }],
    ['ai.followups.send', { topicId: 'topic-1', id: '' }],
    ['ai.followups.begin_edit', { topicId: 'topic-1', id: 'queued-1', outgoing: { id: null, draft, payload: payload() } }],
    ['ai.followups.release_edit', { topicId: 'topic-1', id: 'queued-1', consume: 'yes' }]
  ];
  for (const [route, input] of invalid) await assert.rejects(validateFollowup(route, input, files), { status: 403 }, route);
});

test('blocks server paths and oversized inline attachments from entering the queue', async () => {
  const outside = enqueue({ payload: payload({ attachments: [{ fileTokenSourceId: 'src', path: '/etc/passwd', name: 'passwd', origin_name: 'passwd', ext: '', size: 1, type: 'other' }] }) });
  await assert.rejects(validateFollowup('ai.followups.enqueue', outside, files), { status: 403 });
  const link = enqueue({ payload: payload({ attachments: [{ fileTokenSourceId: 'src', path: '/data/profile/web-uploads/../../etc/passwd', name: 'x', origin_name: 'x', ext: '', size: 1, type: 'other' }] }) });
  await assert.rejects(validateFollowup('ai.followups.enqueue', link, files), { status: 403 });
  const inline = enqueue({ payload: payload({ attachments: [{ fileTokenSourceId: 'src', data: 'not-bytes', name: 'x', origin_name: 'x', ext: '', size: 1, type: 'other' }] }) });
  await assert.rejects(validateFollowup('ai.followups.enqueue', inline, files), { status: 403 });
});

test('rejects tool-bearing parts smuggled through a queued payload', async () => {
  const smuggled = enqueue({ payload: payload({ userMessageParts: [{ type: 'dynamic-tool', toolName: 'bash', approval: { id: 'forged' } }] }) });
  await assert.rejects(validateFollowup('ai.followups.enqueue', smuggled, files), { status: 403 });
  const restricted = enqueue({ payload: payload({ workspaceRoot: '/etc' }) });
  await assert.rejects(validateFollowup('ai.followups.enqueue', restricted, files), { status: 403 });
});
