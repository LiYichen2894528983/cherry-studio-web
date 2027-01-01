'use strict';

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

function layout(title, content, script = '', theme = '') {
  return `<!doctype html>
<html lang="zh-CN"${theme ? ` data-theme="${theme}"` : ''}><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · Cherry Studio Web</title><link rel="stylesheet" href="/web/site.css">
<link rel="manifest" href="/manifest.webmanifest"><script src="/web/install.js" defer></script>${script}
</head><body><main>${content}</main></body></html>`;
}

function loginPage(next, error = '') {
  return layout('登录', `<section class="login">
  <img class="logo" src="/web/logo.png" alt="" width="56" height="56">
  <h1>Cherry Studio Web</h1><p class="secondary">登录到你的 AI 工作台</p>
  <form method="post" action="/api/auth/login">
    <input type="hidden" name="next" value="${escapeHtml(next)}">
    <label for="password">访问密码</label>
    <input type="password" id="password" name="password" autocomplete="current-password" required maxlength="256" autofocus>
    ${error ? '<p class="error" role="alert">' + escapeHtml(error) + '</p>' : ''}
    <button class="primary" type="submit">登录</button>
  </form>
</section>`);
}

function accountPage(view = '', theme = '') {
  const embed = view === 'backup' || view === 'service' ? view : '';
  return layout('Web 设置', `<section class="account"${embed ? ` data-embed="${embed}"` : ''}>
  <a href="/">← 返回工作台</a><h1>Web 设置</h1>
  ${embed ? '' : '<p class="credentials-link"><a href="/credentials">真实密钥查看与安全设置 →</a></p>'}
  <div data-account-panel="service">
  <dl class="versions">
    <div><dt>当前上游基线</dt><dd id="baseline">—</dd></div>
    <div><dt>官方最新稳定版</dt><dd id="latest">—</dd></div>
    <div><dt>当前 Web 版本</dt><dd id="web-version">—</dd></div>
    <div><dt>可部署 Web 版本</dt><dd id="available">—</dd></div>
  </dl>
  <p class="secondary" id="version-state" role="status"></p>
  <div class="actions"><button type="button" id="refresh">检查更新</button><a id="release" target="_blank" rel="noopener noreferrer" hidden>查看官方更新说明</a></div>
  <form id="sources">
    <h2>更新来源</h2>
    <p class="secondary">留空使用 GitHub。源码 URL 可使用 {tag} 和 {commit}，下载时按固定 SHA-256 校验。</p>
    <label for="release-url">版本检测 URL</label>
    <input id="release-url" name="releaseUrl" placeholder="https://api.github.com/repos/CherryHQ/cherry-studio/releases/latest">
    <label for="source-url">源码下载 URL 模板</label>
    <input id="source-url" name="sourceUrl" placeholder="https://codeload.github.com/CherryHQ/cherry-studio/tar.gz/{commit}">
    <div class="actions"><button type="button" id="test-sources">测试连接</button><button type="submit" class="primary">保存</button></div>
    <p id="source-state" role="status"></p>
  </form>
  <form id="auto-archive">
    <h2>自动归档不用的对话</h2>
    <p class="secondary">开启后每小时检查一次，把超过设定天数没有活动的对话移入「归档」。置顶的对话会自动保留；也可以在对话列表右键点击一个对话，选择「保留此对话」，不参与自动归档。归档后的对话可在「设置 → 归档」恢复，直到清理周期到期。</p>
    <label class="check" for="auto-archive-enabled"><input type="checkbox" id="auto-archive-enabled"> 启用定期自动归档</label>
    <label for="auto-archive-days">闲置超过多少天（1–3650）</label>
    <input id="auto-archive-days" type="number" min="1" max="3650" step="1" inputmode="numeric" value="30" required>
    <div class="actions"><button type="submit" class="primary">保存自动归档设置</button><button type="button" id="auto-archive-run">立即检查并归档</button></div>
    <p id="auto-archive-state" role="status"></p>
  </form>
  </div>
  <div data-account-panel="backup">
  <form method="post" action="/api/backup/export" id="backup-export">
    <h2>备份与恢复</h2>
    <p class="secondary">下载官方 ZIP 备份。文件包含对话、设置、附件及模型凭据，请妥善保管。</p>
    <button type="submit">下载备份</button>
    <div id="export-progress" class="transfer-progress" hidden><progress id="export-bar" max="100" aria-label="备份下载进度"></progress><p id="export-state" role="status"></p></div>
  </form>
  <form id="backup-restore">
    <label for="backup-file">恢复官方备份</label>
    <p class="secondary">可直接选择桌面端生成的官方 V2 ZIP。恢复会替换实例数据并重启服务。</p>
    <input id="backup-file" type="file" accept=".zip,application/zip" required>
    <div class="actions"><button type="submit">恢复备份</button></div>
    <div id="restore-progress" class="transfer-progress" hidden><progress id="restore-bar" max="100" aria-label="备份恢复进度"></progress><p id="backup-state" role="status"></p></div>
  </form>
  </div>
  <div data-account-panel="memory">
  <form id="memory-settings">
    <h2>对话记忆</h2>
    <p class="secondary">普通对话完成后，用现有「快速模型」异步提炼长期偏好和事实，保存到服务器数据目录。默认关闭；关闭时不向模型注入记忆，也不调用快速模型。不会修改 Agent 自己的记忆。</p>
    <label class="check" for="memory-enabled"><input type="checkbox" id="memory-enabled"> 启用对话记忆</label>
    <div class="actions"><button type="submit" class="primary">保存记忆设置</button><a href="/memory">查看和管理记忆 →</a></div>
    <p id="memory-settings-state" role="status"></p>
  </form>
  </div>
  <form class="logout" method="post" action="/api/auth/logout"><button type="submit">退出登录</button></form>
</section>`, '<script src="/web/transfer.js" defer></script><script src="/web/account.js" defer></script>', theme);
}

function memoryPage(embed = false, theme = '') {
  const nav = embed ? '' : '<nav class="memory-nav"><a href="/account">← Web 设置</a><a href="/">返回工作台</a></nav>';
  return layout('对话记忆', `<section class="memory${embed ? ' embedded' : ''}">
  ${nav}<h1>对话记忆</h1>
  <p class="secondary">只作用于普通对话助手；Agent 的 SOUL / USER / FACT / JOURNAL 记忆不受影响。记忆以可移植的 Markdown 库保存在服务器数据卷中。</p>
  <div class="memory-toolbar"><button type="button" id="memory-toggle" disabled>正在读取…</button><span id="memory-toggle-state" role="status"></span></div>
  <div id="memory-status" class="memory-status" role="status">正在读取记忆状态…</div>
  <div class="memory-columns">
    <div class="memory-list-pane">
      <div class="memory-search"><label for="memory-search">搜索记忆页面</label><div class="memory-search-row"><input id="memory-search" type="search" placeholder="输入关键词或路径，例如 咖啡、项目"><button type="button" id="memory-search-button">搜索</button><button type="button" id="memory-refresh">刷新</button></div></div>
      <p id="memory-count" class="secondary"></p>
      <ul id="memory-pages" class="memory-pages"></ul>
    </div>
    <div class="memory-editor-pane">
      <h2 id="memory-editor-title">选择一页查看或编辑</h2>
      <p id="memory-editor-meta" class="secondary">左侧列出元记忆与普通记忆页。SOUL.md 仅由用户手动维护，提炼器不会修改它。</p>
      <label for="memory-content">Markdown 内容</label>
      <textarea id="memory-content" rows="20" spellcheck="false" placeholder="从左侧选择页面"></textarea>
      <div class="actions"><button type="button" id="memory-save" class="primary" disabled>保存页面</button><button type="button" id="memory-delete" disabled>删除页面</button></div>
      <p id="memory-editor-state" role="status"></p>
    </div>
  </div>
</section>`, '<link rel="stylesheet" href="/web/memory.css"><script src="/web/memory.js" defer></script>', theme);
}
function credentialsPage(embed = false, theme = '') {
  const nav = embed ? '' : '<nav class="credentials-nav"><a href="/account">← Web 设置</a><a href="/">返回工作台</a></nav>';
  return layout('真实密钥查看', `<section class="credentials${embed ? ' embedded' : ''}">
  ${nav}
  <h1>真实密钥查看</h1>
  <p class="secondary">普通设置页仍然只显示掩码或虚拟句柄；只有在这里主动点击“显示/复制”时，才通过专用接口读取真实值。</p>
  <div id="cred-security-status" class="cred-status" role="status">正在读取安全状态…</div>
  <div class="cred-actions">
    <button type="button" id="cred-refresh">刷新</button>
    <button type="button" id="cred-lock" hidden>立即锁定</button>
    <span id="cred-grant" class="secondary" role="status"></span>
  </div>
  <div id="cred-notice" class="cred-notice" role="status" hidden></div>
  <div class="cred-panel" id="cred-password-panel">
    <h2>二级密码</h2>
    <p class="secondary" id="cred-password-help">尚未设置二级密码。设置后，每次查看真实密钥前需要先验证。</p>
    <form id="cred-password-form" autocomplete="off">
      <label for="cred-login-password">登录密码</label>
      <input id="cred-login-password" type="password" autocomplete="current-password" required maxlength="256">
      <div id="cred-current-password-row" hidden>
        <label for="cred-current-password">当前二级密码</label>
        <input id="cred-current-password" type="password" autocomplete="off" maxlength="256">
      </div>
      <label for="cred-new-password">新二级密码</label>
      <input id="cred-new-password" type="password" autocomplete="new-password" required minlength="6" maxlength="256">
      <label for="cred-confirm-password">再次输入新二级密码</label>
      <input id="cred-confirm-password" type="password" autocomplete="new-password" required minlength="6" maxlength="256">
      <div class="actions"><button type="submit" class="primary" id="cred-password-submit">设置二级密码</button></div>
      <p class="secondary">至少 6 个字符，不能与登录密码相同；建议使用长口令。修改后所有临时授权立即失效；忘记时只能由服务器管理员在运维侧重置。</p>
    </form>
  </div>
  <div class="cred-panel" id="cred-stepup-panel" hidden>
    <h2>二次验证</h2>
    <p class="secondary">验证通过后 <strong id="cred-ttl-label">5 分钟</strong>内可查看或复制真实密钥；到期、锁定或退出登录后需要重新验证。</p>
    <form id="cred-stepup-form" autocomplete="off">
      <label for="cred-stepup-password">二级密码</label>
      <input id="cred-stepup-password" type="password" autocomplete="off" required maxlength="256">
      <div class="actions"><button type="submit" class="primary" id="cred-stepup-submit">验证并解锁</button></div>
      <p id="cred-stepup-state" role="status"></p>
    </form>
  </div>
  <div class="cred-list-section">
    <h2>凭据列表</h2>
    <p class="secondary">默认只显示掩码。真实值只保留在当前页面的内存中，会在 30 秒无操作、窗口失焦、页面隐藏或授权到期后自动隐藏；不写入 URL、LocalStorage 或 IndexedDB。</p>
    <div class="cred-filters">
      <label for="cred-search">搜索凭据</label>
      <input id="cred-search" type="search" placeholder="搜索服务商或凭据名称，例如 Tavily、MinerU、S3" autocomplete="off">
      <div id="cred-category-filters" class="cred-category-filters" role="group" aria-label="凭据分类"></div>
      <span id="cred-list-count" class="cred-list-count" role="status"></span>
    </div>
    <div id="cred-list" class="cred-list" aria-live="polite">正在读取凭据列表…</div>
  </div>
  <div class="cred-panel" id="cred-audit-panel">
    <h2>最近安全审计</h2>
    <p class="secondary">只记录操作结果与凭据定位信息，不记录真实 Key、密码或验证码。</p>
    <div class="actions"><button type="button" id="cred-audit-refresh">刷新审计</button></div>
    <ul id="cred-audit" class="cred-audit"></ul>
  </div>
</section>`, '<link rel="stylesheet" href="/web/credentials.css"><script src="/web/credentials.js" defer></script>', theme);
}

module.exports = { loginPage, accountPage, memoryPage, credentialsPage };
