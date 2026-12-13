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
- Start: `python -m uvicorn server.main:app --host 0.0.0.0 --port 8000 --ws-ping-interval 5 --ws-ping-timeout 5`.
- Find the laptop's Wi-Fi IP (macOS `ipconfig getifaddr en0`, Windows `ipconfig`).
- Allow inbound TCP 8000 in the laptop firewall.
- Phones join the same Wi-Fi and open `http://<laptop-ip>:8000/` (the server also serves the client page). Register all accounts before the demo.
- Live metrics dashboard: `http://<laptop-ip>:8000/dashboard` (JSON at `/metrics`).
- Fallback: if campus Wi-Fi blocks device-to-device traffic (client isolation), use a phone hotspot or small router.
- Tests: `python -m pytest -v`.
- Folders: `server/` (main, connection manager, router, protocol validator, db, metrics, routes), `client/` (web page), `docs/` (protocol and design document), `benchmarks/` (measurement scripts and results), `tests/`.

## Network / Link layer

- All devices share one Wi-Fi LAN (IEEE 802.11 link layer).
- Each device gets an IPv4 address by DHCP, all on the same subnet.
- ARP maps IP to MAC, so phone and laptop reach each other directly with no router hop.
- The server is found by typing its IP address (no DNS).
- Risks handled: client isolation (hotspot fallback), firewall (TCP 8000 rule), listening on 0.0.0.0.

## Transport layer

- TCP via WebSocket: reliable, ordered, one persistent connection per client (port 8000).
- Many simultaneous clients: asyncio event loop, `ConnectionManager` maps username to socket.
- No loss: the message is saved to SQLite (`server/db.py`, through the `MessageStore` adapter) before the `ack` is sent; the sender retries the same `id` until acked.
- No duplication: the message `id` (sender UUID) is a UNIQUE column in SQLite; a repeated id is re-acked but not stored or forwarded again; the client also ignores ids already shown.
- Reconnect sync: server assigns a per-recipient `seq`; client sends `{"type":"sync","seq":N}` and the server pushes all messages with seq > N immediately.
- Closed sockets: every send is in try/except; a failed socket is removed alone; one client leaving never affects the others.
- Bad input returns an `error` frame and the connection stays open.
- Protocol A: the sender (`from`) is taken from the socket's username, so it cannot be spoofed.
- Dead connections: the ping flags in the start command detect a phone that silently left Wi-Fi within about 10 s and remove only that socket.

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
- Limit: in Protocol B the sender comes from the `from` field of the request (there is no login check), so it can be spoofed, unlike Protocol A.

**Why these two and how they differ**

- WebSocket is one two-way connection with low overhead per message. SSE is one-way (server to client), so sending needs a separate HTTP request each time.
- Both reuse the same store, ack and forward logic, so only the transport differs. This makes the latency and throughput comparison fair.

**Validation and error handling**

- Every incoming message, from either protocol, goes through one function, `parse_message()` in `server/protocol.py`.
- Checks in order: valid JSON, JSON object, known `type`, required fields for that type, `body` is a string of at most 10,000 characters, `nonce` present when `enc` is true.
- Errors use fixed codes: `MALFORMED_JSON`, `UNKNOWN_TYPE`, `MISSING_FIELD`, `BODY_TOO_LARGE`. A bad message gets an `error` reply and never closes the connection or affects other clients.
- Over WebSocket the server overwrites `from` with the connected username, so a client cannot fake a sender.

## Additional features

**Feature 1: Registration and persistent message history**

- Users can register and log in using `POST /api/register` and `POST /api/login`.
- Every accepted message is stored in the SQLite database, allowing users to retrieve their conversation history from another device after logging in.
- `GET /api/history?with=<user>` returns the conversation history, while `GET /api/users` provides the user list for the chat interface.
- `server/db.py` contains the database operations, accessed by the rest of the server through `MessageStore`.
- Passwords are never stored as plain text. Each password is hashed using PBKDF2-HMAC-SHA256 with 200,000 iterations and a random 16-byte salt per user. Password comparisons are performed in constant time.
- Usernames are unique and case-insensitive. The server rejects empty names, names with spaces and names over 32 characters; the client also limits them to letters, digits, `-` and `_`.
- After successful login, the server returns a random token. The history and user-list endpoints require this token through the `Authorization: Bearer <token>` header.
- SQLite uses WAL mode, allowing reads to continue while writes are taking place. Stored messages and user accounts remain available after a server restart.
- Database persistence supports reliable delivery: messages are stored before acknowledgements are sent, and unique message IDs prevent duplicate storage.
- Limitations: SQLite allows only one writer at a time, which is suitable for the project's small number of clients but not thousands of simultaneous users. Login tokens are kept in memory, so users must log in again after a server restart, although their messages remain stored. The WebSocket and Protocol B endpoints do not verify the login token, meaning a client can connect using another username.

**Feature 2: Symmetric end-to-end encryption with an on/off toggle**

- Users type the same shared passphrase in Settings. It stays in browser memory and is never sent to the server.
- Key: PBKDF2-HMAC-SHA256 (10,000 rounds, fixed salt) from the passphrase, then separate encryption and MAC keys.
- Cipher: ChaCha20 with a fresh random 12-byte nonce per message. The body sent is base64(ciphertext + HMAC-SHA256 tag), so a changed message fails to decrypt.
- Written in plain JavaScript (`client/chatcrypto.js`) because the browser's `crypto.subtle` is disabled on plain `http://192.168.x.x` pages.
- Sender's browser encrypts `body` and sets `enc: true` and `nonce`. The recipient's browser decrypts. A wrong passphrase shows "cannot decrypt" instead of crashing.
- The server only stores and forwards ciphertext. It keeps `enc` and `nonce` in extra database columns, so encrypted messages also decrypt after history loads and reconnect sync.
- The toggle turns encryption on and off per user, which is what the encrypted vs unencrypted comparison uses.
- Limits: one shared passphrase for all chats, the passphrase is shared out of band, there is no forward secrecy, sender, recipient, time and size stay visible to the server, and the cipher is a course implementation, not an audited library.

## Server metrics

- `server/metrics.py` maintains thread-safe monitoring counters, including active connections, total messages, bytes sent and received, errors, duplicates, messages per second (measured over a 10-second window), and average server processing time.
- `GET /metrics` returns the metrics as JSON.
- `/dashboard` displays the metrics in a live dashboard that polls the endpoint every second and updates without reloading the page.
- These measurements help monitor server activity and evaluate how the system behaves under different client loads.
- Limitation: metrics counters are stored in memory and reset when the server restarts.

## Performance evaluation

**Methodology**

- The server was run using Uvicorn with SQLite. Clients and server were run on localhost for the benchmark tests.
- Latency was measured from sending a message until the receiver received it, using one clock.
- The benchmark scripts are `benchmarks/bench_ws.py`, `benchmarks/bench_scale.py` and `benchmarks/bench_encryption.py`.
- Five warm-up messages were discarded before collecting measurements. Raw results are stored in `benchmarks/*.csv`.

**Metric 1: Message latency and throughput**

- Protocol A was tested with two clients and 300 messages per run.
- For 100-byte message bodies (three runs), mean latency was approximately 9.96–10.14 ms, with a 95th-percentile latency of 13.6–14.2 ms and throughput of 109–122 messages per second.
- For 1000-byte message bodies (four runs), mean latency was approximately 10.03–10.85 ms, with a 95th-percentile latency of 12.6–15.0 ms and throughput of 60–117 messages per second.
- Latency remained similar for the tested message sizes. The SQLite commit before acknowledgement is a likely contributor to latency because it ensures that a message is stored before the sender receives confirmation. Throughput varied between runs, and the cause of this variation was not isolated.

**Metric 2: Scalability with increasing clients**

- Protocol A was tested using 100-byte messages, with 50 messages per client. Clients were arranged in a ring, and each client waited for its acknowledgement before sending the next message. Two runs were performed.
- Mean latency was approximately 10–11 ms with one client, 19–20 ms with two clients, 43–47 ms with four clients, and 77–94 ms with ten clients. The 95th-percentile latency reached up to 118 ms.
- Total throughput remained roughly constant at 84–109 messages per second. Latency therefore increased as more clients sent messages because messages were processed one at a time, with each database commit adding to the processing time.
- This performance is suitable for a small deployment of around four phones, but the system is not designed for a large number of simultaneous senders.

**Metric 3: Plain versus encrypted messages**

- Protocol A on localhost, 300 messages per run, 100-byte plaintext body, 3 runs. The benchmark uses the same scheme as the client (PBKDF2 key, ChaCha20, HMAC-SHA256, 12-byte nonce) and includes encryption and decryption in the timed path.
- Plain messages: mean 9.56–10.71 ms, median 9.16–10.27 ms, 95th percentile 12.37–13.99 ms.
- Encrypted messages: mean 9.46–12.39 ms, median 9.13–12.16 ms, 95th percentile 11.73–16.80 ms.
- The difference in mean latency was +1.68 ms, +0.08 ms and -0.21 ms in the three runs. It is not consistent, and the first run was slower for both modes, so these runs do not show a reliable latency cost for encryption. Encrypting 100 bytes takes microseconds, while the SQLite commit before each ack takes about 10 ms.
- Message size: the body plus nonce grew from 100 B to 192 B (1.92x). The 32-byte HMAC tag is added to the ciphertext, base64 makes it 4/3 larger (176 characters), and the 12-byte nonce adds 16 characters. The overhead is fixed per message, so a 1000-byte message would grow by about 1.39x (calculated, not measured).
- Limit: the script measures the encryption in Python, not the plain-JavaScript `chatcrypto.js` running in a phone's browser. Browser timing was not measured.

**Protocol comparison and limitations**

- The README describes the design differences between Protocol A (WebSocket) and Protocol B (HTTP POST + SSE), but a measured A-versus-B benchmark result is not included here.
- All benchmark runs described above were performed on localhost. Wi-Fi latency, router distance, and differences between physical devices were therefore not included.
- The measurements describe the tested setup and workload; they should not be treated as guaranteed performance for every network or number of clients.

## Team contributions

- Lina (Member 1): connection manager and its tests; routing, ack, dedupe, reconnect sync and closed-socket handling (written with LLM assistance, then reviewed, run and tested by her: 11 automated tests plus manual WebSocket tests); serving the client page from the server; network setup; Network/Link and Transport sections.
- Amanda (Member 2): web client (index.html, app.js, style.css, chatcrypto.js) written with LLM assistance, then read, run and tested by her.
- Malak (Member 3): `docs/protocol.md`, shared validator (`server/protocol.py`), Protocol B server (`server/routes/sse.py`), encryption support in the server (storing and forwarding `enc` and `nonce`), tests, and the application-layer and encryption sections.
- Nour (Member 4): SQLite database implementation (`server/db.py`), including users, messages, per-recipient sequence numbers and duplicate handling; registration, login and history endpoints; server metrics in `server/metrics.py` with `/metrics` and `/dashboard`; metrics integration, tests, benchmark scripts and performance evaluation; written with LLM assistance, then reviewed, run and tested by her.
