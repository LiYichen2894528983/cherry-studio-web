'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PREF } = require('../src/policy.cjs');

const root = path.join(__dirname, '..');

test('Model Settings renders each default-model row exactly once in order', () => {
  const asset = fs.readFileSync(path.join(root, 'scripts/eyes-disclosure/assets/renderer/assets/ModelSettings-17pbkSo2.js'), 'utf8');
  const ids = [
    'setting-model-default-assistant-model',
    'setting-model-quick-model',
    'setting-model-translate-model',
    'setting-model-vision-proxy',
    'setting-model-painting-model'
  ];
  const positions = ids.map(id => asset.indexOf(id));
  for (const [index, id] of ids.entries()) {
    assert.ok(positions[index] >= 0, id + ' is missing');
    assert.equal(asset.split(id).length - 1, 1, id + ' must appear exactly once');
  }
  assert.deepEqual([...positions].sort((a, b) => a - b), positions, 'rows must be in ascending display order');
  assert.equal(asset.split('title:B(`settings.models.quick_model.label`)').length - 1, 1);
  assert.equal(asset.split('title:B(`settings.models.translate_model`)').length - 1, 1);
  assert.equal(asset.split('title:B(`settings.models.vision_proxy`)').length - 1, 1);
  assert.equal(asset.split('title:B(`settings.models.painting_model`)').length - 1, 1);
});

test('Web preferences allow saving every model picker while keeping adjacent unknown keys blocked', () => {
  for (const key of [
    'chat.default_model_id',
    'feature.quick_assistant.model_id',
    'feature.translate.model_id',
    'feature.translate.model_prompt',
    'feature.paintings.default_model_id',
    'chat.vision_model_id'
  ]) assert.equal(PREF.test(key), true, key + ' should be writable');
  for (const key of [
    'feature.quick_assistant.other',
    'feature.paintings.other',
    'feature.quick_assistant.model_id.extra'
  ]) assert.equal(PREF.test(key), false, key + ' should remain blocked');
});
