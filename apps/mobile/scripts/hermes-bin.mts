import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Resolve the `hermes` CLI executable cleanly on Windows and POSIX even when
 * the install dir (`%LOCALAPPDATA%\hermes\bin`) or `~/.local/bin` is not in PATH.
 * Prefers `.exe` over `.cmd` on Windows so `spawn` / `execFileSync` works
 * without needing `shell: true`.
 */
export function resolveHermesBin(): string {
  const fromEnv = process.env.HERMES_BIN?.trim();
  if (fromEnv) return fromEnv;

  if (process.platform === 'win32') {
    const candidates = [
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'hermes', 'bin', 'hermes.exe') : '',
      path.join(os.homedir(), 'AppData', 'Local', 'hermes', 'bin', 'hermes.exe'),
    ].filter(Boolean);
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return 'hermes.exe';
  }

  const posixCandidates = [
    path.join(os.homedir(), '.local', 'bin', 'hermes'),
    path.join(os.homedir(), '.hermes', 'bin', 'hermes'),
    path.join(os.homedir(), '.hermes', 'hermes-agent', 'venv', 'bin', 'hermes'),
    '/opt/homebrew/bin/hermes',
    '/usr/local/bin/hermes',
  ];
  for (const candidate of posixCandidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return 'hermes';
}
