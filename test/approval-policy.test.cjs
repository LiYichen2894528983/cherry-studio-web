'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { canRespondApproval } = require('../src/approval-policy.cjs');
test('v2.2.12 approval decisions validate part.state and allow idempotent same-decision retry', () => {
  assert.equal(canRespondApproval({ state: 'approval-requested', approval: { id: 'a' } }, true), true);
  assert.equal(canRespondApproval({ state: 'approval-requested', approval: { id: 'a' } }, false), true);
  assert.equal(canRespondApproval({ state: 'approval-responded', approval: { id: 'a', approved: true } }, true), true);
  assert.equal(canRespondApproval({ state: 'approval-responded', approval: { id: 'a', approved: true } }, false), false);
  assert.equal(canRespondApproval({ state: 'output-available', approval: { id: 'a', approved: true } }, true), false);
  assert.equal(canRespondApproval({ state: 'output-denied', approval: { id: 'a', approved: false } }, false), false);
  assert.equal(canRespondApproval({ approval: { state: 'approval-requested', id: 'a' } }, true), true);
  assert.equal(canRespondApproval(null, true), false);
});
