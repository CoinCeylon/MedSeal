"""MedSeal AI service (FastAPI). ADVISORY ONLY: writes ai_risk_scores / ai_anomalies, never on-chain,
never sets RED, never clears RED/FAIL. The API's colour engine applies rule A4 (GREEN -> AMBER only).
SPDX-License-Identifier: Apache-2.0"""
import json
import os
from pathlib import Path

import joblib
import pandas as pd
import psycopg
from fastapi import FastAPI
from pydantic import BaseModel, Field

from medseal_ai.features import FEATURES, batch_features
from medseal_ai.labstats import cluster_scores
from medseal_ai.model import MODEL_VERSION, RiskModel
from medseal_ai.synth import make_batches

DB = os.environ.get("AI_DATABASE_URL", "postgresql://medseal_ai@db:5432/medseal")   # role with SELECT + INSERT on ai_* only
MODEL_PATH = Path(os.environ.get("AI_MODEL_PATH", "/data/risk-model.joblib"))
app = FastAPI(title="MedSeal AI", version=MODEL_VERSION)

def load_model() -> RiskModel:
    if MODEL_PATH.exists():
        return joblib.load(MODEL_PATH)
    train_df, _ = make_batches(n=800, anomaly_rate=0.0, seed=1)   # demo: synthetic normal traffic only
    m = RiskModel.train(batch_features(train_df, now_day=29))
    MODEL_PATH.parent.mkdir(parents=True, exist_ok=True)
    joblib.dump(m, MODEL_PATH)
    return m

MODEL = load_model()

def kind_of(factors):
    f = " ".join(factors)
    if "more scans than units" in f: return "overscan"
    if "new districts" in f: return "geo_spread"
    if "label does not match" in f: return "label_mismatch_cluster"
    return "scan_spike"

@app.get("/v1/health")
def health():
    return {"status": "ok", "model": MODEL_VERSION, "features": FEATURES}

class FeatureRow(BaseModel):
    batch_key: str = Field(pattern=r"^[0-9a-f]{64}$")
    scans_3d: float; scan_ratio_3d_vs_base: float; districts_3d: float
    new_districts_3d: float; cum_scans_over_qty: float; mismatch_rate_3d: float

@app.post("/v1/score")
def score(rows: list[FeatureRow]):
    X = pd.DataFrame([r.model_dump() for r in rows]).set_index("batch_key")
    risk, factors = MODEL.score(X)
    return [{"batchKey": k, "risk": round(float(r), 4), "topFactors": f, "modelVersion": MODEL_VERSION, "advisory": True}
            for k, r, f in zip(X.index, risk, factors)]

SCAN_SQL = """
SELECT s.batch_key AS batch, b.quantity, (date_trunc('day', s.scanned_hour)::date - (now()::date - 29)) AS day,
       coalesce(s.district_code, '??') AS district, count(*) AS scans,
       count(*) FILTER (WHERE s.label_check = 'mismatch') AS mismatches
FROM scan_events s JOIN (SELECT batch_key, max(quantity) AS quantity FROM batches GROUP BY batch_key) b USING (batch_key)
WHERE s.scanned_hour > now() - interval '30 days' GROUP BY 1,2,3,4"""

LAB_SQL = """
SELECT b.claimed_mfr_org, count(*) FILTER (WHERE e.payload->>'outcome'='Fail'), count(*)
FROM batch_entries e JOIN batches b ON b.id = e.batch_id WHERE e.entry_type='LabResult' GROUP BY 1"""

BURST_SQL = "SELECT batch_key, report_count, hospital_count FROM midnight_counts WHERE report_count >= 10 AND hospital_count <= 1"

@app.post("/v1/jobs/score-all")
def score_all():
    with psycopg.connect(DB) as con, con.cursor() as cur:
        cur.execute(SCAN_SQL)
        df = pd.DataFrame(cur.fetchall(), columns=["batch", "quantity", "day", "district", "scans", "mismatches"])
        n_scored = n_anom = 0
        if not df.empty:
            X = batch_features(df, now_day=29)
            risk, factors = MODEL.score(X)
            for bk, r, f in zip(X.index, risk, factors):
                top = f[:3]
                cur.execute("""INSERT INTO ai_risk_scores(batch_key, model_version, risk, top_factors) VALUES (%s,%s,%s,%s)
                    ON CONFLICT (batch_key, model_version) DO UPDATE SET risk=EXCLUDED.risk, top_factors=EXCLUDED.top_factors, computed_at=now()""",
                    (bk, MODEL_VERSION, float(r), json.dumps(top)))
                n_scored += 1
                if r >= 0.8:
                    cur.execute("""INSERT INTO ai_anomalies(kind, batch_key, score, details, model_version)
                        SELECT %s,%s,%s,%s,%s WHERE NOT EXISTS (SELECT 1 FROM ai_anomalies WHERE batch_key=%s AND status='open')""",
                        (kind_of(top), bk, float(r), json.dumps({"factors": top, "features": X.loc[bk].round(3).to_dict()}), MODEL_VERSION, bk))
                    n_anom += cur.rowcount
        cur.execute(LAB_SQL)
        for org, prob, f, n, p0 in cluster_scores(cur.fetchall()):
            cur.execute("""INSERT INTO ai_anomalies(kind, mfr_org, score, details, model_version)
                SELECT 'lab_fail_cluster', %s, %s, %s, 'beta-binomial-1.0'
                WHERE NOT EXISTS (SELECT 1 FROM ai_anomalies WHERE kind='lab_fail_cluster' AND mfr_org=%s AND status='open')""",
                (org, prob, json.dumps({"fails": f, "tests": n, "nationalRate": round(p0, 4)}), org))
            n_anom += cur.rowcount
        cur.execute(BURST_SQL)   # AI-5: many reports, only one hospital => possible single-site abuse or a local cluster
        for bk, rc, hc in cur.fetchall():
            cur.execute("""INSERT INTO ai_anomalies(kind, batch_key, score, details, model_version)
                SELECT 'report_burst', %s, 0.8, %s, 'rules-1.0'
                WHERE NOT EXISTS (SELECT 1 FROM ai_anomalies WHERE kind='report_burst' AND batch_key=%s AND status='open')""",
                (bk, json.dumps({"reportCount": rc, "hospitalCount": hc}), bk))
            n_anom += cur.rowcount
        con.commit()
    return {"scored": n_scored, "newAnomalies": n_anom, "modelVersion": MODEL_VERSION}
