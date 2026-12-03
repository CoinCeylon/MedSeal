"""Per-batch features over a sliding window (computed hourly by the AI worker).
SPDX-License-Identifier: Apache-2.0"""
import numpy as np
import pandas as pd

FEATURES = ["scans_3d", "scan_ratio_3d_vs_base", "districts_3d", "new_districts_3d",
            "cum_scans_over_qty", "mismatch_rate_3d"]

def batch_features(df: pd.DataFrame, now_day: int) -> pd.DataFrame:
    recent = df[df.day > now_day - 3]
    base = df[(df.day <= now_day - 3) & (df.day > now_day - 17)]
    g = lambda x: x.groupby("batch")
    out = pd.DataFrame(index=sorted(df.batch.unique()))
    out["scans_3d"] = g(recent).scans.sum()
    base_daily = (g(base).scans.sum() / 14).reindex(out.index).fillna(0.0)   # no history => baseline 0
    out["scan_ratio_3d_vs_base"] = (out.scans_3d / 3) / (base_daily + 1)
    out["districts_3d"] = g(recent).district.nunique()
    seen = base.groupby("batch").district.apply(set)
    rec = recent.groupby("batch").district.apply(set)
    out["new_districts_3d"] = [len(rec.get(b, set()) - seen.get(b, set())) for b in out.index]
    qty = g(df).quantity.first()
    out["cum_scans_over_qty"] = g(df).scans.sum() / qty
    out["mismatch_rate_3d"] = g(recent).mismatches.sum() / (out.scans_3d + 1)
    return out.fillna(0.0)[FEATURES]
