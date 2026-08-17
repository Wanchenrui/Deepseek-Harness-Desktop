# DeepSeek Harness Power Desktop

[中文](README.md) · English

An Electron desktop shell on top of the official [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) Web UI.

This power-software desktop fork is based on ChisaAlter's shell. It bundles the extensible Power Workbench and hardens renderer, IPC, sealed-profile, process-ownership, permission, and download boundaries; see [SECURITY.md](SECURITY.md).

No custom chat UI: Electron owns the window, tray, workspace, API key, and launch orchestration, and always boots the official Web UI through `dsh --profile power`. A few small tweaks around third-party thinking intensity, a vision fallback model, themes and wallpapers, and the like. I just really like GUIs — issues, suggestions, and PRs are all welcome.

<p align="center">
  <img src="assets/screenshot-home.png" alt="DeepSeek Harness Power Desktop" width="920" />
</p>

## WeChat group

<div align="center">

![Deepseek-Harness-Desktop WeChat group](assets/wechat-group.png)

Scan to join: tips, troubleshooting, and feature requests.

</div>

## Features

- **Frameless window with a custom title bar**: draggable, double-click to maximize, working minimize / maximize / close buttons, background follows the theme
- **Automatic Harness launch**: probes `127.0.0.1:3080` on startup — kills leftover dsh processes from a previous run, or hops to a free port if something else is bound there
- **Three-stage launch chain**: bundled build in `vendor/deepseek-harness` → local `dsh` → `npx @deepseek-ai/dsh`; all three routes boot the sealed `power` profile
- **Auto workspace registration**: registers the canonical workspace directory into Harness over RPC at boot, no manual setup; a workspace equal to, containing, or contained by bundled/source installation roots is rejected before directory creation or Harness launch
- **Settings are Harness settings** (`Ctrl+,`): models, sealed plugin configuration, About, and update checks all live in the official settings panel
- **System tray**: show window, settings, restart Harness, quit
- **Auto-update**: a green "Update available" button appears beside Settings when a newer release exists — one click updates online; Settings → About still offers a manual check
- **API key stored separately**: `config.json` and `credentials.json` are split; the key is injected into the dsh process via `DEEPSEEK_API_KEY`
- **Third-party thinking intensity**: custom / third-party models can enable Low / Medium / High / Very High / Extreme; the composer then lets you pick a reasoning level
- **Vision fallback model**: when the main model (DeepSeek included) cannot see images, a dedicated vision model describes the picture first, then the main model works from that description
- **Themes and wallpaper**: Settings → Appearance — pick a built-in family or author your own; drop a wallpaper behind the UI and tune frost, pixelation, and glass opacity
- **Read-only plugin catalog**: Settings → Plugins → Marketplace, beside Plugin configuration and Plugin list. Menu / tray / title-bar / `Ctrl+Shift+M` open that tab. The catalog browses the GitHub [`dsh-plugin`](https://github.com/topics/dsh-plugin) topic. The preload exposes no install/remove methods, and both mutation IPC endpoints fail closed. If GitHub rate-limits you, save a token on that tab.

### Third-party thinking intensity

Settings → Model → edit a custom provider, then tick thinking intensity on the model. After save, the composer model menu shows Reasoning level.

<p align="center">
  <img src="assets/screenshot-thinking-settings.png" alt="Enable thinking intensity on a third-party model" width="920" />
</p>

<p align="center">
  <img src="assets/screenshot-thinking-chat.png" alt="Pick a reasoning level in the composer" width="920" />
</p>

### Vision fallback model

Settings → Model → Vision model. Pick a model that accepts images. When the main model cannot see pictures, that model describes the image first, then the main model works from the description.

<p align="center">
  <img src="assets/screenshot-vision-settings.png" alt="Configure a dedicated vision model" width="920" />
</p>

<p align="center">
  <img src="assets/screenshot-vision-chat.png" alt="Vision model describes the image for a text-only main model" width="920" />
</p>

### Themes and wallpaper

Settings → Appearance. Light / Dark / System stay separate from the theme family; each card has a light half and a dark half — click the half you want. Create, duplicate, edit, import, and export custom families. The accent paints the send button, user bubbles, and the selected sidebar item.

A wallpaper sits behind the whole UI. Once set, frost, pixelation, and glass opacity sliders appear: lower opacity makes the sidebar, dialogs, and composer more see-through.

<p align="center">
  <img src="assets/screenshot-theme-library.png" alt="Appearance theme library: built-in and custom families" width="920" />
</p>

<p align="center">
  <img src="assets/screenshot-theme-wallpaper-settings.png" alt="Wallpaper, frost, pixelation, and glass opacity" width="920" />
</p>

<p align="center">
  <img src="assets/screenshot-theme-wallpaper-chat.png" alt="Conversation with a wallpaper behind the glass UI" width="920" />
</p>

## Install

Just want to use it? Grab the latest NSIS installer (`DeepSeek-Harness-Power-Desktop-Setup-x.y.z.exe`) from [Releases](https://github.com/Wanchenrui/Deepseek-Harness-Desktop/releases) — no local Node required.

Only Windows x64 packages are published for now; on macOS / Linux, run from source — official packaging is not provided yet.

## Run from source

Windows 10+, Node 22.19+ / 24+, pnpm 11. Get an API key from [DeepSeek](https://platform.deepseek.com/).

```powershell
git clone https://github.com/Wanchenrui/Deepseek-Harness-Desktop.git
cd Deepseek-Harness-Desktop
npm install
npm run setup:harness
npm start
```

The Harness source ships with the repo (`vendor/deepseek-harness`); the first `setup:harness` installs dependencies and runs a full build — slow. After that, `npm start`. If Electron isn't found, point `ELECTRON_PATH` at `electron.exe`.

### Everyday usage

| Action | How |
| --- | --- |
| Settings | `Ctrl+,` or tray menu |
| Plugin marketplace | Settings → Plugins → Marketplace; `Ctrl+Shift+M`, tray, or the title-bar button open the same tab |
| Restart Harness | `Ctrl+Shift+R` |
| Reload UI | `Ctrl+R` |
| DevTools | `Ctrl+Shift+I` |
| Close window | Minimizes to tray by default (change in Settings) |

## How it's wired

Upstream lives in `vendor/deepseek-harness`; the source, local `dsh`, and `npx` launch routes all run `dsh --profile power --host 127.0.0.1 --port 3080`. Development defaults to an independent workspace below Documents. Before any directory creation, runtime extraction, spawn, or RPC registration, Desktop resolves the workspace canonically and rejects overlap in either direction with the source tree, bundled Harness, packaged resources, or extracted runtime. Once the service is reachable, the window loads the Web UI and registers that same validated canonical path.

Custom / third-party providers go through the pi-ai adapter. You can tick thinking intensity on a model (low / medium / high / xhigh / max); that lands in `reasoningEfforts` and shows up in the composer. When the main model cannot see images, a dedicated vision model can describe the picture first. Theme families, wallpaper, and glass opacity live in the `ui-theme` section of `$DSH_HOME/settings.yaml`. Official DeepSeek defaults are left alone.

To change the UI, edit `vendor/deepseek-harness`, run `pnpm run build` there, then restart the desktop app. Harness is still a developer preview — expect it to move.

### Local development vs. upstream sync

`vendor/deepseek-harness` is a [git subtree](https://git-scm.com/book/en/v2/Git-Tools-Advanced-Merging#_subtree_merge):

- **Local changes**: edit files under `vendor/deepseek-harness` and commit them like any other code in this repo — no patch files to maintain.
- **Pulling upstream updates**: `npm run sync:harness` (a `git subtree pull --squash` under the hood). Git performs a three-way merge, so upstream changes and local customizations combine automatically; you only resolve conflicts where both sides touched the same lines, then `git add` + `git commit`. Rebuild with `npm run setup:harness` afterwards.
- **Inspecting local customizations**: commits in `git log --oneline -- vendor/deepseek-harness` other than `Sync/Squashed` ones are the local development history; every upstream snapshot commit carries a `git-subtree-split` footer with the upstream commit SHA for comparison.

## Packaging & releases

Build locally:

```powershell
npm run dist
```

Output lands in `dist/`: an NSIS installer (`DeepSeek-Harness-Power-Desktop-Setup-x.y.z.exe`). The `afterPack` hook materializes the checked-in Power Desktop runtime manifest from the frozen shared lockfile as an injected, hoisted production tree. Only the current packaging process may create that closure in the system temporary directory; external closure injection such as `DSH_DEPLOY_DIR` is rejected. Before and after assembly it uses exact-byte comparisons to bind the current manifest, shared lockfile, CLI, and Web build output. It also rejects missing root peers, unresolved lifecycle scripts, virtual-store package entries, and filesystem links, while preserving conflicting versions in nested `node_modules`. The hook overlays the built CLI and Web frontend, writes a path-and-size inventory for the complete runtime tree without content hashes, explicitly checks the current-platform ripgrep executable package, archives the runtime as one tar, and bundles Node.js plus pnpm, so the installed app doesn't depend on a local Node installation. A packaged launch accepts only that bundled Node executable; it ignores a stale `config.nodeBin` and fails closed if the bundled executable is absent. On first launch the archive is extracted into a unique sibling of the version directory and checked for a link-free structure, bundle patches, runtime exports, CLI/Web assets, the full-tree inventory, and the production dependency closure. Its completion marker is bound to a random release identifier from this exact installer before atomic publication, so a same-version rebuild, interruption, or full disk cannot make an old or partial runtime acceptable on the next launch. A full build requires `apps/cli/lib/bin.js` and `apps/web/dist/index.html` under the vendored Harness.

### CI builds (recommended)

Runtime deployment and maximum installer compression remain disk- and CPU-intensive. Use the GitHub Actions workflow (`.github/workflows/release.yml`) for repeatable release builds:

- **Manual build**: Actions page → Build Windows Installer → Run workflow; grab the installers from the artifacts
- **Auto release**: pushing a `v*` tag (e.g. `v0.1.0`) builds and publishes a GitHub Release automatically

Once a version is on GitHub Releases, the in-app update check picks it up.

## Community acknowledgments

- [Linux.do](https://linux.do)

## License

[MIT](LICENSE)
