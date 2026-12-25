'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { BUNDLED_CATALOGS, resolveBundledCatalog } = require('../src/bundled-resources.cjs');

test('bundled discovery catalogs are readable only from the resources root allowlist', () => {
  const root = path.resolve('/tmp/resources');
  for (const rel of BUNDLED_CATALOGS) {
    const resolved = resolveBundledCatalog(path.join(root, ...rel.split('/')), root);
    assert.equal(resolved.relativePath, rel);
    assert.equal(resolved.absolutePath, path.join(root, ...rel.split('/')));
  }
  for (const bad of [undefined, '', 'data/other.json', 'scripts/setup.js', '../resources/data/agents-zh.json', '/etc/passwd',
    path.join(root, 'data', '..', 'data', '..', 'etc', 'passwd'), path.join(root, 'data', 'agents-zh.json\0')]) {
    assert.equal(resolveBundledCatalog(bad, root), null, String(bad));
  }
});
