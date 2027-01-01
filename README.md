# Cherry Studio Web

> 在 Linux 服务器上自托管 Cherry Studio 的浏览器适配层：服务端运行官方 Electron Main，浏览器加载官方 React Renderer，数据继续保存在你自己的服务器上。

[![Web](https://img.shields.io/badge/Web-v0.1.58-4e9d6d)](#)
[![Upstream](https://img.shields.io/badge/Upstream-v2.2.12-6c757d)](https://github.com/CherryHQ/cherry-studio/releases/tag/v2.2.12)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522-339933)](#)
[![License](https://img.shields.io/badge/License-AGPL--3.0--only-blue)](LICENSE)

![Cherry Studio Web 主界面](https://cdn.jsdelivr.net/gh/LiYichen2894528983/cherry-studio-web@8e9eceb4e54b54dadd57912610a4cf10befa9d0a/docs/screenshots/main-desktop.png)

## 目录

- [项目简介](#项目简介)
- [功能特性](#功能特性)
- [界面预览](#界面预览)
- [快速开始](#快速开始)
- [配置项](#配置项)
- [使用指南](#使用指南)
- [架构概览](#架构概览)
- [安全与权限边界](#安全与权限边界)
- [开发与测试](#开发与测试)
- [验证状态](#验证状态)
- [已知限制](#已知限制)
- [目录结构](#目录结构)
- [上游与许可证](#上游与许可证)

## 项目简介

Cherry Studio Web 面向希望把 Cherry Studio 放在自己的 Linux 服务器上、通过浏览器访问的个人用户。

它复用官方 Cherry Studio 的 React Renderer、Electron Main、SQLite 数据库、附件存储和模型调用链路；本仓库提供 Web 网关、口令登录与会话、ASAR 适配、受控权限策略、静态资源优化以及 Docker 部署配置。桌面端与 Web 端之间可通过官方备份 ZIP 互相迁移数据。

## 功能特性

- **浏览器工作台**：模型服务、流式聊天、多会话、消息分支、附件、知识库与设置页面。
- **自托管登录**：口令登录、HttpOnly 会话 Cookie、登录失败限速、30 天持久登录及重启后会话恢复。
- **附件与图片预览**：支持文件选择、粘贴、拖放上传；浏览器中的图片悬停卡片与点击预览通过 `/api/files` 鉴权接口加载，不再使用桌面端 `file://` 地址。
- **备份与迁移**：Web 下载 ZIP 备份、上传 ZIP 恢复；与官方桌面端互导话题、消息、设置与附件。支持 S3/WebDAV 备份与进度显示。
- **知识库与 MCP**：复用官方知识库页面；支持可信 HTTP MCP 与经部署者批准的 stdio 服务。对话中的外部 MCP 工具及有副作用的内置工具逐次审批。
- **受控 Agent 工作区**：Agent 仅可访问受控工作区内的只读文本文件，不会获得写入、Shell、网络或外部 MCP 工具；Web 端只运行受控 Pi Durable Agent。
- **对话长期记忆（可选）**：普通 Chat 可选择启用，默认关闭。使用与 dsh-plugin-memory 兼容的 Markdown 目录，读取 `SOUL.md` / `MEMORY.md` / `index.md`，并由“快速模型”在回复完成后异步提炼。
- **Eyes 视觉代理与 DisclosureFix**：可选调用视觉模型为文本模型描述图片，默认关闭；Markdown 的 `<details>` / `<summary>` 保留原生折叠渲染。
- **自动归档**：可在设置中启用长期未使用对话的自动归档，支持按对话手动保留；默认关闭。
- **Web 适配增强**：外部链接由浏览器原生打开；设置页集成对话记忆、备份迁移与服务更新面板；首屏主题一致化；静态资源 Brotli/gzip 缓存与 Service Worker 支持下线。
- **PWA / 移动端**：提供 Web App Manifest、图标与离线连接提示；手机/窄屏端默认完全收起侧栏，顶栏按钮以覆盖层抽屉打开会话列表，点遮罩或按 Esc 关闭。输入框内固定工具在手机上自动换行，全部固定工具与快捷面板按钮保持可见；抽屉底部还原 Studio 原生用户菜单入口（个人信息、订阅、通知、外观、导航、帮助、设置），原生设置页在手机端可全宽查看并返回；“Web 设置 / 关闭侧栏”位于抽屉外层固定底栏，不随会话列表重绘消失；自定义 Web 设置面板在手机端采用“菜单 → 详情”二级页面。模型服务、智能体、工具提示词、数据等 Studio 设置子页在手机上改为“全宽列表 → 全宽详情 → 返回列表”，不再把桌面主从两栏挤进手机屏；从 Studio 菜单打开通知中心时会临时隐藏会话抽屉层，通知内容可见可操作。实体手机的完整体验仍需进一步验收。

## 界面预览

<!-- 截图使用固定提交的 jsDelivr 地址，GitHub 会经图片代理/CDN 加载，避免 raw.githubusercontent.com 偶发 503 导致图片不显示。 -->

手机端聊天界面（393px 视口，展示 8 个固定工具自动换行）：

<p align="center">
  <img src="https://cdn.jsdelivr.net/gh/LiYichen2894528983/cherry-studio-web@8e9eceb4e54b54dadd57912610a4cf10befa9d0a/docs/screenshots/mobile-chat.png" alt="Cherry Studio Web 手机端聊天界面" width="320">
</p>

手机端抽屉底部：原生 Studio 账户菜单入口、Web 设置与关闭侧栏：

<p align="center">
  <img src="https://cdn.jsdelivr.net/gh/LiYichen2894528983/cherry-studio-web@8e9eceb4e54b54dadd57912610a4cf10befa9d0a/docs/screenshots/mobile-drawer.png" alt="Cherry Studio Web 手机端抽屉底部操作" width="320">
</p>

手机端 Studio 设置子页：模型服务列表全宽，点入后全宽详情并显示“返回列表”：

<p align="center">
  <img src="https://cdn.jsdelivr.net/gh/LiYichen2894528983/cherry-studio-web@8e9eceb4e54b54dadd57912610a4cf10befa9d0a/docs/screenshots/mobile-provider-list.png" alt="Cherry Studio Web 手机端模型服务列表全宽" width="300">
  <img src="https://cdn.jsdelivr.net/gh/LiYichen2894528983/cherry-studio-web@8e9eceb4e54b54dadd57912610a4cf10befa9d0a/docs/screenshots/mobile-provider-detail.png" alt="Cherry Studio Web 手机端模型服务详情全宽并带返回列表" width="300">
</p>

手机端 Studio 通知中心（从原生菜单“通知”打开）：

<p align="center">
  <img src="https://cdn.jsdelivr.net/gh/LiYichen2894528983/cherry-studio-web@8e9eceb4e54b54dadd57912610a4cf10befa9d0a/docs/screenshots/mobile-notify.png" alt="Cherry Studio Web 手机端通知中心" width="320">
</p>

## 快速开始

### 环境要求

- Linux `x86_64`（`linux/amd64`）或 `ARM64`（`linux/arm64`）
- Docker Engine
- Docker Compose v2

### 启动

```sh
umask 077
cp .env.example .env
```

编辑 `.env`，为 `CHERRY_PASSWORD` 设置 8–256 个字符的访问密码，然后执行：

```sh
docker compose up --build -d
docker compose logs -f cherry
```

浏览器访问 `http://服务器IP:8080`，登录后在 Cherry Studio 的设置中添加模型供应商、兼容 API 地址与模型。

检查服务是否就绪：

```sh
curl -fsS http://127.0.0.1:8080/healthz
```

### 修改登录密码

编辑 `.env` 中的 `CHERRY_PASSWORD`，然后重建并启动服务：

```sh
docker compose up -d --force-recreate --no-build cherry
```

### 数据持久化

`cherry-data` 卷保存 SQLite 数据库、设置、密钥和附件。停止服务后，对整个卷做一致性备份。升级或回退时，请同时保留原镜像标签、数据卷备份和上游提交记录，再切换版本。

## 配置项

以下变量在 `.env` 中配置，完整示例见 [`.env.example`](.env.example)。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `CHERRY_PASSWORD` | 无（必填） | 登录密码，8–256 个字符。 |
| `CHERRY_PUBLISH_PORT` | `8080` | 对外发布端口，容器内对应 `CHERRY_PORT`。 |
| `CHERRY_PUBLISH_BIND` | `0.0.0.0` | 监听地址。使用反向代理时建议设为 `127.0.0.1`。 |
| `CHERRY_ORIGIN` | 空 | 通过 HTTPS 反向代理访问时填写公开完整 origin，例如 `https://cherry.example.com`。 |
| `CHERRY_IMAGE` | 本地构建 | 使用已发布的 Web 镜像时填写镜像名。 |
| `CHERRY_BASE_REGISTRY` | `docker.io/library` | 构建基础镜像的来源仓库，可用于切换镜像源。 |
| `CHERRY_DEB_URL` | 官方 release | 当前架构官方 DEB 的下载地址，仍须匹配 `upstream.json` 中的 SHA-256。 |
| `CHERRY_MIRROR_HOSTS` | 空 | 允许更新检查/源码下载访问的额外镜像域名，逗号分隔。 |
| `CHERRY_RELEASE_URL` | 空 | 自定义版本查询 URL；留空使用 GitHub。 |
| `CHERRY_SOURCE_URL` | 空 | 自定义源码归档 URL，支持 `{tag}` 与 `{commit}`。 |
| `CHERRY_MCP_HTTP_URLS` | 空 | 预先信任的 MCP HTTP 地址，逗号分隔。 |
| `CHERRY_MCP_STDIO` | 空 | 经批准的 stdio 命令与固定参数 JSON；可执行文件需事先安装。 |
| `CHERRY_CHAT_MEMORY_DIR` | `/data/profile/ChatMemory` | 普通 Chat 长期记忆的 Markdown 目录（位于持久卷）。 |
| `CHERRY_REVEAL_MODE` | `step-up` | 真实密钥查看模式：`step-up` 需要二级验证；仅部署者显式设为 `direct` 才启用直接显示。 |
| `CHERRY_REVEAL_GRANT_TTL_SECONDS` | `300` | step-up 授权有效期，范围 60–900 秒；绝对过期、不滑动续期。 |
| `CHERRY_SECURITY_DIR` | `/data/profile/WebSecurity` | 二级密码 Argon2id 哈希、限流状态与审计日志目录（位于持久卷，0700/0600）。 |
| `CHERRY_SECURITY_REQUIRE_HTTPS` | `1` | 默认要求 `CHERRY_ORIGIN` 为 HTTPS 才开放 `/api/credentials/*`；仅本机调试可设为 `0`。 |
| `CHERRY_ELECTRON_SANDBOX` | `0` | 默认禁用 Chromium 沙箱；仅在有隔离保障的宿主机环境中调整，并先做安全验证。 |

## 使用指南

### 模型与聊天

1. 登录 Web 工作台。
2. 在官方引导或设置中添加模型供应商、API 地址与模型。
3. 新建对话并发送消息；回复通过 WebSocket 流式返回，历史保存在服务端 SQLite。

### 桌面端与 Web 互导

| 方向 | 操作 |
| --- | --- |
| 桌面端 → Web | 在官方桌面端打开 **设置 → 数据** 下载备份 ZIP；在 Web 的 **设置 → 数据 → 恢复** 上传同一个 ZIP。 |
| Web → 桌面端 | 在 Web 的 **设置 → 数据 → 备份** 下载 ZIP；到官方桌面端的 **设置 → 数据 → 恢复** 选中该文件。 |

需要附件时请在源端生成完整备份。ZIP 可能包含凭据，请妥善保管。

### 长期记忆

入口：**Web 设置 → 对话记忆**，或访问 `/memory`。默认关闭；不启用时不会注入任何记忆，也不会调用快速模型。快速模型在 **设置 → 模型服务 → 默认模型** 中配置。`SOUL.md` 只能由用户手动编辑，模型只能写普通记忆页。

### 自动归档

在 **设置 → 归档** 或 **Web 设置** 中启用“自动归档不用的对话”，可配置闲置天数并立即扫描。置顶、有未完成任务或正在生成的对话会被保留。默认关闭。

### MCP 与受控 Agent

- MCP 前请先在 `.env` 中配置 `CHERRY_MCP_HTTP_URLS` 或 `CHERRY_MCP_STDIO`，重启服务后在原版 MCP 设置中添加。
- 外部 MCP 工具与有副作用的内置工具逐次审批；只读内置工具、知识库读取、`render_ui` 及随包只读 MCP 工具按白名单自动执行。
- Agent 在 **Agent → 添加智能体** 中创建；Web 只提供受控、只读、限定工作区和文本扩展名的工具。桌面端旧 Claude Code 会话历史会保留，但不在 Web 端执行。

### 真实密钥查看与二级验证

- 普通设置页继续只显示掩码或虚拟句柄；真实值通过独立的 `/api/credentials/reveal` 按需读取。模型服务 API Key、网络搜索服务商配置、文档解析/MinerU API Key、**设置 → 数据 → S3 兼容存储**（Access Key ID / Secret Access Key）和 **WebDAV 密码** 字段下方都有提示与 **查看真实 Key（需二级验证）** 按钮。点击后在当前窗口弹出二级验证，只列出当前入口对应的真实 Key（例如当前服务商的 Key、当前搜索服务，或当前 S3/WebDAV 字段），可直接复制；60 秒无操作或关闭弹窗后自动清除，不用再去全部凭据列表里查找。**Web 设置 → 🔑 真实密钥** 仍保留完整列表，并提供分类筛选按钮与搜索框（可按服务商、凭据名称、字段过滤）。
- 覆盖六类当前被掩码的凭据：模型服务商 API Key、服务商 `authConfig` 敏感字段（AWS/GCP）、搜索服务 `apiKeys`/`basicAuthPassword`、MinerU 等文件处理 `apiKeys`、远程备份 S3/WebDAV 凭据、消息通道被掩码的配置字段。
- 默认 `step-up`：首次打开 `/credentials` 先填写登录密码并设置至少 6 个字符的二级密码；查看或复制真实值前需要二次验证，授权默认 5 分钟（绝对过期）。点击“复制”不会在页面展示真实值；点击“显示”会在当前页面内存中临时显示，30 秒无操作、窗口失焦、页面隐藏、授权到期或点击“立即锁定”后自动清除。真实值不写入 LocalStorage、IndexedDB、URL 或日志。
- 二级密码只保存 Argon2id（`m=19456 KiB, t=2, p=1`，16 字节随机盐、32 字节输出）PHC 哈希；文件位于 `/data/profile/WebSecurity/credentials.json`（0600，目录 0700）。同一时间只执行一个 Argon2 验证，单次验证内存约 19 MiB，适合 2C2G。
- 同一登录会话连续 5 次验证失败会锁定 15 分钟；重复触发递增到 30/60 分钟；同一 IP 每小时 20 次失败锁定 1 小时，返回 `429` 与 `Retry-After`。成功验证会清零计数。限流状态仅保存会话/来源哈希与到期时间。
- 退出登录、修改二级密码、立即锁定都会撤销当前查看授权；容器重启后内存授权失效，需要重新验证。忘记二级密码只能由服务器管理员在运维侧清除 `WebSecurity` 中的凭据文件后重启，不提供邮件/短信找回。
- 仅部署者在 `.env` 中显式设置 `CHERRY_REVEAL_MODE=direct` 才直接显示；默认 `step-up` 不会自动降级，页面不能切换模式。`/api/credentials/*` 默认要求公开 origin 为 HTTPS，否则返回 `403 HTTPS_REQUIRED`。
- 审计记录保存在 `/data/profile/WebSecurity/audit.log`（JSONL，0600）：记录验证成功/失败/锁定、设置/修改二级密码、reveal、锁定等，只含会话哈希、来源 IP、凭据定位信息，不含 Key、密码或验证码。文件按日志大小/日期轮转，7 天后 gzip，保留 90 天、总量上限 50 MB。审计写入失败时 reveal 拒绝返回真实值（fail-closed）。
- 当前版本未包含 TOTP、恢复码与多用户/RBAC；这些属于后续可选增强。

### HTTPS 与反向代理

将 `CHERRY_PUBLISH_BIND` 设为 `127.0.0.1`，`CHERRY_ORIGIN` 设为公开 HTTPS 地址，反向代理需保留 Host 并转发 WebSocket Upgrade；使用真实密钥查看时请同时转发真实客户端 IP 到 `X-Real-IP`，否则限流会归并到代理回环地址。Caddy 示例：

```caddyfile
cherry.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

HTTPS 访问时 Cookie 自动使用 `Secure`；直接通过 HTTP + IP 访问时，请用防火墙或云安全组限制来源。PWA 安装、Service Worker 和录音等能力要求 HTTPS 或本机安全上下文。

## 架构概览

```mermaid
flowchart TB
  B["浏览器 / PWA<br/>官方 React Renderer + /web 适配脚本"]
  G["Node.js Web 网关<br/>登录 · 会话 · API 白名单 · 静态缓存"]
  E["官方 Electron Main（服务端 / Xvfb）"]
  D[("SQLite / 设置 / 密钥 / 附件")]

  B <-->|HTTPS / WebSocket| G
  G <--> E
  E <--> D
```

- `upstream.json` 固定上游 tag、提交、源码 SHA-256 以及 amd64/arm64 官方 DEB 的 SHA-256。
- 构建阶段下载（或从 `vendor/` 离线读取）官方 DEB，校验通过后解包，并用 `scripts/patch-asar.cjs` 应用 Web 入口与适配补丁。
- 最终镜像以非 root 用户 `10001:10001` 运行，使用 Xvfb 与禁用 Chromium 沙箱的默认参数；`/data` 为持久卷。
- `src/` 包含网关、Electron 适配、策略、记忆、备份等 Node.js 模块；`public/` 包含浏览器端 preload、安装脚本样式和 Service Worker。

## 安全与权限边界

- 公网部署请使用 HTTPS 反向代理，并通过防火墙限制来源；访问口令应由部署者设置。
- 浏览器只能访问显式列出的业务接口；文件下载需要当前会话授权。
- Web 端不开放服务器文件路径扫描、本地目录枚举及需要桌面端执行能力的操作。
- MCP stdio 仅接受部署者预先批准的绝对可执行文件与固定参数。
- 受控 Agent 即使选择“完全访问”，仍只提供受控工作区内的只读、限文本扩展名工具；不会获得写入、Shell、网络或外部 MCP 权限。
- 容器默认使用 `--no-sandbox`；如要启用 Chromium 沙箱，请先在目标宿主机验证容器与用户命名空间配置。
- 备份 ZIP 与 `.env` 可能包含凭据，请勿提交到 Git 或公开分享。

## 开发与测试

需要 Node.js ≥ 22。

```sh
npm ci
npm test
node --test scripts/eyes-disclosure/tests/*.test.mjs
```

下载 `upstream.json` 锁定的源码归档并校验 SHA-256：

```sh
npm run source:download
```

修改项目文件后，维护者可运行以下命令生成脱敏源码归档：

```sh
python3 scripts/export-project.py
```

`npm test` 覆盖附件预览、Web Renderer 适配、移动端侧栏/视口、输入工具栏换行与长附件约束、抽屉外置底栏与原生 Studio 账户菜单、Studio 设置子页主从导航与通知层规则、自定义 Web 设置二级导航规则、网关登录/会话、文件处理鉴权、MCP 策略、长期记忆、每轮对话标题、拖动排序、模型设置、未读状态缓存、事件重放、自动归档、S3 保留策略等。Eyes/Disclosure 独立测试套件位于 `scripts/eyes-disclosure/tests/`。

## 验证状态

- Web 版本：`v0.1.58`（禁止浏览器密码管理器把登录密码自动填入 API Key/Secret/WebDAV 密码输入框；服务端拒绝把 WebUI 登录密码保存为任何支持的 API 凭据；再次恢复 Tavily 原密钥；保留临近弹窗验证、S3/WebDAV 入口、凭据页分类搜索、二级密码最小 6 位、Argon2id 与 HTTPS）。
- 上游基线：Cherry Studio `v2.2.12`，提交 `947ccd131c09475d56b60d5c42ef23fd3d114d59`。
- 自动测试：`npm test` 164/164；Eyes/Disclosure 独立测试 34/34。
- 构建：v0.1.43 已按 Dockerfile 完成 Linux amd64 干净全量构建；v0.1.44–v0.1.58 基于 clean v0.1.43 或上一版镜像增量更新 `package*.json`、`public/`、`src/`、依赖与必要的 ASAR 条目。
- Web 图片预览（v0.1.48）：真实生产 UI 验证两种入口——通过“上传附件”选择 PNG、以及直接粘贴 PNG 截图——悬停预览卡片与点击预览弹窗均加载成功，`/api/files/...inline=1&stage=1` 返回 `200 image/png`（测试图 2552×1308）。此前粘贴截图仍保留 `file:///__cherry_browser_file__/...` 临时路径，浏览器禁止加载导致“图片预览失败”；现将浏览器临时路径映射到已完成上传的 `web-uploads` 文件，预览不再请求 `file://`。
- 移动端输入区（v0.1.49）：真实生产 UI 用长附件名 `17982814834364052959301523153700.jpg` 加文本消息，在 360×740、393×852、320×568 深色视口验证：富文本输入区宽度不超过 composer（360px 下编辑区 292px / 输入框 294px，修复前被撑到 341.59px）；超长附件名在 token 内省略显示（`text-overflow: ellipsis`），换行文本首字完整可见（360px 下文本起点 x=44，composer 起点 x=28）。360px 下 8 个固定工具与输入快捷面板 `+` 同处首行（y=650），输入区高度由 166px 降至 132px；320px 下工具栏按预期换行且所有按钮可命中；body 均无横向溢出。桌面 1440×900 保持原布局（composer 1282×96、工具栏单行、附件与文字同行），无移动规则泄漏。
- 部署：2026-12-26 已切换到 `cherry-studio-web:2.2.12-web0.1.49`（在 v0.1.48 镜像上增量更新 `package*.json` 与 `public/`）。生产实例 `/healthz` 返回 200 且容器 healthy，登录后 `/api/version` 返回 `web: v0.1.49`，在线 `workspace.css` 包含长附件约束与窄屏工具栏规则并与源码哈希一致（`32419e39…`）。旧镜像 `cherry-studio-web:2.2.12-web0.1.48`、`cherry-studio-web:2.2.12-web0.1.47`、`cherry-studio-web:2.2.12-web0.1.46`、`cherry-studio-web:2.2.12-web0.1.45`、`cherry-studio-web:2.2.12-web0.1.44` 与 `2.2.12-web0.1.43` 保留用于回滚。0.1.43 曾完成登录、版本接口、附件上传/下载、真实 UI 中文隐私提示冒烟；0.1.44/0.1.45 完成健康、登录、版本接口与移动端静态资源在线校验；0.1.46 完成原生 Studio 账户/设置入口与抽屉底栏修复；0.1.47 完成手机端设置子页与通知中心修复；0.1.48 完成真实 UI 两种图片入口预览回归；本轮 0.1.49 完成真实手机视口输入区显示回归与测试会话/上传清理。
- 移动端（v0.1.45）：使用包含 8 个固定工具的实际配置，在 320/360/390/393px 视口验证 9 个按钮（8 个固定工具 + 输入快捷面板）全部可见可点、无横向溢出；深色抽屉背景不透明，底部“Web 设置 / 关闭侧栏”按钮高 44px 且可点；Web 设置面板默认显示菜单，选择后全宽显示详情并可返回菜单；桌面 1440×900 保持原侧栏、单行工具栏与标签式设置。此前 390px 验证覆盖默认隐藏 48px 侧栏、聊天区全宽、遮罩/Esc 关闭。
- 移动端 Studio 原生入口（v0.1.46）：在手机抽屉底部验证原生 Studio 账户按钮（44×44）可点，打开原生菜单“个人信息 / 订阅 / 通知 / 外观 / 导航 / 帮助 / 设置”7 项，每项高 44px 且可命中；点击“设置”进入 `/settings/profile`，返回按钮、设置、搜索设置均可点，返回后回到聊天。抽屉底部“Web 设置 / 关闭侧栏”为 body 级固定栏，经历 3 次开关循环、2400px 长列表内容、横竖屏切换及 320/360/390/393px 视口后仍可见可点；桌面 1440×900 原侧栏（48×900）与原生账户按钮保持正常，移动底栏隐藏。
- 移动端 Studio 设置与通知（v0.1.47）：在 393×705 深色视口验证模型服务、智能体、工具提示词、数据四类子页：列表全宽 379px、详情初始隐藏；点击条目后详情全宽 379px 且出现 44px 高“返回列表”，返回后列表恢复全宽、详情隐藏；列表行高 40px，body 横向无溢出。320/360px 下模型服务列表/详情均为 306/346px 可用全宽。点击 Studio 原生菜单“通知”后，通知中心（原生 drawer，339×657，位于 x48/y42）中心命中在通知内容内、“全部标为已读”可点，会话抽屉/底栏/遮罩临时隐藏；Esc 关闭通知后恢复会话抽屉。桌面 1440×900 模型服务保持三栏并排（设置导航 + 250px 提供商列表 + 926px 详情），未注入移动 split/back，保持原样。
- 每轮标题与排序/模型设置（v0.1.50）：
  - 对话标题：根因是上游 `afterPersist` 仅在首轮首个模型完成时调用总结，且 `canAutoRenameTopicName` 只接受空标题或首条消息派生标题。Web 新增 `src/topic-naming.cjs`，在每次助手回复持久化后读取该轮分支全部消息（24,000 字符总预算、单条 4,000 字符），调用快速模型偏好 `feature.quick_assistant.model_id`（本机为 `deepseek::deepseek-flash`）；按 topic 串行、30 秒超时，出错/超时/空输出/手动重命名/关闭开关时保留原标题。开关复用现有「对话命名 → 对话自动重命名」（`topic.naming.enabled`，位置：设置 → 默认模型 → 快速模型右侧设置按钮 → 对话命名），关闭时首次消息占位命名和每轮总结都不再更新。真实生产验证：临时主题第 1 轮标题「苹果的营养成分」，第 2 轮更新为「苹果和橙子的营养成分」（2 条 `[topic-naming] 已更新标题` 日志），关闭开关后第 3 轮保持原标题且无更新日志；之后恢复开关为开并删除临时主题。
  - 长按拖动：根因是上游虽内置 pointer/touch 长按 250ms 拖拽，但未固定对话在默认「最近活动时间」排序的助手分组下被 `canDragItem/canDropItem` 禁用。移动端运行时补丁对助手分组放行未固定对话拖拽，落下时自动切到手动排序并调用既有 `PATCH /topics/:id/order` 写入 `orderKey`。真实生产 393×852 触摸模拟：原始排序偏好 `{by:"lastActivityAt",direction:"desc"}` 下展开助手分组，未固定对话出现 `aria-roledescription="draggable"`；长按 450ms 拖动测试对话由 `[乙,甲]` 变为 `[甲,乙]`，排序偏好自动变为 `{by:"orderKey"}`，刷新后顺序保持；2 个临时主题已永久删除，排序偏好已恢复。
  - 模型设置：默认模型页从 7 行重复收敛为 5 行（默认助手 / 快速 / 翻译 / 视觉 / 绘画）；根因是打包的 ModelSettings 资产重复包含「快速模型 + 翻译模型」两段，且 Web 偏好白名单缺少 `feature.quick_assistant.model_id` 与 `feature.paintings.default_model_id`。真实生产设置页逐项修改并恢复：快速模型 DeepSeek V4 Pro、默认助手模型 DeepSeek V4 Pro、翻译模型 GPT 6 Luna、绘画模型 gpt-image-2 均可保存；最终全部恢复原值。开关「对话自动重命名」在快速模型设置抽屉中可见且为开启状态。
- 部署：2026-12-27 已切换到 `cherry-studio-web:2.2.12-web0.1.50`（基于 v0.1.49 增量更新 `package*.json`、`public/`、`src/` 与 ASAR 的 streamManager/ModelSettings 条目）。生产实例 `/healthz` 返回 200 且容器 healthy，`/api/version` 返回 `web: v0.1.50` / 上游 `v2.2.12`；v0.1.49 及更早镜像保留用于回滚。本轮测试创建的排序/标题临时主题已全部删除（活跃对话恢复为 157 个），模型取值、标题开关与排序偏好均恢复为测试前状态。
- 未读绿点与长思考重连（v0.1.51）：
  - 刷新后未读绿点误报：根因是渲染器通过 `window.api.cache.broadcastSync` 写入 `topic.stream.last_seen_completion.<topicId>`，桌面 preload 经 `ipcRenderer.send('cache:sync')` 送到主进程；Web preload 的 `send` 原为空实现，导致“已读”标记只存在当前页面内存，刷新后丢失。修复新增 `src/web-cache-sync.cjs`（仅接受该未读标记的真实时间戳写入、忽略渲染器首次挂载的 `null` 默认值，保存到适配层 overlay，并在 `cache:get-all-shared` 合并返回；首次载入对现有已完成主题一次性补齐已读迁移，消除旧误报），`public/preload.js` 转发 `cache:sync`，`src/electron-adapter.cjs` 接收 `cache:sync` 并广播到其他标签页。修复前生产共享缓存实测 8 条 `topic.stream.statuses.*` 为 done，但只有 1 条 `topic.stream.last_seen_completion.*` 且为 null；修复后生产 `window.api.cache.broadcastSync({type:'shared',key:...,value:123456789})` 写入的服务端共享快照可读到 `{value:123456789}`，桥接生效。新增 `test/unread-cache.test.cjs` 覆盖只允许未读键、一次性迁移、markSeen 更新与 preload/adapter 桥接。
  - 长思考期间自动刷新：根因是 WebSocket 事件历史仅保留最近 256 条/2MB；长思考会持续产生 `ai.stream.chunk` 等事件，短暂断线/缓冲背压或心跳误判导致重连游标落在窗口外，服务端回 `resumed:false`，Web preload 随即 `location.reload()`。整页刷新只重建前端，主进程中的模型回答继续，因此表现为“思考中网页自己刷新但回答未中断”。生产真实浏览器复现（修复前）：关闭页面 WebSocket 后发布 300 个服务端事件再重连，主框架导航从 3 次增至 4 次、页面注入 marker 丢失，确认触发 `/app/chat` 整页刷新。修复 `src/gateway.cjs`：事件重放窗口扩至 32,768 条/32MB，单连接 `bufferedAmount` 背压阈值提至 16MB，心跳容忍 2 次缺失 pong（约 40–60s）。修复后同一真实浏览器脚本发布 300 个事件再重连：导航次数保持 4 次不变、marker 仍为 `alive`、新 WebSocket 连接已建立（ws 2 条），无页面刷新。新增 `test/event-replay.test.cjs` 覆盖 300 个×约 10KB（超过旧 256 条和 2MB）断线事件完整重放且 `resumed:true`；本轮 `npm test` **153/153**。
- 部署（v0.1.51）：`cherry-studio-web:2.2.12-web0.1.51`（FROM v0.1.50 增量更新 `package*.json`、`public/`、`src/`）；容器 healthy、`/healthz` 200、`/api/version` 返回 `web: v0.1.51`。旧镜像保留回滚。测试只临时改动 `topic.naming_prompt`（300 次用于产生事件）并恢复为空；未新建/删除用户对话、未改模型偏好；缓存临时测试标记恢复为 null。
- 剪贴板复制（v0.1.52）：
  - 根因：模型编辑抽屉内的 `Qwen3.8 Flash` 模型 ID 复制按钮由上游 `useCopyToClipboard` / `CopyButton` 调用 `navigator.clipboard.writeText`。当前为 HTTP 非安全上下文，`public/browser-compat.js` 降级为临时 `textarea` + `document.execCommand('copy')`；但模型抽屉基于 Radix Dialog `role="dialog"` 并启用焦点陷阱，原降级把临时输入框追加到 `document.body`，聚焦立刻被 FocusScope 抢回抽屉内按钮，选区丢失，`execCommand('copy')` 仍可能返回 true，导致界面提示“已复制”而剪贴板实际为空。
  - 修复：`public/browser-compat.js` 的降级文本框优先追加到触发焦点所在的 `[role="dialog"]`、`[role="alertdialog"]` 或 `[aria-modal="true"]` 容器内，复制完成后移除并恢复原焦点；不在焦点陷阱内时仍追加到 `document.body`。新增 `test/browser-compat.test.cjs` 焦点陷阱场景、无对话框场景以及复制被拒绝时清理/拒绝用例。
  - 生产验证：修复前（v0.1.51）真实页面点击复制后粘贴回读 `pasted=""`、`modelId="qwen3.8-flash"`、toast 仍显示“已复制”；部署 v0.1.52 后同一真实页面与同一抽屉复测 `pasted="qwen3.8-flash"`、`match=true`，toast 为“已复制”。`npm test` **155/155**。测试临时登录会话已通过 `/api/auth/logout` 撤销；浏览器临时文本框、状态文件、脚本与截图已删除；未保存任何模型设置（该服务商 `updated_at` 保持 `1796030350181`，仍为 1 条原始 API Key 记录）。
- 部署（v0.1.52）：`cherry-studio-web:2.2.12-web0.1.52`（FROM v0.1.51 增量更新 `package*.json`、`public/`、`src/`）；容器 healthy、`/healthz` 返回 `{"ready":true}`、`/api/version` 返回 `web: v0.1.52`；旧镜像保留回滚。
- 真实密钥查看与二级验证（v0.1.53）：
  - 实现：新增 `src/credentials/registry.cjs`（六类凭据白名单、列表与按引用解析）、`security.cjs`（Argon2id `m=19456,t=2,p=1`、5 分钟内存授权、会话/IP 失败锁定、状态与凭据文件 0600）、`audit.cjs`（JSONL 轮转/gzip/90 天/50MB，写入失败 fail-closed）；新增 `/api/credentials/{items,security/password,step-up/password,step-up/lock,reveal,audit}` 路由；新增 `/credentials` 页面与 `public/credentials.{js,css}`，Web 设置 account 页增加入口；普通设置读取接口仍返回掩码/句柄。新增依赖 `@node-rs/argon2@2.2.2`；compose 增加 reveal 配置环境变量与 json-file 日志 `10m × 3`；`.env.example` 同步。
  - 生产 API 验证（HTTPS）：列表返回 23 项（模型 Key 18、搜索 Key 2、备份凭据 2、文件处理 Key 1）；未设二级密码 reveal 返回 `409 SETUP_REQUIRED`；设置临时密码后未 step-up 返回 `403 STEP_UP_REQUIRED`；错误密码 401；正确验证成功后 Cookie 为 `cherry_web_reveal=...; Path=/api/credentials; HttpOnly; SameSite=Strict; Secure; Max-Age=300`；reveal 返回的阿里云百炼（plan）Key 与 SQLite 中原始值一致（长度为 116，不打印内容），响应包含 `no-store, no-cache, must-revalidate`、`Pragma: no-cache`、`Vary: Cookie`；审计条目不含该 Key；立即锁定后旧授权失效；退出登录后旧授权失效。模型服务 `updated_at` 未改变。
  - 生产 UI 验证（本机无头 Chrome，HTTPS）：`/credentials` 页面无 JS 错误，渲染 23 张凭据卡片；点击复制先弹出二级验证，验证通过后剪贴板内容与 reveal 返回值一致（长度 116）且卡片仍显示掩码；点击显示后页面值与剪贴板一致，点击隐藏、立即锁定后恢复掩码和验证面板。
  - TLS/部署：Nginx 在 `18080` 启用 TLS，Cherry Studio 仅监听 `127.0.0.1:18081`；私有 CA 指纹 `7C:A7:1E:26:E6:9D:21:40:6E:3F:60:79:49:62:DB:4E:CD:7F:33:36:67:46:56:29:A3:EA:0C:9E:7C:F4:A6:47`，叶证书 SAN `IP:115.191.20.180, IP:127.0.0.1`、有效期 365 天；已安装每周证书续期 cron（剩余 <30 天时重签并 reload Nginx）；根 CA 公钥文件 `cherry-web-local-ca.crt` SHA-256 `88988260c0774080cbee85149fe82bf05f32d7c26a96a967e4f197e179aef70d` 已交付到工作区。容器 `cherry-studio-web:2.2.12-web0.1.53` healthy、`/api/version` 返回 `web: v0.1.53`，旧镜像保留回滚。
  - 清理：临时二级密码、`state.json` 与测试审计文件已从持久卷删除，容器已重启并确认 `passwordConfigured=false`（由用户自行设置二级密码）；测试登录会话已退出，服务器与本地临时脚本、状态文件和截图已删除；`/tmp` 构建上下文已清理。当前工作区 `v0.1.53` 改动尚未执行 Git 提交/推送。
- 嵌入与提示修复（v0.1.54）：
  - 现象与根因：在 Web 设置内嵌面板点击安全页时 iframe 显示“拒绝连接”。`/credentials` 之前返回 `frame-ancestors 'none'` / `X-Frame-Options: DENY`，而内嵌 account 页的链接未带 `embed=1`；网络本身正常。
  - 修复：`/credentials?embed=1` 使用仅允许同源 iframe 的响应头（`frame-ancestors 'self'`、`X-Frame-Options: SAMEORIGIN`），独立 `/credentials` 仍保持 `frame-ancestors 'none'`/`DENY`；内嵌 account 页不再显示旧链接，Web 设置顶层新增“🔑 真实密钥”标签；`public/preload.js` 在模型 API Key 配置字段（`[data-ui="settings.provider-field"]`）下方注入明显提示“此处显示或复制的是掩码/虚拟值，不是真实 Key。真实 API Key 需完成二级验证后才能查看或复制。”和“查看真实 Key（需二级验证）”按钮，点击打开 Web 设置 → 真实密钥标签。
  - 生产验证：`v0.1.54` 容器 healthy、`/api/version` 返回 `web: v0.1.54`；本机无头 Chrome（HTTPS）打开真实模型服务页面确认提示与按钮出现，点击后面板激活 `credentials` 标签，iframe 加载 `/credentials?embed=1&theme=dark`，渲染 23 条凭据且无 JS 错误；独立 `/credentials` 仍可访问。测试会话已退出，未写入二级密码或审计记录，本地/服务器临时文件已删除。`npm test` **163/163**。
- 二级密码策略（v0.1.55）：最小长度由 12 个字符调整为 **6 个字符**（最多 256 个字符，仍不能与登录密码相同、不能含控制字符）；`src/credentials/security.cjs` 后端校验与 `/credentials` 页面 `minlength="6"` 同步更新。新增测试覆盖 5 位被拒绝（`WEAK_PASSWORD`）、6 位可设置并完成验证；`npm test` **164/164**。已有二级密码哈希不受影响，仍可正常验证。
- Tavily 恢复与搜索/文档入口（v0.1.56）：
  - 恢复：从旧数据库备份 `cherrystudio.sqlite.skill-cleanup-backup-20260808` 中找到原来的 41 位 `tvly-` 开头密钥，仅替换 `chat.web_search.provider_overrides.tavily.apiKeys[0]` 并通过应用 `preference:set` 写回；Firecrawl、智谱、deepseek、exa 等其他 provider 的哈希保持不变。恢复后应用接口 `web_search.search_keywords` 返回 `200 ok`（事后直接探测 Tavily 证实该接口返回成功并不代表上游搜索成功）。直接向 Tavily API 用该原密钥探测：认证有效但返回 HTTP **432** `This request exceeds your plan's set usage limit`，说明原密钥已超出套餐额度，并非密钥错误。恢复过程未打印密钥，也未改动 WebUI 登录密码；该登录密码曾被保存为搜索 Key，仍建议用户更换并检查浏览器自动填充。
  - 可见入口：`public/preload.js` 的提示注入同时覆盖模型 `settings.provider-field` 与搜索/文档处理通用的 `ui.setting-row`（其中含 `input[type="password"][aria-label="API 密钥"]` 的字段）；网络搜索服务商展开配置后与文档解析/MinerU 的 API Key 字段下方都会显示提示和“查看真实 Key（需二级验证）”按钮，点击打开 Web 设置 → 真实密钥。当前 OCR 页只有本地 PaddleOCR，没有 API Key 字段；若以后配置带 API Key 的 OCR 服务，也会命中同一通用入口。
  - 生产验证（本机无头 Chrome，HTTPS）：展开 Tavily 配置后提示出现，输入框值是 `cherry-web-search-stored-…` 虚拟句柄（长度 89）；文档解析 API Key 值是 `cherry-web-file-processing-stored-…` 虚拟句柄（长度 98）；两处按钮均可打开 credentials 面板，iframe 加载 `/credentials?embed=1&theme=dark` 并显示 23 项凭据，无 JS 错误。镜像 `cherry-studio-web:2.2.12-web0.1.56` healthy、`/api/version` 返回 `v0.1.56`；`npm test` **164/164**。未改动用户二级密码/WebSecurity 数据；测试会话已退出，临时文件已清理。
- 就近验证与凭据页筛选（v0.1.57）：
  - 当前字段旁的即时弹窗：`public/preload.js` 新增 `openQuickReveal`，模型服务 API Key 按当前选中服务商 ID（`settings.provider-list-item.button[data-selected=true]` 的 `data-testid`）过滤；网络搜索只显示 `web-search` 分类；文档解析只显示 `file-processing`；S3 Access Key ID、S3 Secret Access Key、WebDAV 密码按各自 `backup` key 只显示对应 1 项。弹窗内完成二级验证，值在弹窗内显示并可复制，60 秒无操作/关闭即清除；不再跳去全部凭据列表。
  - 备份入口：`ui.setting-row` 内 `Access Key ID`、`Secret Access Key`、`WebDAV 密码` 字段在已有值时显示同样的提示与“查看真实 Key（需二级验证）”按钮；当前生产 S3 页 2 个入口、WebDAV 页 1 个入口。
  - Web 设置真实密钥页：新增分类筛选按钮（全部、模型服务、搜索服务、MinerU/文件处理、远程备份，按实际数量显示）与搜索框，可按服务商、凭据名称、字段等过滤；当前清单 24 项（模型 18、搜索 2、文档 1、备份 3）。
  - 生产页面验证（本机无头 Chrome，HTTPS）：模型服务弹窗标题为 `查看真实 Key · 阿里云百炼（plan）` 且只含 1 项；网络搜索只含 firecrawl/tavily 2 项；文档解析只含 mineru 1 项；WebDAV 只含 WebDAV 密码 1 项；S3 只含 S3 Access Key ID 1 项；弹窗内复制结果与显示值一致。凭据页分类筛选“搜索服务”得到 2 项，搜索 `MinerU` 得到 1 项，无匹配时显示“没有匹配的凭据”。浏览器测试对解锁/取值响应做了拦截模拟，未使用或修改用户已设置的二级密码；后端解锁/reveal 接口已在前面版本用真实 Argon2id 验证。`npm test` **164/164**，镜像 `cherry-studio-web:2.2.12-web0.1.57` healthy、`/api/version` 返回 `v0.1.57`；未改动用户 WebSecurity 数据，测试会话已退出、临时文件已清理。
- 自动填充防护（v0.1.58）：
  - 再次核对发现 `chat.web_search.provider_overrides.tavily.apiKeys[0]` 又变回了 9 位 WebUI 登录密码；从备份再次恢复原始 41 位 `tvly-` 密钥后，其他 provider 哈希不变。直接探测 Tavily API 返回 HTTP **432**（`This request exceeds your plan's set usage limit`），不是 401；原密钥仍通过认证，但账号套餐额度已用完，需要等待月度重置、在 Tavily 控制台开启按量付费/提高限额或升级套餐，或者临时改用其他搜索服务商。
  - 前端防自动填充：`public/preload.js` 的 `protectCredentialInputs()` 对 `API 密钥`/`API Key`/`Access Key ID`/`Secret Access Key`/`WebDAV 密码` 输入框设置 `autocomplete="new-password"`、`data-lpignore`、`data-1p-ignore`、`data-bwignore`、`data-protonpass-ignore`，并将 password 输入转为 `type="text"` + `-webkit-text-security: disc`，避免 Chromium 密码管理器把登录密码当作站点密码自动填入；登录页的密码框保持 `type="password"`。生产页面实测：搜索/文档 API Key、WebDAV 密码、S3 Secret Access Key 均为 `type=text`、`autocomplete=new-password`、`textSecurity=disc`，Access Key ID 也为 `autocomplete=new-password`；搜索/文档字段值仍为虚拟句柄。
  - 服务端防误填：网关 RPC 在 `preference:set`、`preference:set-multiple`（搜索、文件处理、S3/WebDAV 备份凭据）以及 `data-api:request` 的供应商 API Key 写入前检查，若提交值恰好等于 WebUI 登录密码则返回 `400 CREDENTIAL_EQUALS_LOGIN_PASSWORD`，不落盘。生产实测同一校验返回 400，Tavily 原密钥仍为 41 位且不是登录密码。
  - 验证与状态：`npm test` **164/164**；镜像 `cherry-studio-web:2.2.12-web0.1.58` healthy、`/api/version` 返回 `v0.1.58`；未改动用户 WebSecurity/二级密码数据；测试会话已退出，本地/服务器临时文件已清理。Tavily 搜索仍会因账户额度 432 失败，这是 Tavily 侧套餐限额，不是 WebUI 配置问题。
- 已知限制（v0.1.58）：按用户要求暂不实现 TOTP/恢复码；仍未支持多用户/RBAC。当前为单口令共享登录，`direct` 模式下任何能登录页面的用户都能查看全部已登记凭据，因此默认保持 `step-up`。
- 兼容性基线：桌面端与 Web 互导、MCP、Agent 等历史验证以 v2.2.9–v2.2.12 的适配记录为准；ARM64 已验证包校验与 ASAR 打包，运行需在对应架构目标环境验收。

## 已知限制

- **尚未逐项验收的 v2.2.12 上游功能**：Local Models、Agent Workspace/跨会话队列、Minimal mode、Avatar/Notification 等新功能在 Web 端的完整表现仍待补充。
- **实体手机/平板**：已依据真机截图和 320–393px 模拟视口修复工具栏裁切、深色抽屉透底、Studio 原生用户菜单/设置入口、抽屉底栏间歇消失、模型服务/智能体/工具提示词/数据设置子页的主从挤压与原生通知中心被会话抽屉遮挡；对应子页在模拟手机视口均以全宽列表/详情二级导航显示。当前环境不能驱动实体手机，具体机型/系统/浏览器版本、系统字体缩放、软键盘弹起与安全区表现仍需真机复验。
- **本地执行能力**：`file_processing.start_task` 等涉及服务器文件路径的操作未开放；部分桌面端专属入口会返回受限说明。
- **本机扫描**：Web 的扩展/技能“本机扫描”不会读取访问者电脑或服务器目录，页面保持空态。
- **ARM64 运行时**：已校验安装包与 ASAR 打包，但 ARM64 容器的实际运行需在目标环境验收。
- **依赖设备的能力**：特定设备的路径、系统凭据、音频录制、内嵌浏览器及部分系统通知能力需要按目标环境验证。

## 目录结构

```text
.
├── src/                 # Web 网关、Electron/Web 适配、策略、记忆、备份等
├── public/              # preload、PWA/静态样式、Service Worker、安装脚本
├── scripts/             # ASAR 补丁、Eyes/Disclosure 资产、下载与导出脚本
├── test/                # Node.js 自动测试
├── docs/screenshots/    # README 界面截图
├── vendor/              # 可选的离线构建缓存（不随脱敏源码归档分发）
├── Dockerfile           # 多阶段构建镜像
├── compose.yaml         # Compose 部署配置
├── upstream.json        # 上游 tag/commit/校验值
├── package.json         # Web 版本与脚本
├── .env.example         # 配置示例
└── LICENSE              # AGPL-3.0-only
```

## 上游与许可证

- 上游项目：[CherryHQ/cherry-studio v2.2.12](https://github.com/CherryHQ/cherry-studio/releases/tag/v2.2.12)
- 上游提交：`947ccd131c09475d56b60d5c42ef23fd3d114d59`
- Web 入口与 ASAR 适配参考：[Cherry Studio Web Bridge](https://github.com/maomao3334/cherry-studio-web-bridge/tree/9233e3c89099fbe700247d55f3dc50632717bbe5)

本项目使用 **AGPL-3.0-only**。对外提供服务或分发修改后的镜像时，请随服务或镜像提供本项目及固定提交对应的源代码与构建说明。Cherry Studio 名称与相关资源归原权利人所有。
