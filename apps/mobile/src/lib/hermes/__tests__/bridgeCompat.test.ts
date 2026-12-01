import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WebSocketServer } from 'ws';
import { startBridge } from '../../../../scripts/lan-bridge.mts';
import { connectRemote, PROTOCOL, TICKET_PREFIX } from '../connect.ts';

test('bridge falls back to hermes gateway attach when gateway tickets subcommand is missing (Hermes v0.23.0 compat)', async () => {
  const seenProtocols: string[][] = [];
  const wss = new WebSocketServer({
    host: '127.0.0.1',
    port: 0,
    handleProtocols: (protocols) => (protocols.has(PROTOCOL) ? PROTOCOL : false),
  });

  await new Promise<void>((resolve) => wss.once('listening', resolve));
  const wsPort = (wss.address() as { port: number }).port;

  wss.on('connection', (socket, req) => {
    const rawProto = String(req.headers['sec-websocket-protocol'] || '');
    seenProtocols.push(rawProto.split(',').map((s) => s.trim()).filter(Boolean));
    socket.on('message', (data) => {
      try {
        const frame = JSON.parse(String(data));
        if (frame?.id !== undefined) {
          socket.send(JSON.stringify({
            jsonrpc: '2.0',
            id: frame.id,
            result: { ok: true, mode: 'legacy-attach-fallback' },
          }));
        }
      } catch {
        // ignore non-json test frames
      }
    });
  });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-compat-test-'));
  const mockScript = path.join(tmpDir, 'mock-hermes.mjs');
  fs.writeFileSync(
    mockScript,
    [
      'const args = process.argv.slice(2);',
      'if (args[0] === "gateway" && args[1] === "tickets") {',
      '  process.stderr.write("hermes gateway: \'tickets\' is not a `hermes gateway` command.\\n");',
      '  process.exit(2);',
      '}',
      'if (args[0] === "gateway" && args[1] === "attach") {',
      `  const wsUrl = "ws://127.0.0.1:${wsPort}/api/ws";`,
      `  const ticket = "legacy_attach_ticket_43_chars_0123456789abc";`,
      '  process.stdout.write(JSON.stringify({',
      '    state: "ready",',
      '    url: wsUrl,',
      '    protocol: "hermes-gateway-v1",',
      '    protocols: ["hermes-gateway-v1", "hermes-gateway-ticket." + ticket],',
      '    ticket,',
      '  }) + "\\n");',
      '  process.exit(0);',
      '}',
      'process.exit(1);',
    ].join('\n'),
    'utf8',
  );

  let mockBin = path.join(tmpDir, 'mock-hermes');
  if (process.platform === 'win32') {
    mockBin = path.join(tmpDir, 'mock-hermes.cmd');
    fs.writeFileSync(
      mockBin,
      `@echo off\r\n"${process.execPath}" "${mockScript}" %*\r\n`,
      'utf8',
    );
  } else {
    fs.writeFileSync(
      mockBin,
      `#!/bin/sh\nexec "${process.execPath}" "${mockScript}" "$@"\n`,
      { mode: 0o755 },
    );
  }

  const TOKEN = 'compat-bridge-secret-token';
  const bridge = await startBridge({ host: '127.0.0.1', port: 0, token: TOKEN, hermesBin: mockBin });
  const baseUrl = `http://127.0.0.1:${bridge.port}`;

  try {
    const t0 = Date.now();
    const healthRes = await fetch(`${baseUrl}/health`);
    const elapsedMs = Date.now() - t0;
    assert.equal(healthRes.status, 200);
    assert.ok(elapsedMs < 2000, `/health should respond fast, took ${elapsedMs}ms`);
    const health = await healthRes.json() as { ok?: boolean; service?: string; hermesActive?: boolean };
    assert.equal(health.ok, true);
    assert.equal(health.service, 'hermes-remote-bridge');
    assert.equal(health.hermesActive, true);

    const rpc = await connectRemote(baseUrl, 'bearer', TOKEN, 10000);
    try {
      const reply = await rpc.request('runtime.describe', {}) as { ok?: boolean; mode?: string };
      assert.deepEqual(reply, { ok: true, mode: 'legacy-attach-fallback' });
      assert.ok(seenProtocols.length >= 1);
      assert.ok(seenProtocols[0].includes(`${TICKET_PREFIX}legacy_attach_ticket_43_chars_0123456789abc`));
    } finally {
      rpc.close();
    }
  } finally {
    await bridge.close();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
