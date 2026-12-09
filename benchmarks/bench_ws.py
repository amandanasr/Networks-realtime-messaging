"""Benchmark for Protocol A (WebSocket): latency and throughput.
Usage (server must be running):
  py -m benchmarks.bench_ws --host 127.0.0.1:8000 --n 300 --size 100 --label ws-plain
Results are appended to benchmarks/results.csv."""
import argparse
import asyncio
import csv
import json
import statistics
import time
import uuid
from pathlib import Path

import websockets

RESULTS = Path(__file__).parent / "results.csv"


async def wait_for(ws, type_, mid):
    """Wait for a frame of this type and id; return the arrival time."""
    while True:
        m = json.loads(await ws.recv())
        if m.get("type") == type_ and m.get("id") == mid:
            return time.perf_counter()


async def count_frames(ws, type_, n):
    got = 0
    while got < n:
        if json.loads(await ws.recv()).get("type") == type_:
            got += 1


def make_msg(to, body, mid=None):
    return json.dumps({"type": "msg", "id": mid or str(uuid.uuid4()), "to": to,
                       "body": body, "ts": int(time.time() * 1000)})


async def main(args):
    body = "x" * args.size
    url = f"ws://{args.host}/ws"
    async with websockets.connect(f"{url}/bench_a") as a, \
               websockets.connect(f"{url}/bench_b") as b:
        # Phase 1: latency, one message at a time (send -> receiver gets it)
        for _ in range(5):  # warm-up, not measured
            mid = str(uuid.uuid4())
            await a.send(make_msg("bench_b", body, mid))
            await asyncio.gather(wait_for(a, "ack", mid), wait_for(b, "msg", mid))
        lat = []
        for _ in range(args.n):
            mid = str(uuid.uuid4())
            t0 = time.perf_counter()
            await a.send(make_msg("bench_b", body, mid))
            _, t_recv = await asyncio.wait_for(
                asyncio.gather(wait_for(a, "ack", mid), wait_for(b, "msg", mid)), 5)
            lat.append((t_recv - t0) * 1000)

        # Phase 2: throughput, send everything at once
        t0 = time.perf_counter()
        for _ in range(args.n):
            await a.send(make_msg("bench_b", body))
        await asyncio.wait_for(asyncio.gather(count_frames(a, "ack", args.n),
                                              count_frames(b, "msg", args.n)), 30)
        throughput = args.n / (time.perf_counter() - t0)

    lat.sort()
    row = {"label": args.label, "n": args.n, "size": args.size,
           "mean_ms": round(statistics.mean(lat), 2),
           "median_ms": round(statistics.median(lat), 2),
           "p95_ms": round(lat[int(0.95 * (len(lat) - 1))], 2),
           "throughput_msg_s": round(throughput, 1)}
    print(row)
    new_file = not RESULTS.exists()
    with open(RESULTS, "a", newline="") as f:
        w = csv.DictWriter(f, fieldnames=row.keys())
        if new_file:
            w.writeheader()
        w.writerow(row)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--host", default="127.0.0.1:8000")
    p.add_argument("--n", type=int, default=300)
    p.add_argument("--size", type=int, default=100, help="message body size in bytes")
    p.add_argument("--label", default="ws-plain")
    asyncio.run(main(p.parse_args()))