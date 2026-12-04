import { DurableObject } from 'cloudflare:workers';
import { HEALTH, PROTOCOL, RelayRoom, bytesToHex, offersRelayProtocol, relayRoute, webSha256Hex } from '../../src/relay-core.mjs';
import type { Registration, Session } from '../../src/relay-core.mjs';

interface Env {
  HERMES_RELAY: DurableObjectNamespace<HermesRelayRoom>;
}

function upgradeError(request: Request): Response | undefined {
  if (request.method !== 'GET' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
    return new Response('WebSocket upgrade required', { status: 426, headers: { Upgrade: 'websocket' } });
  }
}

export default {
  fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/health' && request.method === 'GET' && !request.headers.has('Upgrade')) {
      return Response.json(HEALTH, { headers: { 'Cache-Control': 'no-store' } });
    }
    const route = relayRoute(url);
    if (route.status !== 200) return new Response(route.message, { status: route.status });
    const error = upgradeError(request);
    if (error) return error;
    return env.HERMES_RELAY.get(env.HERMES_RELAY.idFromName(route.hostId)).fetch(request);
  },
} satisfies ExportedHandler<Env>;

export class HermesRelayRoom extends DurableObject<Env> {
  #relay?: RelayRoom<WebSocket>;
  #disconnected = new WeakSet<WebSocket>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  fetch(request: Request): Response {
    const route = relayRoute(new URL(request.url));
    if (route.status !== 200) return new Response(route.message, { status: route.status });
    const error = upgradeError(request);
    if (error) return error;
    const room = this.#room(route.hostId);
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [route.role]);
    room.connect(server, route.role);
    const headers = new Headers();
    if (offersRelayProtocol(request.headers.get('Sec-WebSocket-Protocol'))) {
      headers.set('Sec-WebSocket-Protocol', PROTOCOL);
    }
    return new Response(null, { status: 101, webSocket: client, headers });
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> | undefined {
    return this.#restore(ws)?.message(ws, message);
  }

  webSocketClose(ws: WebSocket): void {
    this.#disconnect(ws);
  }

  webSocketError(ws: WebSocket): void {
    this.#disconnect(ws);
    if (ws.readyState === WebSocket.OPEN) ws.close(1011, 'Relay error');
  }

  #disconnect(ws: WebSocket): void {
    this.#restore(ws)?.disconnect(ws);
    this.#disconnected.add(ws);
  }

  #restore(ws: WebSocket): RelayRoom<WebSocket> | undefined {
    if (this.#disconnected.has(ws)) return;
    const session = ws.deserializeAttachment() as Session | null;
    if (!session) return;
    const room = this.#room(session.hostId);
    // A closing socket may already have been removed from getWebSockets().
    room.restore(ws, session);
    return room;
  }

  #room(hostId: string): RelayRoom<WebSocket> {
    if (!this.#relay) {
      this.#relay = new RelayRoom(hostId, {
        read: () => this.ctx.storage.get<Registration>('registration'),
        write: async (registration) => {
          if (registration) await this.ctx.storage.put('registration', registration);
          else await this.ctx.storage.delete('registration');
        },
        sha256Hex: webSha256Hex,
        timingSafeEqual: (left, right) => crypto.subtle.timingSafeEqual(left, right),
        newConnId: () => `c-${bytesToHex(crypto.getRandomValues(new Uint8Array(16)))}`,
        saveSession: (ws, session) => ws.serializeAttachment(session),
        onError: () => console.error('Relay room operation failed'),
      });
      for (const ws of this.ctx.getWebSockets()) {
        if (ws.readyState !== WebSocket.OPEN) continue;
        const session = ws.deserializeAttachment() as Session | null;
        if (session) this.#relay.restore(ws, session);
      }
    }
    return this.#relay;
  }
}
