---
name: hermes-remote-pairing
description: Pair your phone with Hermes Remote via QR code or pairing code, inspect bridge status, and start/stop the host bridge. Use when user asks to pair HP, connect phone, or check remote bridge status.
---

# Hermes Remote Pairing

Use the plugin commands instead of guessing paths:

- `hermes remote status` — check bridge (`127.0.0.1:8765`) and local Hermes gateway status.
- `hermes remote pair` — show pairing QR, 8-char LAN code, and 15/18-char cross-network code.
- `hermes remote start` — start the supervised bridge in the background if not active.
- `hermes remote stop` — stop the running bridge without removing paired credentials.
- `hermes remote unpair` — stop the bridge **and** delete credentials (`remote-bridge.json` + backup) so all phones must pair again.

QR codes are also available in the **Hermes Remote** sidebar in Hermes Desktop, or at `http://127.0.0.1:8765/pair-local` (loopback only).

On mobile: open **Hermes Remote** -> tap **Scan QR Code** or enter the 8/15/18-character pairing code.
Pairing is permanent; rotate credentials with `npm run bridge -- --new-token` inside `apps/mobile`.

Never share bearer tokens or raw pairing links (`hermesremote://pair?...`) publicly. Share QR or short pairing codes only.
