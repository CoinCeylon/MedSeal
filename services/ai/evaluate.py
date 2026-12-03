"""Train on synthetic data and report precision/recall at the A4 threshold (0.8).
SPDX-License-Identifier: Apache-2.0"""
from sklearn.metrics import precision_score, recall_score, roc_auc_score
from medseal_ai.synth import make_batches
from medseal_ai.features import batch_features
from medseal_ai.model import RiskModel

train_df, _ = make_batches(n=800, anomaly_rate=0.0, seed=1)     # train on normal traffic only
test_df, y = make_batches(n=600, anomaly_rate=0.08, seed=2)
m = RiskModel.train(batch_features(train_df, now_day=29))
Xt = batch_features(test_df, now_day=29)
risk, factors = m.score(Xt)
yt = y.loc[Xt.index].values
pred = (risk >= 0.8).astype(int)
print(f"test batches={len(yt)} anomalies={yt.sum()}")
print(f"ROC-AUC={roc_auc_score(yt, risk):.3f} precision@0.8={precision_score(yt, pred):.3f} recall@0.8={recall_score(yt, pred):.3f}")
print("false positives (normal batches flagged AMBER):", int(((pred == 1) & (yt == 0)).sum()))
