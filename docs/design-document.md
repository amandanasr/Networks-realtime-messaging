# CSEN 503 Real-Time Messaging System - Design Document

Team: Lina (server core, transport), Amanda (client UI), Malak (protocols, encryption), Nour (database, metrics, performance). Repository: Networks-realtime-messaging.

## Overview and how to run

- Laptop = server (FastAPI + uvicorn, SQLite). Phones = clients (mobile web page served by the server) on the same Wi-Fi.
- Run: `pip install -r requirements.txt`, then `python -m uvicorn server.main:app --host 0.0.0.0 --port 8000 --ws-ping-interval 5 --ws-ping-timeout 5`. Phones open `http://<laptop-ip>:8000/`; dashboard at `/dashboard`; tests: `python -m pytest -v`.
- Folders: `server/`, `client/`, `docs/`, `benchmarks/`, `tests/`.

## Network / Link layer

- One Wi-Fi LAN (IEEE 802.11); IPv4 by DHCP on one subnet; ARP maps IP to MAC; the server is reached by typing its IP (no DNS).
- Risks handled: client isolation (phone hotspot fallback), firewall (inbound TCP 8000), server listens on 0.0.0.0.

## Transport layer

- TCP (WebSocket for Protocol A, HTTP for B): reliable and ordered. An asyncio server with a `ConnectionManager` (username to socket) serves many clients at once.
- No loss: the message is saved to SQLite before the `ack`; the sender retries the same `id` (every 3 s, up to 5 tries) until acked.
- No duplication: `id` (sender UUID) is UNIQUE in SQLite; a repeat is re-acked but not stored or forwarded again; the client also ignores ids already shown.
- Reconnect sync: the server assigns a per-recipient `seq`; after reconnecting the client sends `sync` with its last `seq` and the server pushes everything newer. The client retries with a doubling delay (1 to 10 s); a gap in `seq` triggers another sync.
- Closed sockets: a failed socket is removed alone; the ping flags detect a phone that left Wi-Fi within about 10 s; bad input returns an `error` and never closes the connection.

## Client application and UI

- Plain HTML/CSS/JavaScript, mobile-first: login/register, chat list with unread counters, one separate chat log per user, Settings (protocol switch, encryption, measured ack times).
- Messages show sending / sent / queued / failed. Chats and the last `seq` are kept in `localStorage`; a new device loads old messages from `GET /api/history`.

## Application layer (Protocol A, Protocol B)

- Message format (both protocols, `docs/protocol.md`): one JSON envelope with `type` (`register`, `login`, `msg`, `ack`, `sync`, `history`, `error`), `id` (sender UUID, detects retries), `from`, `to`, `ts` (Unix ms), `body` (ciphertext when encrypted), `seq` (server-assigned, per recipient), and `enc` + `nonce` for encrypted messages.
- Protocol A (WebSocket `/ws/{username}`): one persistent full-duplex connection with JSON text frames. The server stores the message, sends an `ack` with its `seq`, then forwards it to the recipient. The sender (`from`) comes from the socket, so it cannot be spoofed.
- Protocol B (HTTP + SSE): `POST /api/send` (the HTTP response is the `ack` or `error`) and `GET /api/stream?user=..&last_seq=N` (`text/event-stream`: replay of newer messages, then live pushes, keepalive every 15 s; the browser resends `Last-Event-ID` on reconnect). Limit: the sender comes from the request's `from` field, so it can be spoofed.
- Difference: A is one two-way connection with low overhead per message; B needs a separate HTTP request for every sent message and a one-way stream for receiving, but works over plain HTTP. Both share the same store, ack and forward logic.
- Validation: every message goes through `parse_message()` (`server/protocol.py`): JSON object, known `type`, required fields, string `body` up to 10,000 characters, `nonce` when `enc` is true. Error codes: `MALFORMED_JSON`, `UNKNOWN_TYPE`, `MISSING_FIELD`, `BODY_TOO_LARGE`; they never affect other clients.

## Additional features

**Feature 1: Registration and persistent message history**

- What: users register and log in (`POST /api/register`, `/api/login`); every accepted message is stored in SQLite; `GET /api/history?with=<user>` and `GET /api/users` (Bearer token) give any device the full history.
- How: `server/db.py` is the only module with SQL. Passwords use salted PBKDF2-HMAC-SHA256 (200,000 iterations, random 16-byte salt) with a constant-time compare and are never stored in plain text. `seq` is `MAX(seq)+1` per recipient inside a `BEGIN IMMEDIATE` transaction. WAL mode is on and data survives a restart.
- Limits: SQLite allows one writer at a time (fine for 4 phones); tokens are kept in memory (log in again after a restart); the WebSocket and Protocol B do not check the token, so a client can connect under another username.

**Feature 2: Symmetric end-to-end encryption with an on/off toggle**

- What: messages are encrypted in the sender's browser and decrypted in the recipient's; the server and database only see ciphertext, `enc` and `nonce`. A toggle in Settings turns it on and off.
- How: a shared passphrase is typed on each phone (kept in memory, never sent). Key: PBKDF2-HMAC-SHA256 (10,000 rounds, fixed salt), split into an encryption key and a MAC key. Cipher: ChaCha20 with a random 12-byte nonce per message; body = base64(ciphertext + HMAC-SHA256 tag). It is plain JavaScript (`client/chatcrypto.js`) because Web Crypto is disabled on plain `http://192.168.x.x` pages.
- Limits: one shared passphrase for all chats, shared out of band; no forward secrecy; sender, recipient, time and size stay visible; a course implementation of standard algorithms, not an audited library.

## Server metrics

- `server/metrics.py` keeps thread-safe counters (active connections, total messages, bytes in/out, errors, duplicates, messages per second over 10 s, average server processing time). `/metrics` returns JSON; `/dashboard` polls every second without a reload. Counters reset on restart.

## Performance evaluation

- Setup: server (uvicorn, SQLite) and clients on localhost, Protocol A, 5 warm-up messages discarded, one clock; scripts in `benchmarks/`, raw data in `benchmarks/*.csv`.
- Metric 1, latency (2 clients, 300 messages per run): 100 B body (2 runs) mean 10.07–10.14 ms, p95 13.6–13.8 ms, 109–122 msg/s; 1000 B body (3 runs) mean 10.03–10.85 ms, p95 12.6–14.5 ms, 60–117 msg/s. Latency does not depend on body size; the SQLite commit before the ack is the likely contributor. Throughput varied and its cause was not isolated.
- Metric 2, scalability (100 B, 50 messages per client, ring, 2 runs): mean latency 10–11 ms (1 client), 19–20 (2), 43–47 (4), 77–94 (10); p95 up to 118 ms. Throughput stays about 84–109 msg/s, so latency grows with the number of clients because messages are processed one at a time. Fine for 4 phones.
- Metric 3, plain vs encrypted (3 runs, 100 B, same scheme as the client, encrypt and decrypt timed): plain mean 9.56–10.71 ms, encrypted 9.46–12.39 ms; the mean difference was +1.68, +0.08 and -0.21 ms, so there is no reliable latency cost (encrypting 100 B takes microseconds, the commit about 10 ms). Size: 100 B grows to 192 B (1.92x): 32-byte tag, base64 (4/3) and a 12-byte nonce; the overhead is fixed per message.
- Limits: localhost only (no Wi-Fi effects); encryption was timed in Python, not in a phone's browser; no measured A-versus-B comparison.

## Team contributions

- Lina: connection manager, routing, ack, dedupe, sync, closed-socket handling, serving the client, network setup. Amanda: web client. Malak: `docs/protocol.md`, validator, Protocol B, encryption support in the server. Nour: database, auth and history endpoints, metrics, benchmarks, this document.
- Code was written with LLM assistance, then read, run and tested by each member (59 automated tests).
