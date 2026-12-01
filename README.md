# Hermes Remote

**Hermes Remote** is an open-source mobile companion (Expo / React Native) and lightweight host bridge for controlling your local **Hermes Desktop & Gateway** sessions from Android or iOS — with **one-time permanent pairing** (QR code or short pairing code) and automatic multi-network failover across **Wi-Fi LAN, Tailscale, USB (`adb reverse`), and public tunnels**.

> **Bahasa Indonesia**: Ringkasan cepat & panduan penggunaan dalam Bahasa Indonesia tersedia di [bagian bawah halaman ini](#ringkasan-bahasa-indonesia).

---

## Features

- **One-Time Permanent Pairing**: Connect once via **QR Code**, **8-character LAN / USB code**, **15/18-character cross-network code**, or `hermesremote://pair?...` deep link. Credentials persist permanently on host (`remote-bridge.json` + atomic `remote-bridge.backup.json`) and device (`SecureStore`).
- **Multi-Network Failover & Auto-Rediscovery**: Automatically probes and switches between `Wi-Fi LAN`, `Tailscale IP / MagicDNS`, `Public Tunnel`, and USB routes (`hostId` subnet rediscovery recovers seamlessly even if your PC's DHCP IP changes after a reboot).
- **Full Hermes Workspace Parity**:
  - **Sessions**: Search, filter (`All` / `Active` / `Pinned` / `Archived`), pin, archive, rename, branch, move workspace folder, compress/reset, and delete sessions (`session.mutate` with revision/generation fences).
  - **Projects**: Browse project trees (`projects.tree`), browse host folders/drives remotely, create/delete projects, and launch project-scoped or general sessions.
  - **Capabilities**: Inspect, search Hub, install, and reload **Skills**, toggle **Plugins**, and inspect/reload **MCP** servers.
  - **Automations**: Create, trigger, pause, resume, and remove scheduled cron jobs (`cron.manage` / `cron.submit`).
- **Rich Chat & Tool Execution**: Streaming Markdown replies, horizontally scrollable tables, collapsible code blocks, structured ANSI-clean tool output cards, `/` slash commands, turn steering (`session.steer`), interrupt control, per-session model & reasoning selector, and native file/image attachments.
- **Mobile Polish & Bilingual UI**:
  - Instant **`ID` | `EN`** language toggle persisted on device.
  - Reliable Android Edge-to-Edge keyboard lift (`KeyboardShiftView` / `useKeyboardInset`) across the chat composer and modals.
- **Cross-Platform Supervised Auto-Start**:
  - Background `--supervised` bridge daemon that respawns automatically on worker exit, wakes sleeping Hermes gateways non-blockingly on WebSocket ticket requests, and installs native auto-start on **Windows** (Startup VBS + `HKCU\...\Run`), **macOS** (`launchd` `LaunchAgent`), and **Linux** (`systemd --user`).

---

## Repository Structure

```text
hermes-remote/
├─ apps/mobile/                      Expo Router mobile app (SDK 58) & host bridge
│  ├─ src/
│  │  ├─ app/                        Routes: /hosts, /scan, /pair, /workspace, /gateway/[id], /project/..., /session/...
│  │  ├─ components/                 UI primitives, Composer, TranscriptMessage, Sessions/Projects/Capabilities/Automations panes
│  │  └─ lib/                        i18n (`ID`/`EN`), useKeyboardInset, & `hermes/` RPC/pairing/connect client
│  └─ scripts/
│     ├─ lan-bridge.mts              HTTP/WS bridge, supervised launcher & cross-platform startup installer
│     ├─ install-plugin.mts          Installs/uninstalls the companion plugin into `$HERMES_HOME`
│     ├─ hermes-bin.mts              Cross-platform `hermes` CLI path resolver
│     └─ smoke*.mts                  Live integration smoke scripts
├─ plugins/hermes-remote/            Hermes CLI/Gateway & Desktop sidebar plugin (`hermes remote ...`)
│  ├─ plugin.yaml                    Manifest & configuration schema
│  ├─ __init__.py                    CLI (`hermes remote`), slash command (`/remote`), & auto-start hook
│  ├─ tools.py                       Stateless handlers & portable project path resolver
│  ├─ dashboard/plugin_api.py        FastAPI routes for the Desktop UI
│  ├─ desktop/plugin.js              Hermes Desktop sidebar panel
│  ├─ skills/hermes-remote-pairing/  Bundled agent pairing skill
│  └─ selftest.py                    Offline unit self-test for plugin helpers
├─ scripts/
│  └─ ws-no-origin-proxy.py          Optional WebSocket origin proxy for local web preview debugging
├─ CONTRIBUTING.md
├─ SECURITY.md
└─ LICENSE                           MIT License
```

---

## Prerequisites

- **Node.js `>= 22.6.0`** (uses built-in `--experimental-strip-types`)
- **Python `3.10+`** (for the Hermes plugin and `selftest.py`)
- **Hermes CLI / Gateway** installed and working on the host computer
- **Expo / Mobile tooling**: Android Studio (Android SDK) or Xcode for local native builds (`npx expo prebuild` / `npx expo run:android` / EAS Build)

---

## Quick Start

### 1. Clone & Install

```bash
git clone https://github.com/rakasyau/hermes-remote.git
cd hermes-remote/apps/mobile
npm install
```

### 2. Start the Host Bridge (and Optional Auto-Start)

Run the bridge manually on your computer to display the terminal QR code, 8-character LAN code, and browser QR view (`http://127.0.0.1:8765/pair-local`):

```bash
npm run bridge
```

To install the **supervised background auto-start** for your OS so your paired phone reconnects automatically every time your computer boots:

```bash
npm run bridge:autostart
```

Platform implementations:
- **Windows**: `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Hermes_Remote_Bridge.vbs` + `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\HermesRemoteBridge`
- **macOS**: `~/Library/LaunchAgents/dev.hermes.remote.bridge.plist` (`launchctl`)
- **Linux**: `~/.config/systemd/user/hermes-remote-bridge.service` (`systemctl --user`)

Useful bridge commands:
- `npm run pair` — display the current QR code and pairing codes
- `npm run bridge -- --new-token` — rotate credentials and invalidate previously paired phones
- `npm run bridge -- --public-url https://hermes.example.com` — register a public HTTPS tunnel endpoint

### 3. *(Optional)* Install the Hermes CLI & Desktop Plugin

Link `plugins/hermes-remote` into your local `$HERMES_HOME`:

```bash
cd apps/mobile
npm run plugin:install
```

After restarting Hermes Desktop (if running), the **Hermes Remote** entry appears in the Desktop sidebar, and `hermes remote status|pair|start|stop|unpair` plus `/remote` slash commands become available.

### 4. Run or Build the Mobile App

Start the Expo dev server:

```bash
cd apps/mobile
npm start
```

Or generate native projects and run/build on Android or iOS:

```bash
cd apps/mobile
npx expo run:android    # or npx expo run:ios
```

Inside the app, scan the QR code or type the **8-character LAN code** (`XXXX-XXXX`). If connecting over USB without shared Wi-Fi, run `adb reverse tcp:8765 tcp:8765` and use the same 8-character code.

---

## Uninstalling / Disabling Auto-Start

Stop the bridge and remove OS startup entries:

```bash
cd apps/mobile
npm run bridge:remove-autostart
```

Remove the Hermes CLI & Desktop plugin links:

```bash
cd apps/mobile
npm run plugin:uninstall
```

Revoke and delete host bridge credentials (`remote-bridge.json` and `remote-bridge.backup.json`):

```bash
hermes remote unpair
```

---

## Verification & Tests

Run offline unit/component tests, static checks, and plugin self-tests from `apps/mobile`:

```bash
cd apps/mobile
npm test
npm run typecheck
npx expo lint
npx expo-doctor
python ../../plugins/hermes-remote/selftest.py
```

When a local Hermes gateway is running, you can also run live integration checks:

```bash
npm run smoke
npm run smoke:projects
npm run smoke:project-create
npm run smoke:turn
npm run smoke:bridge
```

---

## Security & Contributing

- Read [SECURITY.md](SECURITY.md) for the authentication model, token rotation instructions, and vulnerability disclosure process.
- Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening pull requests.
- Released under the [MIT License](LICENSE).

---

## Ringkasan Bahasa Indonesia

**Hermes Remote** adalah aplikasi mobile pendamping (Expo / React Native) dan host bridge sumber terbuka untuk mengontrol **Hermes Desktop & Gateway** dari HP Android/iOS dengan **pairing sekali selamanya** (QR Code atau kode unik 8/15/18 karakter) serta perpindahan otomatis antar jaringan (**Wi-Fi LAN**, **Tailscale**, kabel **USB `adb reverse`**, atau **Public Tunnel**).

### Cara Cepat Menjalankan
1. **Pasang dependensi**: `cd apps/mobile && npm install`
2. **Jalankan bridge / pasang auto-start**:
   - `npm run bridge` (jalankan sekali) atau `npm run bridge:autostart` (aktif otomatis saat komputer dinyalakan; mendukung Windows Startup/Registry, macOS `launchd`, & Linux `systemd --user`).
3. ***(Opsional)* Pasang plugin Hermes CLI & Desktop**: `npm run plugin:install` lalu restart Hermes Desktop agar menu **Hermes Remote** dan perintah `hermes remote pair|status|start|stop|unpair` aktif.
4. **Jalankan aplikasi HP**: `npm start` atau `npx expo run:android`, lalu pindai QR / masukkan kode `XXXX-XXXX`. Mode bahasa antarmuka **ID | EN** bisa diganti kapan saja langsung dari header aplikasi.

### Mematikan Auto-Start & Melepas Integrasi
- Matikan auto-start & hentikan bridge: `cd apps/mobile && npm run bridge:remove-autostart`
- Cabut seluruh akses HP & hapus kredensial: `hermes remote unpair`
- Lepas plugin dari Hermes Desktop & CLI: `cd apps/mobile && npm run plugin:uninstall`
