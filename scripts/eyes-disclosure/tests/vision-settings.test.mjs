import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { test } from 'node:test';
const root = new URL('../', import.meta.url);

function section(source, from, to) {
  const start = source.indexOf(from)
  const end = source.indexOf(to, start + from.length)
  assert.ok(start >= 0 && end > start, `Expected ${from} followed by ${to}`)
  return source.slice(start, end)
}

const code = readFileSync(new URL('assets/renderer/assets/ModelSettings-17pbkSo2.js', root), 'utf8');
function setup(selected = null) {
  const saved = [], errors = []
  const model = { id: 'p::eyes', name: 'Eyes', inputModalities: ['image'], capabilities: [] }
  const react = { lazy: () => () => null, useCallback: f => f, useEffect() {}, useRef: () => ({ current: null }), useState: v => [v, () => {}], Suspense: 'Suspense' }
  const jsx = (type, props) => ({ type, props })
  const c = {}
  for (const [, specifiers] of code.matchAll(/import\{([^}]+)\}from"/g)) {
    for (const name of specifiers.split(',')) c[name.split(' as ').at(-1)] = name.split(' as ').at(0)
  }
  Object.assign(c, {
    e: x => x,
    c: () => react,
    C: () => ({ jsx, jsxs: jsx, Fragment: 'fragment' }),
    x: (...args) => args.filter(Boolean).join(' '),
    y: { model: '' },
    S: m => m.kind === 'embedding',
    de: () => false,
    te: key => [key === 'chat.vision_model_id' ? selected : null, async value => saved.push({ key, value })],
    oe: () => ({}),
    se: () => ({ providers: [{ id: 'p' }] }),
    v: () => ({ theme: 'light' }),
    ce: () => ({ setTimeoutTimer() {} }),
    l: () => ({ t: k => k }),
    b: { error: e => errors.push(e) },
    useEyesModels: () => ({ models: [model] }),
    p: { withContext: () => ({ error: e => errors.push(e) }) }
  })
  vm.createContext(c)
  vm.runInContext((section(code, 'var T=e(c())', 'export{ModelSettings as t}') + ';globalThis.ModelSettings=ModelSettings;').replaceAll('import.meta.url', '"file:///test.js"'), c)
  function find(n) {
    if (!n || typeof n !== 'object') return
    if (n.props?.id === 'setting-model-vision-proxy') return n
    for (const ch of [n.props?.children].flat(Infinity)) {
      const found = find(ch)
      if (found) return found
    }
  }
  const row = find(c.ModelSettings({ showSettingsButton: false }))
  return { row, selector: row?.props.children, saved, model, errors }
}
test('Eyes setting offers disabled OCR as the default', () => {
  const s = setup();
  assert.equal(s.row.props.title, 'settings.models.vision_proxy');
  assert.equal(s.selector.props.model, undefined);
  assert.equal(s.selector.props.noneOptionLabel, 'settings.models.vision_proxy_disabled');
});
test('selecting Eyes saves its full provider and model ID', async () => {
  const s = setup(); s.selector.props.onSelect(s.model); await Promise.resolve();
  assert.deepEqual(s.saved, [{ key: 'chat.vision_model_id', value: 'p::eyes' }]); assert.equal(s.errors.length, 0);
});
test('disabling Eyes clears the persistent selection', async () => {
  const s = setup('p::eyes'); assert.equal(s.selector.props.model, s.model);
  s.selector.props.onSelect(undefined); await Promise.resolve();
  assert.deepEqual(s.saved, [{ key: 'chat.vision_model_id', value: null }]);
});
test('Eyes selector excludes text-only and non-chat models', () => {
  const { selector } = setup();
  assert.equal(selector.props.filter({ inputModalities: ['text'], capabilities: [] }), false);
  assert.equal(selector.props.filter({ inputModalities: ['image'], capabilities: [] }), true);
  assert.equal(selector.props.filter({ inputModalities: ['image'], capabilities: [], kind: 'embedding' }), false);
});
