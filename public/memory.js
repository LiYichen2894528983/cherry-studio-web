'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  let pages = [];
  let selected = null;
  let saving = false;
  let enabled = null;
  async function api(url, body) {
    const options = body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
    const res = await fetch(url, options);
    if (res.status === 401) { location.assign('/login?next=%2Fmemory'); throw new Error('请先登录'); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) throw new Error(data.e || data.error?.message || '请求失败');
    return data;
  }
  function line(parent, text, className) { const el = document.createElement('div'); if (className) el.className = className; el.textContent = text; parent.append(el); return el; }
  const statusName = { done: '已记住', noop: '无需写入', failed: '提炼失败', skipped: '已跳过', queued: '排队中', running: '提炼中' };
  function renderStatus(status) {
    const root = $('memory-status'); root.replaceChildren();
    line(root, `对话记忆：${status.enabled ? '已开启' : '已关闭'}`);
    line(root, `存储目录：${status.dir}`);
    line(root, `快速模型：${status.quickModel || '未配置'}${status.quickModelError ? '（' + status.quickModelError + '）' : ''}`);
    const run = status.lastRun;
    if (!run) line(root, '最近提炼：尚无记录');
    else {
      const parts = [`最近提炼：${statusName[run.status] || run.status || '未知'}`];
      if (run.modelId) parts.push(`模型 ${run.modelId}`);
      if (Number.isFinite(run.durationMs)) parts.push(`耗时 ${run.durationMs} ms`);
      if (run.finishedAt) parts.push(new Date(run.finishedAt).toLocaleString('zh-CN', { hour12: false }));
      line(root, parts.join(' · '));
      if (Array.isArray(run.changes) && run.changes.length) line(root, '本次变更：' + run.changes.map(c => `${c.kind || c.op} ${c.path}`).join('；'));
      if (run.error) line(root, '错误：' + run.error, 'error');
    }
    if (status.lastInjection) {
      const pagesText = (status.lastInjection.pages || []).map(p => p.title || p.path).join('、') || '未命中相关页';
      line(root, `最近模型注入：boot ${status.lastInjection.bootChars} 字符 + 检索 ${status.lastInjection.retrievalChars} 字符；相关页：${pagesText}`);
    } else line(root, '最近模型注入：尚无记录');
    enabled = status.enabled === true;
    const toggle = $('memory-toggle');
    toggle.disabled = false;
    toggle.textContent = enabled ? '关闭对话记忆' : '开启对话记忆';
    toggle.className = enabled ? '' : 'primary';
  }
  async function loadStatus() {
    try { renderStatus(await api('/api/memory')); }
    catch (error) { const root = $('memory-status'); root.replaceChildren(); line(root, error.message, 'error'); if (enabled !== null) $('memory-toggle').disabled = false; }
  }
  function renderPages() {
    const list = $('memory-pages'); list.replaceChildren();
    $('memory-count').textContent = `共 ${pages.length} 页`;
    if (!pages.length) { const li = document.createElement('li'); li.textContent = '没有匹配的记忆页面'; li.style.padding = '12px'; list.append(li); return; }
    for (const page of pages) {
      const li = document.createElement('li');
      const button = document.createElement('button'); button.type = 'button'; button.className = 'memory-page-button' + (page.path === selected?.path ? ' active' : '');
      const title = document.createElement('strong'); title.textContent = page.title;
      const meta = document.createElement('small'); meta.textContent = `${page.path}${page.meta ? ' · 元记忆' : ''} · ${page.summary || '无摘要'}`;
      button.append(title, meta); button.addEventListener('click', () => { void openPage(page.path); });
      li.append(button); list.append(li);
    }
  }
  async function loadPages(query) {
    try { pages = (await api('/api/memory/pages?q=' + encodeURIComponent(query || ''))).pages || []; renderPages(); }
    catch (error) { $('memory-count').textContent = error.message; }
  }
  async function openPage(path) {
    try {
      const data = await api('/api/memory/page?path=' + encodeURIComponent(path));
      selected = pages.find(p => p.path === data.path) || { path: data.path, title: data.path, editable: false, deletable: false };
      $('memory-editor-title').textContent = selected.title || data.path;
      $('memory-editor-meta').textContent = `${data.path}${selected.deletable ? '' : ' · 元记忆仅可编辑，不可删除'}`;
      $('memory-content').value = data.text;
      $('memory-save').disabled = false;
      $('memory-delete').disabled = !selected.deletable;
      $('memory-editor-state').textContent = '';
      renderPages();
    } catch (error) { $('memory-editor-state').textContent = error.message; }
  }
  async function savePage() {
    if (!selected || saving) return;
    saving = true; $('memory-save').disabled = true; $('memory-editor-state').textContent = '正在保存…';
    try {
      const result = await api('/api/memory/page', { path: selected.path, content: $('memory-content').value });
      $('memory-editor-state').textContent = result.changed ? '已保存。' : '内容没有变化。';
      await loadPages($('memory-search').value); await loadStatus();
      const page = pages.find(p => p.path === selected.path); if (page) selected = page;
    } catch (error) { $('memory-editor-state').textContent = '保存失败：' + error.message; }
    finally { saving = false; $('memory-save').disabled = false; }
  }
  async function deletePage() {
    if (!selected?.deletable) return;
    if (!confirm(`删除记忆页 ${selected.path}？索引和日志会同步更新，此操作不可撤销。`)) return;
    $('memory-delete').disabled = true; $('memory-editor-state').textContent = '正在删除…';
    try {
      await api('/api/memory/delete', { path: selected.path });
      selected = null; $('memory-content').value = ''; $('memory-editor-title').textContent = '选择一页查看或编辑'; $('memory-editor-meta').textContent = '页面已删除。';
      $('memory-editor-state').textContent = '已删除。'; $('memory-save').disabled = true; $('memory-delete').disabled = true;
      await loadPages($('memory-search').value); await loadStatus();
    } catch (error) { $('memory-editor-state').textContent = '删除失败：' + error.message; $('memory-delete').disabled = false; }
  }
  $('memory-search-button').addEventListener('click', () => { void loadPages($('memory-search').value); });
  $('memory-search').addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); void loadPages($('memory-search').value); } });
  $('memory-refresh').addEventListener('click', () => { void loadPages($('memory-search').value); void loadStatus(); });
  $('memory-save').addEventListener('click', () => { void savePage(); });
  $('memory-delete').addEventListener('click', () => { void deletePage(); });
  $('memory-toggle').addEventListener('click', async () => {
    if (enabled === null) return;
    const button = $('memory-toggle'); const state = $('memory-toggle-state');
    button.disabled = true; state.textContent = '正在保存…';
    try {
      const result = await api('/api/memory/settings', { enabled: !enabled });
      state.textContent = result.enabled ? '已开启对话记忆。' : '已关闭对话记忆。';
      await loadStatus();
    } catch (error) { state.textContent = '保存失败：' + error.message; button.disabled = false; }
  });
  void loadStatus(); void loadPages('');
  setInterval(() => { if (document.visibilityState === 'visible' && !saving) void loadStatus(); }, 2500);
})();
