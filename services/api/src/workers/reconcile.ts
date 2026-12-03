// SPDX-License-Identifier: Apache-2.0
// Reconciliation: the answer to "what if someone edits the database?". Every record the DB holds
// is re-read from INDEPENDENT providers (Koios / own node, not the indexer's Blockfrost key),
// re-decoded and re-coloured, and compared field by field with the DB. On any difference:
// record an incident, mark the row (the API then refuses to serve GREEN from it), alert ops,
// rebuild the row from chain bytes, and re-check.
import {
  providersFromConfig, verifyBatchOnChain, type ChainProvider, type ChainVerification, type Pins,
} from '../../../../packages/sdk-cardano/src/index.js';
import type { BatchDatum } from '../../../../packages/shared/src/index.js';
import { verifyAuditChain } from '../audit.js';
import { ctx } from '../chain.js';
import { q } from '../db.js';
import { env } from '../env.js';
import { loadBatchDatum, recolour } from '../repo.js';
import { rebuildBatchFromChain } from './cardanoIndexer.js';

export const pins = (): Pins => ({ sealPolicy: ctx.seal.hash, registryPolicy: ctx.registry.hash, network: 'preprod' });

export async function alert(kind: string, details: object) {
  if (!env.ALERT_WEBHOOK_URL) return;
  try {
    await fetch(env.ALERT_WEBHOOK_URL, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: 'medseal-reconcile', kind, at: new Date().toISOString(), ...details }) });
  } catch (e) { console.error('[alert] webhook failed', e); }
}

const canon = (x: unknown): unknown => Array.isArray(x) ? x.map(canon)
  : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, canon(v)])) : x;
const same = (a: unknown, b: unknown) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));

export interface Diff { field: string; db: unknown; chain: unknown }

/** Pure comparison of what the DB claims with what the chain proves. */
export function compare(row: any, dbDatum: BatchDatum, c: ChainVerification): Diff[] {
  const d: Diff[] = [];
  if (row.utxo_tx_hash !== c.utxo!.txHash || row.utxo_index !== c.utxo!.outputIndex)
    d.push({ field: 'utxo', db: `${row.utxo_tx_hash}#${row.utxo_index}`, chain: `${c.utxo!.txHash}#${c.utxo!.outputIndex}` });
  if (row.datum_hash !== c.datumHash) d.push({ field: 'datum_hash', db: row.datum_hash, chain: c.datumHash });
  if (!same(dbDatum, c.batch)) d.push({ field: 'entries/header', db: dbDatum.entries.length, chain: c.batch!.entries.length });
  const chainColour = c.colour!.colour;
  const ok = row.colour === chainColour || (row.colour_rule === 'A4' && chainColour === 'GREEN');
  if (!ok) d.push({ field: 'colour', db: `${row.colour}/${row.colour_rule}`, chain: `${chainColour}/${c.colour!.rule}` });
  return d;
}

export async function reconcileBatch(row: any, providers: ChainProvider[], now = Date.now()) {
  const c = await verifyBatchOnChain(row.batch_key, providers, pins(), { now, colourConfig: { aiEnabled: false } });
  if (!c.ok) {
    if (c.failure === 'NOT_FOUND') {      // the DB has a record that does not exist on chain: injected row
      await incident('MISSING_ON_CHAIN', row.asset_id, { colour: row.colour }, null, 'alert-only');
      await q(`UPDATE batches SET integrity_status='mismatch', integrity_checked_at=now() WHERE id=$1`, [row.id]);
      return { status: 'mismatch' as const, diffs: [{ field: 'existence', db: 'present', chain: 'absent' }] };
    }
    return { status: 'skipped' as const, reason: c.failure };   // providers down / disagree: change nothing
  }
  const { datum } = await loadBatchDatum(row.id);
  const diffs = compare(row, datum, c);
  if (diffs.length === 0) {
    await q(`UPDATE batches SET integrity_status='verified', integrity_checked_at=now() WHERE id=$1`, [row.id]);
    return { status: 'verified' as const, diffs };
  }
  await q(`UPDATE batches SET integrity_status='mismatch', integrity_checked_at=now() WHERE id=$1`, [row.id]);
  await incident(diffs.some((x) => x.field === 'colour') ? 'COLOUR_MISMATCH' : 'DATUM_MISMATCH', row.asset_id,
    Object.fromEntries(diffs.map((x) => [x.field, x.db])), Object.fromEntries(diffs.map((x) => [x.field, x.chain])), 'rebuilt-from-chain');
  await rebuildBatchFromChain(row.asset_id, c.utxo!, c.datumCbor!);
  await recolour(row.id);
  const [fixed] = await q(`SELECT * FROM batches WHERE id=$1`, [row.id]);
  const again = compare(fixed, (await loadBatchDatum(row.id)).datum, c);
  if (again.length === 0) await q(`UPDATE batches SET integrity_status='verified', integrity_checked_at=now() WHERE id=$1`, [row.id]);
  return { status: 'repaired' as const, diffs, remaining: again };
}

async function incident(kind: string, assetId: string | null, db: unknown, chain: unknown, action: string) {
  await q(`INSERT INTO integrity_incidents(kind, asset_id, db_value, chain_value, action) VALUES ($1,$2,$3,$4,$5)`,
    [kind, assetId, JSON.stringify(db), JSON.stringify(chain), action]);
  await alert(kind, { assetId, db, chain, action });
}

export async function reconcileAll(providers = providersFromConfig(env.RECONCILE_PROVIDERS), now = Date.now()) {
  const out = { verified: 0, repaired: 0, mismatch: 0, skipped: 0 };
  for (const row of await q(`SELECT * FROM batches ORDER BY integrity_checked_at NULLS FIRST, id LIMIT 500`)) {
    const r = await reconcileBatch(row, providers, now);
    out[r.status]++;
  }
  const a = await verifyAuditChain();
  if (!a.ok) await incident('AUDIT_CHAIN_BROKEN', null, { brokenAt: a.brokenAt }, null, 'alert-only');
  const [anchor] = await q(`SELECT a.seq, a.head, l.hash FROM audit_anchors a JOIN audit_log l USING (seq) ORDER BY a.seq DESC LIMIT 1`);
  if (anchor && anchor.head !== anchor.hash) await incident('ANCHOR_MISMATCH', null, { seq: anchor.seq, db: anchor.hash }, { head: anchor.head }, 'alert-only');
  return { ...out, auditOk: a.ok };
}
