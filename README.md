[![Ivyea Note](docs/brand/cover.webp)](https://note.ivyea.com/)

**中文** · [English](README_EN.md)　 [下载](#下载安装) · [打开网页版](https://note.ivyea.com/app/) · [看演示](https://note.ivyea.com/#preview) · [自建同步](#自建同步) · [使用指南](docs/使用指南-Web与桌面端.md)

# Ivyea Note

**本地优先的 Markdown 笔记。** 在电脑文件夹里写日记、整理研究资料，用双向链接和知识图谱找回上下文。需要时再接入 AI，或在自己的设备之间同步。

[MIT 开源](LICENSE) · [v0.11.41](https://github.com/Hector-xue/IvyeaNote/releases/tag/v0.11.41) · Windows、macOS、Linux、Android 和 Web

<picture><source media="(max-width: 540px)" srcset="docs/demo/note-phone.webp"><img src="docs/demo/note-reading.webp" alt="一周的声音，记录沿河散步听见的声音、日期和下一次出门的待办"></picture>

[看 14 秒操作实录](https://note.ivyea.com/#preview)　v0.11.40 网页版，浏览器本地示例库。画面中的 9 篇笔记均为虚构内容。

## 下载安装

- [Windows x64](https://note.ivyea.com/download/IvyeaNote-Setup.exe) · [Android 通用 APK](https://note.ivyea.com/download/IvyeaNote-android.apk)
- macOS　[Apple Silicon](https://note.ivyea.com/download/IvyeaNote-mac-arm64.dmg) · [Intel](https://note.ivyea.com/download/IvyeaNote-mac-x64.dmg)
- Linux amd64　[Debian / Ubuntu](https://note.ivyea.com/download/IvyeaNote-linux-amd64.deb) · [AppImage](https://note.ivyea.com/download/IvyeaNote-linux-amd64.AppImage)

桌面版可在应用内检查更新，Android 可从[发行页](https://github.com/Hector-xue/IvyeaNote/releases/latest)获取新版。v0.11.41 可逐处核对冲突并保存到原笔记。更新服务端后，长期离线的设备还能按文件获取精简的变更清单。[更新记录](CHANGELOG.md)

## 写下第一篇

1. 打开桌面版，选「新建空白库」。如果已有 Markdown 文件夹或 Obsidian 库，先备份，再用副本试用。桌面版可直接读写文件夹里的 `.md` 文件，写作、链接和搜索无需联网或注册。
2. 新建《清晨的船笛》，记下「周五 06:35，旧渡口，一长一短」。再建《一周的声音》，输入 `[[清晨的船笛]]`。回到第一篇，从反向链接就能找到周记。
3. 一段时间后，只记得「船笛」两个字。在侧栏搜索，沿命中段落回到记录，再打开局部图谱，找到同一天的日记与待整理的录音。下图里的完整示例库命中 5 篇。

![搜索船笛，侧栏列出五篇匹配笔记](docs/demo/note-search.webp)

<details>
<summary>看局部图谱、附件与版本历史</summary>

![一周的声音及其关联笔记，8 个节点、14 条连接](docs/demo/note-graph.webp)

- **写长文**。实时预览表格、图片、脚注和引用，切换分栏或阅读模式。用模板、标签和每日笔记积累材料，导出 PDF 分享定稿。
- **找上下文**。输入关键词，侧栏显示命中段落。中文二元组分词与 BM25 负责全文检索。图谱能展示双链和普通 Markdown 链接，也能聚焦某一篇附近的笔记。
- **整理资料**。拖入附件，在应用里查看 PDF、图片和 HTML，或打开 Obsidian `.base` 表格视图。HTML 默认禁用脚本，确认来源后可在沙箱运行，工具保存的数据可随同名 `.data.json` 文件同步。
- **找回旧稿**。打开历史对照版本再恢复。每篇的常规本机快照至少间隔 5 分钟，最多保留 30 天、50 份。开启同步后还可查看服务端版本和云端已删除项。

</details>

## AI 如何读写笔记

在「设置 → AI」填写 OpenAI 兼容的地址、模型名和按需提供的 API Key，再测试连接。可用本机 Ollama、LM Studio 或远程服务。使用第三方接口前请确认资料允许外发。

- **改一段话。** 选中段落，校对、精简或翻译。先看对照，点「应用」才写回，之后仍可撤销。
- **整理一篇文章。** 生成标题、标签、摘要或待办。处理范围依动作而定，可能包含正文。
- **问整个笔记库。** 试问「哪天在渡口听见了什么？」应用先在本机检索，再向模型提交问题和相关摘录。回到引用原文核对时间与地点。

<details>
<summary>查看 AI 菜单、检索上限与限制</summary>

![早期示例库中的 AI 编辑菜单](docs/assets/shot-ai.png)

[检索器](desktop/src/lib/retrieve.ts)默认最多取 5 篇，每篇摘录按 1,600 个字符、总计 6,000 个字符分配预算。按整行取材时，单行过长可能超出预算。检索依赖词语匹配。首次零命中时，应用还可能把问题发给模型，生成相关说法后再查。模型可能漏掉材料或误解原文，请核对引用。

常用指令可保存为自定义动作。今天和本周的回顾也有独立入口。调整中英文间距、标点和版式则走本机排版规则。

</details>

## 从电脑接着写到手机

<img src="docs/demo/note-phone.webp" width="275" alt="同一篇一周的声音，手机宽度的 Web 阅读界面" />

<sub>同一浏览器示例库的窄屏实拍，未进行跨设备传输。</sub>

**电脑常开，手机在同一局域网。** 在桌面版打开「设置 → 同步 → 在这台电脑上开启同步」，生成 6 位配对码。手机连同一个 Wi-Fi，进入「开启同步 → 找找附近的电脑」，选中电脑后输入配对码。发现不了设备时，先看「连接诊断」，再检查防火墙和访客网络隔离。电脑关机期间仍可在手机本地编辑。

**需要随时同步。** 把同步服务部署在自己的常开机器上，客户端连接自己的服务器地址。客户端增量推拉，WebSocket 通知变更，文本尝试三方合并，无法自动合并时保留冲突副本。多端同步会传播修改和删除，请额外保留独立备份。

**Android 存储提醒。** 未绑定系统文件夹时，笔记存放在应用内部，卸载前先导出或确认其他设备已同步完整。系统文件夹通过 SAF 访问，大库遍历需要时间。桌面小部件可固定笔记、快速新建、查看最近笔记或勾选待办。

## 自建同步

### 在本机试用 SQLite

从[发布页](https://github.com/Hector-xue/IvyeaNote/releases/tag/v0.11.41)下载匹配的服务端文件。Linux、macOS 和 Windows 均提供 amd64 和 arm64 版本。以下示例在 Linux x86-64 上从下载目录运行，仅监听本机。

```bash
chmod +x ivnote-server-linux-amd64
IVNOTE_LISTEN=127.0.0.1:8080 IVNOTE_DATA_DIR=./note-data ./ivnote-server-linux-amd64
```

首次启动生成密钥和初始管理员密码，请妥善保管终端显示的凭据。打开本机状态页 `http://127.0.0.1:8080/` 或检查 `/healthz`。同机桌面客户端可使用 `http://127.0.0.1:8080` 连接。默认关闭公开注册。

> v0.11.41 单文件包提供同步服务。[二进制构建](.github/workflows/release.yml)直接编译 Go 程序，`/app/` 仅含[占位页面](server/internal/api/webui/index.html)。要使用完整网页编辑器，请按下节构建含前端的镜像。

### 自托管网页版和 PostgreSQL

准备 Git、Docker 和 Compose v2。使用完整源码，镜像构建要同时读取 `desktop/` 和 `server/`。

```bash
git clone --branch v0.11.41 --depth 1 https://github.com/Hector-xue/IvyeaNote.git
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

[Ivyea Translate 桌面翻译](https://translate.ivyea.com/) · [IvyeaAgent 笔记工具](https://agent.ivyea.com/) · [Ivyea 全系列](https://ivyea.com/) · [MIT](LICENSE) © 2026 Ivyea

<details>
<summary>微信交流与支持作者</summary>

群二维码过期时，可通过公众号获取新的入群方式。也可以通过 GitHub 提交问题、改进建议和补丁。

<img src="docs/assets/wechat-group-qr.png" alt="Ivyea 的精神股东们微信群二维码" width="194" />
<img src="docs/assets/wechat-official-account-qr.jpg" alt="Ivyea 微信公众号二维码" width="165" />

愿意请作者喝杯咖啡，也可使用以下收款码。

<img src="docs/assets/wechat-pay-qr.png" alt="微信收款码，支持作者" width="175" />

</details>
