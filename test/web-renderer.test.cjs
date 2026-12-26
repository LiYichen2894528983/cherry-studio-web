'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');

// The renderer is the pinned official 2.2.12 bundle. These fixtures keep the
// minified expressions that the Web adapter patches, then run the patched code
// to check that browser URLs and restored tabs agree.
const { patchRendererAsset, bustRendererReferences } = require('../src/web-renderer.cjs');

const tabHelpers = [
  'function restoreTabs(e,t){return e.map(e=>({...e,isDormant:e.id!==t}))}',
  'function Ea(e){let{includePinnedTabs:t,initialDefaultTab:n,pinnedTabs:r,restorableNormalTabs:i,persistedActiveTabId:a}=e,o={normalTabs:n&&!r.some(e=>e.id===n.id)?[n]:[],pinnedTabs:[],activeTabId:n?.id??``};if(!t)return o;let s=!!a&&r.some(e=>e.id===a);if(i.length===0){let e=s?a:o.normalTabs[0]?.id??r[0]?.id??``;return{normalTabs:restoreTabs(o.normalTabs,e),pinnedTabs:restoreTabs(r,e),activeTabId:e}}let c=s||a&&i.some(e=>e.id===a)?a:i[0]?.id??r[0]?.id??n?.id??``;return{normalTabs:restoreTabs(i,c),pinnedTabs:restoreTabs(r,c),activeTabId:c}}',
  'globalThis.restore = Ea;'
].join('');

function restoreSession(patched, location, session) {
  const context = { location, Date };
  vm.runInNewContext(patched, context);
  return context.restore(session);
}

test('an explicit Web route replaces restored tabs as the active destination', () => {
  const source = patchRendererAsset(
    'const tabCacheKey = `ui.tab.normal_tabs`;\n' + tabHelpers,
    { main: false }
  );
  assert.notEqual(source, 'const tabCacheKey = `ui.tab.normal_tabs`;\n' + tabHelpers);
  const oldTab = { id: 'home', type: 'route', url: '/settings/profile', isDormant: false };
  const result = restoreSession(source, { pathname: '/app/translate', search: '', hash: '' }, {
    includePinnedTabs: true,
    initialDefaultTab: { id: 'home', type: 'route', url: '/app/translate', title: '', isDormant: false },
    pinnedTabs: [],
    restorableNormalTabs: [oldTab],
    persistedActiveTabId: 'home'
  });
  const active = result.normalTabs.find((tab) => tab.id === result.activeTabId);
  assert.equal(active?.url, '/app/translate');
  assert.equal(active?.isDormant, false);
  assert.equal(result.normalTabs.find((tab) => tab.id === 'home').isDormant, true);
});

test('an explicit Web route reactivates an existing tab without duplicating it', () => {
  const source = patchRendererAsset(
    'const tabCacheKey = `ui.tab.normal_tabs`;\n' + tabHelpers,
    { main: false }
  );
  const existing = { id: 'existing', type: 'route', url: '/app/translate?lang=en', isDormant: true };
  const result = restoreSession(source, { pathname: '/app/translate', search: '?lang=en', hash: '' }, {
    includePinnedTabs: true,
    initialDefaultTab: { id: 'home', type: 'route', url: '/app/translate?lang=en', title: '', isDormant: false },
    pinnedTabs: [],
    restorableNormalTabs: [{ id: 'home', type: 'route', url: '/settings/profile', isDormant: false }, existing],
    persistedActiveTabId: 'home'
  });
  assert.equal(result.activeTabId, 'existing');
  assert.equal(result.normalTabs.filter((tab) => tab.url === '/app/translate?lang=en').length, 1);
  assert.equal(result.normalTabs.find((tab) => tab.id === 'existing').isDormant, false);
});

test('the root URL still restores the persisted active tab', () => {
  const source = patchRendererAsset(
    'const tabCacheKey = `ui.tab.normal_tabs`;\n' + tabHelpers,
    { main: false }
  );
  const result = restoreSession(source, { pathname: '/', search: '', hash: '' }, {
    includePinnedTabs: true,
    initialDefaultTab: { id: 'home', type: 'route', url: '/app/chat', title: '', isDormant: false },
    pinnedTabs: [],
    restorableNormalTabs: [{ id: 'home', type: 'route', url: '/settings/profile', isDormant: false }],
    persistedActiveTabId: 'home'
  });
  assert.equal(result.normalTabs.find((tab) => tab.id === result.activeTabId).url, '/settings/profile');
});

test('renderer chunks that only mention the tab cache key are served unchanged', () => {
  const source = 'export const defaults={"ui.tab.normal_tabs":[],"ui.tab.active_tab_id":""};';
  assert.equal(patchRendererAsset(source, { main: false }), source);
});

test('the browser address bar mirrors the active route after in-app navigation', () => {
  const fixture = [
    'const initial = (0,Z.useMemo)(()=>({url:pe(t,i)||`/app/launchpad`}));',
    'function AppShell(){',
    'let{tabs:i,activeTabId:a,setActiveTab:o,closeTab:s,closeTabs:c,updateTab:l,reorderTabs:u,pinTab:d,unpinTab:p,detachTab:m,openTab:g}=_e(),_=(0,Z.useMemo)(()=>i.find(e=>e.id===a),[a,i]),v=1,y=1,b=1,S=1,{navigation:w,replaceEntry:T}=useWorkspaceNavigationHistory({activeTab:S?_:void 0,tabs:i,setActiveTab:o,updateTab:l}),E=(0,Z.useRef)(void 0);',
    'return _}',
    'globalThis.renderShell = AppShell;'
  ].join('\n');
  const patched = patchRendererAsset(fixture, { main: true });
  assert.notEqual(patched, fixture);
  let active = { id: 'home', type: 'route', url: '/app/chat', isDormant: false };
  let pending;
  const replaced = [];
  const context = {
    location: { pathname: '/settings/profile', search: '', hash: '' },
    history: { state: { existing: true }, replaceState: (...args) => replaced.push(args) },
    Z: { useMemo: (fn) => fn(), useEffect: (fn) => { pending = fn; }, useRef: (value) => ({ current: value }) },
    _e: () => ({ tabs: [active], activeTabId: active.id }),
    useWorkspaceNavigationHistory: () => ({})
  };
  vm.runInNewContext(patched, context);
  context.renderShell();
  pending();
  assert.deepEqual(replaced, [[{ existing: true }, '', '/app/chat']]);
  active = { id: 'note', type: 'route', url: '/app/notes?noteId=1', isDormant: false };
  context.location.pathname = '/app/chat';
  context.renderShell();
  pending();
  assert.equal(replaced.at(-1)[2], '/app/notes?noteId=1');
  active = { id: 'bad', type: 'route', url: '//other.example/path', isDormant: false };
  context.renderShell();
  const before = replaced.length;
  pending();
  assert.equal(replaced.length, before);
});

test('entry and fixed chunk references are versioned to bypass stale browser caches', () => {
  const source = 'import{a}from"./useNativeFullscreen-CGrr8ZRm.js";const x="/assets/index-C9pZKrkv.js";';
  const result = bustRendererReferences(source, '0.1.20', ['useNativeFullscreen-CGrr8ZRm.js', 'index-C9pZKrkv.js']);
  assert.match(result, /useNativeFullscreen-CGrr8ZRm\.js\?web=0\.1\.20/);
  assert.match(result, /index-C9pZKrkv\.js\?web=0\.1\.20/);
  assert.equal(bustRendererReferences(result, '0.1.20', ['useNativeFullscreen-CGrr8ZRm.js']).includes('?web=0.1.20?web='), false);
});

test('2.2.12 restored tabs honor an explicit Web route with the computeInitialSession helper', () => {
  const helpers = [
    'function restoreTabs(e,t){return e.map(e=>({...e,isDormant:e.id!==t}))}',
    'function computeInitialSession(e){let{includePinnedTabs:t,initialDefaultTab:n,pinnedTabs:r,restorableNormalTabs:i,persistedActiveTabId:a}=e,o={normalTabs:n&&!r.some(e=>e.id===n.id)?[n]:[],pinnedTabs:[],activeTabId:n?.id??``};if(!t)return o;let s=!!a&&r.some(e=>e.id===a);return{normalTabs:restoreTabs(i,s?a:i[0]?.id??``),pinnedTabs:restoreTabs(r,a),activeTabId:a}}',
    'globalThis.restore = computeInitialSession;'
  ].join('');
  const source = patchRendererAsset('const tabCacheKey = `ui.tab.normal_tabs`;\n' + helpers, { main: false });
  assert.match(source, /function computeInitialSession\(e\)\{if\(\/\^/);
  const result = restoreSession(source, { pathname: '/app/translate', search: '?lang=en', hash: '#top' }, {
    includePinnedTabs: true,
    initialDefaultTab: { id: 'home', type: 'route', url: '/app/launchpad', title: '', isDormant: false },
    pinnedTabs: [{ id: 'pinned', type: 'route', url: '/app/notes', isDormant: false }],
    restorableNormalTabs: [{ id: 'old', type: 'route', url: '/app/chat', isDormant: false }],
    persistedActiveTabId: 'old'
  });
  assert.equal(result.activeTabId, 'web-route-home');
  assert.equal(result.normalTabs.length, 1);
  assert.equal(result.normalTabs[0].url, '/app/translate?lang=en#top');
  assert.equal(result.normalTabs[0].isDormant, false);
  assert.equal(result.pinnedTabs[0].id, 'pinned');
});

test('2.2.12 main bundle accepts explicit routes and mirrors the active tab URL', () => {
  const fixture = [
    'const initial = (0,Z.useMemo)(()=>({url:pe(r,i)||`/app/launchpad`}));',
    'function AppShell(){',
    'let{tabs:s,activeTabId:c,setActiveTab:l,closeTab:u,closeTabs:d,updateTab:p,reorderTabs:m,pinTab:g,unpinTab:_,detachTab:v,openTab:y}=ve(),b=(0,Z.useMemo)(()=>s.find(e=>e.id===c),[c,s]),x=1,S=1,C=1,w=1,E=1,D=1,{navigation:O,replaceEntry:k}=useWorkspaceNavigationHistory({activeTab:E?b:void 0,tabs:s,setActiveTab:l,updateTab:p}),A=(0,Z.useRef)(void 0);',
    'return b}',
    'globalThis.renderShell = AppShell;'
  ].join('\n');
  const patched = patchRendererAsset(fixture, { main: true });
  assert.match(patched, /url:\/\^\(\?:\\\/app\\\/\|\\\/settings/);
  const active = { id: 'home', type: 'route', url: '/app/chat', isDormant: false };
  let pending;
  const replaced = [];
  const context = {
    location: { pathname: '/settings/profile', search: '', hash: '' },
    history: { state: null, replaceState: (...args) => replaced.push(args) },
    Z: { useMemo: (fn) => fn(), useEffect: (fn) => { pending = fn; }, useRef: (value) => ({ current: value }) },
    pe: () => '/app/launchpad',
    ve: () => ({ tabs: [active], activeTabId: active.id }),
    useWorkspaceNavigationHistory: () => ({})
  };
  vm.runInNewContext(patched, context);
  context.renderShell();
  pending();
  assert.equal(replaced.at(-1)[2], '/app/chat');
});

test('file-token preview uses the authenticated Web file URL for staged image uploads', () => {
  const fixture = 'function getFilePreviewUrl(e,t,n){let i=n??e.previewUrl;if(i)try{let e=new URL(i);if(e.protocol!==`file:`)return i;let t=L.safeParse(z(e));if(!t.success){return}return R(t.data,r||null)}catch{return}if(!e.path)return;let a=L.safeParse(e.path);if(!a.success){}else return R(a.data,r||null)}';
  const patched = patchRendererAsset(fixture);
  assert.match(patched, /__cherryWebFilePreviewUrl\(t\.data\)/);
  assert.match(patched, /__cherryWebFilePreviewUrl\(a\.data\)/);
  assert.match(patched, /\|\|R\(a\.data,r\|\|null\)/);
});
