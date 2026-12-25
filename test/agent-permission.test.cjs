'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { AGENT_PERMISSION_MODES, effectivePermissionMode, readRequiresExplicitApproval, mergeAgentPermissionPatch } = require('../src/agent-workspace.cjs');

test('Agent permission modes validate and preserve the Web workspace marker', () => {
  const current = { avatar: '🧭', permission_mode: 'default', web_workspace_policy: 'web-read-v1' };
  for (const mode of ['default', 'acceptEdits', 'auto', 'bypassPermissions']) {
    assert.equal(AGENT_PERMISSION_MODES.has(mode), true);
    const updated = mergeAgentPermissionPatch(current, { configuration: { permission_mode: mode } });
    assert.deepEqual(updated.configuration, { ...current, permission_mode: mode });
    assert.equal(updated.configuration.web_workspace_policy, 'web-read-v1');
    assert.equal(updated.configuration.avatar, '🧭');
  }
  for (const bad of ['plan', 'yolo', undefined, null, '', 'constructor']) assert.throws(() => mergeAgentPermissionPatch(current, { configuration: { permission_mode: bad } }), /不支持的权限模式/);
  for (const extra of [{ web_workspace_policy: 'none' }, { builtin_role: 'assistant' }, { permission_mode: 'auto', web_workspace_policy: 'none' }]) assert.throws(() => mergeAgentPermissionPatch(current, { configuration: extra }), /只能修改权限模式/);
  assert.throws(() => mergeAgentPermissionPatch(current, { configuration: [] }), /只能修改权限模式/);
});

test('effective permission mode fails closed and only default keeps read approval on', () => {
  for (const bad of ['plan', 'full', null, undefined, 1, {}]) assert.equal(effectivePermissionMode(bad), 'default');
  assert.equal(readRequiresExplicitApproval('default'), true);
  for (const mode of ['acceptEdits', 'auto', 'bypassPermissions']) assert.equal(readRequiresExplicitApproval(mode), false, mode);
  assert.equal(readRequiresExplicitApproval('unknown'), true);
});
