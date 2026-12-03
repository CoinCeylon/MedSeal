"""AI-2: Beta-binomial screening of lab FAIL clusters per manufacturer (and waiver clusters per importer).
SPDX-License-Identifier: Apache-2.0
Flags an organisation when P(its fail rate > 2 x national rate | data) > 0.95 and it has >= 2 fails."""
from scipy.stats import beta

PRIOR_STRENGTH = 20.0

def cluster_scores(rows, min_fails=2, ratio=2.0, cut=0.95):
    """rows: list of (org_id, fails, tests). Returns [(org_id, prob, fails, tests, national_rate)] flagged."""
    tot_f = sum(r[1] for r in rows); tot_n = sum(r[2] for r in rows)
    if tot_n == 0:
        return []
    p0 = max(tot_f / tot_n, 1e-3)
    a0, b0 = p0 * PRIOR_STRENGTH, (1 - p0) * PRIOR_STRENGTH
    out = []
    for org, f, n in rows:
        prob = 1.0 - beta.cdf(min(ratio * p0, 0.999), a0 + f, b0 + n - f)
        if f >= min_fails and prob > cut:
            out.append((org, float(prob), int(f), int(n), float(p0)))
    return out
