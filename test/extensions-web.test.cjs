'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { IPC } = require('../src/policy.cjs');

test('Extensions marketplace read routes are exposed while local scan routes are inert and import paths stay blocked', () => {
  for (const route of ['skill.marketplace.list', 'skill.marketplace.detail', 'skill.marketplace.install']) assert.equal(IPC.has(route), true, route);
  for (const route of ['skill.import_system', 'skill.install_from_directory', 'plugin.install.preview', 'skill.marketplace.install_repo']) assert.equal(IPC.has(route), false, route);
  const adapter = fs.readFileSync(path.join(__dirname, '../src/electron-adapter.cjs'), 'utf8');
  assert.match(adapter, /\['plugin\.discover_local', 'mcp\.server\.discover_local', 'skill\.discover_system'\]\.includes\(route\)\) return \{ ok: true, data: \[\] \}/);
});
