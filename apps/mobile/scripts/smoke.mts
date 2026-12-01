import { execFileSync } from 'node:child_process';
import { RpcSocket } from '../src/lib/hermes/rpc.ts';
import { resolveHermesBin } from './hermes-bin.mts';

const raw = execFileSync(resolveHermesBin(), ['gateway', 'attach', '--json'], { encoding: 'utf8' });
const info = JSON.parse(raw.trim().split(/\r?\n/).pop() || '{}');
console.log('attach', info.url);

const rpc = await RpcSocket.connect(info.url, info.protocols, 15000);
try {
  const describe = await rpc.request('runtime.describe', {});
  console.log('runtime.describe capabilities:', (describe?.capabilities || []).length);
  const live = await rpc.request('session.list', { limit: 5, scope: 'live' });
  console.log('session.list live:', live?.sessions?.length, live?.sessions?.[0]?.title || '');
  const stored = await rpc.request('session.list', { limit: 5, scope: 'stored' });
  console.log('session.list stored:', stored?.sessions?.length);
  const sid = live?.sessions?.[0]?.session_id || stored?.sessions?.[0]?.session_id;
  if (sid) {
    const snapshot = await rpc.request('session.resume', { session_id: sid, display_projection: true });
    console.log('session.resume messages:', snapshot?.messages?.length);
  }
  console.log('SMOKE_OK');
} finally {
  rpc.close();
}
