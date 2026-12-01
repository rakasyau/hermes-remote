# Security Policy

## Security Architecture

Hermes Remote is built for controlling a local Hermes instance from your personal mobile devices without exposing unauthenticated host access:

- **Timing-Safe Bearer Authentication**: All bridge HTTP/WebSocket API endpoints verify bearer tokens using SHA-256 digests compared via `crypto.timingSafeEqual`.
- **Single-Use Loopback WebSocket Tickets**: Upstream connections to Hermes Gateway use single-use tickets minted exclusively over local IPC/loopback (`hermes gateway tickets --serve`), never embedded directly in mobile pairing QR codes or URLs.
- **Rate-Limited Pairing Code Redemption**: Repeated invalid 8/15/18-character pairing code guesses trigger HTTP `429` rate limiting on `POST /api/pair-code`.
- **Encrypted Device Storage**: Paired host tokens and language preferences are stored in `expo-secure-store` on iOS/Android.
- **Restricted CORS**: Bridge HTTP CORS headers only allow local Expo development origins (`localhost` on dev ports), preventing arbitrary web pages from reading bridge endpoints while leaving native mobile clients unaffected.
- **Atomic Owner-Only Host State**: Host credentials (`hostId`, `token`, `pairSecret`) are written atomically to `remote-bridge.json` (and `remote-bridge.backup.json`) with `0600` file permissions.

## Managing & Rotating Credentials

- **Never commit** `remote-bridge.json`, `remote-bridge.backup.json`, `remote-bridge.log`, or pairing links (`hermesremote://pair?...`), which contain your bearer token.
- To rotate host credentials and revoke all previously paired phones:

  ```bash
  cd apps/mobile
  npm run bridge -- --new-token
  ```

- To stop the bridge and delete stored credentials via the Hermes CLI:

  ```bash
  hermes remote unpair
  ```

## Reporting a Vulnerability

Please report security vulnerabilities privately through **GitHub Security Advisories** on this repository rather than opening a public issue. Include clear reproduction steps, affected versions/files, and potential impact so we can investigate and release a fix promptly.
