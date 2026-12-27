[![Ivyea Note · 本地优先的 Markdown 笔记](docs/brand/cover.png)](https://note.ivyea.com/)

# Ivyea Note

**在自己的文件夹里写笔记，让 AI 带你找回当时的依据。**

写完一篇复盘，过两周想起当时改过一个参数，却记不清原因。你可以从今天的日记沿双链翻到原文，也可以问笔记库，让模型根据本机检索到的片段回答。合上电脑前，把待办同步到手机，第二天接着做。

[官网](https://note.ivyea.com/) · [下载](https://github.com/Hector-xue/IvyeaNote/releases/latest) · [使用指南](docs/使用指南-Web与桌面端.md) · [自建同步](#自建同步) · [接入 Agent](docs/Agent接入-MCP.md) · [MIT](LICENSE)

![桌面编辑器展示演示笔记的表格、待办、大纲和反向链接](docs/assets/shot-desktop.png)

<sub>产品实拍，示例库由[截图脚本](desktop/scripts/portal-shots.mjs)生成。截图中的数字仅用于演示。</sub>

## 写下第一篇

1. 安装后选「新建空白库」。已有 Markdown 目录可选「打开本地文件夹」，也可以从 Obsidian 导入。先用一份副本体验。
2. 新建一篇「项目复盘」，写下决策与原因。再打开今日日记，输入 `[[项目复盘]]`。回到复盘页，从反向链接就能找到这篇日记。
3. 在文件管理器里打开桌面笔记库，正文就是普通的 `.md` 文件。写作、双链和本地搜索都能离线用，无需账号。同步与 AI 可以稍后分别开启。

| 平台 | 安装包 |
| --- | --- |
| Windows x64 | [安装程序](https://note.ivyea.com/download/IvyeaNote-Setup.exe) |
| macOS | [Apple Silicon](https://note.ivyea.com/download/IvyeaNote-mac-arm64.dmg) · [Intel](https://note.ivyea.com/download/IvyeaNote-mac-x64.dmg) |
| Linux amd64 | [Debian / Ubuntu](https://note.ivyea.com/download/IvyeaNote-linux-amd64.deb) · [AppImage](https://note.ivyea.com/download/IvyeaNote-linux-amd64.AppImage) |
| Android | [通用 APK](https://note.ivyea.com/download/IvyeaNote-android.apk) |
| 同步服务 | [Linux、macOS、Windows 各有 amd64 和 arm64 包](https://github.com/Hector-xue/IvyeaNote/releases/latest) |

本文对应 [v0.11.40](https://github.com/Hector-xue/IvyeaNote/releases/tag/v0.11.40)。这一版调整了新设备首轮同步，按云端最终状态对账。登录续期的改进需要同步更新服务端。桌面版可在应用内检查更新，Android 通过发布页获取新版。[完整更新记录](CHANGELOG.md)

## 从零散记录到可检索的资料库

- **写长文**。实时预览表格、图片、脚注和引用，切换分栏或阅读模式。用模板、标签和每日笔记积累材料，导出 PDF 分享定稿。
- **找上下文**。输入关键词，侧栏显示命中段落。中文二元组分词与 BM25 负责全文检索。图谱能展示双链和普通 Markdown 链接，也能聚焦某一篇附近的笔记。
- **整理资料**。拖入附件，在应用里查看 PDF、图片和 HTML，或打开 Obsidian `.base` 表格视图。HTML 默认禁用脚本，确认来源后可在沙箱运行，工具保存的数据可随同名 `.data.json` 文件同步。
- **找回旧稿**。打开历史对照版本再恢复。每篇的常规本机快照至少间隔 5 分钟，最多保留 30 天、50 份。开启同步后还可查看服务端版本和云端已删除项。

## AI 如何读写笔记

在「设置 → AI」填入 OpenAI 兼容的接口地址和模型名，按服务要求填写 API Key，再测试连接。可用远程服务，也可使用本机的 Ollama 或 LM Studio。使用第三方接口前，请确认相应内容可以发给该服务。

| 你想做的事 | 哪些内容会交给模型 |
| --- | --- |
| 改一段文字 | 选中内容后校对、精简、润色、扩写或翻译。先看改动对照，点「应用」才写回，之后仍能撤销。 |
| 整理一篇文章 | 选择摘要、标题、待办、标签或「问这篇笔记」等动作。处理范围依动作而定，可涉及正文。 |
| 回顾整个项目 | 「问整个笔记库」先在本机检索，再把问题和相关摘录交给模型。回答按提示标注出处，可回原文核对。 |

<details>
<summary>查看 AI 菜单、检索上限与限制</summary>

![演示笔记上的 AI 编辑菜单](docs/assets/shot-ai.png)

[检索器](desktop/src/lib/retrieve.ts)默认最多取 5 篇，每篇摘录按 1,600 个字符、总计 6,000 个字符分配预算。按整行取材时，单行过长可能超出预算。检索依赖词语匹配。首次零命中时，应用还可能把问题发给模型，生成相关说法后再查。模型可能漏掉材料或误解原文，请核对引用。

常用指令可保存为自定义动作。今天和本周的回顾也有独立入口。调整中英文间距、标点和版式则走本机排版规则。

</details>

## 从电脑接着写到手机

<img src="docs/assets/shot-mobile.png" alt="Android 尺寸下的笔记编辑界面，虚构示例库" width="265" />

**电脑常开，手机在同一局域网。** 在桌面版打开「设置 → 同步 → 在这台电脑上开启同步」，生成 6 位配对码。手机连同一个 Wi-Fi，进入「开启同步 → 找找附近的电脑」，选中电脑后输入配对码。发现不了设备时，先看「连接诊断」，再检查防火墙和访客网络隔离。电脑关机期间仍可在手机本地编辑。

**需要随时同步。** 把同步服务部署在自己的常开机器上，客户端连接自己的服务器地址。客户端增量推拉，WebSocket 通知变更，文本尝试三方合并，无法自动合并时保留冲突副本。多端同步会传播修改和删除，请额外保留独立备份。

**Android 存储提醒。** 未绑定系统文件夹时，笔记存放在应用内部，卸载前先导出或确认其他设备已同步完整。系统文件夹通过 SAF 访问，大库遍历需要时间。桌面小部件可固定笔记、快速新建、查看最近笔记或勾选待办。

## 自建同步

### 在本机试用 SQLite

从发布页下载匹配的服务端文件。以下示例在 Linux x86-64 上从下载目录运行，仅监听本机。

```bash
chmod +x ivnote-server-linux-amd64
IVNOTE_LISTEN=127.0.0.1:8080 IVNOTE_DATA_DIR=./note-data ./ivnote-server-linux-amd64
```

首次启动生成密钥和初始管理员密码，请妥善保管终端显示的凭据。打开本机状态页 `http://127.0.0.1:8080/` 或检查 `/healthz`。同机桌面客户端可使用 `http://127.0.0.1:8080` 连接。默认关闭公开注册。

> v0.11.40 单文件包提供同步服务。[二进制构建](.github/workflows/release.yml)直接编译 Go 程序，`/app/` 仅含[占位页面](server/internal/api/webui/index.html)。要使用完整网页编辑器，请按下节构建含前端的镜像。

### 自托管网页版和 PostgreSQL

准备 Git、Docker 和 Compose v2。使用完整源码，镜像构建要同时读取 `desktop/` 和 `server/`。

```bash
git clone --branch v0.11.40 --depth 1 https://github.com/Hector-xue/IvyeaNote.git
cd IvyeaNote/deploy
cp -n .env.example .env
```

首次启动前，手动编辑 `.env`，将 `IVNOTE_SECRET`、`POSTGRES_PASSWORD` 和 `IVNOTE_ADMIN_PASSWORD` 分别设为独立的随机值，并设置 `IVNOTE_ADMIN_EMAIL`。可分别运行 `openssl rand -hex 32` 生成各值。保留 `IVNOTE_OPEN_REGISTRATION=false`。请勿使用示例占位值或提交 `.env`。

```bash
docker compose up -d --build
docker compose ps
curl -fsS http://127.0.0.1:8080/healthz
```

此方案与单文件示例默认占用同一端口，请分开试用。[Dockerfile](deploy/Dockerfile) 将 Web 前端嵌入服务端，可从 `http://127.0.0.1:8080/app/` 打开。浏览器库使用本站点的私有存储，切换浏览器或清理站点数据前请确认同步结果。远程使用需另行配置 HTTPS 反向代理及 `/ws` 的 WebSocket 转发。

<details>
<summary>服务配置、协议和 MCP 工具</summary>

- 默认 `IVNOTE_DB=sqlite`，可用 `IVNOTE_SQLITE_PATH` 指定文件。[Compose 配置](deploy/docker-compose.yml)显式采用 `IVNOTE_DB=postgres`，同时传入 `IVNOTE_DATABASE_URL`。单独填写连接串不会切换后端。
- `/admin` 管理用户，`/api/v1/` 提供同步接口。协议和一致性场景见 [shared/protocol.md](shared/protocol.md)。
- 可在自建服务端签发专用令牌，向 [IvyeaAgent](https://github.com/Hector-xue/ivyea-agent) 接入 `/mcp`。`notes_list`、`notes_search`、`notes_read`、`notes_backlinks` 用于查询。`notes_write` 默认创建新文件，也支持追加或覆盖。先在独立示例库测试写入，按需撤销令牌。[配置步骤](docs/Agent接入-MCP.md)

</details>

## 开发与贡献

[客户端](desktop/)由 React 和 CodeMirror 6 构成，Tauri 2 封装桌面与 Android。[服务端](server/)用 Go 实现鉴权、内容存储、版本记录与同步。可分别开发。

<details>
<summary>前端、原生壳和同步测试命令</summary>

前端使用与 [CI](.github/workflows/ci.yml) 一致的 Node.js 22，从仓库根目录运行。

```bash
cd desktop
npm ci
npm run dev
```

停止开发服务后，可在同一目录运行 `npm test`、`npm run lint` 和 `npm run build`。预装 Chrome 后可用 `npm run verify:ui` 检查构建产物，或用 `npm run shots -- /tmp/ivnote-shots` 生成演示图。

原生端还需 Rust stable、[平台依赖](desktop/src-tauri/README.md)和对应架构的 Go 同步服务二进制。以下从仓库根目录演示 Linux x86-64 原生开发，先按上步装好前端依赖。

```bash
mkdir -p desktop/src-tauri/binaries
cd server
CGO_ENABLED=0 go build -o ../desktop/src-tauri/binaries/ivnote-server-x86_64-unknown-linux-gnu ./cmd/ivnote-server
cd ../desktop
npm run tauri dev
```

[Go 模块](server/go.mod)要求 Go 1.25.0 或更高版本。可在 `server/` 中运行 `go test ./...`、`go vet ./...`。前端同步端到端测试也需 Go。需要运行[协议脚本](scripts/conformance.sh)时，只对独立测试服务开启注册，并准备 Bash、curl 和 jq。从仓库根目录执行 `BASE=http://127.0.0.1:8080 bash scripts/conformance.sh`。该脚本会创建账号和测试数据。

</details>

欢迎通过 [Issues](https://github.com/Hector-xue/IvyeaNote/issues) 提交平台、版本、复现步骤及脱敏样本。贡献代码请附上相关测试，涉及同步的改动请说明多设备或离线时的行为。

[Ivyea 产品目录](https://ivyea.com/) · [Ivyea Translate](https://translate.ivyea.com/) · [许可协议](LICENSE)

<details>
<summary>微信交流与支持作者</summary>

群二维码过期时，可通过公众号获取新的入群方式。也可以通过 GitHub 提交问题、改进建议和补丁。

<img src="docs/assets/wechat-group-qr.png" alt="Ivyea 的精神股东们微信群二维码" width="194" />
<img src="docs/assets/wechat-official-account-qr.jpg" alt="Ivyea 微信公众号二维码" width="165" />

愿意请作者喝杯咖啡，也可使用以下收款码。

<img src="docs/assets/wechat-pay-qr.png" alt="微信收款码，支持作者" width="175" />

</details>
