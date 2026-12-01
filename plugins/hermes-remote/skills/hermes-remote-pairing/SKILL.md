---
name: hermes-remote-pairing
description: Pair a phone with Hermes Remote via QR code or pairing code, inspect bridge status, toggle OS login auto-start, and start/stop the host bridge. Use when user asks to pair a phone, connect the mobile app, toggle auto-start, or check remote bridge status.
---

# Hermes Remote Pairing

Use the plugin commands instead of guessing paths:

- `hermes remote status` — check bridge (`127.0.0.1:8765`), local Hermes gateway, and login auto-start status.
- `hermes remote pair` — start the bridge automatically if needed and show the pairing QR, 8-char LAN code, and 15/18-char cross-network code.
- `hermes remote start` — start the supervised bridge in the background if not active.
- `hermes remote stop` — stop the running bridge without removing paired credentials.
- `hermes remote autostart on|off` — install/enable or disable OS login auto-start for the host bridge.
- `hermes remote unpair` — stop the bridge **and** delete credentials (`remote-bridge.json` + backup) so all phones must pair again.

QR codes are also available in the **Hermes Remote** sidebar in Hermes Desktop, or at `http://127.0.0.1:8765/pair-local` (loopback only).

On mobile: open **Hermes Remote** -> tap **Scan QR Code** or enter the 8/15/18-character pairing code.
Pairing is permanent; if you need to rotate host credentials, run `hermes remote unpair` and then `hermes remote pair`.

Never share bearer tokens or raw pairing links (`hermesremote://pair?...`) publicly. Share QR or short pairing codes only.
