"""Encrypted vs plain: end-to-end latency (includes encrypt + decrypt) and body size.

The cipher here is the SAME scheme as the browser client (client/chatcrypto.js):
  key     = PBKDF2-HMAC-SHA256(passphrase, "teamchat-chatcrypto-v1", 10000 rounds)
  enc key = HMAC-SHA256(key, "chatcrypto-enc"),  mac key = HMAC-SHA256(key, "chatcrypto-mac")
  nonce   = 12 random bytes per message (sent base64 in the "nonce" field)
  cipher  = ChaCha20(enc key, nonce, counter starts at 1)   (RFC 8439)
  body    = base64( ciphertext + HMAC-SHA256(mac key, nonce + ciphertext) ), sent with enc=true

What this measures: Python-side encrypt + decrypt + the network round trip through the
server. It does NOT include the phone's plain-JavaScript crypto time; use --js-timing to
time chatcrypto.js with Node (a laptop, so a phone will be slower), and the average ack
times in the client's Settings page for the real browser cost.

Usage (server running):
  pip install -r benchmarks/requirements.txt
  python -m benchmarks.bench_encryption --n 300 --size 100 [--js-timing]
Results are appended to benchmarks/results_encryption.csv."""
import argparse
import asyncio
import base64
import csv
import hashlib
import hmac
import json
import os
import shutil
import statistics
import subprocess
import time
import uuid
from pathlib import Path

import websockets
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms

RESULTS = Path(__file__).parent / "results_encryption.csv"
CHATCRYPTO_JS = Path(__file__).parent.parent / "client" / "chatcrypto.js"
PASSPHRASE = "benchmark-passphrase"
SALT = b"teamchat-chatcrypto-v1"   # must match chatcrypto.js
ROUNDS = 10000
WARMUP = 5


def derive_keys(passphrase):
    master = hashlib.pbkdf2_hmac("sha256", passphrase.encode(), SALT, ROUNDS, dklen=32)
    return (hmac.new(master, b"chatcrypto-enc", hashlib.sha256).digest(),
            hmac.new(master, b"chatcrypto-mac", hashlib.sha256).digest())


def chacha20(key, nonce, data):
    # `cryptography` wants a 16-byte value: 4-byte little-endian counter (=1) + 12-byte nonce
    full_nonce = (1).to_bytes(4, "little") + nonce
    return Cipher(algorithms.ChaCha20(key, full_nonce), mode=None).encryptor().update(data)


def make_cipher(mode):
    """Return (encrypt, decrypt). encrypt(text) -> (body, nonce); decrypt(body, nonce) -> text."""
    if mode == "none":
        return (lambda text: (text, None)), (lambda body, nonce: body)
    enc_key, mac_key = derive_keys(PASSPHRASE)

    def enc(text):
        nonce = os.urandom(12)
        cipher = chacha20(enc_key, nonce, text.encode())
        tag = hmac.new(mac_key, nonce + cipher, hashlib.sha256).digest()
        return (base64.b64encode(cipher + tag).decode(), base64.b64encode(nonce).decode())

    def dec(body, nonce_b64):
        raw, nonce = base64.b64decode(body), base64.b64decode(nonce_b64)
        cipher, tag = raw[:-32], raw[-32:]
        if not hmac.compare_digest(tag, hmac.new(mac_key, nonce + cipher, hashlib.sha256).digest()):
            raise ValueError("Wrong passphrase or message was changed")
        return chacha20(enc_key, nonce, cipher).decode()
    return enc, dec


async def measure(host, n, size, enc, dec, encrypted):
    plain = "x" * size
    lat, body_bytes = [], 0
    async with websockets.connect(f"ws://{host}/ws/enc_a") as a, \
               websockets.connect(f"ws://{host}/ws/enc_b") as b:
        for i in range(n + WARMUP):
            mid = str(uuid.uuid4())
            t0 = time.perf_counter()
            body, nonce = enc(plain)                      # sender encrypts
            body_bytes = len(body.encode("utf-8")) + (len(nonce) if nonce else 0)
            msg = {"type": "msg", "id": mid, "to": "enc_b", "body": body,
                   "ts": int(time.time() * 1000)}
            if encrypted:
                msg.update(enc=True, nonce=nonce)         # same envelope as the real client
            await a.send(json.dumps(msg))

            async def receive():
                while True:
                    m = json.loads(await b.recv())
                    if m.get("type") == "msg" and m["id"] == mid:
                        assert dec(m["body"], m.get("nonce")) == plain   # receiver decrypts
                        return time.perf_counter()

            async def get_ack():
                while True:
                    m = json.loads(await a.recv())
                    if m.get("type") == "ack" and m["id"] == mid:
                        return

            t1, _ = await asyncio.wait_for(asyncio.gather(receive(), get_ack()), 5)
            if i >= WARMUP:
                lat.append((t1 - t0) * 1000)
    return lat, body_bytes


def js_timing(size, n=200):
    """Time the real client code (client/chatcrypto.js) in Node: ms per encrypt+decrypt."""
    node = shutil.which("node")
    if not node or not CHATCRYPTO_JS.exists():
        print("--js-timing skipped: Node.js or client/chatcrypto.js not found")
        return None
    script = f"""
      require({json.dumps(str(CHATCRYPTO_JS))});
      const C = globalThis.ChatCrypto, p = 'x'.repeat({size}), pass = 'benchmark-passphrase';
      C.encrypt(p, pass);                                   // derive the key once (like the client)
      const t0 = process.hrtime.bigint();
      for (let i = 0; i < {n}; i++) {{ const e = C.encrypt(p, pass); C.decrypt(e.body, e.nonce, pass); }}
      console.log(Number(process.hrtime.bigint() - t0) / 1e6 / {n});
    """
    out = subprocess.run([node, "-e", script], capture_output=True, text=True, timeout=120)
    return round(float(out.stdout.strip()), 3) if out.returncode == 0 else None


async def main(args):
    rows = []
    for mode in ("none", "chacha20-hmac"):
        enc, dec = make_cipher(mode)
        lat, body_bytes = await measure(args.host, args.n, args.size, enc, dec, mode != "none")
        lat.sort()
        row = {"mode": mode, "n": args.n, "plain_bytes": args.size,
               "body_bytes": body_bytes,
               "mean_ms": round(statistics.mean(lat), 2),
               "median_ms": round(statistics.median(lat), 2),
               "p95_ms": round(lat[int(0.95 * (len(lat) - 1))], 2)}
        print(row)
        rows.append(row)
    print(f"size overhead: {rows[1]['body_bytes'] - rows[0]['body_bytes']} bytes "
          f"({rows[1]['body_bytes'] / rows[0]['body_bytes']:.2f}x), body + nonce")
    if args.js_timing:
        ms = js_timing(args.size)
        if ms is not None:
            print(f"chatcrypto.js in Node: {ms} ms per encrypt+decrypt ({args.size}-byte message)")
    new_file = not RESULTS.exists()
    with open(RESULTS, "a", newline="") as f:
        w = csv.DictWriter(f, fieldnames=rows[0].keys())
        if new_file:
            w.writeheader()
        w.writerows(rows)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--host", default="127.0.0.1:8000")
    p.add_argument("--n", type=int, default=300)
    p.add_argument("--size", type=int, default=100, help="plain body size in bytes")
    p.add_argument("--js-timing", action="store_true",
                   help="also time client/chatcrypto.js with Node (optional)")
    asyncio.run(main(p.parse_args()))
