'use strict';

// Browser navigation is intentionally adapted at the pinned official renderer's
// two routing boundaries:
// 1. On an explicit /app/... or /settings/... page load, that URL must win over
//    a previous in-app tab session restored from localStorage.
// 2. After in-app navigation (which uses a memory router upstream), the browser
//    address bar must follow the active route so reload and deep links agree.
const MAIN_DEFAULT = 'url:pe(t,i)||`/app/launchpad`';
const MAIN_DEFAULT_212 = 'url:pe(r,i)||`/app/launchpad`';
const MAIN_DEFAULT_REPLACEMENT = 'url:/^(?:\\/app\\/|\\/settings(?:\\/|$))/.test(location.pathname)?location.pathname+location.search+location.hash:`/app/chat`';
const MAIN_EFFECT_ANCHOR = 'useWorkspaceNavigationHistory({activeTab:S?_:void 0,tabs:i,setActiveTab:o,updateTab:l}),E=(0,Z.useRef)(void 0);';
const MAIN_EFFECT_212_ANCHOR = 'useWorkspaceNavigationHistory({activeTab:E?b:void 0,tabs:s,setActiveTab:l,updateTab:p}),A=(0,Z.useRef)(void 0);';
const MAIN_EFFECT = '(0,Z.useEffect)(()=>{let e=_?.type===`route`&&typeof _.url===`string`?_.url:``;if(!e.startsWith(`/`)||e.startsWith(`//`))return;if(location.pathname+location.search+location.hash!==e)history.replaceState(history.state,``,e)},[_?.url]);';
const MAIN_EFFECT_212 = '(0,Z.useEffect)(()=>{let e=b?.type===`route`&&typeof b.url===`string`?b.url:``;if(!e.startsWith(`/`)||e.startsWith(`//`))return;if(location.pathname+location.search+location.hash!==e)history.replaceState(history.state,``,e)},[b?.url]);';
const TABS_ANCHOR = 'if(!t)return o;let s=!!a&&r.some(e=>e.id===a);';
const TABS_PATCH = 'if(!t)return o;if(/^\\/(?:app\\/|settings(?:\\/|$))/.test(location.pathname)){let w=location.pathname+location.search+location.hash,d=i.find(e=>e.type===`route`&&e.url===w)||r.find(e=>e.type===`route`&&e.url===w);if(!d){let e=i.some(e=>e.id===`web-route-home`)||r.some(e=>e.id===`web-route-home`)?`web-route-`+Date.now().toString(36):`web-route-home`;d={...n,id:e,url:w,isDormant:!1};i=[...i,d]}return{normalTabs:restoreTabs(i,d.id),pinnedTabs:restoreTabs(r,d.id),activeTabId:d.id}}let s=!!a&&r.some(e=>e.id===a);';
const TABS_ANCHOR_212 = 'function computeInitialSession(e){let{includePinnedTabs:t,initialDefaultTab:n,pinnedTabs:r,restorableNormalTabs:i,persistedActiveTabId:a}=e,';
const TABS_PATCH_212 = 'function computeInitialSession(e){if(/^\\/(?:app\\/|settings(?:\\/|$))/.test(location.pathname)){let u=location.pathname+location.search+location.hash,w={id:`web-route-home`,type:`route`,url:u,title:``,lastAccessTime:Date.now(),isDormant:!1};return{normalTabs:[w],pinnedTabs:e.pinnedTabs??[],activeTabId:w.id}}let{includePinnedTabs:t,initialDefaultTab:n,pinnedTabs:r,restorableNormalTabs:i,persistedActiveTabId:a}=e,';
// Composer preview cards in the pinned renderer convert attachment paths to
// file:// URLs (desktop-only). Route those previews to the authenticated Web
// file endpoint while leaving the attachment's canonical filesystem path and
// all send-time serialization untouched.
const TOKEN_PREVIEW_FILE_URL_ANCHOR = 'return R(t.data,r||null)}';
const TOKEN_PREVIEW_PATH_ANCHOR = 'else return R(a.data,r||null)}';
const TOKEN_PREVIEW_FILE_URL_PATCH = 'return (typeof window.__cherryWebFilePreviewUrl==="function"&&window.__cherryWebFilePreviewUrl(t.data))||R(t.data,r||null)}';
const TOKEN_PREVIEW_PATH_PATCH = 'else return (typeof window.__cherryWebFilePreviewUrl==="function"&&window.__cherryWebFilePreviewUrl(a.data))||R(a.data,r||null)}';

function patchRendererAsset(source, { main = false } = {}) {
  if (typeof source !== 'string') throw new TypeError('source must be a string');
  let patched = source;
  if (main) {
    if (patched.includes(MAIN_DEFAULT)) patched = patched.replace(MAIN_DEFAULT, MAIN_DEFAULT_REPLACEMENT);
    else if (patched.includes(MAIN_DEFAULT_212)) patched = patched.replace(MAIN_DEFAULT_212, MAIN_DEFAULT_REPLACEMENT);
    else throw new Error('Web renderer changed: initial default-tab marker is missing');
    if (patched.includes(MAIN_EFFECT_ANCHOR)) patched = patched.replace(MAIN_EFFECT_ANCHOR, MAIN_EFFECT_ANCHOR + MAIN_EFFECT);
    else if (patched.includes(MAIN_EFFECT_212_ANCHOR)) patched = patched.replace(MAIN_EFFECT_212_ANCHOR, MAIN_EFFECT_212_ANCHOR + MAIN_EFFECT_212);
    else throw new Error('Web renderer changed: active-tab route marker is missing');
  }
  if (patched.includes('ui.tab.normal_tabs') && patched.includes('restorableNormalTabs')) {
    if (patched.includes(TABS_ANCHOR_212)) patched = patched.replace(TABS_ANCHOR_212, TABS_PATCH_212);
    else if (patched.includes(TABS_ANCHOR)) patched = patched.replace(TABS_ANCHOR, TABS_PATCH);
    else throw new Error('Web renderer changed: restored-tabs marker is missing');
  }
  if (patched.includes(TOKEN_PREVIEW_PATH_ANCHOR)) {
    if (!patched.includes(TOKEN_PREVIEW_FILE_URL_ANCHOR)) throw new Error('Web renderer changed: file-token preview marker is missing');
    patched = patched.replace(TOKEN_PREVIEW_FILE_URL_ANCHOR, TOKEN_PREVIEW_FILE_URL_PATCH);
    patched = patched.replace(TOKEN_PREVIEW_PATH_ANCHOR, TOKEN_PREVIEW_PATH_PATCH);
  }
  return patched;
}

// Browser HTTP caches may retain an upstream-named chunk for an hour after a
// Web adapter fix. Append the Web build version to the entry and patched chunk
// URLs so the browser fetches the corrected modules immediately.
function bustRendererReferences(source, version, names = []) {
  const query = '?web=' + encodeURIComponent(String(version || ''));
  let result = source;
  for (const name of new Set(names.filter((name) => typeof name === 'string' && name))) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    result = result.replace(new RegExp(escaped + '(?![?])', 'g'), name + query);
  }
  return result;
}

module.exports = { patchRendererAsset, bustRendererReferences };
