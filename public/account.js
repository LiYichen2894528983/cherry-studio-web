'use strict';
const get = (id) => document.getElementById(id);

async function request(url, body) {
  const options = body === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  };
  const res = await fetch(url, options);
  if (res.status === 401) location.assign('/login?next=%2Faccount');
  const value = await res.json();
  if (!res.ok) throw new Error(value.e || '请求失败');
  return value;
}

async function refresh(force = false, fill = false) {
  get('refresh').disabled = true;
  get('version-state').textContent = '正在查询…';
  try {
    const status = await request('/api/version' + (force ? '?refresh=1' : ''));
    get('baseline').textContent = status.baseline;
    get('latest').textContent = status.latest || '暂不可用';
    get('web-version').textContent = status.web;
    get('available').textContent = status.available || '暂无已发布版本';
    get('version-state').textContent = status.message;
    const release = get('release');
    release.hidden = !status.notes;
    if (status.notes) release.href = status.notes;
    if (fill) {
      get('release-url').value = status.settings.releaseUrl;
      get('source-url').value = status.settings.sourceUrl;
    }
  } catch (error) {
    get('version-state').textContent = error.message;
  } finally {
    get('refresh').disabled = false;
  }
}

async function update(test) {
  const form = get('sources');
  const body = { ...Object.fromEntries(new FormData(form)), test };
  const controls = Array.from(form.querySelectorAll('button'));
  for (const control of controls) control.disabled = true;
  const state = get('source-state');
  state.textContent = test ? '正在测试…' : '正在保存…';
  try {
    const result = await request('/api/version/settings', body);
    state.textContent = test ? '检测接口与源码下载地址可访问。版本 ' + result.tag : '已保存。';
    if (!test) await refresh(true);
  } catch (error) {
    state.textContent = error.message;
  } finally {
    for (const control of controls) control.disabled = false;
  }
}

get('refresh').addEventListener('click', () => refresh(true));
get('test-sources').addEventListener('click', () => update(true));
get('sources').addEventListener('submit', (event) => { event.preventDefault(); void update(false); });
function formatAutoArchiveStatus(status) {
  const when = (value) => value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '';
  const parts = [];
  parts.push(status.enabled ? '已开启：每小时检查一次' + (status.nextRunAt ? '，下次检查约在 ' + when(status.nextRunAt) : '') + '。' : '已关闭自动归档。');
  if (status.running) parts.push('正在检查并归档…');
  if (status.lastRunAt) {
    const run = '上次检查：' + when(status.lastRunAt) + '，归档 ' + status.lastArchivedCount + ' 个';
    const skipped = [];
    if (status.lastBusyCount) skipped.push('仍有活动 ' + status.lastBusyCount + ' 个');
    if (status.lastFailedCount) skipped.push('失败 ' + status.lastFailedCount + ' 个');
    parts.push(run + (skipped.length ? '（' + skipped.join('，') + '）' : '') + '。');
  } else {
    parts.push('尚未执行过检查。');
  }
  parts.push('已保留 ' + status.protectedCount + ' 个对话（置顶自动 ' + (status.pinnedAutoProtectedCount ?? 0) +
    ' 个，手动设置 ' + (status.manualProtectedCount ?? 0) + ' 个；置顶对话自动保留，其余可在对话右键菜单中切换）。');
  if (status.lastError) parts.push('最近错误：' + status.lastError + '。');
  return parts.join(' ');
}
function applyAutoArchive(status) {
  get('auto-archive-enabled').checked = status.enabled;
  if (document.activeElement !== get('auto-archive-days')) get('auto-archive-days').value = status.idleDays;
  if (!status.running) get('auto-archive-run').textContent = '立即检查并归档';
  get('auto-archive-state').textContent = formatAutoArchiveStatus(status);
}
async function loadAutoArchive() {
  try { applyAutoArchive(await request('/api/auto-archive')); }
  catch (error) { get('auto-archive-state').textContent = error.message; }
}
const autoArchiveForm = get('auto-archive');
const autoArchiveRun = get('auto-archive-run');
autoArchiveForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!autoArchiveForm.reportValidity()) return;
  const state = get('auto-archive-state');
  const controls = Array.from(autoArchiveForm.querySelectorAll('button,input'));
  for (const control of controls) control.disabled = true;
  state.textContent = '正在保存…';
  try {
    const status = await request('/api/auto-archive/settings', {
      enabled: get('auto-archive-enabled').checked,
      idleDays: Number(get('auto-archive-days').value)
    });
    applyAutoArchive(status);
  } catch (error) { state.textContent = error.message; }
  finally { for (const control of controls) control.disabled = false; }
});
autoArchiveRun.addEventListener('click', async () => {
  const state = get('auto-archive-state');
  autoArchiveRun.disabled = true;
  autoArchiveRun.textContent = '正在检查并归档…';
  try {
    const status = await request('/api/auto-archive/run', {});
    applyAutoArchive(status);
  } catch (error) {
    state.textContent = error.message;
    autoArchiveRun.textContent = '立即检查并归档';
  } finally { autoArchiveRun.disabled = false; }
});
void loadAutoArchive();

const memoryForm = get('memory-settings');
const memoryEnabled = get('memory-enabled');
async function loadMemory() {
  try {
    const status = await request('/api/memory');
    memoryEnabled.checked = status.enabled === true;
    get('memory-settings-state').textContent = status.enabled
      ? '当前已开启。每轮普通对话完成后会异步使用快速模型提炼记忆。'
      : '当前已关闭。不会注入记忆，也不会调用快速模型。';
  } catch (error) { get('memory-settings-state').textContent = error.message; }
}
memoryForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const controls = Array.from(memoryForm.querySelectorAll('button,input'));
  for (const control of controls) control.disabled = true;
  get('memory-settings-state').textContent = '正在保存…';
  try {
    const result = await request('/api/memory/settings', { enabled: memoryEnabled.checked });
    memoryEnabled.checked = result.enabled === true;
    get('memory-settings-state').textContent = result.enabled ? '已开启对话记忆。' : '已关闭对话记忆；不会注入记忆或调用快速模型。';
  } catch (error) { get('memory-settings-state').textContent = error.message; }
  finally { for (const control of controls) control.disabled = false; }
});
void loadMemory();

const transfer = window.CherryTransfer;
const exportView = { root: get('export-progress'), bar: get('export-bar'), text: get('export-state') };
const restoreView = { root: get('restore-progress'), bar: get('restore-bar'), text: get('backup-state') };
const backupButtons = [get('backup-export'), get('backup-restore')].map(form => form.querySelector('button[type="submit"]'));
function disableBackup(disabled) { for (const button of backupButtons) button.disabled = disabled; }

get('backup-export').addEventListener('submit', async (event) => {
  event.preventDefault();
  const operation = transfer.id();
  disableBackup(true);
  transfer.update(exportView, { phase: 'preparing' });
  const stop = transfer.monitor(operation, status => { if (status.phase !== 'download') transfer.update(exportView, status); });
  try {
    const response = await transfer.xhr('/api/backup/export?id=' + operation, {
      method: 'POST', blob: true,
      download: (loaded, total) => transfer.update(exportView, { phase: 'download', loaded, total })
    });
    if (response.status === 401) return location.assign('/login?next=%2Faccount');
    if (response.status !== 200 || !response.type?.includes('application/zip')) throw new Error(await transfer.errorMessage(response, '备份下载失败'));
    transfer.save(response, 'cherry-studio.zip');
    transfer.finish(exportView, '备份已下载。');
  } catch (error) { transfer.finish(exportView, error.message, true); }
  finally { stop(); disableBackup(false); }
});

get('backup-restore').addEventListener('submit', async (event) => {
  event.preventDefault();
  const file = get('backup-file').files[0];
  if (!file || !window.confirm('恢复备份会替换当前数据并重启服务。继续恢复？')) return;
  const operation = transfer.id();
  disableBackup(true);
  transfer.update(restoreView, { phase: 'upload', loaded: 0, total: file.size });
  const stop = transfer.monitor(operation, status => { if (status.phase !== 'upload') transfer.update(restoreView, status); });
  try {
    const response = await transfer.xhr('/api/backup/restore?id=' + operation, {
      method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: file,
      upload: (loaded, total) => transfer.update(restoreView, { phase: 'upload', loaded, total: total || file.size })
    });
    if (response.status === 401) return location.assign('/login?next=%2Faccount');
    if (response.status !== 202) throw new Error(await transfer.errorMessage(response, '恢复请求失败，请核对服务及备份文件。'));
    stop();
    transfer.update(restoreView, { phase: 'restarting' });
    await transfer.waitForRestart(restoreView);
  } catch (error) { transfer.finish(restoreView, error.message, true); }
  finally { stop(); disableBackup(false); }
});
void refresh(false, true);
