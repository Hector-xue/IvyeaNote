[![Ivyea Note](docs/brand/cover.webp)](https://note.ivyea.com/?lang=en)

[中文](README.md) · **English**　 [Download](#download) · [Web app](https://note.ivyea.com/app/) · [Demo](https://note.ivyea.com/?lang=en#preview) · [Self-hosting](#self-hosting) · [Guide in Chinese](docs/使用指南-Web与桌面端.md)

# Ivyea Note

**Local-first Markdown notes for writers and researchers.** Keep your journal and research in a folder on your computer. Follow backlinks or a graph to rediscover connections. Add AI or run your own sync server when you need it.

[MIT](LICENSE) · [v0.11.41](https://github.com/Hector-xue/IvyeaNote/releases/tag/v0.11.41) · Windows, macOS, Linux, Android and Web

<picture><source media="(max-width: 540px)" srcset="docs/demo/note-phone.webp"><img src="docs/demo/note-reading.webp" alt="A Week of Sounds, a field journal with dates, observations and a checklist for the next walk"></picture>

[Watch the 14-second walkthrough](https://note.ivyea.com/?lang=en#preview)　Recorded in the v0.11.40 web app with nine fictional notes stored in the browser.

## Download

- [Windows x64](https://note.ivyea.com/download/IvyeaNote-Setup.exe) · [Universal Android APK](https://note.ivyea.com/download/IvyeaNote-android.apk)
- macOS　[Apple Silicon](https://note.ivyea.com/download/IvyeaNote-mac-arm64.dmg) · [Intel](https://note.ivyea.com/download/IvyeaNote-mac-x64.dmg)
- Linux amd64　[Debian / Ubuntu](https://note.ivyea.com/download/IvyeaNote-linux-amd64.deb) · [AppImage](https://note.ivyea.com/download/IvyeaNote-linux-amd64.AppImage)

Check for updates in the desktop app or get Android updates from [Releases](https://github.com/Hector-xue/IvyeaNote/releases/latest). Version 0.11.41 lets you review highlighted conflicts and save the merged text to the original note. Update the server to fetch a shorter list of the latest changes per file. [Changelog](CHANGELOG.md)

## Make your first connection

1. Create an empty vault in the desktop app. If you already have a Markdown folder or Obsidian vault, back it up and experiment with a copy. Desktop vaults use ordinary `.md` files. Writing, linking and searching work offline without an account.
2. Create a note named *Morning foghorn*. Write “Friday, 06:35, old ferry landing. One long blast and one short one.” In a second note called *A Week of Sounds*, type `[[Morning foghorn]]`. Open the first note again and look for the backlink to your weekly journal.
3. Weeks later, you remember only the foghorn. Search for it in the sidebar, jump to the matching passage and open the local graph to find related field notes. The full sample vault below has five matches for 船笛 (foghorn).

![Five notes match the search for foghorn](docs/demo/note-search.webp)

<details>
<summary>Explore the graph, attachments and revision history</summary>

![Eight nodes and fourteen connections around A Week of Sounds](docs/demo/note-graph.webp)

- Preview tables, images, footnotes and quotes while you write. Use templates, tags, daily notes and split or reading views. Export the finished piece as a PDF.
- Full-text search uses BM25 with Chinese bigrams. The graph follows both wiki links and Markdown links.
- View PDFs, images, HTML and Obsidian `.base` tables. Scripts are off by default in HTML. Run only trusted scripts in the sandbox. Companion `.data.json` files can sync.
- Compare and restore revisions. Regular local snapshots are at least five minutes apart, capped at 50 per note and 30 days. Sync also gives access to server revisions and deleted items.

</details>

## Choose what the model sees

In AI settings, enter an OpenAI-compatible endpoint, model name and a key if required. Test the connection. You can use a local Ollama or LM Studio endpoint or a remote provider. Check what you may share before enabling an external service.

- **Edit a passage.** Proofread, shorten or translate a selection, review the diff and apply the change. You can undo it.
- **Organize a note.** Generate a title, tags, a summary or a checklist. The request can include the contents of the note.
- **Ask the vault.** Try “When was I at the ferry landing and what did I hear?” The app retrieves relevant passages locally, then sends them and your question to the model. Open the cited notes to verify the answer.

<details>
<summary>AI menu and retrieval limits</summary>

![AI editing menu from an earlier sample vault](docs/assets/shot-ai.png)

The [retriever](desktop/src/lib/retrieve.ts) defaults to five notes, 1,600 characters per excerpt and 6,000 characters in total. A long line can exceed that budget. If the first keyword search finds nothing, the app may send your question to the model for alternative search terms. Retrieval can miss context and models can misread it.

Save frequent prompts as custom actions or open a daily or weekly review. Spacing and punctuation formatting use local rules.

</details>

## Continue on your phone

<img src="docs/demo/note-phone.webp" width="275" alt="The same weekly journal in a phone-sized web view" />

<sub>The same browser vault in a narrow viewport. No cross-device transfer took place during capture.</sub>

**On the same Wi-Fi**, enable sync on the computer in Settings → Sync. Generate a six-digit pairing code. On your phone, look for nearby computers and enter the code. Check connection diagnostics, firewalls and guest Wi-Fi isolation if discovery fails. You can still edit locally when the computer is off.

**For remote access**, run your own always-on server. Clients exchange incremental changes and receive WebSocket notifications. Text edits use three-way merges where possible. Unresolved conflicts are saved as separate copies. Deletions propagate too, so keep independent backups.

**On Android**, notes live in app storage unless you bind a system folder. Export them or verify a full sync before uninstalling. Large folders can be slow to scan through Android's Storage Access Framework. Home screen widgets support pinned and recent notes, quick capture and tasks.

Use the search field above the file tree or tap Search on mobile to find folders, file names and note text. The tree hides image files by default. Use the image button to show them or search by name. Both Markdown images and Obsidian image embeds such as `![[photo.png|300]]` display inside notes.

## Self-hosting

### Try sync on localhost

Choose the [server binary](https://github.com/Hector-xue/IvyeaNote/releases/tag/v0.11.41) for Linux, macOS or Windows, available for amd64 and arm64. In your download directory on Linux x86-64, run the following.

```bash
chmod +x ivnote-server-linux-amd64
IVNOTE_LISTEN=127.0.0.1:8080 IVNOTE_DATA_DIR=./note-data ./ivnote-server-linux-amd64
```

Keep the generated secret and initial administrator password safe. Check `http://127.0.0.1:8080/healthz` or open `http://127.0.0.1:8080/` to see the status page. A desktop client on the same computer can use this address. Public registration is off by default.

> The v0.11.41 [standalone build](.github/workflows/release.yml) provides sync. Its `/app/` serves a [placeholder](server/internal/api/webui/index.html). Build the image below for the full web editor.

### Web editor with PostgreSQL

Use Git, Docker and Compose v2. The build requires both `desktop/` and `server/` from a full source checkout.

```bash
git clone --branch v0.11.41 --depth 1 https://github.com/Hector-xue/IvyeaNote.git
cd IvyeaNote/deploy
cp -n .env.example .env
```

Before starting, replace `IVNOTE_SECRET`, `POSTGRES_PASSWORD` and `IVNOTE_ADMIN_PASSWORD` in `.env` with separate random values. Generate each with `openssl rand -hex 32`. Set `IVNOTE_ADMIN_EMAIL` and keep `IVNOTE_OPEN_REGISTRATION=false`. Keep `.env` out of Git.

```bash
docker compose up -d --build
docker compose ps
curl -fsS http://127.0.0.1:8080/healthz
```

Stop the standalone example first to free port 8080. The [Dockerfile](deploy/Dockerfile) embeds the editor at `http://127.0.0.1:8080/app/`. The browser stores the vault in site-specific storage. Verify sync before clearing site data or switching browsers. For remote access, configure an HTTPS reverse proxy with WebSocket forwarding for `/ws`.

<details>
<summary>Storage, protocol and MCP</summary>

- SQLite is the default. Override the file with `IVNOTE_SQLITE_PATH`. [Compose](deploy/docker-compose.yml) sets both `IVNOTE_DB=postgres` and `IVNOTE_DATABASE_URL`. A connection string alone does not switch backends.
- Manage users at `/admin`. The sync API lives at `/api/v1/`. See the [protocol](shared/protocol.md).
- Issue a dedicated token for [IvyeaAgent](https://github.com/Hector-xue/ivyea-agent) at the self-hosted server and connect to `/mcp`. Query with `notes_list`, `notes_search`, `notes_read` and `notes_backlinks`. The `notes_write` tool creates files by default and can append or overwrite. Test in a separate vault and revoke tokens when no longer needed. [MCP setup in Chinese](docs/Agent接入-MCP.md)

</details>

## Development

The [client](desktop/) combines React and CodeMirror 6 with Tauri 2 on desktop and Android. The [Go server](server/) handles authentication, storage, revisions and sync.

<details>
<summary>Client, native shell and protocol checks</summary>

Start at the repository root with Node.js 22 as in [CI](.github/workflows/ci.yml).

```bash
cd desktop
npm ci
npm run dev
```

Stop the dev server before running `npm test`, `npm run lint` and `npm run build`. With Chrome installed, use `npm run verify:ui` or `npm run shots -- /tmp/ivnote-shots` against a build.

Native development also requires stable Rust, [platform dependencies](desktop/src-tauri/README.md) and a matching Go sidecar. After installing client dependencies, run this Linux x86-64 example from the repository root.

```bash
mkdir -p desktop/src-tauri/binaries
cd server
CGO_ENABLED=0 go build -o ../desktop/src-tauri/binaries/ivnote-server-x86_64-unknown-linux-gnu ./cmd/ivnote-server
cd ../desktop
npm run tauri dev
```

[Go 1.25.0 or newer](server/go.mod) is required. Run `go test ./...` and `go vet ./...` in `server/`. Client sync end-to-end tests also require Go. To run the [protocol checks](scripts/conformance.sh), use an isolated server with registration enabled and install Bash, curl and jq. Run `BASE=http://127.0.0.1:8080 bash scripts/conformance.sh` at the repository root. The script creates accounts and test data.

</details>

Include platform, version, reproduction steps and sanitized examples in [issues](https://github.com/Hector-xue/IvyeaNote/issues). For changes to sync, describe offline and multi-device behavior and include tests.

[Ivyea Translate](https://translate.ivyea.com/?lang=en) · [IvyeaAgent](https://agent.ivyea.com/?lang=en) · [Ivyea suite](https://ivyea.com/?lang=en) · [MIT](LICENSE) © 2026 Ivyea

<details>
<summary>WeChat community and optional support</summary>

Join the Ivyea community (Ivyea 的精神股东们) on WeChat. If the invitation expires, check the official account for a new code.

<img src="docs/assets/wechat-group-qr.png" width="194" alt="WeChat group invitation" />
<img src="docs/assets/wechat-official-account-qr.jpg" width="165" alt="Official Ivyea WeChat account" />

Buy the author a coffee via WeChat Pay.

<img src="docs/assets/wechat-pay-qr.png" width="175" alt="Optional contribution via WeChat Pay" />

</details>
