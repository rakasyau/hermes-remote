"""Experimental local dev proxy for Expo Web preview: strips the browser's Origin header.

Note: For normal mobile (Wi-Fi LAN / Tailscale / USB adb reverse) AND web preview usage,
prefer `cd apps/mobile && npm run bridge` which handles auth, CORS, and fresh tickets.
"""
import asyncio
import json
import websockets


async def handler(client):
    raw = client.request.headers.get("Sec-WebSocket-Protocol", "")
    print("CLIENT SUBPROTOCOLS:", repr(raw), flush=True)
    protocols = [p.strip() for p in raw.split(",") if p.strip()]
    ticket = next((p.split(".", 1)[1] for p in protocols if p.startswith("hermes-gateway-ticket.")), None)
    if not ticket:
        await client.close(1008, "no ticket")
        return
    # The gateway's own attach gives us the live loopback URL and a fresh single-use ticket.
    proc = await asyncio.create_subprocess_exec(
        "hermes", "gateway", "attach", "--json",
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
    )
    out, _ = await asyncio.wait_for(proc.communicate(), timeout=30)
    info = json.loads(out.decode().strip().splitlines()[-1])
    url = info["url"]
    upstream = await websockets.connect(url, subprotocols=info["protocols"], open_timeout=15)

    async def c2u():
        async for msg in client:
            await upstream.send(msg)

    async def u2c():
        async for msg in upstream:
            await client.send(msg)

    tasks = [asyncio.create_task(c2u()), asyncio.create_task(u2c())]
    done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    for task in pending:
        task.cancel()
    await upstream.close()


async def main():
    async with websockets.serve(handler, "127.0.0.1", 8082, subprotocols=["hermes-gateway-v1"]):
        print("proxy ready ws://127.0.0.1:8082", flush=True)
        await asyncio.Future()


asyncio.run(main())
