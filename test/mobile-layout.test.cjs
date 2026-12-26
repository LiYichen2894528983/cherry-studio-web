'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const css = fs.readFileSync(path.join(root, 'public/workspace.css'), 'utf8');
const preload = fs.readFileSync(path.join(root, 'public/preload.js'), 'utf8');

test('mobile layout removes the permanent icon rail width but keeps the native Studio account button available', () => {
  assert.match(css, /html\.cherry-mobile-ui \[data-ui="app\.sidebar"\]\s*\{[^}]*display:\s*block !important;[^}]*position:\s*fixed !important;[^}]*width:\s*0 !important;[^}]*pointer-events:\s*none !important;/s);
  assert.match(css, /html\.cherry-mobile-ui\.cherry-mobile-drawer-open \[data-ui="ui\.icon-footer"\]\s*\{[^}]*display:\s*flex !important;[^}]*position:\s*fixed !important;/s);
  assert.match(css, /html\.cherry-mobile-ui \[data-resource-list-pane\]\[aria-hidden="true"\]\s*\{\s*display:\s*none !important;/);
  assert.match(css, /html\.cherry-mobile-ui \[data-resource-list-pane\]\[aria-hidden="false"\]\s*\{[^}]*position:\s*fixed !important;[^}]*width:\s*min\(86vw, 320px\) !important;/s);
});

test('mobile layout tracks the visual viewport and fills the dynamic shell height', () => {
  assert.match(css, /height:\s*var\(--cherry-viewport, 100dvh\) !important;/);
  assert.match(preload, /--cherry-viewport/);
  assert.match(preload, /--cherry-viewport-top/);
  assert.match(css, /html\.cherry-mobile-ui \[data-ui="app\.shell"\]\s*\{[^}]*height:\s*100% !important;[^}]*padding-top:\s*env\(safe-area-inset-top, 0px\);/s);
});

test('mobile preload provides a closeable backdrop and mobile breakpoint', () => {
  assert.match(preload, /max-width: 640px/);
  assert.match(preload, /data-resource-list-pane/);
  assert.match(preload, /cherry-mobile-backdrop/);
  assert.match(preload, /event\.target !== mobileBackdrop/);
  assert.match(preload, /隐藏侧边栏/);
});

test('mobile composer wraps pinned tools and moves the model row below them', () => {
  assert.match(css, /html\.cherry-mobile-ui \[data-composer-actions\]\s*\{[^}]*flex-wrap:\s*wrap !important;/s);
  assert.match(css, /html\.cherry-mobile-ui \[data-ui~="chat\.composer-toolbar-controls"\] > div\s*\{[^}]*flex-wrap:\s*wrap !important;[^}]*flex-shrink:\s*1 !important;/s);
  assert.match(css, /html\.cherry-mobile-ui \[data-composer-actions\] > \[data-composer-fit-group\]\s*\{[^}]*flex:\s*0 0 100% !important;[^}]*overflow:\s*visible !important;/s);
  assert.match(css, /html\.cherry-mobile-ui \[data-composer-actions\] > div:last-child\s*\{[^}]*justify-content:\s*flex-end !important;/s);
});

test('mobile composer constrains long attachment tokens and keeps the quick panel beside pinned tools on narrow phones', () => {
  assert.match(css, /html\.cherry-mobile-ui \[data-ui~="chat\.composer"\] \[contenteditable="true"\]\s*\{[^}]*width:\s*100% !important;[^}]*max-width:\s*100% !important;[^}]*min-width:\s*0 !important;/s);
  const narrow = css.slice(css.indexOf('@media (max-width: 380px)'));
  assert.match(narrow, /html\.cherry-mobile-ui \[data-ui~="chat\.composer"\] \[data-ui~="chat\.composer-toolbar-controls"\]\s*\{[^}]*column-gap:\s*2px !important;/s);
  assert.match(narrow, /\[data-ui~="chat\.composer-toolbar-controls"\] > div\s*\{[^}]*column-gap:\s*0 !important;/s);
});

test('mobile drawer uses an opaque sidebar surface and a footer outside the React-managed pane', () => {
  assert.match(css, /html\.cherry-mobile-ui \[data-resource-list-pane\]\[aria-hidden="false"\]\s*\{[^}]*display:\s*flex !important;[^}]*background:\s*var\(--sidebar, var\(--card, Canvas\)\) !important;/s);
  assert.match(css, /html\.cherry-mobile-ui\.cherry-mobile-drawer-open \.cherry-mobile-drawer-footer\s*\{[^}]*display:\s*flex;/s);
  assert.match(preload, /cherry-mobile-drawer-footer/);
  assert.match(preload, /document\.body\.append\(mobileDrawerFooter\)/);
  assert.match(preload, /drawerSettings\.setAttribute\('aria-label', '打开 Web 设置'\)/);
  assert.match(preload, /drawerClose\.setAttribute\('aria-label', '关闭侧边栏'\)/);
  assert.match(preload, /cherry-mobile-drawer-open/);
});

test('mobile drawer keeps the upstream Studio account menu and renders it above the drawer', () => {
  assert.match(css, /html\.cherry-mobile-ui\.cherry-mobile-drawer-open \[data-ui="ui\.icon-footer"\] button\[aria-label="用户"\]/);
  assert.match(css, /html\.cherry-mobile-ui \[data-radix-popper-content-wrapper\]\s*\{\s*z-index:\s*2147483400 !important;/);
  assert.match(css, /html\.cherry-mobile-ui \[data-ui="part:dropdown-menu-content"\] \[role="menuitem"\]\s*\{[^}]*min-height:\s*44px !important;/s);
  assert.match(preload, /mobileDrawerFooter\.setAttribute\('aria-label', '侧栏底部操作'\)/);
});

test('mobile Web settings separates the menu and section detail views', () => {
  assert.match(css, /html\.cherry-mobile-ui \.cherry-web-fallback-panel\[data-mobile-view="menu"\] \.cherry-web-fallback-frame\s*\{\s*display:\s*none;/);
  assert.match(css, /html\.cherry-mobile-ui \.cherry-web-fallback-panel\[data-mobile-view="detail"\] \.cherry-web-fallback-tabs\s*\{\s*display:\s*none;/);
  assert.match(css, /html\.cherry-mobile-ui \.cherry-web-fallback-panel\[data-mobile-view="menu"\] \.cherry-web-fallback-back\s*\{\s*display:\s*none;/s);
  assert.match(preload, /setStudioWebMobileView/);
  assert.match(preload, /setAttribute\('aria-label', '返回 Web 设置菜单'\)/);
  assert.match(preload, /data-mobile-view/);
});

test('mobile Studio settings subpages show a full-width list then full-width detail with a back bar', () => {
  assert.match(css, /html\.cherry-mobile-ui \[data-cherry-mobile-split="list"\] > \[data-cherry-mobile-role="detail"\]\s*\{\s*display:\s*none !important;/);
  assert.match(css, /html\.cherry-mobile-ui \[data-cherry-mobile-split="detail"\] > \[data-cherry-mobile-role="list"\]\s*\{\s*display:\s*none !important;/);
  assert.match(css, /html\.cherry-mobile-ui \[data-cherry-mobile-split="detail"\] > \[data-cherry-mobile-role="detail"\]\s*\{[^}]*padding-top:\s*48px !important;/s);
  assert.match(css, /html\.cherry-mobile-ui \[data-cherry-mobile-split="detail"\] > \.cherry-mobile-settings-back\s*\{\s*display:\s*flex;/);
  assert.match(preload, /settings\.provider-settings-content/);
  assert.match(preload, /data-ui="code\.view"/);
  assert.match(preload, /settings\.submenu/);
  assert.match(preload, /mobileSplitListIntent/);
  assert.match(preload, /back\.setAttribute\('aria-label', '返回列表'\)/);
});

test('mobile notification centre suppresses the conversation drawer layers while visible', () => {
  assert.match(preload, /getOpenNotificationDrawer/);
  assert.match(preload, /cherry-mobile-notification-open/);
  assert.match(preload, /data-ui="part:drawer-content"/);
  assert.match(preload, /data-ui="ui\.notification-list"/);
  assert.match(css, /html\.cherry-mobile-ui\.cherry-mobile-notification-open \[data-resource-list-pane\][\s\S]*?display:\s*none !important;/);
});
