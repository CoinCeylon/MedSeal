// SPDX-License-Identifier: Apache-2.0
// Rebuild the decoded on-chain objects from the cache DB and run the shared colour engine.
import { computeColour, type BatchDatum, type ColourResult, type Entry, type RegistryDatum, type SignerEntry }
  from '../../../packages/shared/src/index.js';
import { q } from './db.js';
import { env } from './env.js';
import { E } from './errors.js';

const ms = (d: Date | null) => (d ? d.getTime() : null);

export async function loadRegistry(): Promise<RegistryDatum> {
  const [v] = await q(`SELECT * FROM registry_versions ORDER BY nonce DESC LIMIT 1`);
  if (!v) throw E.unavailable('REGISTRY_NOT_SYNCED', 'The indexer has not mirrored the signer registry yet; retry in a minute');
  const rows = await q(`SELECT * FROM signers`);
  const signers: SignerEntry[] = rows.map((s) => ({ vkh: s.vkh, vk: s.vk, role: s.role, orgId: s.org_id,
    activeFrom: ms(s.active_from)!, revokedAt: ms(s.revoked_at), revokedReason: s.revoked_reason }));
  return { governors: v.governors, threshold: v.threshold, signers, relayerThreshold: v.relayer_threshold,
    midnightContract: v.midnight_contract, nonce: v.nonce };
}

export async function loadBatchDatum(batchId: number): Promise<{ row: any; datum: BatchDatum; dup: number }> {
  const [row] = await q(`SELECT b.*, d.record_count FROM batches b JOIN batch_duplicates d USING (batch_key) WHERE b.id=$1`, [batchId]);
  if (!row) throw new Error('BATCH_NOT_FOUND');
  const entries = await q(`SELECT payload, at FROM batch_entries WHERE batch_id=$1 ORDER BY entry_index`, [batchId]);
  const datum: BatchDatum = { batchKey: row.batch_key, gtin: row.gtin, batchNo: row.batch_no, claimedMfrOrg: row.claimed_mfr_org,
    quantity: row.quantity, expiry: row.expiry.getTime(), importer: row.importer_vkh,
    entries: entries.map((e) => ({ entry: e.payload as Entry, at: e.at.getTime() })) };
  return { row, datum, dup: Number(row.record_count) };
}

/** Recompute and persist the colour of one batch. Called by the indexer and the AI worker. */
export async function recolour(batchId: number, registry?: RegistryDatum): Promise<ColourResult> {
  const reg = registry ?? (await loadRegistry());
  const { datum, dup } = await loadBatchDatum(batchId);
  const [ai] = await q(`SELECT risk, model_version, top_factors FROM ai_risk_scores WHERE batch_key=$1
                        ORDER BY computed_at DESC LIMIT 1`, [datum.batchKey]);
  const r = computeColour({ batch: datum, registry: reg, duplicateCount: dup, now: Date.now(),
    ai: ai ? { risk: ai.risk, modelVersion: ai.model_version, topFactors: ai.top_factors } : null,
    config: { aiEnabled: env.AI_ENABLED } });
  await q(`UPDATE batches SET colour=$2, colour_rule=$3, colour_reasons=$4, missing_checks=$5, ai_risk=$6, updated_at=now() WHERE id=$1`,
    [batchId, r.colour, r.rule, JSON.stringify(r.reasons), r.missing, ai?.risk ?? null]);
  return r;
}
