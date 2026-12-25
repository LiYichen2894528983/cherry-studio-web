import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
const root = new URL('../', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('patch.json', root), 'utf8'));
const asset = p => readFileSync(new URL('assets/' + p, root));
const hash = b => createHash('sha256').update(b).digest('hex');
const ui = p => readFileSync(new URL('assets/renderer/assets/' + p, root), 'utf8');

test('package is pinned to official 2.2.11 build', () => {
  assert.equal(manifest.version, '2.2.11');
  assert.equal(manifest.patch_id, 'cherry-2.2.11-eyes-disclosure-fix-v1');
  assert.equal(manifest.original_asar_sha256, '923405417ffd8c8e4ceeb88eff25a1b3c8c828994ec829c3d3d4fb07aea910ab');
  assert.equal(manifest.entries.length, 25);
});

test('every entry verifies its packaged asset against the manifest', () => {
  for (const e of manifest.entries) {
    assert.equal(hash(asset(e.source.replace(/^assets\//, ''))), e.patched_sha256, e.path);
    assert.notEqual(e.original_sha256, e.patched_sha256, e.path);
  }
});


test('the shared Markdown chunk and its existing parser use the same tokenizer export', () => {
  assert.match(ui('CodeBlock-BS9YaoDo.js'), /import \{ CherryDisclosureTokenizer as Tokenizer \} from "\.\/Parser-FeB4un0M\.js"/)
  assert.match(ui('Parser-FeB4un0M.js'), /export\{Parser as t,Tokenizer as CherryDisclosureTokenizer\}/)
})

test('main and renderer preferences both default Eyes to disabled', () => {
  assert.match(asset('main/streamManager-Q-Sk1XXn.js').toString(), /"chat\.vision_model_id":null/)
  assert.match(ui('preferenceSchemas-DTSozzm9.js'), /"chat\.vision_model_id":null/)
})

test('package scope excludes the prior backup and approval changes', () => {
  assert.deepEqual(manifest.features, ['markdown-disclosure-fix', 'optional-vision-proxy'])
  assert.doesNotMatch(manifest.entries.map(e => e.path).join('\n'), /backup|gateway|approval|out\/main\/main\.js/)
  assert.match(manifest.upstream_reference.backup_restore_issue_state, /fixed upstream/)
})
test('all 18 locales expose the Eyes i18n keys', () => {
  const locales = manifest.entries.filter(e => /^out\/renderer\/assets\/[a-z]{2}-[a-z]{2}-/.test(e.path));
  assert.equal(locales.length, 18);
  for (const e of locales) {
    const code = asset(e.source.replace(/^assets\//, '')).toString('utf8');
    for (const key of ['settings.models.vision_proxy', 'settings.models.vision_proxy_description', 'settings.models.vision_proxy_disabled', 'error.vision_proxy_failed']) {
      assert.ok(code.includes(key), e.path + ' missing ' + key);
    }
  }
});
