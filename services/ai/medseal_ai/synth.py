"""Synthetic scan telemetry for the demo and for training (no real data needed).
SPDX-License-Identifier: Apache-2.0

Normal batch: scans follow its distribution plan (2-4 districts, ~Poisson per day,
total scans <= quantity). Injected anomalies (label = 1):
  clone_spread : a copied QR scanned in many districts at once (fake boxes)
  overscan     : more scans than units shipped
  burst        : sudden 10x spike in one district (diversion / panic)
  mismatch     : many label-check mismatches (OCR) on scans of the batch
"""
import numpy as np
import pandas as pd

DISTRICTS = ["CO","GQ","KT","KY","MT","NE","GL","MH","HB","JA","KN","MB","VA","MU","BC",
             "AM","TC","KG","PX","AD","PO","BD","MJ","RP","KE"]

def make_batches(n=600, anomaly_rate=0.08, days=30, seed=7):
    rng = np.random.default_rng(seed)
    rows = []
    for b in range(n):
        qty = int(rng.choice([500, 1000, 5000, 20000]))
        home = rng.choice(DISTRICTS, size=rng.integers(2, 5), replace=False)
        base = qty / (days * 40)                       # ~2.5% of units scanned per day at peak
        kind = None
        if rng.random() < anomaly_rate:
            kind = rng.choice(["clone_spread", "overscan", "burst", "mismatch"])
        for d in range(days):
            for dist in home:
                lam = base * rng.uniform(0.5, 1.5)
                k = rng.poisson(lam)
                if k:
                    rows.append((b, qty, d, dist, k, rng.binomial(k, 0.01)))
            if kind and d >= days - 3:
                if kind == "clone_spread":
                    for dist in rng.choice(DISTRICTS, size=12, replace=False):
                        rows.append((b, qty, d, dist, int(rng.poisson(base * 2) + 1), 0))
                elif kind == "overscan":
                    rows.append((b, qty, d, home[0], int(qty * 0.5), 0))
                elif kind == "burst":
                    rows.append((b, qty, d, home[0], int(base * 15 + 10), 0))
                elif kind == "mismatch":
                    k = int(base * 2 + 5)
                    rows.append((b, qty, d, home[0], k, int(k * 0.6)))
        rows.append((b, qty, -1, "__label__", 1 if kind else 0, 0))
    df = pd.DataFrame(rows, columns=["batch", "quantity", "day", "district", "scans", "mismatches"])
    labels = df[df.district == "__label__"][["batch", "scans"]].rename(columns={"scans": "label"})
    return df[df.district != "__label__"], labels.set_index("batch")["label"]
