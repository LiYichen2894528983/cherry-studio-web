'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const CATEGORY_LABELS = {
    llm: '模型服务 API Key', 'llm-auth': '服务商认证配置', 'web-search': '搜索服务 API Key',
    'file-processing': 'MinerU / 文件处理', backup: '远程备份', channel: '消息通道'
  };
  const CATEGORY_ORDER = ['llm', 'llm-auth', 'web-search', 'file-processing', 'backup', 'channel'];
  const ACTION_LABELS = { reveal: '查看真实密钥', step_up: '二级验证', step_up_lock: '立即锁定', password_set: '设置二级密码', password_change: '修改二级密码', mode_change: '切换模式' };
  const RESULT_LABELS = { ok: '成功', fail: '失败', denied: '已拒绝', locked: '已锁定', invalid: '无效请求', error: '错误' };
  const state = {
    mode: 'step-up', passwordConfigured: false, grantTtlSeconds: 300,
    grant: { active: false, expiresAt: null, method: null },
    items: [], values: new Map(), pending: null, hideTimer: null, clockTimer: null,
    filter: 'all', query: ''
  };

  async function api(path, options = {}) {
    const request = { credentials: 'same-origin', cache: 'no-store', ...options };
    if (options.body !== undefined) request.headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    const response = await fetch(path, request);
    let body = {};
    try { body = await response.json(); } catch {}
    if (!response.ok || body.ok === false) {
      const error = new Error(body.e || '请求失败');
      error.status = response.status;
      error.code = body.code || '';
      error.retryAfter = response.headers.get('Retry-After') || '';
      throw error;
    }
    return body;
  }

  function notify(text, isError = false) {
    const node = $('cred-notice');
    if (!text) { node.hidden = true; node.textContent = ''; node.classList.remove('error'); return; }
    node.hidden = false;
    node.textContent = text;
    node.classList.toggle('error', Boolean(isError));
  }

  function formatRemaining(milliseconds) {
    const seconds = Math.max(0, Math.ceil(milliseconds / 1000));
    return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  }

  function updateGrantUi() {
    const stepUp = state.mode === 'step-up';
    const active = stepUp && state.grant.active && Number(state.grant.expiresAt) > Date.now();
    $('cred-lock').hidden = !active;
    $('cred-stepup-panel').hidden = !(stepUp && state.passwordConfigured && !active);
    $('cred-grant').textContent = active ? '已解锁，剩余 ' + formatRemaining(state.grant.expiresAt - Date.now()) : '';
    if (active) {
      if (!state.clockTimer) state.clockTimer = setInterval(() => {
        if (state.grant.active && Number(state.grant.expiresAt) <= Date.now()) {
          state.grant = { active: false, expiresAt: null, method: null };
          hideAll('查看授权已过期，真实值已自动隐藏，请重新验证。');
          updateGrantUi();
        } else {
          $('cred-grant').textContent = state.grant.active ? '已解锁，剩余 ' + formatRemaining(state.grant.expiresAt - Date.now()) : '';
        }
      }, 1000);
    } else if (state.clockTimer) {
      clearInterval(state.clockTimer);
      state.clockTimer = null;
    }
  }

  function applyStatus(status) {
    if (!status || typeof status !== 'object') return;
    state.mode = status.mode === 'direct' ? 'direct' : 'step-up';
    state.passwordConfigured = status.passwordConfigured === true;
    state.grantTtlSeconds = Number(status.grantTtlSeconds) || 300;
    const grant = status.grant && typeof status.grant === 'object' ? status.grant : {};
    state.grant = { active: grant.active === true, expiresAt: Number(grant.expiresAt) || null, method: grant.method || null };
    if (state.grant.active && state.grant.expiresAt && state.grant.expiresAt <= Date.now()) state.grant = { active: false, expiresAt: null, method: null };
    const modeText = state.mode === 'direct' ? '直接显示（服务器已显式开启）' : '二次验证（默认）';
    $('cred-security-status').textContent = '当前模式：' + modeText + '；二级密码：' + (state.passwordConfigured ? '已设置' : '未设置') + '；查看授权有效期：' + Math.floor(state.grantTtlSeconds / 60) + ' 分钟。显示模式由服务器环境变量控制，页面不能自行降级。';
    $('cred-ttl-label').textContent = Math.max(1, Math.round(state.grantTtlSeconds / 60)) + ' 分钟';
    const passwordConfigured = state.passwordConfigured;
    $('cred-password-help').textContent = passwordConfigured ? '二级密码已设置。修改需要同时验证登录密码和当前二级密码；修改后所有临时授权立即失效。' : '尚未设置二级密码。设置后，每次查看真实密钥前需要先验证；忘记时只能由服务器管理员在运维侧重置。';
    $('cred-current-password-row').hidden = !passwordConfigured;
    $('cred-current-password').required = passwordConfigured;
    $('cred-password-submit').textContent = passwordConfigured ? '修改二级密码' : '设置二级密码';
    updateGrantUi();
  }

  function clearSecretState() {
    state.values.clear();
    if (state.hideTimer) { clearTimeout(state.hideTimer); state.hideTimer = null; }
  }

  function hideAll(message) {
    const had = state.values.size > 0;
    clearSecretState();
    renderList();
    if (had && message) notify(message);
  }

  function resetHideTimer() {
    if (!state.values.size) return;
    if (state.hideTimer) clearTimeout(state.hideTimer);
    state.hideTimer = setTimeout(() => hideAll('30 秒无操作，真实值已自动隐藏。'), 30_000);
  }

  async function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try { await navigator.clipboard.writeText(text); return; } catch {}
    }
    const field = document.createElement('textarea');
    const previous = document.activeElement;
    const dialog = typeof previous?.closest === 'function' ? previous.closest('[role="dialog"], [role="alertdialog"], [aria-modal="true"]') : null;
    field.value = String(text);
    field.style.cssText = 'position:fixed;left:0;top:0;opacity:0;pointer-events:none';
    field.setAttribute('readonly', '');
    (dialog || document.body).append(field);
    try {
      field.focus({ preventScroll: true });
      field.select();
      field.setSelectionRange(0, field.value.length);
      if (!document.execCommand('copy')) throw new Error('复制失败');
    } finally {
      field.remove();
      previous?.focus?.({ preventScroll: true });
    }
  }

  async function reveal(item, action) {
    try {
      const result = await api('/api/credentials/reveal', { method: 'POST', body: JSON.stringify({ items: [item.ref] }) });
      const value = result.items?.[0]?.value;
      if (typeof value !== 'string' || !value) throw new Error('未读取到真实值');
      if (result.expiresAt) state.grant = { active: true, expiresAt: Number(result.expiresAt), method: result.method || 'password' };
      const wasShown = state.values.has(item.id);
      if (action === 'copy') {
        await copyText(value);
        if (wasShown) state.values.set(item.id, value);
        notify(wasShown ? '已复制到剪贴板。' : '已复制到剪贴板（真实值未在页面显示）。');
      } else {
        state.values.set(item.id, value);
        notify('已显示真实值；30 秒无操作、窗口失焦或页面隐藏后会自动隐藏。');
      }
      resetHideTimer();
      renderList();
      updateGrantUi();
    } catch (error) {
      if (error.code === 'STEP_UP_REQUIRED') {
        state.pending = { item, action };
        state.grant = { active: false, expiresAt: null, method: null };
        updateGrantUi();
        notify('请先完成二级验证。', false);
        $('cred-stepup-password').focus();
        return;
      }
      if (error.code === 'SETUP_REQUIRED') {
        state.pending = { item, action };
        notify('请先设置二级密码。', false);
        $('cred-new-password').focus();
        return;
      }
      if (error.code === 'HTTPS_REQUIRED') { notify('真实密钥查看仅支持 HTTPS，请通过 HTTPS 地址访问。', true); return; }
      notify(error.message || '操作失败', true);
    }
  }

  function button(text, type, onClick, className = '') {
    const b = document.createElement('button');
    b.type = type;
    b.textContent = text;
    if (className) b.className = className;
    b.addEventListener('click', onClick);
    return b;
  }

  function categoryOf(item) { return CATEGORY_ORDER.includes(item.category) ? item.category : 'other'; }
  function normalizedQuery() { return String(state.query || '').trim().toLowerCase(); }
  function itemMatchesQuery(item, query) {
    if (!query) return true;
    const haystack = [item.ownerName, item.label, item.field, item.key, item.source, item.category, CATEGORY_LABELS[item.category] || '', item.providerId, item.processorId, item.channelId]
      .filter((value) => value !== undefined && value !== null).join(' ').toLowerCase();
    return query.split(/\s+/).filter(Boolean).every((part) => haystack.includes(part));
  }
  function queryItems() {
    const query = normalizedQuery();
    return state.items.filter((item) => itemMatchesQuery(item, query));
  }
  function renderFilters(items) {
    const container = $('cred-category-filters');
    container.textContent = '';
    const counts = new Map();
    for (const item of items) { const category = categoryOf(item); counts.set(category, (counts.get(category) || 0) + 1); }
    const make = (id, label, count) => {
      const filter = button(label + ' ' + count, 'button', () => { state.filter = id; renderFilters(queryItems()); renderList(); }, 'cred-filter');
      filter.dataset.filter = id;
      filter.setAttribute('data-active', state.filter === id ? 'true' : 'false');
      filter.setAttribute('aria-pressed', state.filter === id ? 'true' : 'false');
      container.appendChild(filter);
    };
    make('all', '全部', items.length);
    for (const category of [...CATEGORY_ORDER, 'other']) {
      if (!counts.get(category)) continue;
      make(category, CATEGORY_LABELS[category] || '其他凭据', counts.get(category));
    }
  }

  function renderList() {
    const list = $('cred-list');
    list.textContent = '';
    const matching = queryItems();
    if (state.filter !== 'all' && !matching.some((item) => categoryOf(item) === state.filter)) state.filter = 'all';
    renderFilters(matching);
    const count = $('cred-list-count');
    if (!state.items.length) {
      count.textContent = '';
      const empty = document.createElement('div'); empty.className = 'cred-empty'; empty.textContent = '没有可查看的凭据。'; list.appendChild(empty); return;
    }
    const visible = matching.filter((item) => state.filter === 'all' || categoryOf(item) === state.filter);
    count.textContent = normalizedQuery() || state.filter !== 'all' ? `显示 ${visible.length} / 共 ${state.items.length} 项` : `共 ${state.items.length} 项`;
    if (!visible.length) {
      const empty = document.createElement('div'); empty.className = 'cred-empty'; empty.textContent = '没有匹配的凭据。'; list.appendChild(empty); return;
    }
    const groups = new Map();
    for (const item of visible) {
      const category = categoryOf(item);
      if (!groups.has(category)) groups.set(category, []);
      groups.get(category).push(item);
    }
    const categories = [...CATEGORY_ORDER, ...groups.keys()].filter((value, index, all) => all.indexOf(value) === index && groups.has(value));
    for (const category of categories) {
      const heading = document.createElement('div'); heading.className = 'cred-category'; heading.textContent = CATEGORY_LABELS[category] || '其他凭据'; list.appendChild(heading);
      for (const item of groups.get(category)) {
        const card = document.createElement('article'); card.className = 'cred-item'; card.dataset.id = item.id;
        const head = document.createElement('div'); head.className = 'cred-item-head';
        const owner = document.createElement('span'); owner.className = 'cred-item-owner'; owner.textContent = item.ownerName || '';
        const label = document.createElement('span'); label.className = 'cred-item-label'; label.textContent = item.label || '';
        head.append(owner, label);
        if (item.source === 'provider-api-key') { const badge = document.createElement('span'); badge.className = 'cred-item-badge'; badge.textContent = item.enabled ? '已启用' : '已停用'; head.appendChild(badge); }
        card.appendChild(head);
        const valueBox = document.createElement('div'); valueBox.className = 'cred-item-value';
        const shown = state.values.get(item.id);
        const content = document.createElement('code');
        if (typeof shown === 'string') { content.textContent = shown; content.className = 'revealed'; }
        else { content.className = 'mask'; content.textContent = '••••••••'; }
        valueBox.appendChild(content); card.appendChild(valueBox);
        const actions = document.createElement('div'); actions.className = 'cred-item-actions';
        if (typeof shown === 'string') actions.appendChild(button('隐藏', 'button', () => { state.values.delete(item.id); if (!state.values.size) clearSecretState(); notify('已隐藏该真实值。'); renderList(); }));
        else actions.appendChild(button('显示', 'button', () => { void reveal(item, 'show'); }));
        actions.appendChild(button('复制', 'button', () => { void reveal(item, 'copy'); }));
        card.appendChild(actions);
        list.appendChild(card);
      }
    }
  }

  async function refreshStatus() {
    const status = await api('/api/credentials/security');
    applyStatus(status);
  }

  async function loadItems() {
    $('cred-list').textContent = '正在读取凭据列表…';
    try {
      const result = await api('/api/credentials/items');
      state.items = Array.isArray(result.items) ? result.items : [];
      applyStatus(result.status || await api('/api/credentials/security'));
      renderList();
      await loadAudit();
    } catch (error) {
      state.items = [];
      $('cred-list').textContent = '';
      const empty = document.createElement('div'); empty.className = 'cred-empty'; empty.textContent = '无法读取凭据列表。'; $('cred-list').appendChild(empty);
      $('cred-security-status').textContent = '无法读取安全状态：' + (error.message || '请求失败');
      notify(error.code === 'HTTPS_REQUIRED' ? '真实密钥查看仅支持 HTTPS，请通过 HTTPS 地址访问。' : (error.message || '无法读取凭据列表'), true);
    }
  }

  async function loadAudit() {
    const list = $('cred-audit');
    list.textContent = '';
    try {
      const result = await api('/api/credentials/audit?limit=20');
      const entries = Array.isArray(result.entries) ? result.entries : [];
      if (!entries.length) { const li = document.createElement('li'); li.textContent = '暂无审计记录。'; list.appendChild(li); return; }
      for (const entry of entries.slice().reverse()) {
        const li = document.createElement('li');
        const when = entry.at ? new Date(entry.at).toLocaleString('zh-CN') : '';
        const parts = [when, ACTION_LABELS[entry.action] || entry.action || '操作', RESULT_LABELS[entry.result] || entry.result || ''];
        if (entry.source) parts.push(entry.source);
        if (entry.credentialId) parts.push(entry.credentialId);
        if (entry.method) parts.push(entry.method);
        li.textContent = parts.filter(Boolean).join(' · ');
        list.appendChild(li);
      }
    } catch (error) {
      const li = document.createElement('li'); li.textContent = '无法读取审计记录：' + (error.message || '请求失败'); list.appendChild(li);
    }
  }

  async function submitPassword(event) {
    event.preventDefault();
    const loginPassword = $('cred-login-password').value;
    const currentPassword = $('cred-current-password').value;
    const newPassword = $('cred-new-password').value;
    const confirmation = $('cred-confirm-password').value;
    if (newPassword !== confirmation) { notify('两次输入的新二级密码不一致。', true); return; }
    const submit = $('cred-password-submit');
    submit.disabled = true;
    try {
      const body = { loginPassword, newPassword, ...(state.passwordConfigured ? { currentPassword } : {}) };
      await api('/api/credentials/security/password', { method: 'POST', body: JSON.stringify(body) });
      for (const id of ['cred-login-password', 'cred-current-password', 'cred-new-password', 'cred-confirm-password']) $(id).value = '';
      state.passwordConfigured = true;
      state.grant = { active: false, expiresAt: null, method: null };
      hideAll();
      await refreshStatus();
      notify('二级密码已设置或修改，请重新验证后再查看真实密钥。');
    } catch (error) {
      notify(error.message || '设置二级密码失败', true);
    } finally { submit.disabled = false; }
  }

  async function submitStepUp(event) {
    event.preventDefault();
    const input = $('cred-stepup-password');
    const password = input.value;
    input.value = '';
    const submit = $('cred-stepup-submit');
    submit.disabled = true;
    $('cred-stepup-state').textContent = '正在验证…';
    try {
      const result = await api('/api/credentials/step-up/password', { method: 'POST', body: JSON.stringify({ password }) });
      state.grant = { active: true, expiresAt: Number(result.expiresAt), method: 'password' };
      $('cred-stepup-state').textContent = '';
      const pending = state.pending; state.pending = null;
      updateGrantUi();
      if (pending) await reveal(pending.item, pending.action);
      else notify('二次验证成功，可以在有效期内查看或复制真实密钥。');
    } catch (error) {
      state.grant = { active: false, expiresAt: null, method: null };
      updateGrantUi();
      const retry = error.retryAfter ? ' 请在 ' + error.retryAfter + ' 秒后重试。' : '';
      $('cred-stepup-state').textContent = (error.message || '验证失败') + retry;
    } finally { submit.disabled = false; }
  }

  async function lockNow() {
    try {
      await api('/api/credentials/step-up/lock', { method: 'POST', body: '{}' });
      state.pending = null;
      state.grant = { active: false, expiresAt: null, method: null };
      hideAll();
      updateGrantUi();
      notify('已立即锁定，所有真实值已隐藏。');
    } catch (error) { notify(error.message || '锁定失败', true); }
  }

  $('cred-password-form').addEventListener('submit', submitPassword);
  $('cred-stepup-form').addEventListener('submit', submitStepUp);
  $('cred-lock').addEventListener('click', lockNow);
  $('cred-refresh').addEventListener('click', () => { hideAll(); void loadItems(); void refreshStatus().catch(() => {}); });
  $('cred-audit-refresh').addEventListener('click', () => void loadAudit());
  $('cred-search').addEventListener('input', (event) => { state.query = event.target.value; state.filter = 'all'; renderList(); });
  document.addEventListener('pointerdown', () => { if (state.values.size) resetHideTimer(); }, true);
  document.addEventListener('keydown', () => { if (state.values.size) resetHideTimer(); }, true);
  window.addEventListener('blur', () => hideAll('窗口失去焦点，真实值已自动隐藏。'));
  document.addEventListener('visibilitychange', () => { if (document.hidden) hideAll('页面已隐藏，真实值已自动隐藏。'); });
  window.addEventListener('pagehide', () => clearSecretState());
  void loadItems();
})();
