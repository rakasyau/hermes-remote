import { execFileSync } from 'node:child_process';
import { RpcSocket, newId } from '../src/lib/hermes/rpc.ts';
import { resolveHermesBin } from './hermes-bin.mts';

const info = JSON.parse(
  execFileSync(resolveHermesBin(), ['gateway', 'attach', '--json'], { encoding: 'utf8' }).trim().split(/\r?\n/).pop() || '{}',
);
const rpc = await RpcSocket.connect(info.url, info.protocols, 15000);
const events: string[] = [];
let answer = '';
let done: (() => void) | null = null;

rpc.onFrame((frame) => {
  if (frame.method !== 'event') return;
  const type = String(frame.params?.type || '');
  events.push(type);
  if (type === 'message.delta' && typeof frame.params?.payload?.text === 'string') answer += frame.params.payload.text;
  if (type === 'message.complete') done?.();
});

try {
  const created = await rpc.request('session.create', { source: 'gui', title: 'Smoke Mobile' });
  const sid = created?.session_id || created?.stored_session_id;
  console.log('created session', sid);
  await rpc.request('prompt.submit', { session_id: sid, text: 'Balas hanya: OK', submission_id: newId() });
  await Promise.race([
    new Promise<void>((resolve) => { done = resolve; }),
    new Promise((_, reject) => setTimeout(() => reject(new Error('turn timeout')), 90000)),
  ]);
  console.log('events', events.slice(-12).join(', '));
  console.log('answer', JSON.stringify(answer.slice(0, 200)));
  console.log('TURN_OK');
} finally {
  rpc.close();
}
