'use strict';
(() => {
  if (window.__cherryAutoArchiveUi) return;
  window.__cherryAutoArchiveUi = true;

  const state = { status: null, loading: null, saving: false, running: false };
  let pendingTopicId = null;
  let toastTimer = null;

  async function api(path, options) {
    const response = await fetch(path, options);
    if (response.status === 401) {
      location.assign('/login?next=' + encodeURIComponent(location.pathname + location.search));
      throw new Error('请先登录');
    }
    let body = null;
    try { body = await response.json(); } catch {}
    if (!response.ok || body?.ok === false) throw new Error(body?.e || '请求失败，请稍后重试');
    return body;
  }

  function when(value) {
    if (!value) return '';
    try { return new Date(value).toLocaleString('zh-CN', { hour12: false }); } catch { return ''; }
  }

  function describe(status) {
    const parts = [];
    parts.push(status.enabled
      ? '已开启：每小时检查一次' + (status.nextRunAt ? '，下次检查约在 ' + when(status.nextRunAt) : '') + '。'
      : '已关闭自动归档。');
    if (status.lastRunAt) {
      const skipped = [];
      if (status.lastBusyCount) skipped.push('仍有活动 ' + status.lastBusyCount + ' 个');
      if (status.lastFailedCount) skipped.push('失败 ' + status.lastFailedCount + ' 个');
      parts.push('上次检查：' + when(status.lastRunAt) + '，归档 ' + status.lastArchivedCount + ' 个' +
        (skipped.length ? '（' + skipped.join('，') + '）' : '') + '。');
    } else {
      parts.push('尚未执行过检查。');
    }
    parts.push('已保留 ' + (status.protectedCount ?? 0) + ' 个对话（置顶自动 ' + (status.pinnedAutoProtectedCount ?? 0) +
      ' 个，手动设置 ' + (status.manualProtectedCount ?? 0) + ' 个；置顶对话自动保留，其余可在对话右键菜单中切换）。');
    if (status.lastError) parts.push('最近错误：' + status.lastError + '。');
    return parts.join(' ');
  }

  function showToast(message, error = false) {
    let toast = document.querySelector('.cherry-web-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.className = 'cherry-web-toast';
      toast.setAttribute('role', 'status');
      document.body.append(toast);
    }
    toast.textContent = message;
    toast.dataset.error = error ? 'true' : 'false';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.remove(), 2800);
  }

  function refreshStatus() {
    if (state.loading) return state.loading;
    state.loading = api('/api/auto-archive').then((status) => {
      state.status = status;
      return status;
    }).finally(() => { state.loading = null; });
    return state.loading;
  }

  // ------------------------------------------------------------------
  // Settings card injected at the top of Settings -> Archive
  // ------------------------------------------------------------------
  function buildSettingsCard() {
    const card = document.createElement('div');
    card.className = 'cherry-auto-archive';
    card.setAttribute('data-cherry-auto-archive', 'settings');
    card.innerHTML = [
      '<div class="cherry-auto-archive-head">',
      '  <div>',
      '    <div class="cherry-auto-archive-title">自动归档不用的对话</div>',
      '    <div class="cherry-auto-archive-desc">开启后每小时检查一次，把超过设定天数没有活动的对话移入「归档」，可随时在本页恢复。置顶的对话会自动保留；也可以在对话列表右键点击一个对话，选择「保留此对话」，不参与自动归档。</div>',
      '  </div>',
      '</div>',
      '<div class="cherry-auto-archive-controls">',
      '  <label class="cherry-auto-archive-check"><input type="checkbox" data-caa-enabled> 启用定期自动归档</label>',
      '  <label class="cherry-auto-archive-days">闲置超过 <input type="number" min="1" max="3650" step="1" inputmode="numeric" data-caa-days aria-label="闲置天数"> 天</label>',
      '  <button type="button" class="caa-btn caa-primary" data-caa-save>保存设置</button>',
      '  <button type="button" class="caa-btn" data-caa-run>立即检查并归档</button>',
      '</div>',
      '<div class="cherry-auto-archive-status" data-caa-status role="status"></div>'
    ].join('');
    card.querySelector('[data-caa-save]').addEventListener('click', () => { void saveSettings(); });
    card.querySelector('[data-caa-run]').addEventListener('click', () => { void runArchive(); });
    card.querySelector('[data-caa-days]').addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); void saveSettings(); }
    });
    return card;
  }

  function updateCard() {
    const card = document.querySelector('[data-cherry-auto-archive="settings"]');
    if (!card || !state.status) return;
    const status = state.status;
    const enabled = card.querySelector('[data-caa-enabled]');
    const days = card.querySelector('[data-caa-days]');
    const save = card.querySelector('[data-caa-save]');
    const run = card.querySelector('[data-caa-run]');
    const statusLine = card.querySelector('[data-caa-status]');
    enabled.checked = Boolean(status.enabled);
    if (document.activeElement !== days) days.value = status.idleDays;
    save.disabled = state.saving;
    run.disabled = state.running || Boolean(status.running);
    save.textContent = state.saving ? '正在保存…' : '保存设置';
    run.textContent = state.running || status.running ? '正在检查…' : '立即检查并归档';
    const text = describe(status);
    if (statusLine.dataset.pending !== '1') statusLine.textContent = text;
  }

  function ensureSettingsCard() {
    if (location.pathname.replace(/\/+$/, '') !== '/settings/archive') return;
    const region = document.querySelector('[data-ui="settings.archive-settings.region"]');
    if (!region) return;
    const pageRoot = region.closest('.mx-auto');
    if (!pageRoot || !pageRoot.contains(region)) return;
    if (pageRoot.querySelector(':scope > [data-cherry-auto-archive="settings"]')) return;
    const card = buildSettingsCard();
    const header = pageRoot.querySelector(':scope > [data-ui="ui.settings-page-header"]');
    if (header && header.parentElement === pageRoot) header.insertAdjacentElement('afterend', card);
    else pageRoot.prepend(card);
    void refreshStatus().then(updateCard).catch(() => {});
  }

  async function saveSettings() {
    const card = document.querySelector('[data-cherry-auto-archive="settings"]');
    if (!card || state.saving) return;
    const enabled = card.querySelector('[data-caa-enabled]').checked;
    const daysInput = card.querySelector('[data-caa-days]');
    const days = Number(daysInput.value);
    if (!Number.isInteger(days) || days < 1 || days > 3650) {
      showToast('闲置天数需为 1–3650 的整数', true);
      daysInput.focus();
      return;
    }
    state.saving = true;
    updateCard();
    try {
      const status = await api('/api/auto-archive/settings', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled, idleDays: days })
      });
      state.status = status;
      showToast('自动归档设置已保存');
    } catch (error) {
      showToast(error.message, true);
    } finally {
      state.saving = false;
      updateCard();
    }
  }

  async function runArchive() {
    if (state.running) return;
    state.running = true;
    updateCard();
    try {
      const status = await api('/api/auto-archive/run', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
      });
      state.status = status;
      showToast('检查完成：归档 ' + status.lastArchivedCount + ' 个对话'
        + (status.lastBusyCount ? '，跳过仍有活动的 ' + status.lastBusyCount + ' 个' : '') + '。');
    } catch (error) {
      showToast(error.message, true);
    } finally {
      state.running = false;
      updateCard();
    }
  }

  // ------------------------------------------------------------------
  // Topic right-click menu: exempt a conversation from auto archive
  // ------------------------------------------------------------------
  const SHIELD_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path data-caa-check-path d="m9 12 2 2 4-4" style="display:none"/></svg>';

  function topicIdFromRow(row) {
    if (!row) return null;
    const id = row.id || '';
    if (id.startsWith('resource-list-option-')) return id.slice('resource-list-option-'.length) || null;
    const option = row.closest('[id^="resource-list-option-"]');
    if (option) return option.id.slice('resource-list-option-'.length) || null;
    return null;
  }

  function isProtected(topicId) {
    return Boolean(state.status?.protectedTopicIds?.includes(topicId) || state.status?.pinnedTopicIds?.includes(topicId));
  }

  function isPinned(topicId) {
    return Boolean(state.status?.pinnedTopicIds?.includes(topicId));
  }

  function updateMenuItem(item) {
    if (!item) return;
    const topicId = item.dataset.caaTopicId || '';
    const pinnedNow = isPinned(topicId);
    const protectedNow = pinnedNow || isProtected(topicId);
    const label = item.querySelector('[data-caa-menu-label]');
    const labelText = pinnedNow ? '已保留（置顶自动）' : (protectedNow ? '取消保留此对话' : '保留此对话');
    if (label && label.textContent !== labelText) label.textContent = labelText;
    item.setAttribute('aria-checked', protectedNow ? 'true' : 'false');
    item.removeAttribute('aria-disabled');
    item.dataset.caaPinned = pinnedNow ? 'true' : 'false';
    const titleText = pinnedNow ? '置顶的对话会自动保留，取消置顶后可手动设置' : '';
    if (item.title !== titleText) item.title = titleText;
    const check = item.querySelector('[data-caa-menu-check]');
    const checkText = protectedNow ? '✓' : '';
    if (check && check.textContent !== checkText) check.textContent = checkText;
    const path = item.querySelector('[data-caa-check-path]');
    const display = protectedNow ? '' : 'none';
    if (path && path.style.display !== display) path.style.display = display;
    item.style.opacity = item.dataset.busy === 'true' ? '0.6' : (pinnedNow ? '0.72' : '');
  }

  function updateMenuItems() {
    for (const item of document.querySelectorAll('[data-cherry-auto-archive-menu]')) updateMenuItem(item);
    if (pendingTopicId) {
      for (const item of document.querySelectorAll('[data-cherry-auto-archive-menu]')) item.dataset.caaTopicId = pendingTopicId;
    }
  }

  function buildMenuItem(menu) {
    const template = menu.querySelector('[role="menuitem"]');
    if (!template) return null;
    const item = document.createElement('div');
    item.setAttribute('role', 'menuitemcheckbox');
    item.setAttribute('tabindex', '-1');
    item.setAttribute('data-cherry-auto-archive-menu', '');
    item.className = template.className;
    for (const attr of ['data-ui', 'data-slot', 'data-variant']) {
      if (template.hasAttribute(attr)) item.setAttribute(attr, template.getAttribute(attr));
    }
    item.innerHTML = '<span data-ui="ui.context-menu-item-content" class="flex min-w-0 flex-1 items-center gap-2">' +
      '<span class="flex size-3.5 shrink-0 items-center justify-center">' + SHIELD_SVG + '</span>' +
      '<span class="min-w-0 flex-1 truncate" data-caa-menu-label>保留此对话</span></span>' +
      '<span data-ui="ui.context-menu-item-content" class="ms-auto flex items-center gap-1" data-caa-menu-check></span>';
    item.addEventListener('click', onProtectClick);
    item.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); void onProtectClick(event); }
    });
    return item;
  }

  function closeTopicMenu(item) {
    const menu = item.closest('[role="menu"]');
    const target = menu || document.querySelector('[data-slot="context-menu-content"][role="menu"]');
    if (!target) return;
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true }));
  }

  async function onProtectClick(event) {
    const item = event.currentTarget;
    if (!item || item.dataset.busy === 'true') return;
    event.preventDefault();
    event.stopPropagation();
    const topicId = item.dataset.caaTopicId;
    if (!topicId) return;
    if (isPinned(topicId) || item.dataset.caaPinned === 'true') {
      showToast('置顶的对话会自动保留，取消置顶后可手动设置。');
      closeTopicMenu(item);
      return;
    }
    const nextProtected = !isProtected(topicId);
    item.dataset.busy = 'true';
    updateMenuItem(item);
    try {
      const status = await api('/api/auto-archive/protect', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topicId, protected: nextProtected })
      });
      state.status = status;
      showToast(nextProtected ? '已保留此对话，不会自动归档' : '已取消保留此对话');
      updateMenuItems();
      updateCard();
      closeTopicMenu(item);
    } catch (error) {
      item.dataset.busy = 'false';
      updateMenuItem(item);
      showToast(error.message, true);
    }
  }

  function injectTopicMenuItem() {
    if (!pendingTopicId) return;
    const menu = document.querySelector('[data-slot="context-menu-content"][role="menu"]');
    if (!menu) return;
    let item = menu.querySelector('[data-cherry-auto-archive-menu]');
    if (!item) {
      item = buildMenuItem(menu);
      if (!item) return;
      menu.append(item);
    }
    item.dataset.caaTopicId = pendingTopicId;
    item.dataset.busy = 'false';
    updateMenuItem(item);
  }

  document.addEventListener('contextmenu', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const row = target?.closest('[data-testid="topic-list-row"], [id^="resource-list-option-"]');
    const topicId = row ? topicIdFromRow(row) : null;
    pendingTopicId = topicId;
    if (!topicId) {
      for (const item of document.querySelectorAll('[data-cherry-auto-archive-menu]')) item.remove();
      return;
    }
    void refreshStatus().then(() => { updateMenuItems(); updateCard(); }).catch(() => {});
    queueMicrotask(() => { injectTopicMenuItem(); updateMenuItems(); });
    setTimeout(() => { injectTopicMenuItem(); updateMenuItems(); }, 0);
  }, true);

  document.addEventListener('pointerdown', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('[data-cherry-auto-archive-menu]')) return;
    pendingTopicId = null;
    for (const item of document.querySelectorAll('[data-cherry-auto-archive-menu]')) item.remove();
  }, true);

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    const active = document.activeElement instanceof Element ? document.activeElement : null;
    const row = active?.closest('[data-testid="topic-list-row"], [id^="resource-list-option-"]');
    pendingTopicId = row ? topicIdFromRow(row) : null;
    if (pendingTopicId) {
      void refreshStatus().then(() => { updateMenuItems(); updateCard(); }).catch(() => {});
      setTimeout(() => { injectTopicMenuItem(); updateMenuItems(); }, 0);
    }
  }, true);

  let scheduled = false;
  function scheduleSync() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      ensureSettingsCard();
      injectTopicMenuItem();
      updateMenuItems();
    });
  }

  function start() {
    ensureSettingsCard();
    void refreshStatus().then(() => { updateCard(); updateMenuItems(); }).catch(() => {});
    new MutationObserver(scheduleSync).observe(document.documentElement, { childList: true, subtree: true });
    window.addEventListener('popstate', scheduleSync);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
