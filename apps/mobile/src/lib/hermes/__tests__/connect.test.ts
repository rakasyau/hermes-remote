import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { discoverHostById } from '../connect.ts';

test('discoverHostById locates a running bridge with matching hostId over loopback', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        service: 'hermes-remote-bridge',
        hostId: 'host-reboot-1234',
        name: 'Workstation',
        hermesActive: true,
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  try {
    const found = await discoverHostById('host-reboot-1234', null, port, 1200);
    assert.deepEqual(found, {
      origin: `http://127.0.0.1:${port}`,
      hermesActive: true,
      name: 'Workstation',
    });

    const missing = await discoverHostById('different-host-id', null, port, 1200);
    assert.equal(missing, null);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
