'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { maskOverrides, resolveOverrides } = require('../src/file-processing-auth.cjs');
const { filterPreferences, IPC } = require('../src/policy.cjs');

test('MinerU and file-processing settings are exposed without leaking saved API keys', () => {
  assert.equal(IPC.has('file_processing.open_mineru.check_connectivity'), true);
  assert.equal(IPC.has('file_processing.get_task'), true);
  assert.equal(IPC.has('plugin.access.get'), true);
  assert.equal(IPC.has('plugin.access.patch'), true);
  assert.equal(IPC.has('skill.list_for_agent'), true);
  const filtered = filterPreferences({
    'feature.file_processing.overrides': { mineru: { apiKeys: ['secret-key'] } },
    'feature.file_processing.default_document_to_markdown': 'mineru',
    'feature.unknown_setting': true
  });
  assert.deepEqual(Object.keys(filtered).sort(), [
    'feature.file_processing.default_document_to_markdown', 'feature.file_processing.overrides'
  ]);
  const masked = maskOverrides(filtered['feature.file_processing.overrides']);
  assert.notEqual(masked.mineru.apiKeys[0], 'secret-key');
  assert.match(masked.mineru.apiKeys[0], /^cherry-web-file-processing-stored-/);
  assert.deepEqual(resolveOverrides(masked, filtered['feature.file_processing.overrides']), filtered['feature.file_processing.overrides']);
});

test('file-processing keys can be added, replaced and removed together with processor settings', () => {
  const stored = { mineru: { apiKeys: ['old-a', 'old-b'], capabilities: { document_to_markdown: { apiHost: 'https://mineru.net' } } } };
  const masked = maskOverrides(stored);
  const next = {
    mineru: {
      ...masked.mineru,
      apiKeys: [masked.mineru.apiKeys[0], 'new-key'],
      capabilities: { document_to_markdown: { apiHost: 'https://mineru.net', modelId: 'vlm' } }
    }
  };
  assert.deepEqual(resolveOverrides(next, stored), {
    mineru: {
      apiKeys: ['old-a', 'new-key'],
      capabilities: { document_to_markdown: { apiHost: 'https://mineru.net', modelId: 'vlm' } }
    }
  });
});

test('a stale file-processing key handle is rejected instead of saving a placeholder', () => {
  const stored = { mineru: { apiKeys: ['old'] } };
  const masked = maskOverrides(stored);
  assert.throws(() => resolveOverrides({ mineru: { apiKeys: ['cherry-web-file-processing-stored-stale'] } }, stored), { status: 409 });
  assert.match(masked.mineru.apiKeys[0], /^cherry-web-file-processing-stored-/);
});
