'use strict';
(() => {
  const versions = /* WEB_VERSIONS */ {};
  // Phones and coarse-pointer tablets use the off-canvas sidebar. Keep this
  // query in sync with the `.cherry-mobile-ui` rules in workspace.css.
  const mobileUiQuery = window.matchMedia('(max-width: 640px), (hover: none) and (pointer: coarse) and (max-width: 1099px)');
  const syncMobileUiClass = () => document.documentElement.classList.toggle('cherry-mobile-ui', mobileUiQuery.matches);
  syncMobileUiClass();
  const handlers = new Map();
  const pendingFiles = new Map();
  const browserFiles = new WeakMap();
  const saveStreams = new Map();
  const temporaryPrefix = '/__cherry_browser_file__/';
  // The Electron build gets hundreds of preference reads over cheap in-process
  // IPC. On Web every IPC call is an HTTP /api/rpc round-trip, so a single
  // startup read would otherwise storm the HTTP/1.1 connection pool. Cache the
  // bulk preference snapshot from preference:get-all and keep it current on
  // writes/events. Unknown keys still fall through to the normal RPC path.
  let preferenceSnapshot = null;
  let preferenceSnapshotPromise = null;
  function cachePreferenceSnapshot(values) {
    if (values && typeof values === 'object' && !Array.isArray(values)) {
      preferenceSnapshot = new Map(Object.entries(values));
    }
  }
  function invalidatePreferenceSnapshot(keys) {
    if (!preferenceSnapshot) return;
    for (const key of keys) preferenceSnapshot.delete(key);
  }
  const uuid = () => {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
  };
  if (!crypto.randomUUID) Object.defineProperty(crypto, 'randomUUID', { value: uuid });
  const client = uuid();

  function pack(value) {
    if (value === undefined) return { __u: 1 };
    if (typeof value === 'bigint') return { __big: String(value) };
    if (typeof value === 'number' && !Number.isFinite(value)) return { __n: String(value) };
    if (value === null || typeof value !== 'object') return value;
    if (value instanceof Date) return { __date: value.toISOString() };
    if (ArrayBuffer.isView(value)) value = value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
    if (value instanceof ArrayBuffer) {
      const bytes = new Uint8Array(value);
      const chunks = [];
      for (let offset = 0; offset < bytes.byteLength; offset += 8192) chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 8192)));
      return { __b64: btoa(chunks.join('')) };
    }
    if (Array.isArray(value)) return value.map(pack);
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, pack(item)]));
  }

  function unpack(value) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(unpack);
    if (Object.keys(value).length === 1) {
      if (value.__u === 1) return undefined;
      if (typeof value.__big === 'string') return BigInt(value.__big);
      if (typeof value.__date === 'string') return new Date(value.__date);
      if (typeof value.__n === 'string') return Number(value.__n);
      if (typeof value.__b64 === 'string') return Uint8Array.from(atob(value.__b64), (char) => char.charCodeAt(0));
    }
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, unpack(item)]));
  }

  function login() {
    location.replace('/login?next=' + encodeURIComponent(location.pathname + location.search + location.hash));
  }

  async function json(url, options) {
    const response = await fetch(url, options);
    if (response.status === 401) login();
    const result = await response.json();
    if (!response.ok || result.ok === false) throw new Error(result.e || '请求失败');
    return result;
  }

  const transfer = new Proxy({}, {
    get(_target, key) {
      const current = window.CherryTransfer;
      const value = current?.[key];
      return typeof value === 'function' ? value.bind(current) : value;
    }
  });
  const remoteTransfers = new Set(['backup:backupToS3', 'backup:restoreFromS3', 'backup:backupToWebdav', 'backup:restoreFromWebdav']);

  async function rpc(ch, args) {
    const operation = uuid();
    const body = JSON.stringify({ id: operation, client, ch, args: pack(args) });
    const options = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body };
    const remote = remoteTransfers.has(ch);
    const restoring = remote && ch.includes('restore');
    const view = remote ? transfer.overlay(restoring ? '远程备份恢复' : '远程存储备份') : null;
    const stop = view && transfer.monitor(operation, status => transfer.update(view, status));
    try {
      let result;
      try { result = await json('/api/rpc', options); }
      catch (error) {
        if (!(error instanceof TypeError)) throw error;
        result = await json('/api/rpc', options);
      }
      if (view) {
        if (restoring) {
          stop();
          void transfer.waitForRestart(view);
        } else if (unpack(result.v)?.result === false) transfer.finish(view, '远程备份失败。', true);
        else transfer.finish(view, '远程备份上传完成。');
      }
      return unpack(result.v);
    } catch (error) {
      if (view) transfer.finish(view, error.message, true);
      throw error;
    } finally { if (stop) stop(); }
  }

  async function upload(bytes, name) {
    const view = transfer.overlay('上传附件 · ' + name);
    const size = bytes.size ?? bytes.byteLength ?? (typeof bytes === 'string' ? new Blob([bytes]).size : 0);
    transfer.update(view, { phase: 'upload', loaded: 0, total: size });
    try {
      const response = await transfer.xhr('/api/files?name=' + encodeURIComponent(name), { method: 'POST', body: bytes,
        upload: (loaded, total) => transfer.update(view, { phase: 'upload', loaded, total: total || size }) });
      if (response.status === 401) login();
      if (response.status !== 201) throw new Error(await transfer.errorMessage(response, '上传附件失败'));
      const result = JSON.parse(response.body);
      const metadata = await rpc('web:file-get', [result.id]);
      transfer.finish(view, '附件上传完成。');
      return metadata;
    } catch (error) { transfer.finish(view, error.message, true); throw error; }
  }

  async function downloadAttachment(address) {
    const target = new URL(address, location.origin);
    const name = target.searchParams.get('name') || '附件';
    const view = transfer.overlay('下载附件 · ' + name);
    try {
      const response = await transfer.xhr(target.pathname + target.search, { blob: true,
        download: (loaded, total) => transfer.update(view, { phase: 'download', loaded, total }) });
      if (response.status === 401) login();
      if (response.status !== 200) throw new Error(await transfer.errorMessage(response, '下载附件失败'));
      transfer.save(response, name);
      transfer.finish(view, '附件下载完成。');
    } catch (error) { transfer.finish(view, error.message, true); }
  }

  function chooseFiles(options) {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.hidden = true;
      input.multiple = options?.properties?.includes('multiSelections') || false;
      if (!options?.filters?.some((filter) => filter.extensions?.includes('*'))) {
        input.accept = (options?.filters || []).flatMap((filter) => filter.extensions || []).map((extension) => '.' + extension).join(',');
      }
      const finish = () => { resolve(Array.from(input.files)); input.remove(); };
      input.onchange = finish;
      input.oncancel = finish;
      document.body.append(input);
      input.click();
    });
  }

  function temporary(name, file) {
    const target = temporaryPrefix + uuid() + '/' + String(name || 'attachment').split(/[\\/]/).pop();
    pendingFiles.set(target, { name: String(name || 'attachment').split(/[\\/]/).pop(), file });
    if (pendingFiles.size > 256) pendingFiles.delete(pendingFiles.keys().next().value);
    return target;
  }

  function getPathForFile(file) {
    if (!(file instanceof File)) return '';
    if (!browserFiles.has(file)) browserFiles.set(file, temporary(file.name, file));
    return browserFiles.get(file);
  }

  async function getTemporary(target, bytes) {
    const pending = pendingFiles.get(target);
    if (!pending) throw new Error('附件已失效，请重新选择');
    if (!pending.uploaded) {
      if (!bytes && !pending.file) throw new Error('附件内容尚未写入');
      pending.uploaded = upload(bytes || pending.file, pending.name).then((metadata) => {
        pending.uploadedPath = metadata?.path;
        return metadata;
      }).catch((error) => {
        pending.uploaded = undefined;
        throw error;
      });
    }
    return pending.uploaded;
  }

  function localAttachmentUrl(value, name = '', inline = false) {
    if (typeof value !== 'string' || !/^(?:file|cherry-media):/i.test(value)) return null;
    try {
      const decoded = decodeURIComponent(new URL(value).pathname);
      // Pasted/dropped images keep their synthetic browser path in the
      // composer token even after getTemporary() has uploaded them. Resolve
      // that path to the real staged file so preview cards/dialogs do not try
      // to load the browser-forbidden file:// URL.
      if (decoded.startsWith(temporaryPrefix)) {
        const pending = pendingFiles.get(decoded);
        if (!pending?.uploadedPath) return null;
        return localAttachmentUrl('file://' + pending.uploadedPath, name || pending.name || '', inline);
      }
      const parts = decoded.split('/').filter(Boolean);
      const uuidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
      const fileName = parts[parts.length - 1] || '';
      let id = null;
      let staged = false;
      // Temporary browser uploads live at web-uploads/<uuid>/<original-name>;
      // the gateway downloads them only when stage=1 is present.
      if (parts.length >= 3 && parts[parts.length - 3] === 'web-uploads' && uuidPattern.test(parts[parts.length - 2] || '')) {
        id = parts[parts.length - 2];
        staged = true;
      } else {
        const match = fileName.match(/^([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})(?:\.|$)/i);
        if (match) id = match[1];
      }
      if (!id) return null;
      const params = new URLSearchParams({ name: name || fileName, inline: inline ? '1' : '0' });
      if (staged) params.set('stage', '1');
      return '/api/files/' + id + '?' + params;
    } catch { return null; }
  }

  // Renderer preview cards resolve attachment paths to file:// URLs. In the
  // browser those cannot be loaded from an HTTP page, so expose the same
  // authenticated staged-file URL that the DOM rewriter uses. This lets the
  // renderer request the preview directly on first render (including inside
  // dialogs/portals), rather than depending on an error-triggered rewrite.
  Object.defineProperty(window, '__cherryWebFilePreviewUrl', {
    configurable: true,
    value: (value) => localAttachmentUrl(value, '', true),
  });

  function saveLocal(name, content) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([content]));
    link.download = String(name);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    return link.download;
  }

  async function copy(text) {
    return navigator.clipboard.writeText(text);
  }

  async function invoke(ch, ...args) {
    const [first, second] = args;
    if (ch === 'preference:get-all') {
      const request = rpc(ch, args).then((result) => { cachePreferenceSnapshot(result); return result; });
      preferenceSnapshotPromise = request.catch(() => null);
      try { return await request; }
      finally { if (preferenceSnapshotPromise === request) preferenceSnapshotPromise = null; }
    }
    if (ch === 'preference:get' && typeof first === 'string') {
      if (!preferenceSnapshot && preferenceSnapshotPromise) { try { await preferenceSnapshotPromise; } catch {} }
      if (preferenceSnapshot?.has(first)) return preferenceSnapshot.get(first);
      return rpc(ch, args);
    }
    if (ch === 'preference:get-multiple-raw' && Array.isArray(first)) {
      if (!preferenceSnapshot && preferenceSnapshotPromise) { try { await preferenceSnapshotPromise; } catch {} }
      if (preferenceSnapshot) {
        const result = {};
        const missing = [];
        for (const key of first) {
          if (preferenceSnapshot.has(key)) result[key] = preferenceSnapshot.get(key);
          else missing.push(key);
        }
        if (missing.length) Object.assign(result, await rpc(ch, [missing]));
        return result;
      }
      return rpc(ch, args);
    }
    if (ch === 'preference:set' && typeof first === 'string') {
      const result = await rpc(ch, args);
      invalidatePreferenceSnapshot([first]);
      return result;
    }
    if (ch === 'preference:set-multiple' && first && typeof first === 'object') {
      const result = await rpc(ch, args);
      invalidatePreferenceSnapshot(Object.keys(first));
      return result;
    }
    if (ch === 'app:log-to-main') return undefined;
    if (ch === 'file:select' || ch === 'app:select') {
      if (first?.properties?.includes('openDirectory')) return null;
      const selected = await chooseFiles(first);
      if (!selected.length) return null;
      const files = [];
      for (const file of selected) files.push(await upload(file, file.name));
      return ch === 'file:select' ? files : files[0]?.path ?? null;
    }
    if (ch === 'file:createTempFile') return temporary(first);
    if (ch === 'file:write' && typeof first === 'string' && first.startsWith(temporaryPrefix)) {
      await getTemporary(first, second);
      return;
    }
    if (ch === 'file:get' && typeof first === 'string' && first.startsWith(temporaryPrefix)) return getTemporary(first);
    if (ch === 'file:save') return saveLocal(first, second);
    if (ch === 'file:createInternalEntry' && first?.source === 'bytes') {
      const meta = await upload(first.data, first.name);
      return rpc(ch, [{ source: 'path', path: meta.path, cleanupPolicy: first.cleanupPolicy }]);
    }
    if (ch === 'ipc-api:request') {
      if (typeof first === 'string' && first.startsWith('file.save_stream.')) {
        const fail = (message) => ({ ok: false, error: { code: 'INVALID_INPUT', message } });
        const id = second?.streamId;
        if (first === 'file.save_stream.open') {
          const name = typeof second?.name === 'string' ? second.name.replace(/[\\/:*?"<>|\x00-\x1f\x7f]/g, '_').trim() : '';
          if (!name || name.length > 255) return fail('文件名无效');
          const streamId = uuid();
          if (saveStreams.size >= 16) saveStreams.delete(saveStreams.keys().next().value);
          saveStreams.set(streamId, { name, chunks: [], size: 0 });
          return { ok: true, data: { streamId } };
        }
        const stream = typeof id === 'string' ? saveStreams.get(id) : undefined;
        if (!stream) return fail('导出流已失效');
        if (first === 'file.save_stream.write') {
          const chunk = second?.chunk;
          const bytes = chunk instanceof Uint8Array ? chunk : chunk instanceof ArrayBuffer ? new Uint8Array(chunk) : null;
          if (!bytes || bytes.byteLength > 4 * 1024 * 1024 || stream.size + bytes.byteLength > 512 * 1024 * 1024) return fail('导出分片无效');
          stream.chunks.push(bytes.slice());
          stream.size += bytes.byteLength;
          return { ok: true, data: undefined };
        }
        if (first === 'file.save_stream.abort') {
          saveStreams.delete(id);
          return { ok: true, data: undefined };
        }
        if (first === 'file.save_stream.finish') {
          saveStreams.delete(id);
          const link = document.createElement('a');
          link.href = URL.createObjectURL(new Blob(stream.chunks, { type: 'application/octet-stream' }));
          link.download = stream.name;
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
          return { ok: true, data: stream.name };
        }
        return fail('未知的导出操作');
      }
      if (first === 'file.create_internal_entry' && second?.source === 'bytes') {
        const meta = await upload(second.data, second.name);
        return rpc(ch, [first, { source: 'path', path: meta.path, cleanupPolicy: second.cleanupPolicy }]);
      }
      if (['file.create_internal_entry', 'file.read_text', 'file.extract_text'].includes(first) && second?.path?.startsWith(temporaryPrefix)) {
        const meta = await getTemporary(second.path);
        return rpc(ch, [first, { ...second, path: meta.path }]);
      }
      if (first === 'file.read' && second?.handle?.kind === 'path' && second.handle.path?.startsWith(temporaryPrefix)) {
        const meta = await getTemporary(second.handle.path);
        return rpc(ch, [first, { ...second, handle: { ...second.handle, path: meta.path } }]);
      }
      if (first === 'cherry_cloud.login.start' || first?.startsWith?.('channel.')) {
        const result = await rpc(ch, args);
        if (['WEB_DESKTOP_CALLBACK_REQUIRED', 'WEB_CHANNEL_READ_ONLY'].includes(result?.error?.code)) {
          showWebNotice(result.error.message);
          if (first === 'cherry_cloud.login.start') return { ok: true, data: { outcome: 'cancelled' } };
        }
        return result;
      }
      if (['system.shell.open_external_website', 'system.shell.open_website'].includes(first)) {
        const address = typeof second === 'string' ? second : second?.url;
        const local = localAttachmentUrl(address);
        if (local) { void downloadAttachment(local); return { ok: true }; }
        try {
          const url = new URL(address);
          if (['https:', 'http:', 'mailto:'].includes(url.protocol)) window.open(url.href, '_blank', 'noopener,noreferrer');
        } catch {}
        return { ok: true };
      }
      if (first === 'app.adjust_zoom') {
        const result = await rpc(ch, args);
        if (result?.ok && Number.isFinite(result.data)) document.documentElement.style.zoom = String(result.data);
        return result;
      }
      if (first === 'window.main.reload') { location.reload(); return { ok: true }; }
      if (first === 'selection.write_to_clipboard') { await copy(String(second)); return { ok: true, data: true }; }
      if (first === 'file.get_metadata' && second?.kind === 'path' && second.path?.startsWith(temporaryPrefix)) {
        const meta = await getTemporary(second.path);
        return rpc(ch, [first, { ...second, path: meta.path }]);
      }
      if (['file.open', 'file.reveal_in_folder', 'file.show_in_folder', 'file.open_external', 'file.open_with_default_app'].includes(first)) {
        const value = second?.path || second;
        const id = second?.id || second?.entryId;
        const local = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id || '')
          ? '/api/files/' + id
          : localAttachmentUrl(value?.startsWith?.('file:') ? value : 'file:///' + value);
        if (local) void downloadAttachment(local);
        return { ok: true };
      }
    }
    return rpc(ch, args);
  }

  function showWebNotice(text) {
    document.querySelector('.cherry-web-notice')?.remove();
    const notice = document.createElement('div');
    notice.className = 'cherry-web-notice';
    notice.setAttribute('role', 'status');
    notice.textContent = text;
    const close = document.createElement('button');
    close.type = 'button';
    close.setAttribute('aria-label', '关闭通知');
    close.textContent = '×';
    close.onclick = () => notice.remove();
    notice.append(close);
    document.body.append(notice);
    setTimeout(() => notice.remove(), 12_000);
  }

  function register(channel, callback, once) {
    let callbacks = handlers.get(channel);
    if (!callbacks) handlers.set(channel, callbacks = new Map());
    callbacks.set(callback, once);
    return ipcRenderer;
  }
  const ipcRenderer = {
    invoke,
    send(ch, ...args) {
      // Electron forwards renderer->main CacheService writes via send. The Web
      // has no direct IPC; forward only a real unread read-marker timestamp so
      // it is persisted by the adapter and survives a page reload. The initial
      // null default written by useSharedCache on mount is not a seen marker.
      if (ch !== 'cache:sync' || args.length !== 1) return;
      const entry = args[0];
      if (entry?.type === 'shared' && typeof entry.key === 'string' &&
          entry.key.startsWith('topic.stream.last_seen_completion.') &&
          typeof entry.value === 'number' && Number.isFinite(entry.value)) {
        void rpc('cache:sync', args).catch(() => {});
      }
    },
    sendTo() {}, sendToHost() {}, postMessage() {},
    sendSync() { return undefined; },
    on(ch, callback) { return register(ch, callback, false); },
    once(ch, callback) { return register(ch, callback, true); },
    off(ch, callback) { handlers.get(ch)?.delete(callback); return this; },
    removeListener(ch, callback) { return this.off(ch, callback); },
    removeAllListeners(ch) { if (ch) handlers.delete(ch); else handlers.clear(); return this; }
  };

  let epoch;
  let cursor = 0;
  let retryDelay = 500;
  function connect() {
    const query = new URLSearchParams({ client });
    if (epoch) {
      query.set('epoch', epoch);
      query.set('after', String(cursor));
    }
    const socket = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/api/events?' + query);
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.ready) {
        if (epoch && !message.resumed) { location.reload(); return; }
        epoch = message.epoch;
        cursor = message.seq;
        retryDelay = 500;
        return;
      }
      if (message.seq <= cursor) return;
      cursor = message.seq;
      if (message.synced) return;
      const args = unpack(message.args);
      if (message.ch === 'preference:changed' && preferenceSnapshot && typeof args?.[0] === 'string') {
        if (args.length > 1 && args[1] !== undefined) preferenceSnapshot.set(args[0], args[1]);
        else preferenceSnapshot.delete(args[0]);
      }
      for (const [callback, once] of [...(handlers.get(message.ch) || [])]) {
        if (once) handlers.get(message.ch)?.delete(callback);
        try { callback({ sender: null }, ...args); } catch (error) { console.error('Cherry event listener failed', error); }
      }
    };
    socket.onclose = async (event) => {
      if (event.code === 4001) return login();
      try {
        const res = await fetch('/api/auth/session');
        if (res.status === 401) return login();
      } catch {}
      setTimeout(connect, retryDelay);
      retryDelay = Math.min(retryDelay * 2, 15_000);
    };
  }

  const electron = {
    ipcRenderer, webUtils: { getPathForFile },
    contextBridge: { exposeInMainWorld(key, value) { Object.defineProperty(window, key, { value, configurable: true }); } },
    webFrame: { insertCSS() { return ''; }, setZoomFactor(factor) { document.documentElement.style.zoom = factor; }, setZoomLevel() {} }
  };
  const process = { platform: 'linux', arch: /* WEB_ARCH */ null, versions, env: {}, type: 'renderer', contextIsolated: true, cwd: () => '/', nextTick: queueMicrotask };
  const require = (id) => { if (id === 'electron') return electron; throw new Error('Unsupported preload module ' + id); };
  const module = { exports: {} };
  (function (require, module, exports, process, global) {
    /* WEB_DESKTOP_PRELOAD */
  })(require, module, module.exports, process, window);
  connect();

  const STUDIO_WEB_SETTINGS_TABS = [
    { id: 'memory', label: '对话记忆', icon: '🧠', src: '/memory?embed=1' },
    { id: 'credentials', label: '真实密钥', icon: '🔑', src: '/credentials?embed=1' },
    { id: 'backup', label: '备份与迁移', icon: '💾', src: '/account?embed=backup' },
    { id: 'service', label: '服务与更新', icon: '⚙️', src: '/account?embed=service' }
  ];
  let studioWebPanel = null;
  function ensureStudioWebStyles() {
    if (document.getElementById('cherry-web-settings-styles')) return;
    const style = document.createElement('style');
    style.id = 'cherry-web-settings-styles';
    style.textContent = `
.cherry-web-settings-group{display:contents}
.cherry-web-menu-has-active > button[data-ui="part:menu-item"][data-active="true"]{background:transparent!important;color:var(--muted-foreground)!important;font-weight:400!important}
.cherry-web-menu-divider{height:1px;margin:6px 8px;background:var(--border,rgba(128,128,128,.28));flex-shrink:0}
.cherry-web-fallback-panel{position:fixed;inset:0;z-index:2147483000;display:flex;flex-direction:column;background:#161719;color:#f2f3f4}
.cherry-web-fallback-panel.embedded{position:absolute;inset:0;z-index:30}
.cherry-web-fallback-panel.theme-dark{--cw-bg:#161719;--cw-ink:#f2f3f4;--cw-muted:#b6bbc1;--cw-line:#3c3f43;--cw-hover:rgba(255,255,255,.07);--cw-active:rgba(255,255,255,.11);background:var(--cw-bg);color:var(--cw-ink)}
.cherry-web-fallback-panel.theme-light{--cw-bg:#f6f7f8;--cw-ink:#20252a;--cw-muted:#60676f;--cw-line:#dfe2e5;--cw-hover:rgba(0,0,0,.06);--cw-active:rgba(0,0,0,.09);background:var(--cw-bg);color:var(--cw-ink)}
.cherry-web-fallback-header{display:flex;align-items:center;gap:8px;padding:8px 14px;min-height:48px;border-bottom:1px solid var(--cw-line,#dfe2e5);flex-shrink:0;background:var(--cw-bg,#f6f7f8);color:var(--cw-ink,#20252a)}
.cherry-web-fallback-title{font-weight:600;font-size:14px;margin-right:8px;white-space:nowrap}
.cherry-web-fallback-tabs{display:flex;gap:4px;align-items:center;flex-wrap:wrap}
.cherry-web-fallback-tab{border:0;background:transparent;color:var(--cw-muted,#60676f);min-height:32px;padding:4px 10px;border-radius:8px;font:inherit;font-size:13px;font-weight:500;cursor:pointer;display:inline-flex;align-items:center;gap:6px}
.cherry-web-fallback-tab:hover{background:var(--cw-hover,rgba(0,0,0,.06))}
.cherry-web-fallback-tab[data-active="true"]{background:var(--cw-active,rgba(0,0,0,.09));color:var(--cw-ink,#20252a);font-weight:600}
.cherry-web-fallback-close{margin-left:auto;border:0;background:transparent;color:var(--cw-muted,#60676f);min-height:32px;padding:4px 10px;border-radius:8px;cursor:pointer;font:inherit;font-size:13px;white-space:nowrap}
.cherry-web-fallback-close:hover{background:var(--cw-hover,rgba(0,0,0,.06));color:var(--cw-ink,#20252a)}
.cherry-web-fallback-back{display:none}
.cherry-web-fallback-frame{flex:1;width:100%;height:100%;border:0;background:transparent;display:block}
`;
    document.head.append(style);
  }
  function syncStudioWebMenu() {
    const hasCustomActive = Boolean(studioWebPanel && studioWebPanel.container);
    for (const list of document.querySelectorAll('[data-ui~="ui.menu-list"]')) {
      if (list.querySelector('[data-cherry-web-settings-group]') && !list.classList.contains('cherry-web-menu-has-active') !== !hasCustomActive) {
        list.classList.toggle('cherry-web-menu-has-active', hasCustomActive);
      }
    }
    for (const button of document.querySelectorAll('.cherry-web-settings-group [data-cherry-web-tab]')) {
      const active = Boolean(studioWebPanel && studioWebPanel.container && button.getAttribute('data-cherry-web-tab') === studioWebPanel.active);
      button.setAttribute('data-active', active ? 'true' : 'false');
      if (active) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
    }
  }
  function closeStudioWebPanel() {
    if (!studioWebPanel) return;
    const { panel, opener } = studioWebPanel;
    studioWebPanel = null;
    panel.remove();
    syncStudioWebMenu();
    if (opener && opener.isConnected) { try { opener.focus({ preventScroll: true }); } catch {} }
  }
  function setStudioWebTab(tabId) {
    if (!studioWebPanel) return;
    const tab = STUDIO_WEB_SETTINGS_TABS.find(item => item.id === tabId) || STUDIO_WEB_SETTINGS_TABS[0];
    studioWebPanel.active = tab.id;
    const theme = studioWebPanel.theme || (document.documentElement.classList.contains('dark') ? 'dark' : 'light');
    studioWebPanel.frame.src = tab.src + (tab.src.includes('?') ? '&' : '?') + 'theme=' + theme;
    studioWebPanel.frame.title = tab.label;
    for (const button of studioWebPanel.tabs.querySelectorAll('[data-cherry-web-panel-tab]')) {
      const selected = button.getAttribute('data-cherry-web-panel-tab') === tab.id;
      button.setAttribute('data-active', selected ? 'true' : 'false');
      button.setAttribute('aria-selected', selected ? 'true' : 'false');
    }
    if (mobileUiQuery.matches && !studioWebPanel.container) studioWebPanel.panel.setAttribute('data-mobile-view', 'detail');
    syncStudioWebPanelTitle();
    syncStudioWebMenu();
  }
  function syncStudioWebPanelTitle() {
    if (!studioWebPanel) return;
    const title = studioWebPanel.panel.querySelector('.cherry-web-fallback-title');
    if (!title) return;
    const tab = STUDIO_WEB_SETTINGS_TABS.find(item => item.id === studioWebPanel.active);
    const mobileDetail = mobileUiQuery.matches && !studioWebPanel.container && studioWebPanel.panel.getAttribute('data-mobile-view') === 'detail';
    title.textContent = mobileDetail && tab ? tab.icon + ' ' + tab.label : 'Web 设置';
  }
  function setStudioWebMobileView(view) {
    if (!studioWebPanel) return;
    const mobile = mobileUiQuery.matches && !studioWebPanel.container;
    studioWebPanel.panel.setAttribute('data-mobile-view', mobile ? view : 'detail');
    syncStudioWebPanelTitle();
  }
  function openStudioWebPanel(tabId = 'memory', container = null) {
    ensureStudioWebStyles();
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (studioWebPanel) studioWebPanel.panel.remove();
    studioWebPanel = null;
    if (container) {
      if (!container.isConnected) container = document.querySelector('[data-ui~="settings.content"]') || document.querySelector('[data-ui~="settings.view"]');
      if (container && getComputedStyle(container).position === 'static') container.style.position = 'relative';
    }
    const theme = document.documentElement.classList.contains('dark') ? 'dark' : 'light';
    const panel = document.createElement('div');
    panel.className = 'cherry-web-fallback-panel theme-' + theme + (container ? ' embedded' : '');
    panel.setAttribute('data-cherry-web-panel', '');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', container ? 'false' : 'true');
    panel.setAttribute('aria-label', 'Web 设置');
    const header = document.createElement('div');
    header.className = 'cherry-web-fallback-header';
    const title = document.createElement('span');
    title.className = 'cherry-web-fallback-title';
    title.textContent = 'Web 设置';
    const tabs = document.createElement('div');
    tabs.className = 'cherry-web-fallback-tabs';
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', 'Web 设置功能区');
    for (const tab of STUDIO_WEB_SETTINGS_TABS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'cherry-web-fallback-tab';
      button.setAttribute('role', 'tab');
      button.setAttribute('data-cherry-web-panel-tab', tab.id);
      button.textContent = tab.icon + ' ' + tab.label;
      button.addEventListener('click', () => setStudioWebTab(tab.id));
      tabs.append(button);
    }
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'cherry-web-fallback-close';
    close.textContent = container ? '返回设置' : '关闭';
    close.setAttribute('aria-label', container ? '返回 Studio 设置' : '关闭 Web 设置');
    close.addEventListener('click', closeStudioWebPanel);
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'cherry-web-fallback-back';
    back.textContent = '← 菜单';
    back.setAttribute('aria-label', '返回 Web 设置菜单');
    back.addEventListener('click', () => setStudioWebMobileView('menu'));
    header.append(back, title, tabs, close);
    const frame = document.createElement('iframe');
    frame.className = 'cherry-web-fallback-frame';
    frame.setAttribute('data-cherry-web-frame', '');
    panel.append(header, frame);
    panel.addEventListener('keydown', event => { if (event.key === 'Escape' && !container) { event.preventDefault(); closeStudioWebPanel(); } });
    (container || document.body).append(panel);
    studioWebPanel = { panel, frame, tabs, container, active: null, opener, theme };
    setStudioWebTab(tabId);
    setStudioWebMobileView(mobileUiQuery.matches && !container ? 'menu' : 'detail');
  }
  function ensureRealKeyHintStyles() {
    if (document.getElementById('cherry-web-real-key-styles')) return;
    const style = document.createElement('style');
    style.id = 'cherry-web-real-key-styles';
    style.textContent = `
.cherry-web-real-key-hint{display:flex;gap:8px;align-items:center;justify-content:space-between;flex-wrap:wrap;margin-top:8px;padding:8px 10px;border:1px solid var(--border,rgba(128,128,128,.28));border-radius:8px;background:color-mix(in srgb,var(--muted,rgba(128,128,128,.18)) 28%,transparent);color:var(--muted-foreground,inherit);font-size:12px;line-height:1.5}
.cherry-web-real-key-open{border:1px solid color-mix(in srgb,var(--primary,#277a51) 65%,var(--border,#dfe2e5));background:transparent;color:var(--primary,#277a51);border-radius:7px;padding:4px 9px;min-height:28px;font:inherit;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap}
.cherry-web-real-key-open:hover{background:color-mix(in srgb,var(--primary,#277a51) 12%,transparent)}
.cherry-quick-reveal-backdrop{position:fixed;inset:0;z-index:2147483200;display:flex;align-items:center;justify-content:center;padding:18px;background:rgba(0,0,0,.55)}
.cherry-quick-reveal{width:min(640px,100%);max-height:min(84vh,760px);display:flex;flex-direction:column;background:var(--background,#161719);color:var(--foreground,#f2f3f4);border:1px solid var(--border,#3c3f43);border-radius:14px;box-shadow:0 24px 80px rgba(0,0,0,.5);font:14px/1.55 system-ui,sans-serif}
.cherry-quick-reveal-head{display:flex;align-items:center;gap:10px;padding:14px 18px;border-bottom:1px solid var(--border,#3c3f43)}
.cherry-quick-reveal-title{font-weight:700;font-size:15px;flex:1;min-width:0;overflow-wrap:anywhere}
.cherry-quick-reveal-close{border:0;background:transparent;color:var(--muted-foreground,#b6bbc1);font:inherit;padding:4px 8px;border-radius:6px;cursor:pointer;min-height:30px}
.cherry-quick-reveal-close:hover{background:color-mix(in srgb,var(--foreground,#fff) 10%,transparent)}
.cherry-quick-reveal-body{padding:14px 18px 18px;overflow:auto}
.cherry-quick-reveal-message{color:var(--muted-foreground,#b6bbc1);font-size:13px;margin:0 0 10px;overflow-wrap:anywhere}
.cherry-quick-reveal-message.error{color:var(--destructive,#ff98a6)}
.cherry-quick-reveal form{display:flex;flex-direction:column;gap:8px}
.cherry-quick-reveal label{font-size:13px;font-weight:600}
.cherry-quick-reveal input[type=password]{width:100%;min-height:38px;border:1px solid var(--border,#3c3f43);border-radius:8px;background:var(--background,#161719);color:inherit;padding:8px 10px;font:inherit}
.cherry-quick-reveal-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:4px}
.cherry-quick-reveal button.cherry-quick-reveal-primary{border:1px solid var(--primary,#277a51);background:var(--primary,#277a51);color:var(--primary-foreground,#fff);border-radius:8px;padding:7px 12px;font:inherit;font-weight:600;cursor:pointer;min-height:36px}
.cherry-quick-reveal button.cherry-quick-reveal-secondary{border:1px solid var(--border,#3c3f43);background:transparent;color:inherit;border-radius:8px;padding:6px 10px;font:inherit;cursor:pointer;min-height:34px}
.cherry-quick-reveal-item{border:1px solid var(--border,#3c3f43);border-radius:10px;padding:10px 12px;margin-top:10px}
.cherry-quick-reveal-item-head{display:flex;gap:8px;align-items:baseline;flex-wrap:wrap;margin-bottom:6px}
.cherry-quick-reveal-item-owner{font-weight:700}
.cherry-quick-reveal-item-label{color:var(--muted-foreground,#b6bbc1);font-size:12px}
.cherry-quick-reveal-value{display:block;border:1px dashed var(--border,#3c3f43);border-radius:7px;padding:8px 10px;font:13px/1.5 ui-monospace,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere;user-select:all}
.cherry-quick-reveal-copy{margin-top:8px}
`;
    document.head.append(style);
  }

  let quickRevealState = null;
  function closeQuickReveal() {
    if (!quickRevealState) return;
    if (quickRevealState.hideTimer) clearTimeout(quickRevealState.hideTimer);
    quickRevealState.values.clear();
    quickRevealState.backdrop.remove();
    quickRevealState = null;
  }
  async function quickFetch(path, options = {}) {
    const request = { credentials: 'same-origin', cache: 'no-store', ...options };
    if (options.body !== undefined) request.headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    const response = await fetch(path, request);
    let body = {};
    try { body = await response.json(); } catch {}
    if (!response.ok || body.ok === false) {
      const error = new Error(body.e || '请求失败');
      error.status = response.status; error.code = body.code || ''; error.retryAfter = response.headers.get('Retry-After') || '';
      throw error;
    }
    return body;
  }
  async function quickCopyText(text) {
    if (navigator.clipboard?.writeText) {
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
      field.focus({ preventScroll: true }); field.select(); field.setSelectionRange(0, field.value.length);
      if (!document.execCommand('copy')) throw new Error('复制失败');
    } finally { field.remove(); previous?.focus?.({ preventScroll: true }); }
  }
  function currentProviderScope() {
    const selected = document.querySelector('[data-ui="settings.provider-list-item.button"][data-selected="true"]');
    if (!selected) return { kind: 'provider' };
    const testId = selected.getAttribute('data-testid') || '';
    if (testId.startsWith('provider-list-item-')) return { kind: 'provider', providerId: testId.slice('provider-list-item-'.length) };
    return { kind: 'provider', providerName: (selected.innerText || '').trim() };
  }
  function filterQuickItems(items, scope) {
    if (!Array.isArray(items)) return [];
    if (scope.kind === 'provider') return items.filter((item) => (item.source === 'provider-api-key' || item.source === 'provider-auth') &&
      (scope.providerId ? item.providerId === scope.providerId : item.ownerName === scope.providerName));
    if (scope.kind === 'search') return items.filter((item) => item.source === 'web-search');
    if (scope.kind === 'file-processing') return items.filter((item) => item.source === 'file-processing');
    if (scope.kind === 'backup') return items.filter((item) => item.source === 'backup' && item.key === scope.key);
    return [];
  }
  function quickRevealTitle(scope, items) {
    if (scope.kind === 'provider') return '查看真实 Key · ' + (items[0]?.ownerName || '模型服务');
    if (scope.kind === 'search') return '查看真实 Key · 网络搜索';
    if (scope.kind === 'file-processing') return '查看真实 Key · 文档解析';
    if (scope.kind === 'backup') return '查看真实 Key · ' + (String(scope.key || '').includes('webdav') ? 'WebDAV' : 'S3 兼容存储');
    return '查看真实 Key';
  }
  function resetQuickRevealTimer() {
    const state = quickRevealState;
    if (!state || !state.values.size) return;
    if (state.hideTimer) clearTimeout(state.hideTimer);
    state.hideTimer = setTimeout(() => { if (quickRevealState === state) closeQuickReveal(); }, 60_000);
  }
  function setQuickMessage(text, isError = false) {
    const state = quickRevealState;
    if (!state) return null;
    state.body.textContent = '';
    const message = document.createElement('p');
    message.className = 'cherry-quick-reveal-message' + (isError ? ' error' : '');
    message.textContent = text;
    state.body.append(message);
    return state.body;
  }
  function renderQuickError(text) {
    const body = setQuickMessage(text, true);
    if (!body) return;
    const actions = document.createElement('div'); actions.className = 'cherry-quick-reveal-actions';
    const close = document.createElement('button'); close.type = 'button'; close.className = 'cherry-quick-reveal-secondary'; close.textContent = '关闭'; close.addEventListener('click', closeQuickReveal);
    actions.append(close); body.append(actions);
  }
  function renderQuickSetup() {
    const body = setQuickMessage('尚未设置二级密码。请先设置二级密码后再查看真实 Key。');
    if (!body) return;
    const actions = document.createElement('div'); actions.className = 'cherry-quick-reveal-actions';
    const open = document.createElement('button'); open.type = 'button'; open.className = 'cherry-quick-reveal-primary'; open.textContent = '去设置二级密码';
    open.addEventListener('click', () => { closeQuickReveal(); openStudioWebPanel('credentials'); });
    const cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'cherry-quick-reveal-secondary'; cancel.textContent = '取消'; cancel.addEventListener('click', closeQuickReveal);
    actions.append(open, cancel); body.append(actions);
  }
  function renderQuickUnlock(messageText, isError = false) {
    const state = quickRevealState;
    if (!state) return;
    state.values.clear();
    const body = setQuickMessage(messageText || '请输入二级密码；验证通过后显示当前入口对应的真实 Key。', isError);
    if (!body) return;
    const form = document.createElement('form'); form.autocomplete = 'off';
    const label = document.createElement('label'); label.textContent = '二级密码'; label.htmlFor = 'cherry-quick-reveal-password';
    const input = document.createElement('input'); input.type = 'password'; input.id = 'cherry-quick-reveal-password'; input.autocomplete = 'off'; input.required = true; input.maxLength = 256;
    const actions = document.createElement('div'); actions.className = 'cherry-quick-reveal-actions';
    const submit = document.createElement('button'); submit.type = 'submit'; submit.className = 'cherry-quick-reveal-primary'; submit.textContent = '验证并查看';
    const cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'cherry-quick-reveal-secondary'; cancel.textContent = '取消'; cancel.addEventListener('click', closeQuickReveal);
    actions.append(submit, cancel);
    form.append(label, input, actions); body.append(form);
    input.focus();
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const password = input.value; input.value = ''; submit.disabled = true;
      try {
        await quickFetch('/api/credentials/step-up/password', { method: 'POST', body: JSON.stringify({ password }) });
        if (!quickRevealState || quickRevealState !== state) return;
        await revealQuick();
      } catch (error) {
        if (!quickRevealState || quickRevealState !== state) return;
        const retry = error.retryAfter ? ' 请在 ' + error.retryAfter + ' 秒后重试。' : '';
        renderQuickUnlock((error.message || '验证失败') + retry, true);
      }
    });
  }
  function renderQuickItems() {
    const state = quickRevealState;
    if (!state) return;
    state.body.textContent = '';
    const intro = document.createElement('p'); intro.className = 'cherry-quick-reveal-message';
    intro.textContent = '仅显示当前入口对应的真实 Key；60 秒无操作后自动关闭并清除。';
    state.body.append(intro);
    for (const item of state.items) {
      const value = state.values.get(item.id);
      if (typeof value !== 'string') continue;
      const card = document.createElement('div'); card.className = 'cherry-quick-reveal-item';
      const head = document.createElement('div'); head.className = 'cherry-quick-reveal-item-head';
      const owner = document.createElement('span'); owner.className = 'cherry-quick-reveal-item-owner'; owner.textContent = item.ownerName || '';
      const label = document.createElement('span'); label.className = 'cherry-quick-reveal-item-label'; label.textContent = item.label || '';
      head.append(owner, label);
      const code = document.createElement('code'); code.className = 'cherry-quick-reveal-value'; code.textContent = value;
      const copy = document.createElement('button'); copy.type = 'button'; copy.className = 'cherry-quick-reveal-secondary cherry-quick-reveal-copy'; copy.textContent = '复制';
      copy.addEventListener('click', async () => {
        try {
          await quickCopyText(value); copy.textContent = '已复制';
          setTimeout(() => { if (copy.isConnected) copy.textContent = '复制'; }, 1500);
          resetQuickRevealTimer();
        } catch { copy.textContent = '复制失败'; setTimeout(() => { if (copy.isConnected) copy.textContent = '复制'; }, 1500); }
      });
      card.append(head, code, copy); state.body.append(card);
    }
    resetQuickRevealTimer();
  }
  async function revealQuick() {
    const state = quickRevealState;
    if (!state || !state.items.length) return;
    setQuickMessage('正在读取真实 Key…');
    try {
      const values = new Map();
      for (let index = 0; index < state.items.length; index += 20) {
        const slice = state.items.slice(index, index + 20);
        const result = await quickFetch('/api/credentials/reveal', { method: 'POST', body: JSON.stringify({ items: slice.map((item) => item.ref) }) });
        if (!quickRevealState || quickRevealState !== state) return;
        result.items.forEach((entry, position) => { const target = slice[position]; if (target) values.set(target.id, entry.value); });
      }
      state.values = values;
      renderQuickItems();
    } catch (error) {
      if (!quickRevealState || quickRevealState !== state) return;
      if (error.code === 'STEP_UP_REQUIRED') renderQuickUnlock('查看授权已过期，请重新验证。');
      else if (error.code === 'SETUP_REQUIRED') renderQuickSetup();
      else renderQuickError(error.code === 'HTTPS_REQUIRED' ? '真实 Key 查看仅支持 HTTPS。' : (error.message || '读取真实 Key 失败'));
    }
  }
  async function loadQuickReveal() {
    const state = quickRevealState;
    if (!state) return;
    setQuickMessage('正在读取凭据…');
    try {
      const [itemsResult, security] = await Promise.all([quickFetch('/api/credentials/items'), quickFetch('/api/credentials/security')]);
      if (!quickRevealState || quickRevealState !== state) return;
      state.items = filterQuickItems(itemsResult.items || [], state.scope);
      state.title.textContent = quickRevealTitle(state.scope, state.items);
      if (!state.items.length) { setQuickMessage('没有找到当前入口对应的凭据。'); return; }
      if (security.mode === 'direct' || (security.grant && security.grant.active)) await revealQuick();
      else if (!security.passwordConfigured) renderQuickSetup();
      else renderQuickUnlock('请输入二级密码；验证通过后显示当前入口对应的真实 Key。');
    } catch (error) {
      if (!quickRevealState || quickRevealState !== state) return;
      renderQuickError(error.code === 'HTTPS_REQUIRED' ? '真实 Key 查看仅支持 HTTPS。' : (error.message || '读取凭据失败'));
    }
  }
  function openQuickReveal(scope) {
    if (!scope) { openStudioWebPanel('credentials'); return; }
    closeQuickReveal();
    ensureRealKeyHintStyles();
    const backdrop = document.createElement('div'); backdrop.className = 'cherry-quick-reveal-backdrop';
    const dialog = document.createElement('div'); dialog.className = 'cherry-quick-reveal'; dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true'); dialog.setAttribute('aria-label', '查看真实 Key');
    const head = document.createElement('div'); head.className = 'cherry-quick-reveal-head';
    const title = document.createElement('div'); title.className = 'cherry-quick-reveal-title'; title.textContent = quickRevealTitle(scope, []);
    const close = document.createElement('button'); close.type = 'button'; close.className = 'cherry-quick-reveal-close'; close.textContent = '关闭'; close.addEventListener('click', closeQuickReveal);
    head.append(title, close);
    const body = document.createElement('div'); body.className = 'cherry-quick-reveal-body';
    dialog.append(head, body); backdrop.append(dialog); document.body.append(backdrop);
    quickRevealState = { backdrop, dialog, body, title, scope, items: [], values: new Map(), hideTimer: null };
    backdrop.addEventListener('mousedown', (event) => { if (event.target === backdrop) closeQuickReveal(); });
    dialog.addEventListener('pointerdown', () => resetQuickRevealTimer());
    dialog.addEventListener('keydown', () => resetQuickRevealTimer());
    void loadQuickReveal();
  }
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && quickRevealState) closeQuickReveal(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden && quickRevealState) closeQuickReveal(); });
  window.addEventListener('pagehide', () => { if (quickRevealState) closeQuickReveal(); });

  function createRealKeyHint(scopeOrResolver) {
    ensureRealKeyHintStyles();
    const hint = document.createElement('div');
    hint.className = 'cherry-web-real-key-hint';
    hint.setAttribute('data-cherry-web-real-key-hint', '');
    const text = document.createElement('span');
    text.textContent = '此处显示或复制的是掩码/虚拟值，不是真实 Key。真实 API Key 需完成二级验证后才能查看或复制。';
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'cherry-web-real-key-open';
    open.setAttribute('data-cherry-web-real-key-open', '');
    open.textContent = '查看真实 Key（需二级验证）';
    open.title = '在当前窗口完成二级验证并查看真实 Key';
    open.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      let scope = scopeOrResolver;
      if (typeof scopeOrResolver === 'function') {
        try { scope = scopeOrResolver(); } catch { scope = null; }
      }
      openQuickReveal(scope);
    });
    hint.append(text, open);
    return hint;
  }

  function protectCredentialInputs() {
    const credentialLabels = /^(?:API 密钥|API Key|Access Key ID|Secret Access Key|WebDAV 密码)$/i;
    for (const input of document.querySelectorAll('input')) {
      const label = (input.getAttribute('aria-label') || input.placeholder || '').trim();
      if (!credentialLabels.test(label)) continue;
      if (input.getAttribute('autocomplete') !== 'new-password') input.setAttribute('autocomplete', 'new-password');
      input.setAttribute('autocapitalize', 'off');
      input.setAttribute('spellcheck', 'false');
      input.setAttribute('data-lpignore', 'true');
      input.setAttribute('data-1p-ignore', 'true');
      input.setAttribute('data-bwignore', 'true');
      input.setAttribute('data-protonpass-ignore', 'true');
      if (input.type === 'password') {
        input.type = 'text';
        input.setAttribute('data-cherry-web-credential-guard', '');
      }
      if (input.hasAttribute('data-cherry-web-credential-guard')) input.style.setProperty('-webkit-text-security', 'disc');
    }
  }

  function installRealKeyHints() {
    protectCredentialInputs();
    // Model provider API key field.
    for (const field of document.querySelectorAll('[data-ui="settings.provider-field"]')) {
      if (field.querySelector('[data-cherry-web-real-key-hint]')) continue;
      const label = [...field.querySelectorAll('span')].find((element) => element.children.length === 0 && (element.textContent || '').trim() === 'API 密钥');
      if (!label) continue;
      const rect = field.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      field.append(createRealKeyHint(() => currentProviderScope()));
    }
    // Web search provider configs, file processing / MinerU / OCR, and S3 / WebDAV backup fields.
    const backupScopes = {
      'Access Key ID': { kind: 'backup', key: 'data.backup.s3.access_key_id' },
      'Secret Access Key': { kind: 'backup', key: 'data.backup.s3.secret_access_key' },
      'WebDAV 密码': { kind: 'backup', key: 'data.backup.webdav.pass' }
    };
    for (const row of document.querySelectorAll('[data-ui="ui.setting-row"]')) {
      if (row.closest('[data-ui="settings.provider-field"]')) continue;
      if (row.nextElementSibling?.hasAttribute('data-cherry-web-real-key-hint')) continue;
      const rect = row.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      const inputs = [...row.querySelectorAll('input')];
      const apiInput = inputs.find((input) => {
        const apiLabel = (input.getAttribute('aria-label') || input.placeholder || '').trim();
        return apiLabel === 'API 密钥' || apiLabel === 'API Key';
      });
      let scope = null;
      if (apiInput && apiInput.value) {
        if (location.pathname.includes('/settings/websearch')) scope = { kind: 'search' };
        else if (location.pathname.includes('/settings/file-processing') || location.pathname.includes('/settings/ocr')) scope = { kind: 'file-processing' };
      } else if (!apiInput) {
        for (const [label, backupScope] of Object.entries(backupScopes)) {
          const input = inputs.find((element) => element.getAttribute('aria-label') === label);
          if (input && input.value) { scope = backupScope; break; }
        }
      }
      if (!scope) continue;
      row.insertAdjacentElement('afterend', createRealKeyHint(scope));
    }
  }

  function installStudioSettingsIntegration() {
    for (const list of document.querySelectorAll('[data-ui~="ui.menu-list"]')) {
      if (list.querySelector('[data-cherry-web-settings-group]')) continue;
      const items = Array.from(list.children).filter(element => element.matches && element.matches('button[data-ui="part:menu-item"]'));
      const labels = items.map(element => (element.textContent || '').replace(/\s+/g, ' ').trim());
      if (!labels.includes('关于我们') || !labels.includes('数据')) continue;
      const sample = items[0];
      const group = document.createElement('div');
      group.className = 'cherry-web-settings-group';
      group.setAttribute('data-cherry-web-settings-group', '');
      const divider = document.createElement('div');
      divider.className = 'cherry-web-menu-divider';
      divider.setAttribute('aria-hidden', 'true');
      group.append(divider);
      for (const tab of STUDIO_WEB_SETTINGS_TABS) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = sample.className;
        button.setAttribute('data-ui', 'part:menu-item');
        button.setAttribute('data-slot', 'menu-item');
        button.setAttribute('data-cherry-web-tab', tab.id);
        button.setAttribute('data-active', 'false');
        button.setAttribute('aria-label', tab.label);
        button.title = '在 Studio 设置中打开' + tab.label;
        const icon = document.createElement('span');
        icon.setAttribute('aria-hidden', 'true');
        icon.style.cssText = 'display:inline-flex;width:16px;height:16px;align-items:center;justify-content:center;font-size:14px';
        icon.textContent = tab.icon;
        const label = document.createElement('span');
        label.textContent = tab.label;
        button.append(icon, label);
        group.append(button);
      }
      list.append(group);
    }
    if (studioWebPanel) {
      if (!studioWebPanel.panel.isConnected) { studioWebPanel = null; syncStudioWebMenu(); }
      else if (studioWebPanel.container && !studioWebPanel.container.isConnected) { closeStudioWebPanel(); }
    }
    syncStudioWebMenu();
    installRealKeyHints();
  }
  document.addEventListener('DOMContentLoaded', () => {
    let mobileBackdrop = null;
    let mobilePaneObserver = null;
    const getMobilePane = () => document.querySelector('[data-resource-list-pane][data-ui*="chat.page-sidebar"]');
    const isMobileDrawerOpen = () => {
      if (!mobileUiQuery.matches) return false;
      const pane = getMobilePane();
      if (!pane || pane.getAttribute('aria-hidden') !== 'false') return false;
      // The chat pane stays mounted while Studio settings routes are active.
      // It can retain aria-hidden=false but be inside a hidden route container;
      // only treat it as an open drawer when it is visibly laid out in chat.
      if (!document.querySelector('[data-ui~="chat.composer"]')) return false;
      return pane.getClientRects().length > 0 && pane.getBoundingClientRect().width > 0 && pane.getBoundingClientRect().height > 0;
    };
    const getOpenNotificationDrawer = () => {
      if (!mobileUiQuery.matches) return null;
      for (const drawer of document.querySelectorAll('[data-ui="part:drawer-content"]')) {
        if (!drawer.querySelector('[data-ui="ui.notification-list"]')) continue;
        const rect = drawer.getBoundingClientRect();
        const style = getComputedStyle(drawer);
        if (rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden') return drawer;
      }
      return null;
    };
    const removeMobileBackdrop = () => { mobileBackdrop?.remove(); mobileBackdrop = null; };
    const closeMobileSidebar = () => {
      const pane = getMobilePane();
      if (!pane || pane.getAttribute('aria-hidden') !== 'false') return;
      const isUsable = (button) => {
        if (!(button instanceof HTMLElement)) return false;
        const rect = button.getBoundingClientRect();
        const style = getComputedStyle(button);
        return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden' && style.pointerEvents !== 'none';
      };
      const close = [...document.querySelectorAll('button[aria-label="隐藏侧边栏"], button[aria-label="Hide Sidebar"], button[aria-label="关闭侧边栏"], button[aria-label="Close sidebar"]')]
        .find(button => isUsable(button) && !button.closest('.cherry-mobile-drawer-footer'));
      if (close) close.click();
      else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
    };
    // The footer lives outside the React-managed drawer pane so React list
    // updates cannot remove it and make the close/settings actions vanish.
    // The native Studio account button (ui.icon-footer) is positioned into the
    // left slot by CSS and opens the real upstream account/settings menu.
    const mobileDrawerFooter = document.createElement('div');
    mobileDrawerFooter.className = 'cherry-mobile-drawer-footer';
    mobileDrawerFooter.setAttribute('aria-label', '侧栏底部操作');
    const drawerSettings = document.createElement('button');
    drawerSettings.type = 'button';
    drawerSettings.className = 'cherry-mobile-drawer-action';
    drawerSettings.textContent = 'Web 设置';
    drawerSettings.setAttribute('aria-label', '打开 Web 设置');
    drawerSettings.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      closeMobileSidebar();
      openStudioWebPanel('service', null);
    });
    const drawerClose = document.createElement('button');
    drawerClose.type = 'button';
    drawerClose.className = 'cherry-mobile-drawer-action';
    drawerClose.textContent = '关闭侧栏';
    drawerClose.setAttribute('aria-label', '关闭侧边栏');
    drawerClose.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      closeMobileSidebar();
    });
    mobileDrawerFooter.append(drawerSettings, drawerClose);
    document.body.append(mobileDrawerFooter);
    const syncMobileSidebar = () => {
      const notificationOpen = !!getOpenNotificationDrawer();
      document.documentElement.classList.toggle('cherry-mobile-notification-open', notificationOpen);
      const open = isMobileDrawerOpen();
      if (open && notificationOpen) {
        // The native notification centre is a separate upstream drawer below
        // our off-canvas conversation drawer. Temporarily suppress our drawer
        // layers so notifications are visible, scrollable and tappable. The
        // upstream conversation drawer state is preserved and comes back when
        // the notification centre closes.
        document.documentElement.classList.remove('cherry-mobile-drawer-open');
        removeMobileBackdrop();
        return;
      }
      document.documentElement.classList.toggle('cherry-mobile-drawer-open', open);
      if (!open) { removeMobileBackdrop(); return; }
      if (!mobileBackdrop) {
        mobileBackdrop = document.createElement('div');
        mobileBackdrop.className = 'cherry-mobile-backdrop';
        mobileBackdrop.setAttribute('aria-hidden', 'true');
        document.body.append(mobileBackdrop);
      }
      const active = document.activeElement;
      if (active instanceof HTMLElement && !active.closest('[data-resource-list-pane]') && active.matches('input, textarea, [contenteditable="true"]')) active.blur();
    };
    const observeMobilePane = () => {
      const pane = getMobilePane();
      if (pane && mobilePaneObserver?._pane !== pane) {
        mobilePaneObserver?.disconnect();
        mobilePaneObserver = new MutationObserver(syncMobileSidebar);
        mobilePaneObserver._pane = pane;
        mobilePaneObserver.observe(pane, { attributes: true, attributeFilter: ['aria-hidden', 'style', 'class'] });
      }
      syncMobileSidebar();
    };
    // Studio settings subpages with desktop master-detail panes (model
    // providers, local agents, prompt/tool categories, data sections). On a
    // phone show the list full-width first, then the selected detail with a
    // back-to-list bar. Desktop layout stays untouched.
    let mobileSplit = { path: null, view: 'list', type: null, root: null, list: null, detail: null, back: null };
    let mobileSplitListIntent = 0;
    const isMountedElement = (el) => el instanceof HTMLElement && el.isConnected;
    const detachMobileSplit = () => {
      if (mobileSplit.back) mobileSplit.back.remove();
      if (mobileSplit.root) mobileSplit.root.removeAttribute('data-cherry-mobile-split');
      if (mobileSplit.list) mobileSplit.list.removeAttribute('data-cherry-mobile-role');
      if (mobileSplit.detail) mobileSplit.detail.removeAttribute('data-cherry-mobile-role');
      mobileSplit.root = null; mobileSplit.list = null; mobileSplit.detail = null; mobileSplit.back = null; mobileSplit.type = null;
    };
    const findMobileSplit = () => {
      if (!mobileUiQuery.matches) return null;
      const settingsView = document.querySelector('[data-ui~="settings.view"]');
      if (!settingsView) return null;
      const rootVisible = (root) => {
        if (!(root instanceof HTMLElement) || !root.isConnected) return false;
        const rect = root.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && getComputedStyle(root).display !== 'none';
      };
      const pick = (root, listSelector, detailSelector, type) => {
        if (!rootVisible(root)) return null;
        const list = root.querySelector(':scope > ' + listSelector);
        const detail = root.querySelector(':scope > ' + detailSelector);
        if (!(list instanceof HTMLElement) || !(detail instanceof HTMLElement) || !list.isConnected || !detail.isConnected) return null;
        return { root, list, detail, type };
      };
      const providerRoot = [...settingsView.querySelectorAll('[data-ui="settings.provider-settings-content"]')].find(rootVisible);
      if (providerRoot) {
        const found = pick(providerRoot, '[data-ui="settings.provider-list"]', '[data-ui="settings.provider-settings"]', 'provider');
        if (found) return found;
      }
      const agentsRoot = [...settingsView.querySelectorAll('[data-ui="code.view"]')].find(rootVisible);
      if (agentsRoot) {
        const found = pick(agentsRoot, '[data-ui="code.navigation"]', '[data-ui="code.content"]', 'agents');
        if (found) return found;
      }
      for (const list of settingsView.querySelectorAll('nav[data-ui="settings.submenu"]')) {
        if (!(list instanceof HTMLElement) || !list.isConnected) continue;
        const root = list.parentElement;
        const detail = list.nextElementSibling;
        if (!rootVisible(root) || !(detail instanceof HTMLElement) || !detail.isConnected) continue;
        return { root, list, detail, type: 'submenu' };
      }
      return null;
    };
    const applyMobileSplitView = (view) => {
      const { root, list, detail } = mobileSplit;
      if (!isMountedElement(root) || !isMountedElement(list) || !isMountedElement(detail)) return;
      mobileSplit.view = view;
      root.setAttribute('data-cherry-mobile-split', view);
      list.setAttribute('data-cherry-mobile-role', 'list');
      detail.setAttribute('data-cherry-mobile-role', 'detail');
      if (!isMountedElement(mobileSplit.back)) {
        const back = document.createElement('button');
        back.type = 'button';
        back.className = 'cherry-mobile-settings-back';
        back.setAttribute('aria-label', '返回列表');
        back.textContent = '← 返回列表';
        back.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (mobileSplit.root === root) {
            applyMobileSplitView('list');
            observeMobileSettings();
          }
        });
        // Reuse an orphaned button after a React re-render when possible.
        if (mobileSplit.back && mobileSplit.back.parentElement) mobileSplit.back.remove();
        root.append(back);
        mobileSplit.back = back;
      } else if (mobileSplit.back.parentElement !== root) {
        root.append(mobileSplit.back);
      }
    };
    const observeMobileSettings = () => {
      if (!mobileUiQuery.matches) {
        if (mobileSplit.root || mobileSplit.back) detachMobileSplit();
        mobileSplit.path = null; mobileSplit.view = 'list';
        return;
      }
      const pathname = location.pathname;
      if (mobileSplit.path !== pathname) {
        // Some submenu rows (工具提示词, 数据) are real routes. Selecting one
        // intentionally changes the pathname, so keep the pending detail view
        // when it follows a click on the visible list; reset only for normal
        // settings-category navigation or when leaving settings.
        const keepDetail = mobileSplit.view === 'detail' && mobileSplitListIntent &&
          Date.now() - mobileSplitListIntent < 5000 && pathname.startsWith('/settings/');
        if (mobileSplit.root) detachMobileSplit();
        mobileSplit.path = pathname;
        if (!keepDetail) {
          mobileSplit.view = 'list';
          mobileSplitListIntent = 0;
        }
      }
      const settingsView = document.querySelector('[data-ui~="settings.view"]');
      if (!settingsView) {
        // A subpage switch may briefly unmount the settings view while React
        // loads the next tab. Preserve the intended detail view for the same
        // path; only reset when the route has actually left settings.
        if (mobileSplit.root || mobileSplit.back) detachMobileSplit();
        if (!pathname.startsWith('/settings')) mobileSplit.view = 'list';
        return;
      }
      const found = findMobileSplit();
      if (!found) {
        if (mobileSplit.root) detachMobileSplit();
        return;
      }
      if (mobileSplit.root !== found.root || mobileSplit.list !== found.list || mobileSplit.detail !== found.detail || mobileSplit.type !== found.type) {
        if (mobileSplit.root) detachMobileSplit();
        mobileSplit.root = found.root; mobileSplit.list = found.list; mobileSplit.detail = found.detail; mobileSplit.type = found.type; mobileSplit.back = null;
      }
      applyMobileSplitView(mobileSplit.view);
    };
    document.addEventListener('click', (event) => {
      if (!mobileUiQuery.matches || !mobileSplit.root || !mobileSplit.list || !isMountedElement(mobileSplit.list)) return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      if (!mobileSplit.list.contains(target)) {
        // Any click outside the list (settings navigation, Studio menu, etc.)
        // cancels a pending list-to-detail intent.
        if (!target.closest('.cherry-mobile-settings-back')) mobileSplitListIntent = 0;
        return;
      }
      const list = mobileSplit.list;
      let openDetail = false;
      if (mobileSplit.type === 'provider') {
        openDetail = !!target.closest('[data-ui="settings.provider-list-item.button"]');
      } else if (mobileSplit.type === 'agents') {
        const button = target.closest('button');
        if (button && list.contains(button) && button.closest('[data-ui="part:scroll-area"]') && !button.disabled) {
          const aria = button.getAttribute('aria-label') || '';
          openDetail = !aria.includes('更多') && !aria.includes('拖动以重新排序') && aria !== '重新检测';
        }
      } else {
        const action = target.closest('button, a, [role="menuitem"], [role="tab"]');
        openDetail = !!action && list.contains(action) && !action.disabled;
      }
      if (!openDetail) return;
      // Selecting a row can remount the split root or navigate to a sub-route
      // while the upstream detail loads. Remember the intended view and
      // re-apply as soon as the new root appears instead of falling back to
      // the list view.
      mobileSplitListIntent = Date.now();
      mobileSplit.view = 'detail';
      let splitTries = 0;
      const openSplitDetail = () => {
        observeMobileSettings();
        if (mobileSplit.root && mobileSplit.root.isConnected && mobileSplit.root.getAttribute('data-cherry-mobile-split') === 'detail') return;
        splitTries++;
        if (splitTries < 20) setTimeout(openSplitDetail, 80);
      };
      setTimeout(openSplitDetail, 30);
    }, true);
    // Tapping the native Studio 通知 item opens the upstream notification
    // drawer; sync immediately instead of waiting for the one-second fallback.
    document.addEventListener('click', (event) => {
      const item = event.target instanceof Element && event.target.closest('[data-ui="part:dropdown-menu-content"] [role="menuitem"]');
      if (!item || !/通知/.test(item.textContent || '')) return;
      let attempts = 0;
      const syncForNotification = () => {
        observeMobilePane();
        attempts++;
        if (attempts < 14 && isMobileDrawerOpen()) setTimeout(syncForNotification, 70);
      };
      setTimeout(syncForNotification, 40);
    }, true);
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && isMobileDrawerOpen() && !getOpenNotificationDrawer()) { event.preventDefault(); event.stopPropagation(); closeMobileSidebar(); }
    }, true);
    // Some upstream click handlers stop propagation at document level; listen
    // on window capture so tapping the backdrop always closes the drawer.
    window.addEventListener('click', (event) => {
      if (!mobileBackdrop || event.target !== mobileBackdrop) return;
      event.preventDefault();
      event.stopPropagation();
      closeMobileSidebar();
    }, true);
    const onMobileUiChange = () => { syncMobileUiClass(); observeMobilePane(); observeMobileSettings(); };
    if (mobileUiQuery.addEventListener) mobileUiQuery.addEventListener('change', onMobileUiChange);
    else mobileUiQuery.addListener?.(onMobileUiChange);
    const observeMobileUi = () => { observeMobilePane(); observeMobileSettings(); };
    observeMobileUi();
    setInterval(observeMobileUi, 1000);
    ensureStudioWebStyles();
    const menu = document.createElement('a');
    menu.href = '/settings/general';
    menu.textContent = 'Web 设置';
    menu.title = '在当前页面打开 Web 设置，关闭后返回原界面';
    menu.className = 'cherry-web-account';
    menu.addEventListener('click', (event) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      openStudioWebPanel('service', null);
    }, true);
    document.body.append(menu);
    document.addEventListener('click', (event) => {
      const custom = event.target instanceof Element && event.target.closest('[data-cherry-web-tab]');
      if (custom) {
        event.preventDefault();
        event.stopPropagation();
        openStudioWebPanel(custom.getAttribute('data-cherry-web-tab'), document.querySelector('[data-ui~="settings.content"]') || document.querySelector('[data-ui~="settings.view"]'));
        return;
      }
      if (studioWebPanel && studioWebPanel.container && event.target instanceof Element &&
          event.target.closest('[data-ui="part:menu-item"]') && !event.target.closest('[data-cherry-web-settings-group]')) {
        closeStudioWebPanel();
      }
    }, true);
    let studioIntegrationTimer = 0;
    const studioIntegrationObserver = new MutationObserver(() => {
      if (studioIntegrationTimer) return;
      studioIntegrationTimer = setTimeout(() => { studioIntegrationTimer = 0; installStudioSettingsIntegration(); }, 60);
    });
    studioIntegrationObserver.observe(document.body, { childList: true, subtree: true });
    setInterval(installStudioSettingsIntegration, 1200);
    installStudioSettingsIntegration();
    document.addEventListener('click', (event) => {
      const link = event.target instanceof Element && event.target.closest('a[href]');
      if (link && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
        const address = new URL(link.href, location.origin);
        if (address.origin === location.origin && address.pathname.startsWith('/api/files/') && address.searchParams.get('inline') !== '1') {
          event.preventDefault(); event.stopPropagation(); void downloadAttachment(address.href); return;
        }
      }
      const button = event.target instanceof Element && event.target.closest('#setting-data-data-backup-restore button');
      if (!button) return;
      const buttons = button.closest('#setting-data-data-backup-restore').querySelectorAll('button');
      if (buttons.length !== 2) return;
      event.preventDefault();
      event.stopPropagation();
      openStudioWebPanel('backup', button.closest('[data-ui~="settings.content"]') || document.querySelector('[data-ui~="settings.content"]') || document.querySelector('[data-ui~="settings.view"]'));
    }, true);
    // Official chat and Agent views normally open http(s) links with window.open
    // (or Electron's embedded browser pane). Intercept external anchor clicks in
    // the capture phase so the browser performs a native, user-gesture-driven
    // target=_blank navigation instead, without React's preventDefault blocking it.
    const externalLinkProtocols = new Set(['https:', 'http:', 'mailto:']);
    document.addEventListener('click', (event) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element && event.target.closest('a[href]');
      if (!link || link.hasAttribute('download')) return;
      let url;
      try { url = new URL(link.href, location.origin); } catch { return; }
      if (!externalLinkProtocols.has(url.protocol)) return;
      if (url.protocol !== 'mailto:' && url.origin === location.origin) return;
      event.stopPropagation();
      if (url.protocol !== 'mailto:') {
        if (link.target !== '_blank') link.target = '_blank';
        if (!/\bnoopener\b/.test(link.rel)) link.rel = 'noopener noreferrer';
      }
    }, true);
    json('/api/version').then((version) => {
      if (version.upstreamNewer) {
        const notice = document.createElement('span');
        notice.className = 'cherry-web-version';
        notice.textContent = ' · 官方有新版本';
        menu.append(notice);
      }
    }).catch(() => {});
    if (window.visualViewport) {
      const updateHeight = () => {
        const viewport = window.visualViewport;
        document.documentElement.style.setProperty('--cherry-viewport', Math.round(viewport.height) + 'px');
        document.documentElement.style.setProperty('--cherry-viewport-top', Math.max(0, Math.round(viewport.offsetTop)) + 'px');
      };
      updateHeight();
      window.visualViewport.addEventListener('resize', updateHeight);
      window.visualViewport.addEventListener('scroll', updateHeight);
      window.addEventListener('orientationchange', updateHeight);
    }
    const ensureRouteNotice = (className, active, text) => {
      const existing = document.querySelector('.' + className);
      if (!active) { existing?.remove(); return; }
      if (existing || !document.body) return;
      const note = document.createElement('div');
      note.className = className + ' cherry-web-notice';
      note.setAttribute('role', 'note');
      note.textContent = text;
      const close = document.createElement('button'); close.type = 'button'; close.setAttribute('aria-label', '关闭通知'); close.textContent = '×';
      close.onclick = () => { note.remove(); if (className === 'cherry-web-legacy-agent-notice') sessionStorage.removeItem('cherry-web.legacy-agent-notice'); }; note.append(close); document.body.append(note);
    };
    const installRouteNotices = () => {
      ensureRouteNotice('cherry-web-scan-notice', location.pathname === '/app/marketplace/scan',
        'Web 版不会扫描服务器或你电脑上的本机目录，因此本页保持为空。若要导入本地技能或扩展包，请使用扩展页面上传 ZIP/扩展包。');
      if (location.pathname === '/app/agents' && new URLSearchParams(location.search).get('legacy') === '1') sessionStorage.setItem('cherry-web.legacy-agent-notice', '1');
      else if (!location.pathname.startsWith('/app/agents')) sessionStorage.removeItem('cherry-web.legacy-agent-notice');
      const legacyAgent = location.pathname.startsWith('/app/agents') && sessionStorage.getItem('cherry-web.legacy-agent-notice') === '1';
      ensureRouteNotice('cherry-web-legacy-agent-notice', legacyAgent,
        '这个会话属于桌面端旧 Claude Code Agent，Web 只运行受控 Pi Durable Agent，旧会话历史仍保留。请点击左上角「添加智能体」，在向导中选择 Pi Durable 和可用模型创建 Web 受控 Agent。');
    };
    const routeObserver = new MutationObserver(installRouteNotices);
    routeObserver.observe(document.documentElement, { childList: true, subtree: true });
    setInterval(installRouteNotices, 1200);
    installRouteNotices();
    const rewrite = (element) => {
      if (!(element instanceof Element)) return;
      if (element.matches('img[src],audio[src],video[src],source[src],a[href]')) {
        const link = element.tagName === 'A';
        const attr = link ? 'href' : 'src';
        const local = localAttachmentUrl(element.getAttribute(attr), element.getAttribute('download') || '', !link);
        if (local) element.setAttribute(attr, local);
      }
      for (const child of element.querySelectorAll('img[src],audio[src],video[src],source[src],a[href]')) rewrite(child);
    };
    new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === 'attributes') rewrite(record.target);
        else for (const node of record.addedNodes) rewrite(node);
      }
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['src', 'href'] });
    // Also repair elements that already exist when the observer is installed.
    rewrite(document.body);
    // A file:// image can fail before a later mutation rewrites it. Intercept
    // that error in the capture phase, replace only a valid staged/managed URL
    // with its authenticated same-origin endpoint, and keep React's onError
    // handler from turning a recoverable image into a permanent error card.
    document.addEventListener('error', (event) => {
      const target = event.target;
      if (!(target instanceof Element) || !target.matches('img[src],audio[src],video[src],source[src]')) return;
      const local = localAttachmentUrl(target.getAttribute('src'), '', true);
      if (!local) return;
      event.stopImmediatePropagation();
      target.setAttribute('src', local);
    }, true);
  }, { once: true });
})();
