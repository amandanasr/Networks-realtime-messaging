# Networks-realtime-messaging
CSEN 503 real-time client-server messaging system.

## Team
- Lina (Member 1) - GitHub: (linaxdabour) - Server core and transport layer: WebSocket server, connection handling, message routing, no loss / no duplication, reconnect sync, network setup
- Amanda (Member 2) - GitHub: (amandanasr) - Client application and UI: mobile web interface, separate chat logs, client connection logic, retry, reconnect
- Malak (Member 3) - GitHub: (malakhosnyh) - Application-layer protocols and encryption: message format, second protocol (HTTP + SSE), symmetric encryption
- Nour (Member 4) - GitHub: (nramadan2011-creator) - Database, registration, metrics and performance evaluation: SQLite, user accounts, history, metrics dashboard, benchmarks, design document

## Overview and how to run
- Laptop = server (FastAPI + uvicorn). Phones = clients (mobile web page).
- Install: `pip install -r requirements.txt`
- Start: `python -m uvicorn server.main:app --host 0.0.0.0 --port 8000`
- Find the laptop's Wi-Fi IP (macOS `ipconfig getifaddr en0`, Windows `ipconfig`).
- Allow inbound TCP 8000 in the laptop firewall.
- Phones join the same Wi-Fi and open the client with `?server=<laptop-ip>:8000`.
- Fallback: if campus Wi-Fi blocks device-to-device traffic (client isolation), use a phone hotspot or small router.
- Tests: `python -m pytest -v`
## Network / Link layer
- All devices share one Wi-Fi LAN (IEEE 802.11 link layer).
- Each device gets an IPv4 address by DHCP, all on the same subnet.
- ARP maps IP to MAC, so phone and laptop reach each other directly with no router hop.
- The server is found by typing its IP address (no DNS).
- Risks handled: client isolation (hotspot fallback), firewall (TCP 8000 rule), listening on 0.0.0.0.
## Transport layer
- TCP via WebSocket: reliable, ordered, one persistent connection per client (port 8000).
- Many simultaneous clients: asyncio event loop, `ConnectionManager` maps username to socket.
- No loss: message is saved to SQLite before the `ack` is sent; sender retries the same `id` until acked.
- No duplication: `id` (sender UUID) is the primary key; a repeated id is re-acked but not stored or forwarded again; client also ignores ids already shown.
- Reconnect sync: server assigns a per-recipient `seq`; client sends `{"type":"sync","seq":N}` and the server pushes all messages with seq > N immediately.
- Closed sockets: every send is in try/except; a failed socket is removed alone; one client leaving never affects the others.
- Bad input returns an `error` frame and the connection stays open.
- The sender (`from`) is taken from the socket's username, so it cannot be spoofed.

## Application layer (Protocol A, Protocol B)

## Additional features
## Performance evaluation
## Team contributions
- Lina (Member 1): connection manager and its tests; routing, ack, dedupe, reconnect sync and closed-socket handling written with LLM assistance, then reviewed, run and tested by her (11 automated tests plus manual WebSocket tests).
