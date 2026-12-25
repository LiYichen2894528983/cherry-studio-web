# Cherry Studio Web

面向个人自托管的 Cherry Studio 浏览器适配层。浏览器加载官方 **v2.2.11** React Renderer，官方 Electron Main 在服务端运行，继续使用上游 SQLite、附件存储和模型服务。适配代码集中在本仓库。

## 在 Linux x86_64 或 ARM64 启动

需要 x86_64（`linux/amd64`）或 ARM64（`linux/arm64`）、Docker Engine 和 Docker Compose v2。构建按 Docker 的目标平台选择对应的官方安装包。将目录复制到服务器，在项目根目录运行：

```sh
umask 077
cp .env.example .env
```

编辑 `.env` 中的 `CHERRY_PASSWORD`，设置 8–256 个字符的密码。执行：

```sh
docker compose up --build -d
docker compose logs -f cherry
```

访问 `http://服务器IP:8080`，登录后在官方引导或设置中添加供应商、兼容 API 地址和模型。端口可用 `CHERRY_PUBLISH_PORT` 修改。可用 `curl -fsS http://127.0.0.1:8080/healthz` 检查 Electron 是否就绪。

### 修改 Web 登录密码

编辑部署目录 `.env` 中的 `CHERRY_PASSWORD`，填写新的 8–256 字符密码，然后执行 `docker compose up -d --force-recreate --no-build cherry`。服务重启后使用新密码登录。

`cherry-data` 卷保存 SQLite、设置、密钥和附件。停止服务后对整个卷做一致性备份。保留原镜像、卷备份和上游提交记录后再调整上游版本。

### 桌面端与 Web 互导

| 方向 | 操作 |
| --- | --- |
| 桌面端 → Web | 在官方桌面端打开 **设置 → 数据** 下载备份 ZIP。在 Web 的 **设置 → 数据 → 恢复** 中上传同一个 ZIP。 |
| Web → 桌面端 | 在 Web 的 **设置 → 数据 → 备份** 下载 ZIP。到官方桌面端的 **设置 → 数据 → 恢复** 选中该文件。 |

两端均调用官方备份服务使用 V2 版式（归档版本 7），原文件可直接使用。需要附件时在源端生成完整备份。恢复由官方服务校验和暂存，重启后应用。Web 流式上传依赖服务器可用空间及反向代理上传配置。Web 备份下载、ZIP 恢复、手动 S3/WebDAV 备份与恢复，以及附件上传和下载均显示进度。恢复完成暂存后，服务器先返回确认响应，再重启应用；重新登录后可核对恢复结果。

已在未改动的官方 Windows v2.2.9 客户端与 WSL 中的 amd64 Linux Web 容器之间验证两个方向。话题、消息、设置及附件字节一致。ZIP 包含凭据，请妥善保管。Linux ARM64 实机互导以及依赖特定设备的路径和系统凭据需在目标环境验收。

### HTTPS

若反向代理运行在宿主机，将 `CHERRY_PUBLISH_BIND` 设为 `127.0.0.1`，将 `CHERRY_ORIGIN` 设为公开地址，例如 `https://cherry.example.com`。代理须保留浏览器使用的 Host，并转发 WebSocket Upgrade。Caddy 可以使用：

```caddyfile
cherry.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

经 HTTPS 访问时会话 Cookie 使用 `Secure`。直接使用 HTTP 端口时，通过防火墙或云安全组限定访问来源。容器以 UID 10001 运行，默认使用 Xvfb 和禁用 Chromium 沙箱的启动参数。开启 Chromium 沙箱前需在目标宿主机验证容器与用户命名空间配置。浏览器访问仅开放显式列出的业务接口。

## 更新与源码

本地 v2.2.11 构建同时应用 Eyes + DisclosureFix 补丁的 25 个 JS 文件。Linux 官方安装包逐文件校验通过后才替换。模型设置中的 Eyes 默认关闭，可选择支持图片输入的模型，为文本模型提供图片描述及文字转录。Markdown 的 `<details>` 和 `<summary>` 保留原生折叠渲染。

此前桌面与 Web 互导及功能验证记录以 v2.2.9 为基线。v2.2.10 新增的桌面 Agent 工作台、项目终端、计划任务等涉及本地执行的能力遵循现有 Web IPC 和受控 Agent 策略。v2.2.11 适配补充：普通聊天与受控 Agent 回答中的外部链接由浏览器原生打开，不再进入仅桌面可用的内嵌浏览器面板；助手和 Agent 的后续消息队列操作均经过白名单与输入校验；Agent 页只显示 Web 可运行的受控 Pi Durable Agent，桌面恢复的 Claude Code 内置 Agent 仍保留在数据中但不在 Web 展示。文件处理（含 MinerU）的引擎、密钥和连通性检测可在 Web 设置中保存，密钥仅以可逆句柄回显；Usage 的 CSV/Excel 导出在浏览器生成并下载；内置插件工具/技能权限与按 Agent 的技能列表可读，自动批准开关在 Web 端强制关闭；MCP 的逐工具权限沿用 v2.2.11 的 toolSettings 格式并保持逐次审批。尚未开放 `file_processing.start_task` 等涉及服务器文件路径的本地执行能力。

工作台右上角的 **Web 设置** 可退出会话，查看固定上游版本、官方最新稳定版与 release notes，以及测试、保存或清空更新来源。单独设置版本查询 URL 和源码归档 URL 时，先把对应域名加入 `.env` 的 `CHERRY_MIRROR_HOSTS` 并重启服务。归档地址支持 `{tag}` 与 `{commit}`，留空使用 GitHub。URL 切换经过 HTTPS 和域名检查。

```sh
npm ci
npm test
npm run source:download
```

源码命令下载 `upstream.json` 锁定的归档并验证 SHA-256。为构建机选用镜像时，可设置 `CHERRY_SOURCE_URL`，或将实例生成的 `profile/web/web-sources.json` 路径设为 `CHERRY_SOURCE_SETTINGS_FILE`。镜像构建使用上游对应架构的 Debian 包。`CHERRY_DEB_URL` 可覆盖当前架构的下载地址，仍须匹配锁文件内该架构的校验值。

GitHub Actions 在两种架构的 Linux 运行器上分别构建并检查启动。在配置了 GitHub Packages 的仓库中，推送与 `package.json` 匹配的 `web-v<版本>` 标签后，流程发布 amd64、arm64 镜像和一个可自动选择架构的统一标签。升级时先下载官方 ZIP、记录当前镜像标签，然后填写 `.env` 的 `CHERRY_IMAGE`，运行 `docker compose pull cherry` 和 `docker compose up -d --no-build cherry`。回退时切换回旧镜像，再按需恢复升级前的 ZIP。

## 知识库、MCP、Agent 与技能

知识库沿用官方页面，可创建知识库、添加浏览器上传的文档和文本笔记、重新索引及检索。已验证上传 TXT 后在另一会话进行关键词召回，也用本机测试嵌入服务验证了实际向量索引及无关键词重合的召回。

使用 MCP 前，在 `.env` 的 `CHERRY_MCP_HTTP_URLS` 中用逗号列出可信的完整 HTTP 地址。stdio 只接受 `CHERRY_MCP_STDIO` 中逐项批准的绝对可执行文件及固定参数数组，需由部署者事先安装。设置后重启服务，再从原版 MCP 设置添加。已验证 Streamable HTTP 服务的目录和资源读取，以及受控 stdio 服务的资源读取。

助手对话支持原版的自动和手动 MCP 选择模式。自动模式使用已启用且符合服务端配置的 MCP，包括内置网页读取与顺序思考服务。在对话中看到工具审批卡后，可以批准或拒绝。Web 对话中的外部 MCP 工具与有副作用的内置工具需要逐次批准；内置只读的 `web_search` / `web_fetch`、知识库读取（`kb_search`/`kb_read`/`kb_list`）、纯界面渲染 `render_ui`，以及随包只读 MCP 工具：CherryFetch（`@cherry/fetch`）的 `fetch_html` / `fetch_markdown` / `fetch_txt` / `fetch_json`、顺序思考 `sequentialthinking`、Brave 搜索（启用时）`brave_web_search` / `brave_local_search`、知识图谱只读 `read_graph` / `search_nodes` / `open_nodes`，均自动执行，不再逐次弹确认。随包 CherryFetch 在目标网站返回非标准响应头或长度不匹配、Node HTTP 解析器拒绝读取时，会改由系统 curl 按同样限制重试（每个跳转重新做私有地址安全校验、最多 5 次重定向、正文上限 1 MiB、跨域移除敏感请求头）；普通请求仍走原实现。已验证拒绝时不会发起工具执行、批准时执行一次，并在原版对话历史中保留结果。

可在官方技能界面上传包含 `SKILL.md` 的 ZIP。已验证本地 ZIP 安装。v2.2.11 中 MCP、技能与插件的管理入口位于侧栏「扩展」。Web 的“本机导入”无法枚举访问者电脑或服务器目录：扫描结果保持为空态，不泄露服务器路径；需要安装扩展包时请使用浏览器上传 ZIP / 扩展包入口。

在 **Agent → 添加智能体** 选择 Pi 运行时和支持工具调用的模型，再新建系统工作区会话。可从原版输入框附加不超过 2 MiB 的 TXT、Markdown、CSV、TSV、JSON 或日志文档。服务器将附件复制进本会话工作区，在用户消息中提供相对路径。Agent 发起 `read` 时，`default` 模式下原版审批卡显示路径，用户逐次决定允许或拒绝。输入框的权限模式菜单可切换 `default` / `acceptEdits` / `auto` / `bypassPermissions`：后三种模式对工作区内的受限 `read` 自动放行，设置会持久化并保留 Web 工作区所有权标记。即使选择完全访问，Web Agent 运行时仍只提供这个只读、限工作区、限文本扩展名的工具，不会获得写入、Shell、网络或外部 MCP 工具。桌面备份中的旧 Agent 和历史仍保留；直接打开旧桌面的 Claude Code 会话链接时，Web 会回到受控 Agent 入口并提示新建带受控工作区的 Agent 运行新会话。

已用本地测试模型验证流式回复和跨会话历史，在 Edge 中验证上传与批准，并在 Windows 和 Ubuntu 24.04 x86_64 环境验证等待审批时取消、拒绝和批准三种结果。Linux 容器重启后可从官方 ZIP 恢复 Agent 审批历史。同一 ZIP 在原版 Windows 客户端恢复后保留了 Agent 历史和工作区文件原始字节。

## 对话长期记忆（普通 Chat，Web）

普通对话助手可选用长期记忆，独立于受控 Agent 自己的记忆文件。入口：**Web 设置（右上角）→ 对话记忆** 或在 `/memory` 管理页面；不启用时不会注入任何记忆，也不会调用快速模型。默认关闭。

- 存储：持久卷 `/data/profile/ChatMemory`（可用 `.env` 的 `CHERRY_CHAT_MEMORY_DIR` 修改），不是浏览器 localStorage。首次使用创建与 dsh-plugin-memory 兼容的 `SOUL.md`、`MEMORY.md`、`BOOTSTRAP.md`、`index.md`、`log.md` 和分类目录；已有文件绝不覆盖。`SOUL.md` 仅由用户手动编辑，快速模型不能改。
- 读取：每次普通 Chat 发出请求时实时读取记忆库。固定注入 `SOUL.md` + `MEMORY.md` + `index.md`，默认总预算 12000 字符并优先保住目录；同时用本轮真实用户消息对最新页面做 BM25F 检索（中文 2/3/4-gram、英文词、少量同义词；标题/标签/正文加权），最多 3 页、约 900 字符。注入只进入本次模型请求的 system prompt，不写入用户可见消息或数据库历史。
- 写入：助手正常完成并落库后，异步调用 Cherry 现有的「快速模型」（设置 → 模型服务 → 默认模型里的快速模型），允许 noop。模型只返回 JSON 操作，由服务端校验后只写普通记忆页（add/update/delete），同步 `index.md` 与 `log.md`。重复事实合并或更新；明确要求忘记时删除页。失败、超时、非法路径或 JSON 只记录状态，不影响聊天。同一 `topicId + 用户消息 ID` 只提炼一次，重试/重新生成不重复写入；任务按库串行执行。
- 管理：`/memory` 可搜索、查看、编辑记忆页和删除普通页，并显示最近一次提炼状态、耗时、错误、快速模型、存储目录和最近注入的页面。`last_access` 仅对实际命中并注入的页面按天更新。

## 性能与缓存（Web 适配层）

- 静态资源（官方 Renderer 的 JS/CSS/HTML 及 Web 适配脚本）在服务端按需生成 Brotli 或 gzip 压缩表示，并保存在有上限的 LRU 内存缓存中；同一资源、同一编码只压缩一次。浏览器端负责解压，后续请求通过 ETag / If-None-Match 获得 304，避免弱性能服务器重复压缩与传输大文件。
- `/web/*` 静态脚本默认私有缓存 5 分钟；Service Worker（`sw.js`）使用 `no-cache` 并要求校验 ETag，避免更新滞后。除保持 `no-store` 的入口 HTML 和主模块外，其余带哈希的官方资源沿用原有的 1 小时缓存。
- 静态响应缓存默认上限为 24 MiB，可用环境变量 `CHERRY_STATIC_CACHE_MB` 在 1–128 之间调整。缓存按字节数淘汰最久未使用的表示，不包含业务数据或凭据。
- S3/WebDAV 凭据编辑使用掩码回显保护，浏览器输入不再被掩码事件覆盖；历史遗留的掩码前缀会在启动时清理。S3 设置里保存为数字字符串的最大备份数在远程备份调用时按整数解析。

- S3「最大备份数」按整个存储桶（含配置的备份目录前缀）内全部 `cherry-studio.*.zip` 计算上限，手动 Web 备份、自动备份和旧桌面端备份统一轮换；其他文件名不受影响。每次 Web 备份完成、设置最大备份数或服务就绪后都会执行清理，设为 0 表示不限。清理仅针对 S3，其他对象的生命周期不受影响。

## 当前范围

| 项目 | 当前状态 |
| --- | --- |
| 登录、退出、过期与来源校验 | 网关提供口令防暴力尝试、会话 Cookie 和注销后的实时连接撤销。 |
| 工作台、供应商与聊天 | 使用原版 Renderer 和官方 Model、DataApi、AiStreamManager。浏览器优先打开聊天。已验证服务端密钥保存与脱敏，以及通过本机 Cherry Studio 官方 API 调用真实 DeepSeek Flash。WebSocket 正文和另一登录会话读出的已保存正文均与上游响应一致。 |
| 多设备 | 两个独立会话读取同一 SQLite 库，已验证 Electron 重启后能从 SQLite 读取此前对话。短暂断线按序号重放最近事件，超出重放范围时重新读取服务器状态。 |
| 附件 | 支持文件选择、粘贴和拖放适配，单文件上限 32 MiB。REST 上传在临时区完成，发送时交由官方文件服务固化。下载需要当前会话授权。 |
| 官方设置 | 已实测模型服务、个人信息及频道列表。频道目前提供只读查看。Cherry 账号授权沿用官方本机回跳，容器及远程访问显示操作说明。 |
| 移动端与 PWA | 提供安装清单、官方图标和离线连接提示。在 HTTPS 或本机安全上下文运行。已在 390 像素的浏览器模拟视口验证聊天输入区和 Service Worker。主题和会话宽度仍由原版「设置 → 外观」管理。 |
| Linux 镜像 | Dockerfile 和 Compose 支持 x86_64 与 ARM64，安装包按架构分别校验。已在 Ubuntu 24.04 WSL2 的临时 Docker 引擎中构建并运行 amd64 镜像，实测 Web 登录、跨会话、流式聊天、附件、关键词和向量检索、ZIP 导出及重启恢复。ARM64 已验证包校验值和 ASAR 打包，运行需在对应目标环境验收。 |
| 待完成或验收 | 其他可选官方页面、实体手机和 ARM64 容器。 |

## 上游与许可证

当前构建基线为 [CherryHQ/cherry-studio v2.2.11](https://github.com/CherryHQ/cherry-studio/releases/tag/v2.2.11)，提交 `6db105e3e575aae1e969d04e8d0c827e26f1f48a`。Web 入口、Preload 适配与 ASAR 扩展参考 [Cherry Studio Web Bridge](https://github.com/maomao3334/cherry-studio-web-bridge/tree/9233e3c89099fbe700247d55f3dc50632717bbe5)。

本项目使用 AGPL-3.0。对外提供服务或分发修改后的镜像时，随服务或镜像提供本项目和固定提交对应的源代码及构建说明。Cherry Studio 名称与资源归原权利人所有。

## 脱敏源码归档

每次修改后运行 `python3 scripts/export-project.py`，默认原子更新 `/root/cherry-studio-web.zip`。归档包含构建所需源码和示例配置；官方安装包可以在构建时重新下载并校验。

网络搜索设置支持官方的关键词搜索服务商与网页读取服务商的连接检测。密钥保存在服务端，浏览器读取的是用于编辑、删除和保留已有密钥的脱敏标识。

HTTP + IP 访问时，Web 适配层提供用于智能体目录缓存指纹的本地 SHA-512、SHA-384 和 SHA-256 兼容计算及文本剪贴板兼容处理，HTTPS 环境继续使用浏览器原生接口。任务涉及音频或数据设置时，无需安全上下文的本地兼容层会保持页面可用，实际录音仍要求 HTTPS 或本机安全上下文。

Web 页面加载时会优先打开地址中指定的工作区或设置路径，应用内切换工作区后也会同步浏览器地址栏，便于直接访问、刷新和重开当前页面。浏览器会话仍会恢复此前的标签页。

设置 → 归档 页面顶部提供「自动归档不用的对话」选项：可启用定期检查、设置闲置天数并立即执行扫描。后端每小时检查一次，并将超过设定天数没有活动的对话移入归档；置顶对话会自动保留，有未完成任务、正在生成等忙碌状态的对话也会被跳过。归档后的对话可在同一页面恢复，或在原有清理周期到期后清理。对话列表的右键菜单提供「保留此对话 / 取消保留此对话」操作，用于按对话手动设置保留；置顶带来的自动保留会随取消置顶而解除，手动保留保存在服务端 Web 配置目录。默认关闭。

Web 设置页（页面右上角「Web 设置」）也提供相同的自动归档选项。


窄屏下展开对话侧栏时会隐藏聊天头部的分支、调用链等右侧工具按钮，避免与侧栏切换按钮重叠；首次引导期间固定位置的「Web 设置」入口会暂时隐藏，避免遮挡「稍后设置」按钮。

### Studio 设置集成与免刷新切换

- 顶部「Web 设置」改为在当前 Studio 页面打开的分层设置面板，切换「对话记忆 / 备份与迁移 / 服务与更新」标签或关闭返回时不整页刷新，不丢失当前会话页面状态。
- 在 Studio 自带「设置」侧栏的「关于我们」之后注入三项入口：🧠 对话记忆、💾 备份与迁移、⚙️ 服务与更新；点击后设置内容区直接显示对应面板，样式由 Studio 自身承载。
- Studio 原有「数据」设置页的备份/恢复按钮不再跳到独立 `/account`，而是在当前设置页内打开备份与迁移面板。
- 记忆管理页新增「开启/关闭对话记忆」开关和状态，无需再回 Web 设置页。嵌入模式 `/memory?embed=1`、`/account?embed=backup|service` 仅隐藏导航和无关分区；独立 `/account`、`/memory` 仍保留为兼容直链。
- 说明：网页搜索/网页读取工具（`web_search`/`web_fetch`）跟随你在「网络搜索」中设置的供应商（如 Firecrawl）；`@cherry/fetch` 是独立的随包 MCP 服务，默认启用，所以工具列表里仍会出现 Fetch。不需要时可到「扩展」关闭它。

### 首屏主题、启动性能与持久登录优化

- **首屏主题一致**：`src/electron-adapter.cjs` 在返回入口 HTML 前读取已保存的 `ui.theme_mode`（不新增/不修改外观项）。`dark` / `light` 直接写到 `<html class>`，`system` 用首个内联脚本在样式渲染前按 `prefers-color-scheme` 加类；同时在 `#spinner` 存在期间给 `html.dark` / `html.light` 设置不透明背景与 `color-scheme`，React 接管后选择器自然失效，不改变最终主题。
- **首屏速度**：入口 HTML 去掉 Vite 生成的全部 `rel="modulepreload"` 链接（启动时曾触发约 244 个小模块请求；实测首绘 FCP 从数秒提前到亚秒级，模块图仍由入口 bundle 按需加载），并把 `/web/transfer.js` 设为 `defer`（`preload.js` 通过惰性代理访问 `window.CherryTransfer`）。
- **偏好 RPC 风暴**：`public/preload.js` 缓存 `preference:get-all` 的完整快照，后续 `preference:get` 命中本地缓存，`preference:get-multiple-raw` 合并读取，写操作与 `preference:changed` 事件使缓存失效/更新。启动 RPC 从约 400 次降到 50 次左右，`preference:get` 从约 395 次降到 0，解决长会话首开卡死、发送/引用点击无响应。
- **持久登录**：`src/gateway.cjs` 默认登录期限由 12 小时延长到 30 天，Cookie 仍为 `HttpOnly; SameSite=Strict; Path=/`（HTTPS 时加 `Secure`）并带 `Max-Age=2592000`；可选 `sessionFile`（由 `src/boot.cjs` 指向 `/data/profile/web-sessions.json`，权限 0600）只保存 SHA-256 会话键与到期时间，不落原始 Cookie；服务重启可恢复会话，改密码后旧会话失效，登出撤销当前会话，最多保留 64 个会话。未新增任何外观配置项。
- **巡检修复**：`/api/auto-archive/protect` 在网关校验 UUID，拒绝非法 `topicId`（此前可写入保护列表）；`test/gateway.test.cjs` 增加持久 Cookie/重启恢复与 UUID 回归用例。

### 发送前图片附件预览修复（web0.1.41–0.1.42）

- **根因**：上游 composer 的 `getFilePreviewUrl` 把附件 `path` 转成桌面端 `file://` URL；浏览器从 HTTP 页面不能加载本地文件，导致悬停预览卡片触发 `onError` 显示“图片预览失败”，点击图片的预览弹窗同样拿不到图片。文件上传本身、`/api/files` 鉴权与响应头均正常。
- **修复**：`public/preload.js` 提供 `window.__cherryWebFilePreviewUrl`，将 `/data/profile/web-uploads/<uuid>/<name>` 转成当前会话可访问的 `/api/files/<uuid>?name=...&inline=1&stage=1`；`src/web-renderer.cjs` 只替换 `getFilePreviewUrl` 的两个桌面 URL 返回值，保留原 `path`、消息发送序列化和其他附件逻辑不变；同时在 DOM 重写器中补上初始扫描与 capture-phase 图片错误兜底，避免 `file://` 首次加载失败让 React 固定进入错误态。
- **测试**：新增 `test/attachment-preview.test.cjs`（上传后 `inline=1&stage=1` 返回 `image/png`、inline 头、字节一致、无 inline 时为 attachment、非法 stage 路径被拒）和 `test/web-renderer.test.cjs` 的预览 URL 改写用例；完整套件 119/119。

