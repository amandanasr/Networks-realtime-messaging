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

**Message format (shared by both protocols, see docs/protocol.md)**
- One JSON envelope: `type`, `id` (UUID), `from`, `to`, `ts`, `body`, `seq`, plus `enc` and `nonce` for encrypted messages.
- Types: `register`, `login`, `msg`, `ack`, `sync`, `history`, `error`.
- `id` is made by the sender, so retries are detected as duplicates. `seq` is assigned by the server per recipient, so a client can ask for everything newer after reconnecting.

**Protocol A: WebSocket (full duplex)**
- One persistent connection per client at `ws://SERVER_IP:8000/ws/{username}`. Both sides send JSON text frames at any time.
- The server stores the message, sends an `ack` with its `seq`, then forwards it to the recipient if online.
- On reconnect the client sends `sync` with its last `seq` and the server pushes every newer message.

**Protocol B: HTTP POST + Server-Sent Events (SSE)**
- Send: `POST /api/send` with the JSON envelope. The HTTP response is the `ack` or an `error`.
- Receive: `GET /api/stream?user=bob&last_seq=N` stays open (`text/event-stream`). The server first replays messages newer than `last_seq`, then pushes new ones live, with a keepalive comment every 15 s.
- Reconnect: the browser resends the last event `id` as the `Last-Event-ID` header, so nothing is missed or repeated.
- Registration, login and history use `/api/register`, `/api/login`, `/api/history`.

**Why these two and how they differ**
- WebSocket is one two-way connection with low overhead per message. SSE is one-way (server to client), so sending needs a separate HTTP request each time.
- Both reuse the same store, ack and forward logic, so only the transport differs. This makes the latency and throughput comparison fair.

**Validation and error handling**
- Every incoming message, from either protocol, goes through one function, `parse_message()` in `server/protocol.py`.
- Checks in order: valid JSON, JSON object, known `type`, required fields for that type, `body` is a string of at most 10,000 characters, `nonce` present when `enc` is true.
- Errors use fixed codes: `MALFORMED_JSON`, `UNKNOWN_TYPE`, `MISSING_FIELD`, `BODY_TOO_LARGE`. A bad message gets an `error` reply and never closes the connection or affects other clients.
- Over WebSocket the server overwrites `from` with the connected username, so a client cannot fake a sender.

## Additional features

**Feature: symmetric end-to-end encryption with an on/off toggle**
- Users type the same shared passphrase in Settings. It stays in browser memory and is never sent to the server.
- Key: PBKDF2-HMAC-SHA256 (10,000 rounds, fixed salt) from the passphrase, then separate encryption and MAC keys.
- Cipher: ChaCha20 with a fresh random 12-byte nonce per message. The body sent is base64(ciphertext + HMAC-SHA256 tag), so a changed message fails to decrypt.
- Written in plain JavaScript (`client/chatcrypto.js`) because the browser's `crypto.subtle` is disabled on plain `http://192.168.x.x` pages.
- Sender's browser encrypts `body` and sets `enc: true` and `nonce`. The recipient's browser decrypts. A wrong passphrase shows "cannot decrypt" instead of crashing.
- The server only stores and forwards ciphertext. It keeps `enc` and `nonce` in extra database columns, so encrypted messages also decrypt after history loads and reconnect sync.
- The toggle turns encryption on and off per user, which is what the encrypted vs unencrypted comparison uses.
- Limits: the passphrase is shared out of band, there is no forward secrecy, and the cipher is a course implementation, not an audited library.

## Performance evaluation
## Team contributions

- Malak: `docs/protocol.md`, shared validator (`server/protocol.py`), Protocol B server (`server/routes/sse.py`), encryption support in the server (storing and forwarding `enc` and `nonce`), tests, and the application-layer and encryption sections.

- Lina (Member 1): connection manager and its tests; routing, ack, dedupe, reconnect sync and closed-socket handling written with LLM assistance, then reviewed, run and tested by her (11 automated tests plus manual WebSocket tests).
- Amanda (Member 2): web client (index.html, app.js, style.css, chatcrypto.js) written with LLM assistance, then read, run and tested by her.
