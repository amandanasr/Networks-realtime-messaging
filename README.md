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

## Client application and UI
- Plain HTML/CSS/JavaScript, no framework: `client/index.html`, `style.css`, `app.js`, `chatcrypto.js`. Mobile-first layout for phones in portrait mode.
- Screens: login/register, chat list (unread counter per user), conversation view (message bubbles with time and status), Settings panel.
- Login: username and password. Register calls `POST /api/register`, login calls `POST /api/login` and returns a token. The token is kept in memory only and sent as `Authorization: Bearer` on `/api/users` and `/api/history`. If the server forgets the token (restart), the client returns to the login screen.
- One separate chat log per user. The user list comes from `GET /api/users`; the stored conversation comes from `GET /api/history`, so a new device shows old messages.
- Sending: the client creates a UUID `id` for each message. The bubble shows "sending" until the server's `ack` arrives, then "sent".
- Retry until ack: no ack after 3 s means the same message (same `id`) is sent again, up to 5 tries, then "failed" (tap to retry). While offline, messages wait as "queued" and are sent after reconnecting.
- No duplicates: the client remembers every `id` it has shown and ignores repeats (re-delivery, history, sync).
- Reconnect: the badge shows connected / reconnecting / offline. After a drop the client retries after 1 s, doubling up to 10 s. After connecting it sends `sync` with its last `seq` and the server pushes the missed messages. A gap in the `seq` numbers triggers another sync.
- Chats, unread counters and the last `seq` are saved per user in the browser (`localStorage`), so they survive a page reload.
- Protocol switch in Settings: A = WebSocket (`/ws/<username>`), B = HTTP POST `/api/send` + Server-Sent Events (`/api/stream`). The message logic is the same for both; only the transport code differs.
- Encryption: toggle and passphrase in Settings. The passphrase stays in memory. `chatcrypto.js` uses ChaCha20 + HMAC-SHA256 with a key derived by PBKDF2 and a new random 12-byte nonce per message. The body goes out as base64 with `enc` and `nonce`. It is written in plain JavaScript because the browser's Web Crypto API is disabled on `http://192.168.x.x` pages. Messages received while locked show a placeholder and decrypt once the passphrase is entered.
- Input checks: empty messages are not sent, maximum 1000 characters, usernames 2-20 characters (letters, digits, `-`, `_`). Server errors (for example "message too long") are shown on the message bubble.
- Measurement: Settings shows the average time from sending to the server's ack for each protocol, with and without encryption (used in the performance evaluation).

## Application layer (Protocol A, Protocol B)

## Additional features
## Performance evaluation
## Team contributions
- Lina (Member 1): connection manager and its tests; routing, ack, dedupe, reconnect sync and closed-socket handling written with LLM assistance, then reviewed, run and tested by her (11 automated tests plus manual WebSocket tests).
- Amanda (Member 2): web client (index.html, app.js, style.css, chatcrypto.js) written with LLM assistance, then read, run and tested by her.
