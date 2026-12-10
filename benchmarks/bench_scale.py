"""Scalability: latency with N simultaneous clients (each sends to the next one in a ring).
Usage (server running): py -m benchmarks.bench_scale --clients 1 2 4 10 --n 50 --size 100"""
import argparse
import asyncio
import csv
import json
import statistics
import time
import uuid
from pathlib import Path

import websockets

RESULTS = Path(__file__).parent / "results_scale.csv"


async def run_client(i, total, host, n, body, sent_at, lat, ready, go):
    me, nxt = f"scale_{i}", f"scale_{(i + 1) % total}"
    async with websockets.connect(f"ws://{host}/ws/{me}") as ws:
        acks = {}

        async def reader():
            async for raw in ws:
                m = json.loads(raw)
                if m.get("type") == "ack" and m["id"] in acks:
                    acks[m["id"]].set()
                elif m.get("type") == "msg" and m["id"] in sent_at:
                    lat.append((time.perf_counter() - sent_at[m["id"]]) * 1000)

        task = asyncio.create_task(reader())
        ready.append(1)
        await go.wait()
        for _ in range(n):
            mid = str(uuid.uuid4())
            acks[mid] = asyncio.Event()
            sent_at[mid] = time.perf_counter()
            await ws.send(json.dumps({"type": "msg", "id": mid, "to": nxt, "body": body,
                                      "ts": int(time.time() * 1000)}))
            await asyncio.wait_for(acks[mid].wait(), 10)
        await asyncio.sleep(0.5)  # let the last deliveries arrive
        task.cancel()


async def main(args):
    body = "x" * args.size
    for total in args.clients:
        sent_at, lat, ready = {}, [], []
        go = asyncio.Event()
        tasks = [asyncio.create_task(run_client(i, total, args.host, args.n, body,
                                                sent_at, lat, ready, go))
                 for i in range(total)]
        while len(ready) < total:
            await asyncio.sleep(0.05)
        t0 = time.perf_counter()
        go.set()
        await asyncio.gather(*tasks)
        elapsed = time.perf_counter() - t0 - 0.5  # remove the fixed wait for last deliveries
        lat.sort()
        row = {"clients": total, "n_per_client": args.n, "size": args.size,
               "mean_ms": round(statistics.mean(lat), 2),
               "median_ms": round(statistics.median(lat), 2),
               "p95_ms": round(lat[int(0.95 * (len(lat) - 1))], 2),
               "total_msg_s": round(total * args.n / elapsed, 1)}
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
    p.add_argument("--clients", type=int, nargs="+", default=[1, 2, 4, 10])
    p.add_argument("--n", type=int, default=50, help="messages per client")
    p.add_argument("--size", type=int, default=100)
    asyncio.run(main(p.parse_args()))