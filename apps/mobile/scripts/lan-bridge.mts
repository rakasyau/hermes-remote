import { execFile, execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import QRCode from 'qrcode';
import { WebSocket, WebSocketServer } from 'ws';
import { deriveRelayKeys, E2EESession } from '../src/lib/hermes/e2ee.ts';
import {
  buildPairingLink,
  DEFAULT_BRIDGE_PORT,
  normalizeBaseUrl,
  parseAttachJson,
  PROTOCOL,
  TICKET_PREFIX,
  uniqueUrls,
} from '../src/lib/hermes/connect.ts';
import {
  cleanCode,
  decodeBytesBase32,
  encodeBytesBase32,
  encodeDirectPairCode,
  formatCode,
} from '../src/lib/hermes/pairing.ts';
import { DEFAULT_RELAY_URL } from '../src/lib/hermes/relayClient.ts';
import { resolveHermesBin } from './hermes-bin.mts';

type TicketWaiter = {
  resolve: (value: { wsUrl: string; ticket: string }) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

export type BridgeState = {
  hostId: string;
  token: string;
  pairSecret: string;
  publicUrl?: string;
  relayUrl?: string;
  relayHostSecret?: string;
  relayDisabled?: true;
};

const GATEWAY_READY_TIMEOUT_MS = 25_000;
const KEEPALIVE_MS = 20_000;

function probeWsPortOpen(wsUrl: string, timeoutMs = 250): Promise<boolean> {
  let host = '127.0.0.1';
  let port = 80;
  try {
    const parsed = new URL(wsUrl.replace(/^ws/i, 'http'));
    host = parsed.hostname || '127.0.0.1';
    port = Number(parsed.port) || (parsed.protocol === 'https:' ? 443 : 80);
  } catch {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { sock.destroy(); } catch {}
      resolve(ok);
    };
    const sock = net.createConnection({ host, port });
    const timer = setTimeout(() => finish(false), timeoutMs);
    sock.once('connect', () => finish(true));
    sock.once('error', () => finish(false));
  });
}

/**
 * Keeps `hermes gateway tickets --serve` warm on Hermes builds that support it,
 * automatically falling back to `hermes gateway attach --json` on older builds
 * (such as Hermes v0.23.0 without `gateway tickets`). Never blocks `/health`.
 */
class TicketMinter {
  private hermesBin: string;
  private child: ChildProcessWithoutNullStreams | null = null;
  private spawnPromise: Promise<string> | null = null;
  private recoverPromise: Promise<string> | null = null;
  private commands = new AbortController();
  private activeProbePromise: Promise<boolean> | null = null;
  private ticketsMode: 'unknown' | 'supported' | 'unsupported' = 'unknown';
  private wsUrl = '';
  private lastKnownWsUrl = '';
  private prefetchedAttach: { wsUrl: string; ticket: string; expiresAt: number } | null = null;
  private nextId = 1;
  private waiters = new Map<number, TicketWaiter>();
  private closed = false;
  private lastCheck: { at: number; active: boolean } = { at: 0, active: false };

  constructor(hermesBin = resolveHermesBin()) {
    this.hermesBin = hermesBin;
  }

  private commandInvocation(args: string[]): { command: string; args: string[] } {
    if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(this.hermesBin)) {
      return { command: process.env.ComSpec || 'cmd.exe', args: ['/d', '/c', this.hermesBin, ...args] };
    }
    return { command: this.hermesBin, args };
  }

  private execJsonCommand(
    args: string[],
    timeoutMs: number,
    signal = this.commands.signal,
  ): Promise<{ code: number; stdout: string; stderr: string }> {
    const inv = this.commandInvocation(args);
    return new Promise((resolve, reject) => {
      execFile(
        inv.command,
        inv.args,
        { encoding: 'utf8', timeout: timeoutMs, windowsHide: true, signal },
        (err, stdout = '', stderr = '') => {
          if (signal.aborted) {
            reject(signal.reason);
            return;
          }
          let code = 0;
          if (err) {
            const rawCode = (err as NodeJS.ErrnoException & { code?: number | string }).code;
            code = typeof rawCode === 'number' ? rawCode : 1;
          }
          resolve({ code, stdout: String(stdout), stderr: String(stderr) });
        },
      );
    });
  }

  private teardown(reason: string) {
    const child = this.child;
    this.child = null;
    try { child?.kill(); } catch {}
    this.spawnPromise = null;
    this.wsUrl = '';
    for (const [id, waiter] of this.waiters) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(reason));
      this.waiters.delete(id);
    }
  }

  private spawnTicketsServe(): Promise<string> {
    if (this.closed) return Promise.reject(new Error('bridge is closed'));
    if (this.child && this.wsUrl) return Promise.resolve(this.wsUrl);
    if (this.ticketsMode === 'unsupported') {
      return Promise.reject(new Error('gateway tickets subcommand unsupported'));
    }
    if (this.spawnPromise) return this.spawnPromise;

    this.spawnPromise = new Promise<string>((resolve, reject) => {
      const inv = this.commandInvocation(['gateway', 'tickets', '--serve', '--json']);
      const child = spawn(inv.command, inv.args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      this.child = child;
      let settled = false;
      let stderrBuf = '';

      const rl = readline.createInterface({ input: child.stdout });
      const helloTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          if (this.child === child) this.teardown('hermes gateway tickets --serve timed out');
          reject(new Error('hermes gateway tickets --serve did not respond'));
        }
      }, 15_000);

      rl.on('line', (line) => {
        if (this.child !== child) return;
        const trimmed = line.trim();
        if (!trimmed) return;
        let msg: any;
        try { msg = JSON.parse(trimmed); } catch { return; }

        if (msg.type === 'hello') {
          const origin = String(msg.endpoint?.api_origin || '');
          const wsUrl = `${origin.replace(/\/+$/, '').replace(/^http/i, 'ws')}/api/ws`;
          this.ticketsMode = 'supported';
          this.wsUrl = wsUrl;
          this.lastKnownWsUrl = wsUrl;
          this.lastCheck = { at: Date.now(), active: true };
          if (!settled) {
            settled = true;
            clearTimeout(helloTimer);
            resolve(wsUrl);
          }
          return;
        }

        if (msg.type === 'error') {
          this.ticketsMode = 'supported';
          const detail = String(msg.error?.message || msg.error?.code || 'gateway tickets unavailable');
          if (!settled) {
            settled = true;
            clearTimeout(helloTimer);
            this.teardown(detail);
            reject(new Error(detail));
          }
          return;
        }

        if (typeof msg.id === 'number' && this.waiters.has(msg.id)) {
          const waiter = this.waiters.get(msg.id)!;
          this.waiters.delete(msg.id);
          clearTimeout(waiter.timer);
          if (msg.ok && typeof msg.ticket === 'string' && msg.ticket) {
            waiter.resolve({ wsUrl: this.wsUrl, ticket: msg.ticket });
          } else {
            waiter.reject(new Error(String(msg.error || msg.detail || 'failed to mint gateway ticket')));
          }
        }
      });

      child.stderr.on('data', (chunk) => {
        stderrBuf = (stderrBuf + String(chunk)).slice(-500);
        if (
          this.child === child && !settled
          && /not a .*command|invalid choice|unrecognized arguments|unknown command|no such command|invalid_invocation/i.test(stderrBuf)
        ) {
          this.ticketsMode = 'unsupported';
          settled = true;
          clearTimeout(helloTimer);
          this.teardown('gateway tickets subcommand unsupported');
          reject(new Error('gateway tickets subcommand unsupported'));
        }
      });

      child.on('error', (err) => {
        clearTimeout(helloTimer);
        if (this.child === child) this.teardown(err.message);
        if (!settled) {
          settled = true;
          reject(err);
        }
      });

      child.on('exit', (code) => {
        clearTimeout(helloTimer);
        rl.close();
        if (this.child === child && !settled && code === 2 && this.ticketsMode === 'unknown') {
          this.ticketsMode = 'unsupported';
        }
        const reason = `hermes gateway tickets exited (${code ?? 'signal'})${stderrBuf ? `: ${stderrBuf.trim()}` : ''}`;
        if (this.child === child) {
          this.lastCheck = { at: Date.now(), active: false };
          this.teardown(reason);
        }
        if (!settled) {
          settled = true;
          reject(new Error(reason));
        }
      });
    });

    return this.spawnPromise;
  }

  private async probeViaAttach(timeoutMs = 8000): Promise<boolean> {
    const res = await this.execJsonCommand(['gateway', 'attach', '--json'], timeoutMs);
    if (res.code === 0 && res.stdout.trim()) {
      try {
        const parsed = parseAttachJson(res.stdout);
        this.lastKnownWsUrl = parsed.baseUrl;
        this.prefetchedAttach = {
          wsUrl: parsed.baseUrl,
          ticket: parsed.ticket,
          expiresAt: Date.now() + 20_000,
        };
        this.lastCheck = { at: Date.now(), active: true };
        return true;
      } catch {
        // invalid attach output -> treat as offline
      }
    }
    this.prefetchedAttach = null;
    this.lastCheck = { at: Date.now(), active: false };
    return false;
  }

  /** Checks whether Hermes gateway is running without triggering `--recover` or `--start`. */
  async isHermesActive(): Promise<boolean> {
    if (this.closed) return false;
    if (this.child && this.wsUrl) return true;
    if (this.lastCheck.at > 0 && Date.now() - this.lastCheck.at < 8000) return this.lastCheck.active;
    if (this.activeProbePromise) return this.activeProbePromise;

    const signal = this.commands.signal;
    const probe = (async () => {
      if (this.lastKnownWsUrl) {
        const reachable = await probeWsPortOpen(this.lastKnownWsUrl, 250);
        signal.throwIfAborted();
        if (reachable) {
          this.lastCheck = { at: Date.now(), active: true };
          return true;
        }
        this.lastKnownWsUrl = '';
        this.prefetchedAttach = null;
      }

      if ((this.ticketsMode as string) !== 'unsupported') {
        try {
          await this.spawnTicketsServe();
          signal.throwIfAborted();
          this.lastCheck = { at: Date.now(), active: true };
          return true;
        } catch {
          signal.throwIfAborted();
          if ((this.ticketsMode as string) !== 'unsupported') {
            this.lastCheck = { at: Date.now(), active: false };
            return false;
          }
        }
      }

      return await this.probeViaAttach(8000);
    })();
    this.activeProbePromise = probe;

    try {
      return await probe;
    } finally {
      if (this.activeProbePromise === probe) this.activeProbePromise = null;
    }
  }

  /** Non-blocking `/health` helper: never exceeds `maxColdWaitMs` even if Python/Hermes is slow. */
  async getHealthStatus(maxColdWaitMs = 350): Promise<{ hermesActive: boolean; hermesChecking: boolean }> {
    if (this.closed) return { hermesActive: false, hermesChecking: false };
    if (this.child && this.wsUrl) return { hermesActive: true, hermesChecking: false };

    if (this.lastCheck.at > 0) {
      if (Date.now() - this.lastCheck.at >= 8000) {
        this.isHermesActive().catch(() => {});
      }
      return { hermesActive: this.lastCheck.active, hermesChecking: false };
    }

    const probe = this.isHermesActive()
      .then((ok) => ({ settled: true as const, ok }))
      .catch(() => ({ settled: true as const, ok: false }));

    const result = await Promise.race([
      probe,
      new Promise<{ settled: false; ok: false }>((resolve) =>
        setTimeout(() => resolve({ settled: false, ok: false }), maxColdWaitMs),
      ),
    ]);

    if (result.settled) {
      return { hermesActive: result.ok, hermesChecking: false };
    }
    return { hermesActive: false, hermesChecking: true };
  }

  private async mintViaAttach(): Promise<{ wsUrl: string; ticket: string }> {
    if (this.closed) throw new Error('bridge is closed');
    if (this.prefetchedAttach && this.prefetchedAttach.expiresAt > Date.now() + 2000) {
      const hit = this.prefetchedAttach;
      this.prefetchedAttach = null;
      return { wsUrl: hit.wsUrl, ticket: hit.ticket };
    }

    const deadline = Date.now() + 20_000;
    const signal = this.commands.signal;
    const attach = (args: string[], timeout: number) =>
      this.execJsonCommand(['gateway', 'attach', ...args, '--json'], Math.max(1, Math.min(timeout, deadline - Date.now())), signal);
    const first = await attach([], 8_000);
    if (first.code === 0 && first.stdout.trim()) {
      try {
        const parsed = parseAttachJson(first.stdout);
        this.lastKnownWsUrl = parsed.baseUrl;
        this.lastCheck = { at: Date.now(), active: true };
        return { wsUrl: parsed.baseUrl, ticket: parsed.ticket };
      } catch {
        // fall through to recover/start
      }
    }

    let recovered = await attach(['--recover'], 14_000);
    if (recovered.code === 2 || /invalid_invocation|unrecognized/i.test(`${recovered.stderr}\n${recovered.stdout}`)) {
      recovered = await attach(['--start'], 14_000);
    }
    if (recovered.code === 0 && recovered.stdout.trim()) {
      try {
        const parsed = parseAttachJson(recovered.stdout);
        this.lastKnownWsUrl = parsed.baseUrl;
        this.lastCheck = { at: Date.now(), active: true };
        return { wsUrl: parsed.baseUrl, ticket: parsed.ticket };
      } catch {
        // try one direct attach below
      }
    }

    const finalTry = await attach([], 8_000);
    if (finalTry.code === 0 && finalTry.stdout.trim()) {
      const parsed = parseAttachJson(finalTry.stdout);
      this.lastKnownWsUrl = parsed.baseUrl;
      this.lastCheck = { at: Date.now(), active: true };
      return { wsUrl: parsed.baseUrl, ticket: parsed.ticket };
    }
    throw new Error(
      `hermes gateway attach failed: ${(finalTry.stderr || recovered.stderr || finalTry.stdout || 'gateway unavailable').trim()}`,
    );
  }

  async ensureReady(): Promise<string> {
    if (this.closed) throw new Error('bridge is closed');
    if (this.child && this.wsUrl) return this.wsUrl;
    if (this.recoverPromise) return this.recoverPromise;

    const signal = this.commands.signal;
    const recovery = (async () => {
      const readyViaAttach = async () => {
        const minted = await this.mintViaAttach();
        signal.throwIfAborted();
        this.prefetchedAttach = { ...minted, expiresAt: Date.now() + 20_000 };
        return minted.wsUrl;
      };
      if (this.ticketsMode === 'unsupported') return readyViaAttach();
      try {
        return await this.spawnTicketsServe();
      } catch {
        signal.throwIfAborted();
        if ((this.ticketsMode as string) === 'unsupported') return readyViaAttach();
        const recovered = await this.execJsonCommand(['gateway', 'attach', '--recover', '--json'], 16_000, signal);
        signal.throwIfAborted();
        if (recovered.code !== 0) throw new Error('Hermes gateway recovery failed');
        return await this.spawnTicketsServe();
      }
    })();
    this.recoverPromise = recovery;

    try {
      return await recovery;
    } finally {
      if (this.recoverPromise === recovery) this.recoverPromise = null;
    }
  }

  async mint(): Promise<{ wsUrl: string; ticket: string }> {
    if (this.ticketsMode === 'unsupported') {
      return this.mintViaAttach();
    }
    try {
      await this.ensureReady();
      if ((this.ticketsMode as string) === 'unsupported') {
        return this.mintViaAttach();
      }
      if (!this.child || !this.child.stdin.writable) {
        this.teardown('ticket minter not ready');
        await this.ensureReady();
      }
      const child = this.child;
      if (!child) throw new Error('failed to start ticket minter');

      const id = this.nextId++;
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          this.waiters.delete(id);
          reject(new Error('timed out waiting for ticket from hermes'));
        }, 15000);
        this.waiters.set(id, { resolve, reject, timer });
        try {
          child.stdin.write(`${JSON.stringify({ id, purpose: 'interactive' })}\n`);
        } catch (err) {
          this.waiters.delete(id);
          clearTimeout(timer);
          this.teardown('failed to write to ticket minter');
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
    } catch (err) {
      if ((this.ticketsMode as string) === 'unsupported') {
        return this.mintViaAttach();
      }
      throw err;
    }
  }

  reset(): void {
    this.commands.abort(new Error('Ticket minter reset'));
    this.commands = new AbortController();
    this.recoverPromise = null;
    this.activeProbePromise = null;
    this.lastCheck = { at: 0, active: false };
    this.prefetchedAttach = null;
    this.lastKnownWsUrl = '';
    this.teardown('reset');
  }

  close(): void {
    this.closed = true;
    this.reset();
  }
}

function sha256(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

function tokenMatches(candidate: unknown, expected: string): boolean {
  if (typeof candidate !== 'string' || !candidate) return false;
  return crypto.timingSafeEqual(sha256(candidate), sha256(expected));
}

function hermesDir(): string {
  const fromEnv = process.env.HERMES_HOME?.trim();
  if (fromEnv) return fromEnv;
  if (process.platform === 'win32') {
    const winLocal = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'hermes');
    if (fs.existsSync(winLocal)) return winLocal;
  }
  return path.join(os.homedir(), '.hermes');
}

function stateFilePath(): string {
  return path.join(hermesDir(), 'remote-bridge.json');
}

function backupStateFilePath(): string {
  return path.join(hermesDir(), 'remote-bridge.backup.json');
}

function supervisorPidFilePath(): string {
  return path.join(hermesDir(), 'remote-bridge-supervisor.pid');
}

function stopMarkerFilePath(): string {
  return path.join(hermesDir(), 'remote-bridge.stop');
}

function bridgeLogFilePath(): string {
  return path.join(hermesDir(), 'remote-bridge.log');
}

function readValidStateFile(filePath: string): Partial<BridgeState> | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<BridgeState>;
    if (parsed && typeof parsed === 'object') return parsed;
  } catch {
    // ignore corrupt JSON so backup can be consulted
  }
  return null;
}

function writeAtomicJson(target: string, data: BridgeState) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, target);
}

function normalizeRelayUrl(raw: string): string {
  let url: URL;
  try { url = new URL(raw.trim()); } catch { throw new Error('Invalid relay URL'); }
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Relay URL must use HTTP, HTTPS, WS, or WSS without credentials');
  }
  return url.origin;
}

export function loadOrCreateBridgeState(options?: {
  explicitToken?: string;
  newToken?: boolean;
  publicUrl?: string;
  clearPublicUrl?: boolean;
  relayUrl?: string;
  clearRelayUrl?: boolean;
}): BridgeState {
  const filePath = stateFilePath();
  const backupPath = backupStateFilePath();
  const legacyPath = path.join(os.homedir(), '.hermes', 'remote-bridge.json');
  const primary = readValidStateFile(filePath);
  const parsed: Partial<BridgeState> =
    primary
    ?? readValidStateFile(backupPath)
    ?? (legacyPath !== filePath ? readValidStateFile(legacyPath) : null)
    ?? {};

  const rotatingRelaySecret = options?.newToken && Boolean(parsed.relayHostSecret);
  const hostId = !rotatingRelaySecret && typeof parsed.hostId === 'string' && parsed.hostId.length >= 8
    ? parsed.hostId
    : crypto.randomBytes(8).toString('hex');

  const storedToken = !options?.newToken && typeof parsed.token === 'string' && parsed.token.length >= 16
    ? parsed.token
    : crypto.randomBytes(24).toString('hex');

  const pairSecret = !options?.newToken && typeof parsed.pairSecret === 'string' && cleanCode(parsed.pairSecret).length === 8
    ? cleanCode(parsed.pairSecret)
    : encodeBytesBase32(crypto.randomBytes(5));

  let publicUrl = typeof parsed.publicUrl === 'string' && parsed.publicUrl ? parsed.publicUrl : undefined;
  if (options?.clearPublicUrl) publicUrl = undefined;
  if (options?.publicUrl) publicUrl = normalizeBaseUrl(options.publicUrl);

  const relayDisabled = options?.clearRelayUrl || (!options?.relayUrl && parsed.relayDisabled === true);
  const relaySetting = options?.relayUrl || parsed.relayUrl || process.env.HERMES_RELAY_URL?.trim()
    || process.env.HERMES_DEFAULT_RELAY_URL?.trim() || DEFAULT_RELAY_URL;
  const relayUrl = !relayDisabled && relaySetting ? normalizeRelayUrl(relaySetting) : undefined;
  const previousSecret = typeof parsed.relayHostSecret === 'string' && /^[a-f0-9]{64}$/i.test(parsed.relayHostSecret)
    ? parsed.relayHostSecret : undefined;
  const relayHostSecret = (!options?.newToken && previousSecret) || (relayUrl || previousSecret
    ? crypto.randomBytes(32).toString('hex')
    : undefined);

  const nextState: BridgeState = {
    hostId,
    token: storedToken,
    pairSecret,
    ...(publicUrl ? { publicUrl } : {}),
    ...(relayUrl ? { relayUrl } : {}),
    ...(relayHostSecret ? { relayHostSecret } : {}),
    ...(relayDisabled ? { relayDisabled: true } : {}),
  };

  const changed =
    !primary ||
    parsed.hostId !== nextState.hostId ||
    parsed.token !== nextState.token ||
    parsed.pairSecret !== nextState.pairSecret ||
    parsed.publicUrl !== nextState.publicUrl ||
    parsed.relayUrl !== nextState.relayUrl ||
    parsed.relayHostSecret !== nextState.relayHostSecret ||
    parsed.relayDisabled !== nextState.relayDisabled;

  if (!options?.explicitToken) {
    if (changed) {
      writeAtomicJson(filePath, nextState);
    }
    if (changed || !fs.existsSync(backupPath)) {
      try {
        writeAtomicJson(backupPath, nextState);
      } catch {
        // backup write failure must not abort startup
      }
    }
  }

  return {
    ...nextState,
    token: options?.explicitToken || nextState.token,
  };
}

type TailscaleInfo = { dnsName?: string; httpsUrl?: string };
const TAILSCALE_RETRY_MS = 5_000;
let tailscaleCache: (TailscaleInfo & { at: number; port: number }) | undefined;
let tailscaleProbe: Promise<void> | undefined;

function resolveTailscaleBin(): string {
  if (process.platform === 'win32') {
    const winDefault = 'C:\\Program Files\\Tailscale\\tailscale.exe';
    if (fs.existsSync(winDefault)) return winDefault;
  }
  return 'tailscale';
}

async function probeTailscaleInfo(port: number): Promise<void> {
  const bin = resolveTailscaleBin();
  const run = (args: string[], timeout: number) => new Promise<string>((resolve, reject) => {
    execFile(bin, args, { encoding: 'utf8', timeout, windowsHide: true }, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout);
    });
  });

  let dnsName: string | undefined;
  let httpsUrl: string | undefined;
  try {
    const raw = await run(['status', '--json'], 2500);
    const status = JSON.parse(raw);
    if (!status?.BackendState || status.BackendState === 'Running') {
      dnsName = String(status?.Self?.DNSName || '').replace(/\.$/, '') || undefined;
    }
  } catch {
    // tailscale not installed or stopped
  }

  if (dnsName) {
    for (const command of ['funnel', 'serve']) {
      try {
        const raw = await run([command, 'status', '--json'], 2000);
        if (raw.includes(`:${port}`)) {
          httpsUrl = `https://${dnsName}`;
          break;
        }
      } catch {
        // Older Tailscale versions may not support both commands.
      }
    }
  }

  tailscaleCache = { at: Date.now(), port, dnsName, httpsUrl };
}

function refreshTailscaleInfo(port: number): Promise<void> | undefined {
  if (tailscaleCache?.port === port &&
      Date.now() - tailscaleCache.at < (tailscaleCache.dnsName ? 60_000 : TAILSCALE_RETRY_MS)) return;
  tailscaleProbe ??= probeTailscaleInfo(port).finally(() => { tailscaleProbe = undefined; });
  return tailscaleProbe;
}

function queryTailscaleInfo(port: number): TailscaleInfo {
  void refreshTailscaleInfo(port);
  return tailscaleCache?.port === port ? tailscaleCache : {};
}

export function collectHostEndpoints(
  port: number,
  publicUrl?: string,
  includeTailscaleCli = true,
): { label: string; url: string; ip?: string; rank: number }[] {
  const ifaces = os.networkInterfaces();
  const nonVirtual: { label: string; url: string; ip: string; rank: number }[] = [];
  const virtual: { label: string; url: string; ip: string; rank: number }[] = [];

  for (const [name, addrs] of Object.entries(ifaces)) {
    for (const addr of addrs || []) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      const ip = addr.address;
      if (ip.startsWith('169.254.')) continue;

      const lower = name.toLowerCase();
      const isVirtual =
        lower.includes('wsl') ||
        lower.includes('hyper-v') ||
        lower.includes('virtualbox') ||
        lower.includes('vmware') ||
        ip === '192.168.56.1';

      if (ip.startsWith('100.') || lower.includes('tailscale')) {
        nonVirtual.push({ label: `Tailscale (${name})`, url: `http://${ip}:${port}`, ip, rank: 2 });
      } else if (!isVirtual && (ip.startsWith('192.168.') || ip.startsWith('10.'))) {
        nonVirtual.push({ label: `Wi-Fi / LAN (${name})`, url: `http://${ip}:${port}`, ip, rank: 1 });
      } else if (isVirtual) {
        virtual.push({ label: name, url: `http://${ip}:${port}`, ip, rank: 6 });
      } else {
        nonVirtual.push({ label: name, url: `http://${ip}:${port}`, ip, rank: 4 });
      }
    }
  }

  const out: { label: string; url: string; ip?: string; rank: number }[] = [
    ...(nonVirtual.length > 0 ? nonVirtual : virtual),
  ];

  if (includeTailscaleCli) {
    const ts = queryTailscaleInfo(port);
    if (ts.httpsUrl) out.push({ label: 'Tailscale HTTPS', url: ts.httpsUrl, rank: 0 });
    if (ts.dnsName) out.push({ label: 'Tailscale MagicDNS', url: `http://${ts.dnsName}:${port}`, rank: 3 });
  }

  if (publicUrl) {
    out.push({ label: 'Public Tunnel', url: publicUrl, rank: 0 });
  }

  const seen = new Set<string>();
  return out
    .sort((a, b) => a.rank - b.rank)
    .filter((item) => {
      if (seen.has(item.url)) return false;
      seen.add(item.url);
      return true;
    });
}

function isLoopbackAddress(remoteAddress: string | undefined): boolean {
  return remoteAddress === '127.0.0.1' || remoteAddress === '::1' || remoteAddress === '::ffff:127.0.0.1';
}

const PROXY_HEADERS = ['x-forwarded-for', 'forwarded', 'x-real-ip', 'cf-connecting-ip', 'true-client-ip'];
const MAX_JSON_BYTES = 4096;
const MAX_UPLOAD_JSON_BYTES = 16 * 1024 * 1024;
const MAX_RELAY_FRAME_BYTES = 24 * 1024 * 1024;
// HTTP bodies are base64-encoded inside a base64-encoded encrypted envelope.
const MAX_RELAY_HTTP_BODY_BYTES = (MAX_RELAY_FRAME_BYTES - 4096) * 9 / 16;

function canShowLocalPairing(req: http.IncomingMessage): boolean {
  const host = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::(\d{1,5}))?$/i.exec(req.headers.host || '');
  return isLoopbackAddress(req.socket.remoteAddress) && Boolean(host && Number(host[1] ?? 0) <= 65535) &&
    !PROXY_HEADERS.some((header) => header in req.headers);
}

function readBodyBytes(req: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('body too large'));
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function parseJsonBody(bytes: Buffer, maxBytes = MAX_JSON_BYTES): any {
  if (bytes.length > maxBytes) throw new Error('body too large');
  const raw = bytes.toString('utf8').trim();
  return raw ? JSON.parse(raw) : {};
}

function buildBridgePairingLink(state: BridgeState, urls: string[]): string {
  const link = buildPairingLink({ urls, token: state.token, name: os.hostname(), hostId: state.hostId, auth: 'bearer' });
  if (!state.relayUrl) return link;
  const url = new URL(link);
  url.searchParams.set('relay', state.relayUrl);
  return url.toString();
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timeout: ReturnType<typeof setTimeout>;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error(message)), ms); }),
  ]).finally(() => clearTimeout(timeout));
}

function keepWebSocketAlive(socket: WebSocket, onMiss?: () => void): () => void {
  let isAlive = true;
  const pong = () => { isAlive = true; };
  socket.on('pong', pong);
  const timer = setInterval(() => {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (!isAlive) {
      socket.terminate();
      onMiss?.();
      return;
    }
    isAlive = false;
    socket.ping();
  }, KEEPALIVE_MS);
  const clear = () => {
    clearInterval(timer);
    socket.off('pong', pong);
  };
  socket.once('close', clear);
  return clear;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));
}

type BridgeHttpRequest = {
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  bodyBytes: Buffer;
};

type BridgeHttpResponse = {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
};

type BridgeHttpHandler = (request: BridgeHttpRequest) => Promise<BridgeHttpResponse>;

function jsonResponse(status: number, data: unknown): BridgeHttpResponse {
  return {
    status,
    headers: { 'content-type': 'application/json' },
    body: Buffer.from(JSON.stringify(data)),
  };
}

function relayHttpHeaders(input: unknown): http.IncomingHttpHeaders {
  const headers: http.IncomingHttpHeaders = Object.create(null);
  if (input && typeof input === 'object') {
    for (const [name, value] of Object.entries(input)) {
      if (typeof value === 'string') headers[name.toLowerCase()] = value;
    }
  }
  return headers;
}

type RelayConnection = {
  session: E2EESession;
  rpc?: { upstream?: WebSocket };
};

function relayHostEndpoint(state: BridgeState): URL {
  const endpoint = new URL('/relay/host', state.relayUrl);
  endpoint.protocol = endpoint.protocol.replace(/^http/, 'ws');
  endpoint.searchParams.set('hostId', state.hostId);
  return endpoint;
}

function relayHello(state: BridgeState) {
  return JSON.stringify({
    t: 'host_hello',
    hostId: state.hostId,
    hostSecret: state.relayHostSecret,
    clientAuthHash: deriveRelayKeys(state.token, state.hostId).clientAuthHash,
  });
}

export async function revokeRelayHost(state: BridgeState): Promise<boolean> {
  if (!state.relayUrl || !state.relayHostSecret) return false;
  const socket = new WebSocket(relayHostEndpoint(state), 'hermes-relay-v1', { handshakeTimeout: 4_000 });
  try {
    return await withTimeout(new Promise<boolean>((resolve) => {
      let revokeSent = false;
      socket.on('open', () => socket.send(relayHello(state)));
      socket.on('message', (data) => {
        let message;
        try { message = JSON.parse(String(data)); } catch { return; }
        if (message?.t !== 'host_ready' || revokeSent) return;
        revokeSent = true;
        socket.send(JSON.stringify({ t: 'host_revoke' }));
      });
      socket.on('error', () => resolve(false));
      socket.on('close', (code) => resolve(revokeSent && code === 1000));
    }), 5_000, 'Relay revocation timed out');
  } catch {
    return false;
  } finally {
    socket.terminate();
  }
}

class RelayHostClient {
  private socket?: WebSocket;
  private retry?: ReturnType<typeof setTimeout>;
  private attempt = 0;
  private ready = false;
  private stopped = false;
  private connections = new Map<string, RelayConnection>();
  private readonly state: BridgeState;
  private readonly minter: TicketMinter;
  private readonly handleHttp: BridgeHttpHandler;
  private readonly endpoint: URL;
  private readonly hello: string;

  constructor(state: BridgeState, minter: TicketMinter, handleHttp: BridgeHttpHandler) {
    this.state = state;
    this.minter = minter;
    this.handleHttp = handleHttp;
    this.endpoint = relayHostEndpoint(state);
    this.hello = relayHello(state);
    this.connect();
  }

  get connected(): boolean {
    return this.ready && this.socket?.readyState === WebSocket.OPEN;
  }

  private connect() {
    const socket = new WebSocket(this.endpoint, 'hermes-relay-v1', {
      handshakeTimeout: 10_000,
      maxPayload: MAX_RELAY_FRAME_BYTES,
    });
    this.socket = socket;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let helloTimer: ReturnType<typeof setTimeout> | undefined;
    let waitingForPong = false;
    socket.on('open', () => {
      socket.send(this.hello);
      helloTimer = setTimeout(() => socket.terminate(), 10_000);
      let previousTick = Date.now();
      heartbeat = setInterval(() => {
        const now = Date.now();
        if (waitingForPong || Math.abs(now - previousTick - KEEPALIVE_MS) > 45_000) {
          socket.terminate();
          return;
        }
        previousTick = now;
        waitingForPong = true;
        socket.send('ping');
      }, KEEPALIVE_MS);
    });
    socket.on('message', (data) => {
      const raw = String(data);
      if (raw === 'pong') { waitingForPong = false; return; }
      if (raw === 'ping') { socket.send('pong'); return; }
      let message;
      try { message = JSON.parse(raw); } catch { return; }
      if (!message || typeof message !== 'object') return;
      if (message.t === 'host_ready') {
        clearTimeout(helloTimer);
        this.ready = true;
        this.attempt = 0;
      } else if (this.ready) {
        void this.handleMessage(message).catch(() => {});
      }
    });
    socket.on('error', () => socket.terminate());
    socket.once('close', () => {
      clearTimeout(helloTimer);
      clearInterval(heartbeat);
      this.socket = undefined;
      this.ready = false;
      for (const id of this.connections.keys()) this.removeConnection(id);
      if (this.stopped) return;
      const delays = [1000, 2000, 4000, 8000, 15_000, 30_000];
      const base = delays[Math.min(this.attempt++, delays.length - 1)];
      this.retry = setTimeout(() => this.connect(), base * (0.8 + Math.random() * 0.4));
    });
  }

  private removeConnection(id: string) {
    const connection = this.connections.get(id);
    this.connections.delete(id);
    connection?.rpc?.upstream?.terminate();
  }

  private send(id: string, connection: RelayConnection, payload: unknown) {
    if (this.connections.get(id) !== connection || !this.connected) return;
    const envelope = connection.session.sealJson(payload);
    this.socket?.send(JSON.stringify({ t: 'e2ee', c: id, ...envelope }));
  }

  private newConnection(): RelayConnection {
    const { hostId, token } = this.state;
    return { session: new E2EESession({ hostId, token, direction: 'h2c', randomBytes: crypto.randomBytes }) };
  }

  private async handleMessage(message: { t: string; c?: unknown; n?: string; d?: string }) {
    const id = message.c;
    if (typeof id !== 'string' || !id) return;
    if (message.t === 'client_open') {
      if (!this.connections.has(id)) this.connections.set(id, this.newConnection());
      return;
    }
    if (message.t === 'client_closed') {
      this.removeConnection(id);
      return;
    }
    if (message.t !== 'e2ee' || typeof message.n !== 'string' || typeof message.d !== 'string') return;
    // Clients may stay connected to the relay while the host reconnects.
    const connection = this.connections.get(id) ?? this.newConnection();
    const input = connection.session.openJson<Record<string, unknown>>({ n: message.n, d: message.d });
    this.connections.set(id, connection);
    if (!input || typeof input !== 'object') return;
    if (input.ch === 'ping') {
      this.send(id, connection, { ch: 'pong', ts: input.ts });
    } else if (input.ch === 'rpc') {
      if (input.op === 'open') await this.openRpc(id, connection, input.token);
      if (input.op === 'close') {
        const upstream = connection.rpc?.upstream;
        if (upstream?.readyState === WebSocket.OPEN) upstream.close();
        else {
          connection.rpc = undefined;
          upstream?.terminate();
        }
      }
      if (input.op === 'frame') {
        const upstream = connection.rpc?.upstream;
        if (upstream?.readyState !== WebSocket.OPEN) {
          this.send(id, connection, { ch: 'rpc', op: 'closed', code: 1006, reason: 'RPC session is not open' });
        } else if (typeof input.data === 'string') {
          upstream.send(input.data);
        }
      }
    } else if (input.ch === 'http') {
      if ((typeof input.id !== 'string' && typeof input.id !== 'number') ||
          typeof input.method !== 'string' || typeof input.path !== 'string') return;
      const encoded = typeof input.bodyBase64 === 'string' ? input.bodyBase64 : '';
      const maxEncodedLength = Math.ceil(MAX_UPLOAD_JSON_BYTES / 3) * 4;
      let response: BridgeHttpResponse;
      try {
        response = encoded.length > maxEncodedLength
          ? jsonResponse(400, { error: 'body too large' })
          : await this.handleHttp({
              method: input.method,
              path: input.path,
              headers: relayHttpHeaders(input.headers),
              bodyBytes: Buffer.from(encoded, 'base64'),
            });
      } catch {
        response = jsonResponse(500, { error: 'Bridge request failed' });
      }
      if (response.body.length > MAX_RELAY_HTTP_BODY_BYTES) {
        response = jsonResponse(413, { error: 'Response exceeds the relay frame limit' });
      }
      const { status, headers, body } = response;
      this.send(id, connection, { ch: 'http_res', id: input.id, status, headers, bodyBase64: body.toString('base64') });
    }
  }

  private async openRpc(id: string, connection: RelayConnection, token: unknown) {
    const error = (status: number, message: string) =>
      this.send(id, connection, { ch: 'rpc', op: 'error', status, message });
    if (!tokenMatches(token, this.state.token)) {
      error(401, 'Unauthorized');
      return;
    }
    if (connection.rpc) {
      error(409, 'RPC connection already open or opening');
      return;
    }
    const rpc: NonNullable<RelayConnection['rpc']> = {};
    connection.rpc = rpc;
    try {
      const minted = await withTimeout(this.minter.mint(), GATEWAY_READY_TIMEOUT_MS, 'Hermes gateway is not ready');
      if (this.connections.get(id) !== connection || connection.rpc !== rpc) return;
      const upstream = new WebSocket(minted.wsUrl, [PROTOCOL, TICKET_PREFIX + minted.ticket], { handshakeTimeout: 10_000 });
      rpc.upstream = upstream;
      let opened = false;
      upstream.on('open', () => {
        opened = true;
        keepWebSocketAlive(upstream);
        this.send(id, connection, { ch: 'rpc', op: 'opened' });
      });
      upstream.on('message', (data) => {
        this.send(id, connection, { ch: 'rpc', op: 'frame', data: data.toString() });
      });
      upstream.on('error', () => upstream.terminate());
      upstream.once('close', (code, reason) => {
        if (connection.rpc !== rpc) return;
        connection.rpc = undefined;
        if (opened) {
          this.send(id, connection, { ch: 'rpc', op: 'closed', code, reason: reason.toString() });
        } else {
          error(502, 'Unable to connect to Hermes gateway');
        }
      });
    } catch {
      if (connection.rpc !== rpc) return;
      connection.rpc = undefined;
      error(503, 'Hermes gateway is not ready');
    }
  }

  close() {
    this.stopped = true;
    clearTimeout(this.retry);
    for (const id of this.connections.keys()) this.removeConnection(id);
    this.socket?.terminate();
  }
}

export type BridgeHandle = {
  port: number;
  hostId: string;
  token: string;
  pairSecret: string;
  lanCode: string;
  directCode: string | null;
  urls: { label: string; url: string; ip?: string }[];
  pairLinks: string[];
  relayUrl?: string;
  relayConnected: boolean;
  close: () => Promise<void>;
};

export async function startBridge(options?: {
  host?: string;
  port?: number;
  token?: string;
  newToken?: boolean;
  publicUrl?: string;
  clearPublicUrl?: boolean;
  relayUrl?: string;
  clearRelayUrl?: boolean;
  hermesBin?: string;
}): Promise<BridgeHandle> {
  const host = options?.host ?? '0.0.0.0';
  const requestedPort = options?.port ?? DEFAULT_BRIDGE_PORT;
  const state = loadOrCreateBridgeState({
    explicitToken: options?.token || process.env.HERMES_BRIDGE_TOKEN,
    newToken: options?.newToken,
    publicUrl: options?.publicUrl,
    clearPublicUrl: options?.clearPublicUrl,
    relayUrl: options?.relayUrl,
    clearRelayUrl: options?.clearRelayUrl,
  });
  const token = state.token;
  const minter = new TicketMinter(options?.hermesBin);
  const bridgeTickets = new Map<string, number>();
  const pairAttempts = new Map<string, number[]>();
  const activeSockets = new Set<WebSocket>();

  // Warm Hermes status check in background without triggering `--recover`
  minter.isHermesActive().catch(() => {});

  const pruneTickets = () => {
    const now = Date.now();
    for (const [key, expiresAt] of bridgeTickets) {
      if (expiresAt <= now) bridgeTickets.delete(key);
    }
    for (const [ip, attempts] of pairAttempts) {
      const recent = attempts.filter((ts) => now - ts < 60_000);
      if (recent.length === 0) pairAttempts.delete(ip);
      else pairAttempts.set(ip, recent);
    }
  };

  const loopbackOnly = host === '127.0.0.1' || host === 'localhost';
  const currentEndpoints = (boundPort: number) =>
    loopbackOnly
      ? [
          ...(state.publicUrl ? [{ label: 'Public Tunnel', url: state.publicUrl, rank: 0 }] : []),
          { label: 'Loopback', url: `http://${host}:${boundPort}`, ip: '127.0.0.1', rank: 1 },
        ]
      : [
          ...collectHostEndpoints(boundPort, state.publicUrl, true),
          { label: 'USB / adb reverse', url: `http://127.0.0.1:${boundPort}`, rank: 9 },
        ];

  const isAuthorized = (headers: http.IncomingHttpHeaders): boolean => {
    const auth = String(headers.authorization || '');
    const bearer = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : undefined;
    const sessionTok = typeof headers['x-hermes-session-token'] === 'string'
      ? headers['x-hermes-session-token'].trim()
      : undefined;
    return tokenMatches(bearer, token) || tokenMatches(sessionTok, token);
  };

  // Only Expo dev/web-preview origins are allowed to read responses from JS.
  // Native clients send no Origin header and are unaffected.
  const allowedBrowserOrigin = (origin: string | undefined): boolean => {
    if (!origin) return false;
    if (/^https?:\/\/(localhost|127\.0\.0\.1|10\.0\.2\.2)(:\d+)?$/.test(origin)) return true;
    return /^https?:\/\/[^/]+:(8081|19006)$/.test(origin);
  };

  let boundPort = requestedPort;
  let relay: RelayHostClient | undefined;

  const handleBridgeHttpRequest: BridgeHttpHandler = async ({ method, path: requestPath, headers, bodyBytes }) => {
    const route = requestPath.split('?')[0];
    if (method === 'GET' && route === '/health') {
      const { hermesActive, hermesChecking } = await minter.getHealthStatus(350);
      return jsonResponse(200, {
        ok: true,
        service: 'hermes-remote-bridge',
        hostId: state.hostId,
        name: os.hostname(),
        hermesActive,
        ...(hermesChecking ? { hermesChecking: true } : {}),
        relayUrl: state.relayUrl ?? null,
        relayConnected: relay?.connected ?? false,
      });
    }

    const getEndpoints = method === 'GET' && route === '/api/auth/endpoints';
    const getDirs = method === 'GET' && route === '/api/host/dirs';
    const getFile = (method === 'GET' || method === 'HEAD') && route === '/api/host/file';
    const mkdir = method === 'POST' && route === '/api/host/mkdir';
    const upload = method === 'POST' && route === '/api/host/upload';
    if (!getEndpoints && !getDirs && !getFile && !mkdir && !upload) {
      return jsonResponse(404, { error: 'Not found' });
    }
    if (!isAuthorized(headers)) return jsonResponse(401, { error: 'Unauthorized' });

    if (getEndpoints) {
      const endpoints = currentEndpoints(boundPort).filter((e) => !e.url.includes('127.0.0.1') || host === '127.0.0.1');
      return jsonResponse(200, {
        ok: true,
        hostId: state.hostId,
        name: os.hostname(),
        urls: uniqueUrls(endpoints.map((e) => e.url)),
        relayUrl: state.relayUrl ?? null,
      });
    }

    if (getDirs) {
      const requested = new URL(requestPath, 'http://bridge.local').searchParams.get('path') || '';
      const target = requested ? path.resolve(requested) : os.homedir();
      const roots = process.platform === 'win32'
        ? 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((d) => d + ':\\').filter((d) => {
            try { return fs.statSync(d).isDirectory(); } catch { return false; }
          })
        : ['/'];
      try {
        if (!requested && process.platform === 'win32') {
          return jsonResponse(200, {
            ok: true, path: '', parent: null, roots,
            entries: roots.map((d) => ({ name: d, path: d, isDir: true })),
          });
        }
        if (!fs.statSync(target).isDirectory()) throw new Error('Not a directory');
        const entries = fs.readdirSync(target, { withFileTypes: true })
          .filter((e) => e.isDirectory())
          .map((e) => ({ name: e.name, path: path.join(target, e.name), isDir: true }))
          .sort((a, b) => a.name.localeCompare(b.name))
          .slice(0, 500);
        return jsonResponse(200, {
          ok: true, path: target, parent: path.dirname(target) === target ? null : path.dirname(target), roots, entries,
        });
      } catch (e) {
        return jsonResponse(400, { error: e instanceof Error ? e.message : 'Unable to open directory' });
      }
    }

    if (getFile) {
      const query = new URL(requestPath, 'http://bridge.local').searchParams;
      const lookup = resolveHostImagePath(query.get('path') || '');
      if (!lookup.ok) return jsonResponse(lookup.status, { error: lookup.error });
      let body = Buffer.alloc(0);
      try {
        if (method !== 'HEAD') {
          const file = await fs.promises.open(lookup.path, 'r');
          try {
            const bytes = Buffer.alloc(lookup.size);
            let offset = 0;
            while (offset < bytes.length) {
              const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
              if (bytesRead === 0) break;
              offset += bytesRead;
            }
            body = bytes.subarray(0, offset);
          } finally {
            await file.close();
          }
        }
      } catch {
        return jsonResponse(500, { error: 'Failed to read image file' });
      }
      return {
        status: 200,
        headers: {
          'content-type': lookup.mime,
          'content-length': String(method === 'HEAD' ? lookup.size : body.length),
          'cache-control': 'private, max-age=300',
        },
        body,
      };
    }

    if (mkdir) {
      try {
        const body = parseJsonBody(bodyBytes);
        const parent = path.resolve(String(body?.parent || os.homedir()));
        const name = String(body?.name || '').trim();
        if (!name || name.includes('/') || name.includes('\\') || name === '.' || name === '..' ||
            (process.platform === 'win32' && name.includes(':'))) {
          throw new Error('Invalid folder name');
        }
        const target = path.join(parent, name);
        fs.mkdirSync(target, { recursive: false });
        return jsonResponse(200, { ok: true, path: target });
      } catch (e) {
        return jsonResponse(400, { error: e instanceof Error ? e.message : 'Failed to create folder' });
      }
    }

    try {
      const body = parseJsonBody(bodyBytes, MAX_UPLOAD_JSON_BYTES);
      const separators = process.platform === 'win32' ? /[\\/:]/g : /[\\/]/g;
      const rawName = String(body?.name || 'file').replace(separators, '_').slice(0, 120) || 'file';
      if (rawName === '.' || rawName === '..') throw new Error('Invalid file name');
      const mime = String(body?.mime || 'application/octet-stream');
      const base64 = String(body?.dataBase64 || '');
      if (!base64) throw new Error('Empty file');
      const bytes = Buffer.from(base64, 'base64');
      if (bytes.length > 12 * 1024 * 1024) throw new Error('File exceeds 12 MB');
      const day = new Date().toISOString().slice(0, 10);
      const dir = path.join(os.homedir(), '.hermes', 'remote-uploads', day, crypto.randomBytes(6).toString('hex'));
      fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, rawName);
      fs.writeFileSync(target, bytes, { flag: 'wx' });
      return jsonResponse(200, { ok: true, path: target, name: rawName, mime, size: bytes.length });
    } catch (e) {
      return jsonResponse(400, { error: e instanceof Error ? e.message : 'Failed to upload file' });
    }
  };

  const server = http.createServer({ requireHostHeader: false }, async (req, res) => {
    const requestPath = req.url || '/';
    const reqPath = requestPath.split('?')[0];
    if (req.httpVersion === '1.1' && !req.headers.host && reqPath !== '/pair-local') {
      res.writeHead(400).end();
      return;
    }
    const requestOrigin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    if (allowedBrowserOrigin(requestOrigin) && requestOrigin) {
      res.setHeader('Access-Control-Allow-Origin', requestOrigin);
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Hermes-Session-Token');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === 'POST' && reqPath === '/api/auth/pair-code') {
      pruneTickets();
      const ip = req.socket.remoteAddress || 'unknown';
      const now = Date.now();
      const recent = (pairAttempts.get(ip) || []).filter((ts) => now - ts < 60_000);
      if (recent.length >= 5) {
        pairAttempts.set(ip, recent);
        res.writeHead(429, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Too many attempts' }));
        return;
      }

      let body: any;
      try {
        body = parseJsonBody(await readBodyBytes(req, MAX_JSON_BYTES));
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid JSON' }));
        return;
      }

      const candidate = cleanCode(String(body?.code || ''));
      if (!tokenMatches(candidate, state.pairSecret)) {
        recent.push(now);
        pairAttempts.set(ip, recent);
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid pairing code' }));
        return;
      }

      pairAttempts.delete(ip);
      const endpoints = currentEndpoints(boundPort).filter((e) => !e.url.includes('127.0.0.1') || host === '127.0.0.1');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          hostId: state.hostId,
          name: os.hostname(),
          authMode: 'bearer',
          token,
          urls: uniqueUrls(endpoints.map((e) => e.url)),
          ...(state.relayUrl ? { relayUrl: state.relayUrl } : {}),
        }),
      );
      return;
    }

    if (req.method === 'POST' && reqPath === '/api/auth/ws-ticket') {
      if (!isAuthorized(req.headers)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }

      try {
        await withTimeout(minter.ensureReady(), GATEWAY_READY_TIMEOUT_MS, 'Hermes gateway is not ready');
      } catch (e) {
        minter.reset();
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e instanceof Error ? e.message : 'Hermes gateway is not ready' }));
        return;
      }

      pruneTickets();
      const ticket = crypto.randomBytes(24).toString('hex');
      bridgeTickets.set(ticket, Date.now() + 60_000);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ticket, ttl_seconds: 60 }));
      return;
    }


    if (req.method === 'GET' && reqPath === '/pair-local') {
      if (!canShowLocalPairing(req)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Loopback only' }));
        return;
      }
      const endpoints = currentEndpoints(boundPort).filter((e) => !e.url.includes('127.0.0.1') || host === '127.0.0.1');
      const urls = uniqueUrls(endpoints.map((e) => e.url));
      const link = buildBridgePairingLink(state, urls.length ? urls : ['http://127.0.0.1:' + boundPort]);
      const svg = await QRCode.toString(link, {
        type: 'svg',
        margin: 2,
        width: 280,
        color: { dark: '#0D1015', light: '#FFFFFF' },
      });
      const lanCode = formatCode(state.pairSecret, 4);
      const directIp =
        endpoints.find((e) => e.ip?.startsWith('100.'))?.ip ||
        endpoints.find((e) => e.ip && e.ip !== '127.0.0.1')?.ip;
      const directCode = directIp
        ? encodeDirectPairCode(directIp, boundPort, decodeBytesBase32(state.pairSecret, 5))
        : null;

      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        `<!doctype html><html><head><meta charset="utf-8"><title>Hermes Remote Pairing</title></head>` +
        `<body style="background:#0D1015;color:#E7EAF0;font-family:system-ui,sans-serif;max-width:560px;margin:40px auto;padding:20px;text-align:center">` +
        `<h1 style="color:#E7EAF0;margin-bottom:6px;font-size:22px;font-weight:600">Hermes Remote Pairing</h1>` +
        `<p style="color:#98A2B3;margin-top:0;font-size:13px">Host: <b>${escapeHtml(os.hostname())}</b> &middot; Scan once, stays paired permanently</p>` +
        `<div style="display:inline-block;padding:14px;background:#FFFFFF;border-radius:14px;margin:16px 0">${svg}</div>` +
        `<div style="background:#151A21;border:1px solid #262D38;border-radius:12px;padding:16px;text-align:left;margin-top:12px">` +
        `<div style="color:#98A2B3;font-size:12px;font-weight:600">Wi-Fi / LAN code (same network)</div>` +
        `<div style="color:#4C8DFF;font-size:24px;font-weight:700;letter-spacing:2px;font-family:monospace;margin:4px 0 12px">${escapeHtml(lanCode)}</div>` +
        (directCode
          ? `<div style="color:#98A2B3;font-size:12px;font-weight:600">Cross-network code (Tailscale / different subnet)</div>` +
            `<div style="color:#E7EAF0;font-size:20px;font-weight:700;letter-spacing:1.5px;font-family:monospace;margin:4px 0 12px">${escapeHtml(directCode)}</div>`
          : '') +
        `<div style="color:#98A2B3;font-size:12px;font-weight:600">Detected endpoints</div>` +
        `<ul style="padding-left:18px;margin:6px 0 0;color:#E7EAF0;font-size:13px">${urls.map((u) => `<li>${escapeHtml(u)}</li>`).join('')}</ul>` +
        `</div></body></html>`,
      );
      return;
    }

    if (req.method === 'GET' && reqPath === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        '<!doctype html><html><body style="background:#0D1015;color:#E7EAF0;font-family:system-ui,sans-serif;padding:24px">' +
        '<h2 style="color:#4C8DFF;font-weight:600">Hermes Remote Bridge is running</h2>' +
        '<p style="color:#98A2B3">Open <code style="color:#E7EAF0">http://127.0.0.1:' +
        boundPort +
        '/pair-local</code> on this host computer to view the pairing QR code &amp; pairing codes.</p>' +
        '</body></html>',
      );
      return;
    }

    let bodyBytes: Buffer = Buffer.alloc(0);
    if (req.method === 'POST' && isAuthorized(req.headers) &&
        (reqPath === '/api/host/mkdir' || reqPath === '/api/host/upload')) {
      try {
        bodyBytes = await readBodyBytes(req, reqPath === '/api/host/upload' ? MAX_UPLOAD_JSON_BYTES : MAX_JSON_BYTES);
      } catch {
        const response = jsonResponse(400, { error: 'body too large' });
        res.writeHead(response.status, response.headers).end(response.body);
        return;
      }
    }
    const response = await handleBridgeHttpRequest({
      method: req.method || 'GET', path: requestPath, headers: req.headers, bodyBytes,
    }).catch(() => jsonResponse(500, { error: 'Bridge request failed' }));
    res.writeHead(response.status, response.headers).end(response.body);
  });

  const wss = new WebSocketServer({
    noServer: true,
    handleProtocols: (protocols) => (protocols.has(PROTOCOL) ? PROTOCOL : false),
  });

  server.on('upgrade', async (req, socket, head) => {
    const reqPath = (req.url || '/').split('?')[0];
    if (reqPath !== '/api/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }

    const rawProto = String(req.headers['sec-websocket-protocol'] || '');
    const protocols = rawProto.split(',').map((s) => s.trim()).filter(Boolean);
    const hasProto = protocols.includes(PROTOCOL);
    const ticketProto = protocols.find((p) => p.startsWith(TICKET_PREFIX));
    const bridgeTicket = ticketProto ? ticketProto.slice(TICKET_PREFIX.length) : '';

    pruneTickets();
    const expiresAt = bridgeTicket ? bridgeTickets.get(bridgeTicket) : undefined;
    if (!hasProto || !expiresAt || expiresAt <= Date.now()) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    bridgeTickets.delete(bridgeTicket);

    let minted: { wsUrl: string; ticket: string };
    try {
      minted = await withTimeout(minter.mint(), GATEWAY_READY_TIMEOUT_MS, 'Hermes gateway is not ready');
    } catch {
      minter.reset();
      socket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
      socket.destroy();
      return;
    }

    if (socket.destroyed) return;
    const upstream = new WebSocket(minted.wsUrl, [PROTOCOL, TICKET_PREFIX + minted.ticket], { handshakeTimeout: 10_000 });
    activeSockets.add(upstream);

    let upgraded = false;
    let cleaned = false;
    const cleanupEarly = () => {
      if (cleaned) return;
      cleaned = true;
      activeSockets.delete(upstream);
      try { upstream.close(); } catch {}
      if (!upgraded) {
        try {
          socket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
          socket.destroy();
        } catch {}
      }
    };

    upstream.once('error', cleanupEarly);
    upstream.once('close', cleanupEarly);
    socket.once('close', cleanupEarly);

    upstream.once('open', () => {
      if (socket.destroyed) {
        cleanupEarly();
        return;
      }
      upgraded = true;
      socket.off('close', cleanupEarly);
      wss.handleUpgrade(req, socket, head, (client) => {
        activeSockets.add(client);
        upstream.off('error', cleanupEarly);
        upstream.off('close', cleanupEarly);
        let closed = false;

        const closeBoth = (code?: number, reason?: Buffer, terminate = false) => {
          if (closed) return;
          closed = true;
          clearClientHeartbeat();
          clearUpstreamHeartbeat();
          activeSockets.delete(client);
          activeSockets.delete(upstream);
          const safeCode = code && code >= 1000 && code <= 4999 && code !== 1004 && code !== 1005 && code !== 1006
            ? code
            : undefined;
          for (const ws of [client, upstream]) {
            try {
              if (terminate) ws.terminate();
              else if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
                ws.close(safeCode, safeCode ? reason : undefined);
              }
            } catch {}
          }
        };

        const onMiss = () => closeBoth(undefined, undefined, true);
        const clearClientHeartbeat = keepWebSocketAlive(client, onMiss);
        const clearUpstreamHeartbeat = keepWebSocketAlive(upstream, onMiss);

        client.on('message', (data, isBinary) => {
          if (upstream.readyState === WebSocket.OPEN) {
            upstream.send(data, { binary: isBinary });
          }
        });
        upstream.on('message', (data, isBinary) => {
          if (client.readyState === WebSocket.OPEN) {
            client.send(data, { binary: isBinary });
          }
        });

        client.on('close', (code, reason) => closeBoth(code, reason));
        upstream.on('close', (code, reason) => closeBoth(code, reason));
        client.on('error', () => closeBoth());
        upstream.on('error', () => closeBoth());
      });
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(requestedPort, host, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  boundPort = typeof addr === 'object' && addr ? addr.port : requestedPort;
  if (state.relayUrl) relay = new RelayHostClient(state, minter, handleBridgeHttpRequest);
  const endpoints = currentEndpoints(boundPort);
  const tailscaleTimer = loopbackOnly ? undefined : setInterval(() => {
    void refreshTailscaleInfo(boundPort);
  }, TAILSCALE_RETRY_MS).unref();
  const nonLoopbackUrls = uniqueUrls(
    endpoints.filter((e) => !e.url.includes('127.0.0.1') || host === '127.0.0.1').map((e) => e.url),
  );
  const lanCode = formatCode(state.pairSecret, 4);
  const directIp =
    endpoints.find((e) => e.ip?.startsWith('100.'))?.ip ||
    endpoints.find((e) => e.ip && e.ip !== '127.0.0.1')?.ip;
  const directCode = directIp
    ? encodeDirectPairCode(directIp, boundPort, decodeBytesBase32(state.pairSecret, 5))
    : null;

  const pairLinks = nonLoopbackUrls.length > 0 || state.relayUrl
    ? [buildBridgePairingLink(state, nonLoopbackUrls.length ? nonLoopbackUrls : ['http://127.0.0.1:' + boundPort])]
    : [];

  const close = async () => {
    clearInterval(tailscaleTimer);
    relay?.close();
    minter.close();
    for (const sock of [...activeSockets]) {
      try { sock.terminate(); } catch {}
    }
    activeSockets.clear();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };

  return {
    port: boundPort,
    hostId: state.hostId,
    token,
    pairSecret: state.pairSecret,
    lanCode,
    directCode,
    get urls() { return currentEndpoints(boundPort).map(({ label, url, ip }) => ({ label, url, ip })); },
    pairLinks,
    relayUrl: state.relayUrl,
    get relayConnected() { return relay?.connected ?? false; },
    close,
  };
}

async function printPairingBanner(params: {
  port: number;
  state: BridgeState;
  endpoints: { label: string; url: string; ip?: string }[];
  running: boolean;
}) {
  const { port, state, endpoints, running } = params;
  const nonLoopback = uniqueUrls(endpoints.filter((e) => !e.url.includes('127.0.0.1')).map((e) => e.url));
  const linkUrls = nonLoopback.length ? nonLoopback : [`http://127.0.0.1:${port}`];
  const pairLink = buildBridgePairingLink(state, linkUrls);
  const lanCode = formatCode(state.pairSecret, 4);
  const directIp =
    endpoints.find((e) => e.ip?.startsWith('100.'))?.ip ||
    endpoints.find((e) => e.ip && e.ip !== '127.0.0.1')?.ip;
  const directCode = directIp
    ? encodeDirectPairCode(directIp, port, decodeBytesBase32(state.pairSecret, 5))
    : null;

  console.log('\n=== Hermes Remote Bridge ===');
  console.log(`Host        : ${os.hostname()} (${state.hostId})`);
  console.log(`Status      : ${running ? `running on port ${port}` : `ready (port ${port})`}`);
  console.log('Validity    : PERMANENT (pair once, never expires; rotate with --new-token)');
  console.log('\nDetected Network Endpoints:');
  for (const ep of endpoints) {
    console.log(`  - ${ep.label.padEnd(24)}: ${ep.url}`);
  }

  console.log('\nScan this QR code in the Hermes Remote app (Scan QR Code):');
  const qr = await QRCode.toString(pairLink, { type: 'terminal', small: true });
  console.log(qr);

  console.log(`Wi-Fi / LAN Code (8 chars)   : ${lanCode}`);
  if (directCode) {
    console.log(`Cross-Network Code           : ${directCode}`);
  }
  console.log(`Browser QR (sharper SVG)     : http://127.0.0.1:${port}/pair-local`);
  console.log(`Pairing Link (optional)      : ${pairLink}`);
  console.log('\nUsing a USB cable without shared Wi-Fi:');
  console.log(`  adb reverse tcp:${port} tcp:${port}   then enter code ${lanCode}\n`);
}

const HKCU_RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
};
const MAX_HOST_IMAGE_BYTES = 25 * 1024 * 1024;

function isSensitiveImagePath(candidate: string): boolean {
  return candidate.toLowerCase().split(/[\\/]+/).some((segment) =>
    segment === '.ssh' || segment === '.gnupg' || segment.startsWith('remote-bridge'));
}

function resolveHostImagePath(rawParam: string): { ok: true; path: string; mime: string; size: number } | { ok: false; status: number; error: string } {
  let candidate = String(rawParam || '').trim();
  while (
    candidate.length >= 2
    && ((candidate.startsWith('"') && candidate.endsWith('"'))
      || (candidate.startsWith("'") && candidate.endsWith("'"))
      || (candidate.startsWith('`') && candidate.endsWith('`')))
  ) {
    candidate = candidate.slice(1, -1).trim();
  }
  if (!candidate) {
    return { ok: false, status: 400, error: 'Missing required path parameter' };
  }

  if (/^file:/i.test(candidate)) {
    try {
      candidate = fileURLToPath(candidate);
    } catch {
      return { ok: false, status: 400, error: 'Invalid file URI' };
    }
  } else if (candidate.startsWith('~/') || candidate.startsWith('~\\')) {
    candidate = path.join(os.homedir(), candidate.slice(2));
  }

  const resolved = path.resolve(candidate);
  if (isSensitiveImagePath(resolved)) {
    return { ok: false, status: 403, error: 'Access to sensitive path denied' };
  }

  if (!IMAGE_MIME_BY_EXT[path.extname(resolved).toLowerCase()]) {
    return { ok: false, status: 403, error: 'Only image files are allowed' };
  }

  try {
    const realPath = fs.realpathSync(resolved);
    if (isSensitiveImagePath(realPath)) {
      return { ok: false, status: 403, error: 'Access to sensitive path denied' };
    }
    const mime = IMAGE_MIME_BY_EXT[path.extname(realPath).toLowerCase()];
    if (!mime) return { ok: false, status: 403, error: 'Only image files are allowed' };
    const stat = fs.statSync(realPath);
    if (!stat.isFile()) {
      return { ok: false, status: 404, error: 'Image file not found' };
    }
    if (stat.size > MAX_HOST_IMAGE_BYTES) {
      return { ok: false, status: 413, error: 'Image exceeds 25 MB limit' };
    }
    return { ok: true, path: realPath, mime, size: stat.size };
  } catch {
    return { ok: false, status: 404, error: 'Image file not found' };
  }
}
const HKCU_RUN_VALUE = 'HermesRemoteBridge';
const MAC_LAUNCHD_LABEL = 'dev.hermes.remote.bridge';
const LINUX_SERVICE_NAME = 'hermes-remote-bridge.service';

function startupVbsPath(): string {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Hermes_Remote_Bridge.vbs');
}

function macLaunchAgentPath(): string {
  return path.join(os.homedir(), 'Library', 'LaunchAgents', `${MAC_LAUNCHD_LABEL}.plist`);
}

function linuxSystemdServicePath(): string {
  return path.join(os.homedir(), '.config', 'systemd', 'user', LINUX_SERVICE_NAME);
}

function appendBridgeLog(line: string) {
  try {
    const logPath = bridgeLogFilePath();
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    if (fs.existsSync(logPath) && fs.statSync(logPath).size > 512 * 1024) {
      fs.writeFileSync(logPath, '', 'utf8');
    }
    fs.appendFileSync(logPath, `[${new Date().toISOString()}] ${line}\n`, 'utf8');
  } catch {
    // logging failures must never crash bridge
  }
}

async function isBridgeHealthy(port: number): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: controller.signal });
    if (!res.ok) return false;
    const data = await res.json().catch(() => null) as { service?: string } | null;
    return data?.service === 'hermes-remote-bridge';
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readSupervisorPid(): number | null {
  try {
    const raw = fs.readFileSync(supervisorPidFilePath(), 'utf8').trim();
    const pid = Number(raw);
    return isPidAlive(pid) ? pid : null;
  } catch {
    return null;
  }
}

function stopRunningBridgeSync(port: number) {
  const stopFile = stopMarkerFilePath();
  fs.mkdirSync(path.dirname(stopFile), { recursive: true });
  fs.writeFileSync(stopFile, String(Date.now()), 'utf8');

  const supPid = readSupervisorPid();
  if (supPid && supPid !== process.pid) {
    try { process.kill(supPid, 'SIGTERM'); } catch {}
  }

  if (process.platform === 'win32') {
    try {
      const netstat = execFileSync('netstat', ['-ano', '-p', 'tcp'], { encoding: 'utf8', timeout: 5000 });
      const pids = new Set<number>();
      for (const line of netstat.split(/\r?\n/)) {
        if (line.includes(`:${port} `) && line.toUpperCase().includes('LISTENING')) {
          const tail = line.trim().split(/\s+/).pop();
          const pid = Number(tail);
          if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) pids.add(pid);
        }
      }
      for (const pid of pids) {
        try { execFileSync('taskkill', ['/PID', String(pid), '/F', '/T'], { stdio: 'ignore', timeout: 5000 }); } catch {}
      }
    } catch {
      // ignore netstat/taskkill cleanup failures
    }
    return;
  }

  try {
    const out = execFileSync('lsof', ['-ti', `tcp:${port}`], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    for (const rawPid of out.split(/\s+/)) {
      const pid = Number(rawPid.trim());
      if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) {
        try { process.kill(pid, 'SIGTERM'); } catch {}
      }
    }
  } catch {
    // ignore lsof cleanup failures when unavailable
  }
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function systemdQuote(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function currentScriptPath(): string {
  return fileURLToPath(import.meta.url);
}

function nodeScriptFlags(scriptPath: string): string[] {
  return /\.[cm]?ts$/i.test(scriptPath)
    ? ['--no-warnings', '--experimental-strip-types']
    : ['--no-warnings'];
}

function resolveWorkDir(scriptPath: string): string {
  const parent = path.resolve(path.dirname(scriptPath), '..');
  return fs.existsSync(parent) ? parent : path.dirname(scriptPath);
}

function installWindowsStartup(port: number) {
  // Native filesystem paths, not URL pathnames (which keep spaces as %20).
  const scriptPath = currentScriptPath();
  const workDir = resolveWorkDir(scriptPath);
  const nodeExe = process.execPath;
  const vbsPath = startupVbsPath();
  const hermesHome = hermesDir();
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const q = (s: string) => s.replace(/"/g, '""');
  const flags = nodeScriptFlags(scriptPath).join(' ');
  const cmd = `"${q(nodeExe)}" ${flags} "${q(scriptPath)}" --supervised --port ${port}`;
  const vbs = [
    "' Hermes Remote Bridge - hidden background auto-start (supervised)",
    'Option Explicit',
    'Dim sh, env',
    'Set sh = CreateObject("WScript.Shell")',
    'Set env = sh.Environment("PROCESS")',
    `env.Item("HERMES_HOME") = "${q(hermesHome)}"`,
    `env.Item("LOCALAPPDATA") = "${q(localAppData)}"`,
    `sh.CurrentDirectory = "${q(workDir)}"`,
    `sh.Run "${cmd.replace(/"/g, '""')}", 0, False`,
    '',
  ].join('\r\n');
  fs.mkdirSync(path.dirname(vbsPath), { recursive: true });
  fs.writeFileSync(vbsPath, vbs, 'utf8');

  try {
    execFileSync(
      'reg.exe',
      ['add', HKCU_RUN_KEY, '/v', HKCU_RUN_VALUE, '/t', 'REG_SZ', '/d', `wscript.exe //B //NoLogo "${vbsPath}"`, '/f'],
      { stdio: 'ignore', timeout: 5000 },
    );
  } catch (err) {
    appendBridgeLog(`reg add HKCU Run failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  // Upgrade any non-supervised bridge instance on this port while keeping remote-bridge.json intact.
  const activeSupervisor = readSupervisorPid();
  if (!activeSupervisor) {
    stopRunningBridgeSync(port);
  }
  try {
    if (fs.existsSync(stopMarkerFilePath())) fs.unlinkSync(stopMarkerFilePath());
  } catch {}

  console.log(`✓ Windows auto-start installed: ${vbsPath}`);
  console.log(`  Registry Run: ${HKCU_RUN_KEY}\\${HKCU_RUN_VALUE}`);
  if (!activeSupervisor) {
    console.log('  Starting supervised bridge in the background now...');
    const launcher = spawn('wscript.exe', ['//B', '//NoLogo', vbsPath], { detached: true, stdio: 'ignore' });
    launcher.unref();
  } else {
    console.log(`✓ Supervised bridge is already running (supervisor PID ${activeSupervisor}).`);
  }
}

function installMacStartup(port: number) {
  const scriptPath = currentScriptPath();
  const workDir = resolveWorkDir(scriptPath);
  const plistPath = macLaunchAgentPath();
  const hermesHome = hermesDir();
  const logOut = path.join(hermesHome, 'remote-bridge-launchd.log');
  const flagLines = nodeScriptFlags(scriptPath).map((flag) => `    <string>${xmlEscape(flag)}</string>`);
  const plist = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    `  <key>Label</key><string>${MAC_LAUNCHD_LABEL}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    `    <string>${xmlEscape(process.execPath)}</string>`,
    ...flagLines,
    `    <string>${xmlEscape(scriptPath)}</string>`,
    '    <string>--supervised</string>',
    '    <string>--port</string>',
    `    <string>${port}</string>`,
    '  </array>',
    `  <key>WorkingDirectory</key><string>${xmlEscape(workDir)}</string>`,
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    `    <key>HERMES_HOME</key><string>${xmlEscape(hermesHome)}</string>`,
    '  </dict>',
    '  <key>RunAtLoad</key><true/>',
    '  <key>KeepAlive</key><true/>',
    `  <key>StandardOutPath</key><string>${xmlEscape(logOut)}</string>`,
    `  <key>StandardErrorPath</key><string>${xmlEscape(logOut)}</string>`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n');

  fs.mkdirSync(path.dirname(plistPath), { recursive: true });
  fs.writeFileSync(plistPath, plist, 'utf8');
  stopRunningBridgeSync(port);
  try {
    if (fs.existsSync(stopMarkerFilePath())) fs.unlinkSync(stopMarkerFilePath());
  } catch {}
  try {
    execFileSync('launchctl', ['unload', plistPath], { stdio: 'ignore', timeout: 5000 });
  } catch {}
  execFileSync('launchctl', ['load', '-w', plistPath], { stdio: 'ignore', timeout: 8000 });
  console.log(`✓ macOS auto-start installed: ${plistPath}`);
}

function installLinuxStartup(port: number) {
  const scriptPath = currentScriptPath();
  const workDir = resolveWorkDir(scriptPath);
  const servicePath = linuxSystemdServicePath();
  const hermesHome = hermesDir();
  const execLine = [
    systemdQuote(process.execPath),
    ...nodeScriptFlags(scriptPath),
    systemdQuote(scriptPath),
    '--supervised',
    '--port',
    String(port),
  ].join(' ');
  const unit = [
    '[Unit]',
    'Description=Hermes Remote Bridge (Supervised)',
    'After=network-online.target',
    '',
    '[Service]',
    'Type=simple',
    `WorkingDirectory=${workDir}`,
    `Environment=HERMES_HOME=${hermesHome}`,
    `ExecStart=${execLine}`,
    'Restart=always',
    'RestartSec=3',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');

  fs.mkdirSync(path.dirname(servicePath), { recursive: true });
  fs.writeFileSync(servicePath, unit, 'utf8');
  stopRunningBridgeSync(port);
  try {
    if (fs.existsSync(stopMarkerFilePath())) fs.unlinkSync(stopMarkerFilePath());
  } catch {}
  execFileSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore', timeout: 8000 });
  execFileSync('systemctl', ['--user', 'enable', '--now', LINUX_SERVICE_NAME], { stdio: 'ignore', timeout: 8000 });
  console.log(`✓ Linux systemd user auto-start installed: ${servicePath}`);
}

function installBridgeStartup(port: number) {
  if (process.platform === 'win32') {
    installWindowsStartup(port);
  } else if (process.platform === 'darwin') {
    installMacStartup(port);
  } else if (process.platform === 'linux') {
    installLinuxStartup(port);
  } else {
    throw new Error(`Auto-start is not supported on platform: ${process.platform}`);
  }
}

function uninstallBridgeStartup(port: number) {
  try {
    const stopFile = stopMarkerFilePath();
    fs.mkdirSync(path.dirname(stopFile), { recursive: true });
    fs.writeFileSync(stopFile, String(Date.now()), 'utf8');
  } catch {}

  if (process.platform === 'win32') {
    const vbsPath = startupVbsPath();
    try {
      execFileSync('reg.exe', ['delete', HKCU_RUN_KEY, '/v', HKCU_RUN_VALUE, '/f'], { stdio: 'ignore', timeout: 5000 });
    } catch {
      // ignore absent registry value
    }
    if (fs.existsSync(vbsPath)) {
      fs.unlinkSync(vbsPath);
      console.log(`✓ Windows auto-start removed: ${vbsPath}`);
    } else {
      console.log('Windows auto-start is not installed.');
    }
    stopRunningBridgeSync(port);
    return;
  }

  if (process.platform === 'darwin') {
    const plistPath = macLaunchAgentPath();
    try {
      execFileSync('launchctl', ['unload', '-w', plistPath], { stdio: 'ignore', timeout: 8000 });
    } catch {}
    if (fs.existsSync(plistPath)) {
      fs.unlinkSync(plistPath);
      console.log(`✓ macOS auto-start removed: ${plistPath}`);
    } else {
      console.log('macOS auto-start is not installed.');
    }
    stopRunningBridgeSync(port);
    return;
  }

  if (process.platform === 'linux') {
    const servicePath = linuxSystemdServicePath();
    try {
      execFileSync('systemctl', ['--user', 'disable', '--now', LINUX_SERVICE_NAME], { stdio: 'ignore', timeout: 8000 });
    } catch {}
    if (fs.existsSync(servicePath)) {
      fs.unlinkSync(servicePath);
      try { execFileSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore', timeout: 8000 }); } catch {}
      console.log(`✓ Linux auto-start removed: ${servicePath}`);
    } else {
      console.log('Linux auto-start is not installed.');
    }
    stopRunningBridgeSync(port);
    return;
  }

  stopRunningBridgeSync(port);
  console.log(`Auto-start is not supported on platform: ${process.platform}`);
}

function parseCliArgs(argv: string[]) {
  let host = '0.0.0.0';
  let port = Number(process.env.HERMES_BRIDGE_PORT || DEFAULT_BRIDGE_PORT);
  let token: string | undefined;
  let newToken = false;
  let printPair = false;
  let installStartup = false;
  let uninstallStartup = false;
  let supervised = false;
  let publicUrl: string | undefined;
  let clearPublicUrl = false;
  let relayUrl: string | undefined;
  let clearRelayUrl = false;
  let configureRelay = false;
  let revokeRelay = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--host' && argv[i + 1]) host = argv[++i];
    else if (arg === '--port' && argv[i + 1]) port = Number(argv[++i]);
    else if (arg === '--token' && argv[i + 1]) token = argv[++i];
    else if (arg === '--new-token') newToken = true;
    else if (arg === '--print-pair') printPair = true;
    else if (arg === '--install-startup') installStartup = true;
    else if (arg === '--uninstall-startup') uninstallStartup = true;
    else if (arg === '--supervised') supervised = true;
    else if (arg === '--public-url' && argv[i + 1]) publicUrl = argv[++i];
    else if (arg === '--clear-public-url') clearPublicUrl = true;
    else if (arg === '--relay-url') {
      if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error('--relay-url requires a URL');
      relayUrl = argv[++i];
      clearRelayUrl = false;
    } else if (arg === '--clear-relay-url') {
      clearRelayUrl = true;
      relayUrl = undefined;
    } else if (arg === '--configure-relay') configureRelay = true;
    else if (arg === '--revoke-relay-host') revokeRelay = true;
  }
  return { host, port, token, newToken, printPair, installStartup, uninstallStartup, supervised, publicUrl,
    clearPublicUrl, relayUrl, clearRelayUrl, configureRelay, revokeRelay };
}

async function runSupervisedLoop(opts: { host: string; port: number; token?: string; publicUrl?: string; clearPublicUrl?: boolean }) {
  const existingSup = readSupervisorPid();
  if (existingSup && existingSup !== process.pid) {
    appendBridgeLog(`supervisor exiting: another supervisor is active (pid=${existingSup})`);
    return;
  }
  if (await isBridgeHealthy(opts.port)) {
    appendBridgeLog(`supervisor exiting: bridge already healthy on port ${opts.port}`);
    return;
  }

  const stopFile = stopMarkerFilePath();
  const pidFile = supervisorPidFilePath();
  try {
    if (fs.existsSync(stopFile)) fs.unlinkSync(stopFile);
  } catch {}
  fs.mkdirSync(path.dirname(pidFile), { recursive: true });
  fs.writeFileSync(pidFile, String(process.pid), 'utf8');

  let stopping = false;
  let child: ReturnType<typeof spawn> | null = null;
  const handleSignal = () => {
    stopping = true;
    try { fs.writeFileSync(stopFile, String(Date.now()), 'utf8'); } catch {}
    if (child) {
      try { child.kill(); } catch {}
    }
  };
  process.on('SIGINT', handleSignal);
  process.on('SIGTERM', handleSignal);

  const scriptPath = currentScriptPath();
  const workDir = resolveWorkDir(scriptPath);
  appendBridgeLog(`supervisor started (pid=${process.pid}, port=${opts.port})`);

  try {
    while (!stopping && !fs.existsSync(stopFile)) {
      const ownerPid = readSupervisorPid();
      if (ownerPid && ownerPid !== process.pid) {
        appendBridgeLog(`supervisor yielding to pid=${ownerPid}`);
        break;
      }
      if (await isBridgeHealthy(opts.port)) {
        await new Promise((r) => setTimeout(r, 3000));
        continue;
      }

      const args = [...nodeScriptFlags(scriptPath), scriptPath, '--host', opts.host, '--port', String(opts.port)];
      if (opts.token) args.push('--token', opts.token);
      if (opts.publicUrl) args.push('--public-url', opts.publicUrl);
      if (opts.clearPublicUrl) args.push('--clear-public-url');

      appendBridgeLog(`spawning bridge worker on ${opts.host}:${opts.port}`);
      const exitInfo = await new Promise<{ code: number | null; signal: string | null }>((resolve) => {
        const proc = spawn(process.execPath, args, {
          cwd: workDir,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        });
        child = proc;
        proc.stdout?.on('data', (d) => {
          const text = String(d).trim();
          if (text) appendBridgeLog(`worker: ${text.split(/\r?\n/)[0]}`);
        });
        proc.stderr?.on('data', (d) => {
          const text = String(d).trim();
          if (text) appendBridgeLog(`worker-err: ${text.slice(0, 400)}`);
        });
        proc.once('exit', (code, signal) => {
          if (child === proc) child = null;
          resolve({ code, signal });
        });
        proc.once('error', (err) => {
          if (child === proc) child = null;
          appendBridgeLog(`worker spawn error: ${err.message}`);
          resolve({ code: 1, signal: null });
        });
      });

      appendBridgeLog(`worker exited (code=${exitInfo.code}, signal=${exitInfo.signal})`);
      if (stopping || fs.existsSync(stopFile)) break;
      await new Promise((r) => setTimeout(r, 2000));
    }
  } finally {
    try {
      if (fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').trim() === String(process.pid)) {
        fs.unlinkSync(pidFile);
      }
    } catch {}
    appendBridgeLog('supervisor stopped');
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const opts = parseCliArgs(process.argv.slice(2));

  if (opts.revokeRelay) {
    const saved = readValidStateFile(stateFilePath()) ?? readValidStateFile(backupStateFilePath());
    const revoked = saved?.hostId && saved.token && saved.pairSecret && saved.relayUrl && saved.relayHostSecret
      ? await revokeRelayHost({ ...saved, hostId: saved.hostId, token: saved.token, pairSecret: saved.pairSecret })
      : false;
    console.log(JSON.stringify({ revoked }));
    process.exit(0);
  }

  if (opts.configureRelay) {
    const state = loadOrCreateBridgeState(opts);
    console.log(JSON.stringify({ relayUrl: state.relayUrl ?? null }));
    process.exit(0);
  }

  if (opts.uninstallStartup) {
    uninstallBridgeStartup(opts.port);
    process.exit(0);
  }

  if (opts.installStartup) {
    loadOrCreateBridgeState({
      explicitToken: opts.token,
      newToken: opts.newToken,
      publicUrl: opts.publicUrl,
      clearPublicUrl: opts.clearPublicUrl,
      relayUrl: opts.relayUrl,
      clearRelayUrl: opts.clearRelayUrl,
    });
    installBridgeStartup(opts.port);
    // Give background service a moment, then print pairing info
    await new Promise((r) => setTimeout(r, 2200));
    const state = loadOrCreateBridgeState();
    await refreshTailscaleInfo(opts.port);
    const endpoints = [
      ...collectHostEndpoints(opts.port, state.publicUrl, true),
      { label: 'USB / adb reverse', url: `http://127.0.0.1:${opts.port}` },
    ];
    await printPairingBanner({ port: opts.port, state, endpoints, running: await isBridgeHealthy(opts.port) });
    process.exit(0);
  }

  if (opts.supervised) {
    if (opts.relayUrl || opts.clearRelayUrl || opts.newToken) loadOrCreateBridgeState(opts);
    await runSupervisedLoop(opts);
    process.exit(0);
  }

  if (opts.printPair) {
    const state = loadOrCreateBridgeState({
      explicitToken: opts.token,
      newToken: opts.newToken,
      publicUrl: opts.publicUrl,
      clearPublicUrl: opts.clearPublicUrl,
      relayUrl: opts.relayUrl,
      clearRelayUrl: opts.clearRelayUrl,
    });
    await refreshTailscaleInfo(opts.port);
    const endpoints = [
      ...collectHostEndpoints(opts.port, state.publicUrl, true),
      { label: 'USB / adb reverse', url: `http://127.0.0.1:${opts.port}` },
    ];
    await printPairingBanner({ port: opts.port, state, endpoints, running: false });
    process.exit(0);
  }

  process.on('uncaughtException', (err) => {
    appendBridgeLog(`uncaughtException: ${err?.stack || err?.message || String(err)}`);
  });
  process.on('unhandledRejection', (reason) => {
    appendBridgeLog(`unhandledRejection: ${reason instanceof Error ? reason.stack || reason.message : String(reason)}`);
  });

  try {
    const bridge = await startBridge(opts);
    const shutdown = async () => {
      await bridge.close();
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    if (opts.host !== '127.0.0.1' && opts.host !== 'localhost') await refreshTailscaleInfo(bridge.port);
    await printPairingBanner({ port: bridge.port, state: bridge, endpoints: bridge.urls, running: true });
    console.log('Press Ctrl+C to stop.\n');
  } catch (err: any) {
    if (err?.code === 'EADDRINUSE') {
      try {
        const res = await fetch(`http://127.0.0.1:${opts.port}/health`);
        const health = await res.json() as { service?: string };
        if (health?.service === 'hermes-remote-bridge') {
          console.log(`\n✓ Hermes Remote Bridge is already running in the background (port ${opts.port}).`);
          const state = loadOrCreateBridgeState({
            explicitToken: opts.token,
            publicUrl: opts.publicUrl,
            clearPublicUrl: opts.clearPublicUrl,
          });
          await refreshTailscaleInfo(opts.port);
          const endpoints = [
            ...collectHostEndpoints(opts.port, state.publicUrl, true),
            { label: 'USB / adb reverse', url: `http://127.0.0.1:${opts.port}` },
          ];
          await printPairingBanner({ port: opts.port, state, endpoints, running: true });
          process.exit(0);
        }
      } catch {
        // fall through and rethrow original error
      }
    }
    throw err;
  }
}
