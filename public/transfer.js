'use strict';
(() => {
  const labels = {
    preparing: '正在准备', creating: '正在生成备份', restoring: '正在校验并暂存恢复数据',
    upload: '正在上传至服务器', download: '正在下载至浏览器',
    'remote-upload': '正在上传至远程存储', 'remote-download': '正在从远程存储下载',
    restarting: '恢复已暂存，正在重启服务', completed: '已完成', failed: '操作失败'
  };
  const details = { preparing: '准备', copying_database: '复制数据库', copying_files: '复制附件',
    compressing: '压缩归档', extracting: '解压归档', extracted: '解压完成', validating: '校验内容',
    restoring_data: '暂存数据库及资源', restoring_database: '暂存数据库', completed: '完成' };
  let stack;

  function id() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
  }

  function bytes(n) {
    if (!Number.isFinite(n) || n < 0) return '—';
    const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
    let i = 0;
    while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
    return `${n.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
  }

  function update(view, status) {
    if (!status || status.state === 'idle') return;
    view.root.hidden = false;
    const { loaded, total, unit, phase, detail } = status;
    const known = Number.isFinite(total) && total > 0;
    const percent = known ? Math.max(0, Math.min(100, Math.floor(loaded / total * 100))) : null;
    if (percent === null) view.bar.removeAttribute('value');
    else view.bar.value = percent;
    const label = labels[phase] || '正在处理';
    const description = details[detail] && detail !== phase ? ` · ${details[detail]}` : '';
    const amount = unit === 'percent' ? '' : loaded > 0 || known ? ` · ${bytes(loaded)}${known ? ' / ' + bytes(total) : ''}` : '';
    view.text.textContent = label + description + amount + (percent === null ? '' : ` · ${percent}%`);
  }

  function overlay(title) {
    if (!stack) {
      stack = document.createElement('div');
      stack.className = 'cherry-transfer-stack';
      (document.body || document.documentElement).append(stack);
    }
    const root = document.createElement('section');
    root.className = 'cherry-transfer-card';
    const heading = document.createElement('strong'); heading.textContent = title;
    const bar = document.createElement('progress'); bar.max = 100; bar.setAttribute('aria-label', title);
    const text = document.createElement('div'); text.setAttribute('role', 'status');
    root.append(heading, bar, text);
    stack.append(root);
    const view = { root, bar, text };
    update(view, { phase: 'preparing' });
    return view;
  }

  function finish(view, message, failed = false) {
    if (!failed) view.bar.value = 100;
    else view.bar.removeAttribute('value');
    view.text.textContent = message;
    if (view.root.classList.contains('cherry-transfer-card')) setTimeout(() => view.root.remove(), failed ? 7000 : 3500);
  }

  function monitor(operation, callback) {
    let stopped = false;
    let timer;
    async function poll() {
      if (stopped) return;
      try {
        const res = await fetch('/api/backup/status?id=' + encodeURIComponent(operation), { cache: 'no-store' });
        if (res.ok) { const status = await res.json(); if (!stopped) callback(status); }
      } catch {}
      if (!stopped) timer = setTimeout(poll, 700);
    }
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }

  async function waitForRestart(view) {
    update(view, { phase: 'restarting' });
    for (let i = 0; i < 90; i++) {
      await new Promise(resolve => setTimeout(resolve, 2000));
      try {
        const health = await fetch('/healthz', { cache: 'no-store' });
        if (!health.ok) continue;
        const session = await fetch('/api/auth/session', { cache: 'no-store' });
        if (session.status === 401) {
          finish(view, '服务已重新启动，请登录核对恢复的数据。');
          location.assign('/login?next=%2F');
          return;
        }
      } catch {}
    }
    view.text.textContent = '恢复已暂存，请稍后重新打开工作台核对数据。';
  }

  function xhr(url, { method = 'GET', body, headers = {}, blob = false, upload, download } = {}) {
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open(method, url);
      request.responseType = blob ? 'blob' : 'text';
      for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value);
      if (upload) request.upload.onprogress = e => upload(e.loaded, e.lengthComputable ? e.total : null);
      if (download) request.onprogress = e => download(e.loaded, e.lengthComputable ? e.total : null);
      request.onload = () => resolve({ status: request.status, body: request.response,
        type: request.getResponseHeader('Content-Type'), disposition: request.getResponseHeader('Content-Disposition') });
      request.onerror = () => reject(new Error('网络连接中断，请检查网络后重试。'));
      request.onabort = () => reject(new Error('传输已取消。'));
      request.send(body ?? null);
    });
  }

  async function errorMessage(response, fallback) {
    const text = typeof response.body === 'string' ? response.body : await response.body?.text();
    try { return JSON.parse(text).e || fallback; } catch { return fallback; }
  }

  function save(response, fallback) {
    const extended = response.disposition?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
    let name = fallback;
    try { if (extended) name = decodeURIComponent(extended); } catch {}
    if (!extended) name = response.disposition?.match(/filename="([^"]+)"/i)?.[1] || name;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(response.body);
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  }

  window.CherryTransfer = { id, bytes, update, overlay, finish, monitor, xhr, errorMessage, save, waitForRestart };
})();
