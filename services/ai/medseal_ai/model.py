"""Advisory risk model: IsolationForest + hard guard-rails, mapped to a 0..1 risk.
SPDX-License-Identifier: Apache-2.0
The output is ADVISORY. It can only turn GREEN into AMBER (rule A4); it never
creates or clears RED and never writes on-chain."""
from dataclasses import dataclass
import numpy as np
from sklearn.ensemble import IsolationForest
from .features import FEATURES

MODEL_VERSION = "iso-forest-1.0"

GUARDS = [  # (feature, threshold, human factor) - explainable triggers
    ("cum_scans_over_qty", 1.0, "more scans than units shipped"),
    ("new_districts_3d", 6, "scanned in many new districts at once"),
    ("scan_ratio_3d_vs_base", 8, "sudden scan spike"),
    ("mismatch_rate_3d", 0.2, "label does not match sealed data"),
]

@dataclass
class RiskModel:
    forest: IsolationForest
    lo: float
    hi: float

    @staticmethod
    def train(X, seed=0):
        f = IsolationForest(n_estimators=200, contamination="auto", random_state=seed).fit(X[FEATURES])
        s = -f.score_samples(X[FEATURES])           # higher = more anomalous
        return RiskModel(f, float(np.percentile(s, 50)), float(np.percentile(s, 99.5)))

    def score(self, X):
        s = -self.forest.score_samples(X[FEATURES])
        risk = np.clip((s - self.lo) / (self.hi - self.lo), 0, 1)
        factors = []
        for i, (_, row) in enumerate(X.iterrows()):
            fs = [msg for (k, t, msg) in GUARDS if row[k] >= t]
            if fs:
                risk[i] = max(risk[i], 0.85)          # guard-rail hit => at least AMBER-level advisory
            factors.append(fs or ["statistical outlier"] if risk[i] >= 0.8 else fs)
        return risk, factors
