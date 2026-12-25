'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { shouldRedirectLegacyAgent } = require('../src/legacy-agent.cjs');

test('only unsupported legacy desktop Agent session links redirect to the Web Agent entry', () => {
  assert.equal(shouldRedirectLegacyAgent('/app/agents', '831d3b52-8c10-4bf4-9dc9-876343f84dbc', false), true);
  assert.equal(shouldRedirectLegacyAgent('/app/agents', '831d3b52-8c10-4bf4-9dc9-876343f84dbc', true), false);
  assert.equal(shouldRedirectLegacyAgent('/app/agents', '831d3b52-8c10-4bf4-9dc9-876343f84dbc', null), false);
  assert.equal(shouldRedirectLegacyAgent('/app/chat', '831d3b52-8c10-4bf4-9dc9-876343f84dbc', false), false);
  assert.equal(shouldRedirectLegacyAgent('/app/agents', '', false), false);
  assert.equal(shouldRedirectLegacyAgent('/app/agents', '../x', false), false);
});
