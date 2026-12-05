<p align="center">
  <img src="docs/assets/logo.png" width="96" height="96" alt="Hermes Remote Logo" />
</p>

<h1 align="center">Hermes Remote</h1>

<p align="center">
  Open-source mobile companion (Android / Expo React Native) and standalone Hermes plugin to control your local <strong>Hermes Desktop &amp; Gateway</strong> sessions from your phone — with <strong>one-time permanent pairing</strong>, automatic multi-network failover, and built-in in-app updates.
</p>

<p align="center">
  <a href="https://github.com/rakasyau/hermes-remote/releases/latest">Download Latest APK</a> ·
  <a href="#showcase">Showcase</a> ·
  <a href="#quick-start-no-clone-or-build-needed">Quick Start</a> ·
  <a href="#ringkasan-bahasa-indonesia">Panduan Bahasa Indonesia</a>
</p>

---

## Showcase

![Hermes Remote — Host connection, tool execution details, and skill browser](docs/assets/showcase-1.png)

![Hermes Remote — One-time pairing by code and live session status](docs/assets/showcase-2.png)

---

## Features

- **Zero-Clone Plugin & Prebuilt APK**: Install the prebuilt Android `.apk` from [GitHub Releases](https://github.com/rakasyau/hermes-remote/releases/latest) and install the standalone **Hermes Remote** plugin with a single `hermes plugins install` command — no repo clone or manual `npm install` needed.
- **In-App Update Notifications & One-Tap Install**: Automatically checks [GitHub Releases](https://github.com/rakasyau/hermes-remote/releases/latest) on launch (and on demand via **Check update**), shows release notes, streams the new `.apk` with live progress, and launches Android's package installer automatically.
- **One-Time Permanent Pairing**: Connect once via **QR Code**, **8-character LAN / USB code**, **15/18-character cross-network code**, or `hermesremote://pair?...` deep link. Credentials persist across PC and phone restarts (`remote-bridge.json` + `SecureStore`).
- **Multi-Network Failover, Cross-Network E2EE Relay & Auto-Reconnect**: Automatically probes and races `Wi-Fi LAN`, `Tailscale IP / MagicDNS`, `Public Tunnel`, `E2EE Relay` (`wss://`), and USB (`adb reverse`), keeps idle WebSockets alive with scheduled `gateway.ping` + WS ping/pong heartbeats, recovers immediately on Wi-Fi / cellular / VPN network switches, uses uncapped jittered foreground retry + incremental `session.events.since` replay, and falls back to `hostId` subnet rediscovery if your PC's DHCP IP changes.
- **Zero-Knowledge Outbound Relay (`apps/relay/`)**: Out-of-the-box `hermes-relay-v1` cross-network connectivity via the built-in Cloudflare Workers + SQLite Durable Objects default relay (with client-to-host **AES-256-GCM E2EE** derived via HKDF-SHA256 from your pairing token so the relay only forwards opaque ciphertexts), or self-host your own relay / disable anytime with `hermes remote relay off`.
- **Native Android Notifications & Deep Links**: Sends local Android notifications when a background run finishes (`process_done`) or when Hermes needs user input (`input_needed`), opening directly into the target session via `hermesremote://session/...`.
- **Interactive Hermes Prompts While Working**: Displays and submits single-select, multi-select, sequential `clarify` questions, custom answers, `approval`, and secret/vault prompts directly in the session view.
- **Full Hermes Workspace Parity**:
  - **Sessions**: Search, filter (`All` / `Active` / `Pinned` / `Archived`), pin, archive, rename, branch, move workspace folder, compress/reset, and delete sessions.
  - **Projects**: Browse project trees, browse host folders/drives remotely, create/delete projects, and launch project-scoped or general sessions.
  - **Capabilities**: Inspect, search Hub, install, and reload **Skills** (using schema-safe local/Hub inspection), toggle **Plugins**, and inspect/reload **MCP** servers.
  - **Automations**: Create, trigger, pause, resume, and remove scheduled cron jobs.
- **Rich Chat, Live Status, Collapsible Tools & Navigation**: Live animated Hermes thinking/reasoning indicator during runs, consecutive tool executions collapsed into a clean summary dropdown so answers stay easy to read, inline milestone chips & activity cards for skill creation/evaluation, memory saves, reviews, and background tasks, streaming Markdown replies, inline image previews with fullscreen zoom lightbox, floating **`Bottom` / `New messages`** jump button in every session, horizontally scrollable tables, collapsible code blocks, `/` slash commands, turn steering, interrupt control, and native file/image attachments.
- **Hermes Gateway Multi-Version Support**: Supports both `hermes gateway tickets` (v0.23.5+) and `hermes gateway attach` (v0.23.0+) with a fast non-blocking `/health` endpoint.
- **Mobile Polish & Bilingual UI**: Instant **`ID` | `EN`** toggle in the header and smooth Android Edge-to-Edge keyboard handling across the composer and modals.

---

## Quick Start (No Clone or Build Needed)

### 1. Install the Android App

1. Download **`Hermes-Remote-v0.5.1.apk`** from [**GitHub Releases (Latest)**](https://github.com/rakasyau/hermes-remote/releases/latest) and install it on your Android phone.
2. When a newer release is published in the future, Hermes Remote notifies you inside the app — tap **Update now** (**Update sekarang**) to download and install automatically.

### 2. Install & Pair the Standalone Plugin on Your Computer

Requires **Node.js `>= 20`** (`>= 22.6` recommended) and a working **Hermes CLI / Desktop** installation. No `git clone` or `npm install` is required — the bundled bridge runs directly inside the plugin:

```bash
hermes plugins install rakasyau/hermes-remote/plugins/hermes-remote --enable
hermes remote pair
```

Or install **`rakasyau/hermes-remote/plugins/hermes-remote`** from **Hermes Desktop → Plugins** and open **Hermes Remote** from the sidebar.

`hermes remote pair` automatically starts the local supervised host bridge on port `8765`, prints the QR code + 8-character LAN code (`XXXX-XXXX`) + cross-network code (`XXXXX-XXXXX-XXXXX`), and opens the crisp browser QR view at `http://127.0.0.1:8765/pair-local`.

### 3. Scan Once from Your Phone

1. Open **Hermes Remote** on your phone and tap **Scan QR Code** (or type the `XXXX-XXXX` code).
2. *(Optional USB cable without shared Wi-Fi)* Run `adb reverse tcp:8765 tcp:8765` and connect with the 8-character code.

### 4. *(Optional)* Enable Background Auto-Start on PC Boot

```bash
hermes remote autostart on
```

Or click **Enable auto-start** inside the **Hermes Remote** panel in Hermes Desktop.

### 5. Connect Over Different Networks Without Tailscale (`E2EE Relay`)

Cross-network access is enabled automatically out of the box using the built-in zero-knowledge relay (`AES-256-GCM` end-to-end encrypted between your phone and PC) — no Tailscale setup or self-deployment is required. Every RPC frame and `/api/host/file` payload stays opaque to the relay.

Want to use your own relay or disable relay access completely?

```bash
# Optional: point to your own Cloudflare Worker / Node.js / Docker relay from apps/relay/
hermes remote relay wss://your-relay.workers.dev

# Optional: disable relay connections (LAN / Tailscale / USB only)
hermes remote relay off

# Refresh pairing QR/links after changing relay settings
hermes remote pair
```

The bridge opens a persistent outbound `wss://` connection to the active relay and embeds `&relay=...` in the QR code / pairing deep link. All RPC frames and bridge HTTP file requests are encrypted end-to-end (`AES-256-GCM`) between phone and PC.

Platform startup targets:
- **Windows**: `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Hermes_Remote_Bridge.vbs` + `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\HermesRemoteBridge`
- **macOS**: `~/Library/LaunchAgents/dev.hermes.remote.bridge.plist` (`launchd`)
- **Linux**: `~/.config/systemd/user/hermes-remote-bridge.service` (`systemd --user`)

---

## Managing, Disabling Auto-Start & Uninstalling

Run these commands anytime on your computer:

```bash
# Disable OS login auto-start (and stop the running bridge)
hermes remote autostart off

# Stop the bridge temporarily (re-starts if auto-start or plugin is used)
hermes remote stop

# Revoke all paired phones & delete host credentials (remote-bridge*.json)
hermes remote unpair

# Remove the Hermes plugin completely
hermes plugins remove hermes-remote
```

If you cloned the repository and used `npm run bridge:autostart` / `npm run plugin:install` instead of `hermes plugins install`, you can also use:

```bash
cd apps/mobile
npm run bridge:remove-autostart
npm run plugin:uninstall
```

---

## Repository Structure

```text
hermes-remote/
├─ docs/assets/
│  ├─ logo.{svg,png}                 App brand mark & adaptive icon sources
│  └─ showcase-{1,2}.png             README project showcase graphics
├─ apps/relay/                       Zero-knowledge `hermes-relay-v1` outbound WSS relay (Cloudflare DO + Node.js/Docker)
│  ├─ cloudflare/                    Cloudflare Worker + SQLite Durable Object WebSocket hibernation runtime
│  ├─ src/                           Shared relay room logic (`relay-core.mjs`) & Node.js server (`node-server.mjs`)
│  ├─ tests/                         Relay authentication, forwarding & persistence unit tests
│  ├─ Dockerfile                     Container build for self-hosted relay deployments
│  └─ README.md                      Deployment guide for Cloudflare Workers Free tier, Node.js VPS & Docker
├─ apps/mobile/                      Expo Router mobile app (SDK 58) & bridge source
│  ├─ assets/                        App icons, Android adaptive/monochrome layers, & splash icon
│  ├─ plugins/                       Expo config plugins (CMake short paths + notifications + HermesApkInstaller)
│  ├─ src/
│  │  ├─ app/                        Routes: /hosts, /scan, /pair, /workspace, /gateway/[id], /project/..., /session/...
│  │  ├─ components/                 UI primitives, AppUpdateProvider, Composer, TranscriptMessage, workspace panes
│  │  └─ lib/                        appUpdate, scrollBottom, i18n (`ID`/`EN`), useKeyboardInset, & `hermes/` client
│  └─ scripts/
│     ├─ lan-bridge.mts              Host bridge, supervised launcher & cross-platform startup installer
│     ├─ build-plugin-bridge.mts     Bundles lan-bridge.mts into plugins/hermes-remote/bridge/lan-bridge.mjs
│     ├─ generate-icons.py           Generates logo, Expo assets, & Android launcher/splash resources
│     └─ install-plugin.mts          Local dev helper to copy plugins/hermes-remote into $HERMES_HOME
├─ plugins/hermes-remote/            Self-contained Hermes CLI, Agent Tool & Desktop sidebar plugin
│  ├─ bridge/lan-bridge.mjs          Bundled standalone host bridge (zero npm install needed)
│  ├─ plugin.yaml                    Manifest & configuration schema
│  ├─ __init__.py                    CLI (`hermes remote`), slash command (`/remote`), & auto-start hook
│  ├─ tools.py                       Stateless handlers & bridge/autostart lifecycle
│  ├─ dashboard/plugin_api.py        FastAPI routes for the Desktop UI
│  ├─ desktop/plugin.js              Hermes Desktop sidebar panel
│  └─ selftest.py                    Offline unit self-test for plugin helpers
└─ .github/workflows/                Manual Android APK release workflow
```

---

## Development & Building from Source

Contributors who want to modify the app, bridge, or plugin locally need **Node.js `>= 22.6.0`**, **Python `3.10+`**, and Android Studio / Xcode:

```bash
git clone https://github.com/rakasyau/hermes-remote.git
cd hermes-remote/apps/mobile
npm install

# Run offline tests, static analysis, and plugin self-tests
npm test
npm run typecheck
npx expo lint
npx expo-doctor
python ../../plugins/hermes-remote/selftest.py
hermes plugins validate ../../plugins/hermes-remote

# Re-bundle standalone plugin bridge after editing scripts/lan-bridge.mts
npm run build:plugin-bridge

# Build & run locally on Android / iOS or start Expo dev server
npx expo run:android    # or npx expo run:ios
npm start
```

When a local Hermes gateway is running, live integration smoke tests are available via:

```bash
npm run smoke
npm run smoke:projects
npm run smoke:project-create
npm run smoke:turn
npm run smoke:bridge
```

---

## Security & Contributing

- Read [SECURITY.md](SECURITY.md) for the authentication model, token rotation instructions, trusted GitHub APK download validation, and vulnerability disclosure process.
- Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening pull requests.
- Released under the [MIT License](LICENSE).

---

## Ringkasan Bahasa Indonesia

**Hermes Remote** adalah aplikasi mobile pendamping (**Android**) dan plugin standalone untuk mengontrol **Hermes Desktop & Gateway** dari HP Anda dengan **pairing sekali selamanya**, pratinjau gambar inline & *lightbox*, tombol cepat **Ke bawah / Pesan baru** pada setiap sesi, serta **notifikasi & instalasi pembaruan otomatis** langsung dari dalam aplikasi.

### Cara Pakai (Tanpa Clone Repo & Tanpa Build Manual)
1. **Pasang APK di HP**: Unduh **`Hermes-Remote-v0.5.1.apk`** dari [**GitHub Releases (Terbaru)**](https://github.com/rakasyau/hermes-remote/releases/latest) dan pasang di HP Android. Jika ke depan ada versi baru, pemberitahuan update akan muncul otomatis di aplikasi — cukup ketuk **Update sekarang** untuk mengunduh dan memasangnya. Versi terbaru sudah mendukung **Relay E2EE otomatis siap pakai** (`AES-256-GCM` end-to-end encrypted di atas Cloudflare Workers) sehingga Anda bisa terhubung lintas jaringan tanpa harus membuka port atau setup relay sendiri (tetap bisa di-self-host atau dimatikan lewat `hermes remote relay off`).
2. **Pasang Plugin di Komputer (1 Langkah)**:
   ```bash
   hermes plugins install rakasyau/hermes-remote/plugins/hermes-remote --enable
   hermes remote pair
   ```
   *(Atau pasang `rakasyau/hermes-remote/plugins/hermes-remote` dari menu **Plugins** di Hermes Desktop lalu buka tab **Hermes Remote** di sidebar.)*
3. **Scan QR / Masukkan Kode**: Pindai QR atau ketik kode `XXXX-XXXX` dari aplikasi HP. Mode bahasa **ID | EN** bisa diganti langsung dari header aplikasi.
4. ***(Opsional)* Auto-Start Saat PC Dinyalakan**:
   ```bash
   hermes remote autostart on
   ```

### Mematikan Auto-Start & Melepas Integrasi
- Matikan auto-start: `hermes remote autostart off`
- Cabut semua akses HP & hapus kredensial bridge: `hermes remote unpair`
- Hapus plugin Hermes Remote: `hermes plugins remove hermes-remote`
