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
- Fallback: if campus Wi-Fi blocks device-to-device traffic (client isolation), use a phone hotspot or small router.
- Tests: `python -m pytest -v`.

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
- The sender (`from`) is taken from the socket's username, so it cannot be spoofed.
## Application layer (Protocol A, Protocol B)
## Additional features
## Performance evaluation

**Methodology**

- The server was run using Uvicorn with SQLite. Clients and server were run on localhost for the benchmark tests.
- Latency was measured from sending a message until the receiver received it, using one clock.
- The benchmark scripts are `benchmarks/bench_ws.py` and `benchmarks/bench_scale.py`.
- Five warm-up messages were discarded before collecting measurements. Raw results are stored in `benchmarks/*.csv`.

**Metric 1: Message latency and throughput**

- Protocol A was tested with two clients and 300 messages per run.
- For 100-byte message bodies (two runs), mean latency was approximately 10.07–10.14 ms, with a 95th-percentile latency of 13.6–13.8 ms and throughput of 109–122 messages per second.
- For 1000-byte message bodies (three runs), mean latency was approximately 10.03–10.85 ms, with a 95th-percentile latency of 12.6–14.5 ms and throughput of 60–117 messages per second.
- Latency remained similar for the tested message sizes. The SQLite commit before acknowledgement is a likely contributor to latency because it ensures that a message is stored before the sender receives confirmation. Throughput varied between runs, and the cause of this variation was not isolated.

**Metric 2: Scalability with increasing clients**

- Protocol A was tested using 100-byte messages, with 50 messages per client. Clients were arranged in a ring, and each client waited for its acknowledgement before sending the next message. Two runs were performed.
- Mean latency was approximately 10–11 ms with one client, 19–20 ms with two clients, 43–47 ms with four clients, and 77–94 ms with ten clients. The 95th-percentile latency reached up to 118 ms.
- Total throughput remained roughly constant at 84–109 messages per second. Latency therefore increased as more clients sent messages because messages were processed one at a time, with each database commit adding to the processing time.
- This performance is suitable for a small deployment of around four phones, but the system is not designed for a large number of simultaneous senders.

**Metric 3: Plain versus encrypted messages**

- The benchmark compared 300 messages using Protocol A on localhost, with a 100-byte plaintext body.
- The plain-message run had a mean latency of 9.67 ms, median latency of 9.28 ms, and 95th-percentile latency of 12.60 ms.
- The encrypted-message run had a mean latency of 9.92 ms, median latency of 9.50 ms, and 95th-percentile latency of 12.96 ms.
- The measured difference in mean latency was approximately 0.25 ms (around 3%), which is small compared with the overall message-processing time.
- Encryption increased the transmitted body size from 100 bytes to 188 bytes because of the nonce, authentication tag, and base64 encoding. The benchmark used PyNaCl's XSalsa20-Poly1305 implementation for its encrypted test; this measures the benchmark-side encryption path and is not a direct measurement of the browser's JavaScript encryption performance.

**Protocol comparison and limitations**

- The README describes the design differences between Protocol A (WebSocket) and Protocol B (HTTP POST + SSE), but a measured A-versus-B benchmark result is not included here.
- All benchmark runs described above were performed on localhost. Wi-Fi latency, router distance, and differences between physical devices were therefore not included.
- The measurements describe the tested setup and workload; they should not be treated as guaranteed performance for every network or number of clients.

## Team contributions
- Lina (Member 1): connection manager and its tests; routing, ack, dedupe, reconnect sync and closed-socket handling written with LLM assistance, then reviewed, run and tested by her (11 automated tests plus manual WebSocket tests).

- Lina (Member 1): connection manager and its tests; routing, ack, dedupe, reconnect sync and closed-socket handling (written with LLM assistance, then reviewed, run and tested by her: 11 automated tests plus manual WebSocket tests); serving the client page from the server; network setup; Network/Link and Transport sections.
- Amanda (Member 2): web client (index.html, app.js, style.css, chatcrypto.js) written with LLM assistance, then read, run and tested by her.
- Malak (Member 3): `docs/protocol.md`, shared validator (`server/protocol.py`), Protocol B server (`server/routes/sse.py`), encryption support in the server (storing and forwarding `enc` and `nonce`), tests, and the application-layer and encryption sections.
- Nour (Member 4): SQLite database implementation (`server/db.py`), including users, messages, per-recipient sequence numbers and duplicate handling; registration, login and history endpoints; server metrics in `server/metrics.py` with `/metrics` and `/dashboard`; metrics integration, tests, benchmark scripts and performance evaluation; written with LLM assistance, then reviewed, run and tested by her.