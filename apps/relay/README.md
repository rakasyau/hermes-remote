# Hermes Remote Relay

The `hermes-relay-v1` relay connects the PC host and mobile clients over outbound WebSockets. It verifies host secrets and relay tokens using SHA-256 hashes and forwards the encrypted `n` and `d` fields unchanged. Rooms allow one active host and up to 32 authenticated clients. The incoming WebSocket message limit is 24 MiB.

Both runtimes expose `GET /health` and upgrade `GET /relay/host?hostId=<id>` and `GET /relay/client?hostId=<id>`. Use the same public WSS origin for the host and mobile client.

## Cloudflare Workers Free plan

Run from `apps/relay` with Node.js 22 or newer and a Cloudflare account:

```sh
npm install
npx wrangler login
npx wrangler deploy --config cloudflare/wrangler.toml
```

Use the `wss://` version of the `workers.dev` hostname that Wrangler prints, or configure a Cloudflare custom domain. The `v1` migration sets up SQLite-backed Durable Objects, with one object per room. Each object stores its host registration and uses WebSocket attachments to preserve authenticated sessions across hibernation. The object answers plain-text `ping` with `pong` while hibernated. [Cloudflare Durable Objects](https://developers.cloudflare.com/durable-objects/) · [WebSocket hibernation](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)

For local development, run `npx wrangler dev --config cloudflare/wrangler.toml`. Run `npm run cf:typecheck` to check the Worker types.

## Node.js VPS

Run from `apps/relay`:

```sh
npm ci
HOST=127.0.0.1 PORT=8787 RELAY_STATE_FILE=/var/lib/hermes-relay/registrations.json npm start
```

Give the service account write access to the state file directory. `HOST` defaults to `0.0.0.0` and `PORT` to `8787`. Omitting `RELAY_STATE_FILE` keeps registrations in memory for the lifetime of the process. Run one relay process per state file and route both endpoints to the same instance.

Publish the Node relay behind a TLS reverse proxy that forwards WebSocket upgrades, such as Caddy or nginx. Route public HTTPS and WSS traffic to the relay's HTTP port. Set the proxy idle timeout above 50 seconds to allow for the relay's 25-second WebSocket heartbeat.

## Docker

Run from `apps/relay`:

```sh
docker build -t hermes-remote-relay .
docker run -d --name hermes-remote-relay --restart unless-stopped \
  -p 127.0.0.1:8787:8787 \
  -v hermes-relay-data:/var/lib/hermes-relay \
  -e RELAY_STATE_FILE=/var/lib/hermes-relay/registrations.json \
  hermes-remote-relay
```

Use the same TLS reverse proxy setup as for Node.js. Run `curl -fsS http://127.0.0.1:8787/health` to check the local relay, and `npm test` to run the Node.js protocol suite.
