# Contributing to Hermes Remote

Thank you for helping improve **Hermes Remote**! This guide covers local setup, coding conventions, bilingual UI guidelines, and required checks before submitting a pull request.

## Prerequisites

- **Node.js `>= 22.6.0`** (required for native `--experimental-strip-types` execution of TypeScript scripts and tests)
- **Python `3.10+`** (for the Hermes plugin and its self-test suite)
- **Hermes CLI / Gateway** installed and available on your host machine (`hermes`)
- **Expo SDK 58** tooling (`npx expo`) and Android Studio / Xcode if building native binaries locally

## Local Development Workflow

1. Install mobile & bridge dependencies:

   ```bash
   cd apps/mobile
   npm install
   ```

2. Start the host bridge on your development machine:

   ```bash
   npm run bridge
   ```

3. Launch the Expo development server:

   ```bash
   npm start
   ```

4. *(Optional)* Link the Hermes CLI / Desktop plugin to your local `$HERMES_HOME`:

   ```bash
   npm run plugin:install
   ```

## Coding & Bilingual UI Conventions

- **Bilingual Copy (`ID` & `EN`)**: All user-facing UI strings must support both Indonesian and English using `useI18n()` / `tx('Teks ID', 'EN text')` from `apps/mobile/src/lib/i18nContext.ts`.
  - Keep `'id'` as the default fallback in `i18nContext.ts` so isolated Node component tests rendering without `<LanguageProvider>` match expected default labels.
- **No Machine-Specific Paths or Secrets**:
  - Never hardcode personal filesystem paths, tailnet hostnames, private LAN/Tailscale IPs, or bearer tokens in source files, defaults, or tests.
  - Never commit `remote-bridge*.json`, `.project-path`, keystores, or build artifacts.
- **React Compiler & Expo Lint**: Ensure components satisfy `npx expo lint` rules with zero warnings or errors.

## Pre-PR Verification Checklist

Run all checks from `apps/mobile` before opening a pull request:

```bash
cd apps/mobile
npm test
npm run typecheck
npx expo lint
npx expo-doctor
python ../../plugins/hermes-remote/selftest.py
```

If you modify bridge/RPC pairing or project workflows and have a live Hermes gateway running locally, also run:

```bash
npm run smoke
npm run smoke:projects
npm run smoke:project-create
npm run smoke:bridge
```
