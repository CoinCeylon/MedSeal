// SPDX-License-Identifier: Apache-2.0
// Cardano indexer: mirrors the registry UTxO and every batch record UTxO into Postgres, then recolours.
// Source of truth stays on-chain; this cache can be dropped and rebuilt at any time (`npm run reindex`).
import { decodeBatchDatum, decodeRegistryDatum, type UTxO } from '../../../../packages/sdk-cardano/src/index.js';
import { datumHashOf, type BatchDatum } from '../../../../packages/shared/src/index.js';
import { REGISTRY_TOKEN_HEX } from '../../../../packages/sdk-cardano/src/index.js';
import { ctx, provider } from '../chain.js';
import { q, tx } from '../db.js';
import { loadRegistry, recolour } from '../repo.js';

const iso = (ms: number | null) => (ms === null ? null : new Date(ms));
const docHashOf = (e: any): string | null => e.docHash ?? e.reportHash ?? e.entryHash ?? e.noteHash ?? null;

export async function syncRegistry() {
  const [u] = await provider.fetchAddressUTxOs(ctx.registry.address, ctx.registry.hash + REGISTRY_TOKEN_HEX);
  if (!u?.output.plutusData) throw new Error('REGISTRY_NOT_FOUND');
  const d = decodeRegistryDatum(u.output.plutusData);
  const [have] = await q(`SELECT 1 FROM registry_versions WHERE nonce=$1`, [d.nonce]);
  if (have) return false;
  const info = await provider.get(`/txs/${u.input.txHash}`);
  await tx(async (c) => {
    await c.query(`INSERT INTO registry_versions(nonce,tx_hash,output_index,governors,threshold,relayer_threshold,midnight_contract,action,datum_cbor,slot,block_time,datum_hash)
      VALUES ($1,$2,$3,$4,$5,$6,$7,NULL,$8,$9,to_timestamp($10),$11)`,
      [d.nonce, u.input.txHash, u.input.outputIndex, d.governors, d.threshold, d.relayerThreshold, d.midnightContract,
       u.output.plutusData, info.slot, info.block_time, datumHashOf(u.output.plutusData!)]);
    for (const s of d.signers)
      await c.query(`INSERT INTO signers(vkh,vk,role,org_id,active_from,revoked_at,revoked_reason,added_in_nonce)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (vkh) DO UPDATE SET revoked_at=EXCLUDED.revoked_at, revoked_reason=EXCLUDED.revoked_reason`,
        [s.vkh, s.vk, s.role, s.orgId, iso(s.activeFrom), iso(s.revokedAt), s.revokedReason, d.nonce]);
    await c.query(`INSERT INTO chain_cursor(source,last_slot,last_tx_hash) VALUES ('cardano_registry',$1,$2)
      ON CONFLICT (source) DO UPDATE SET last_slot=$1, last_tx_hash=$2, updated_at=now()`, [info.slot, u.input.txHash]);
    await c.query(`UPDATE governance_proposals SET status='confirmed' WHERE status='submitted' AND tx_hash=$1`, [u.input.txHash]);
  });
  return true;   // registry changed => every colour may change (revocations, A1)
}

/** tx list of one asset, oldest first: [0] = mint, [k+1] = the tx that appended entry k. */
async function assetTxs(unit: string): Promise<{ tx_hash: string; block_time: number }[]> {
  return provider.get(`/assets/${unit}/transactions?order=asc&count=100`);
}

async function upsertRecord(u: UTxO) {
  const unit = u.output.amount.find((a) => a.unit.startsWith(ctx.seal.hash) && a.unit.length === 120)?.unit;
  if (!unit || !u.output.plutusData) return null;            // reference-script UTxOs have no datum: skip
  const d = decodeBatchDatum(u.output.plutusData);
  if (unit.slice(56) !== d.batchKey) return null;             // validator guarantees this; defensive
  const [same] = await q(`SELECT id FROM batches WHERE utxo_tx_hash=$1 AND utxo_index=$2`, [u.input.txHash, u.input.outputIndex]);
  if (same) return same.id as number;
  const txs = await assetTxs(unit);
  const lovelace = u.output.amount.find((a) => a.unit === 'lovelace')!.quantity;
  return tx(async (c) => {
    // the row whose old UTxO was spent is the one we update; otherwise this is a new (or duplicate) mint
    const live = await c.query(`SELECT id, mint_tx_hash FROM batches WHERE batch_key=$1`, [d.batchKey]);
    let id: number | undefined = live.rows.length === 1 ? live.rows[0].id : undefined;
    if (!id) {
      const used = new Set(live.rows.map((r) => r.mint_tx_hash));
      const mintTx = txs.find((t) => !used.has(t.tx_hash))?.tx_hash ?? u.input.txHash;
      const r = await c.query(`INSERT INTO batches(policy_id,batch_key,mint_tx_hash,gtin,batch_no,claimed_mfr_org,quantity,expiry,importer_vkh,
          utxo_tx_hash,utxo_index,lovelace,colour,colour_rule,colour_reasons,created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'GREY','U','[]',to_timestamp($13)) RETURNING id`,
        [ctx.seal.hash, d.batchKey, mintTx, d.gtin, d.batchNo, d.claimedMfrOrg, d.quantity, new Date(d.expiry), d.importer,
         u.input.txHash, u.input.outputIndex, lovelace, txs[0]?.block_time ?? Date.now() / 1000]);
      id = r.rows[0].id as number;
    }
    const { rows: [{ n }] } = await c.query(`SELECT count(*)::int AS n FROM batch_entries WHERE batch_id=$1`, [id]);
    for (let k = n; k < d.entries.length; k++) {
      const te = d.entries[k]; const e: any = te.entry;
      await c.query(`INSERT INTO batch_entries(batch_id,entry_index,entry_type,signer_vkh,payload,doc_hash,at,tx_hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [id, k, e.type, e.signer ?? null, JSON.stringify(e), docHashOf(e), new Date(te.at), txs[k + 1]?.tx_hash ?? u.input.txHash]);
      if (e.type === 'Alert')
        await c.query(`UPDATE relay_jobs SET status='confirmed', cardano_tx_hash=$3, updated_at=now() WHERE batch_key=$1 AND alert_seq=$2`,
          [d.batchKey, e.alertSeq, txs[k + 1]?.tx_hash ?? u.input.txHash]);
    }
    await c.query(`UPDATE batches SET utxo_tx_hash=$2, utxo_index=$3, lovelace=$4, entry_count=$5, datum_cbor=$6, datum_hash=$7 WHERE id=$1`,
      [id, u.input.txHash, u.input.outputIndex, lovelace, d.entries.length, u.output.plutusData, datumHashOf(u.output.plutusData!)]);
    return id;
  });
}

/**
 * Throw away what the DB believes about one batch and rewrite it from chain bytes that the
 * reconciliation job has just verified with independent providers. Entry tx hashes that cannot
 * be re-derived here are set to the record UTxO tx (the explorer link still proves the datum).
 */
export async function rebuildBatchFromChain(assetId: string, utxo: { txHash: string; outputIndex: number }, datumCbor: string) {
  const d: BatchDatum = decodeBatchDatum(datumCbor);
  return tx(async (c) => {
    const { rows } = await c.query(`SELECT id FROM batches WHERE asset_id=$1 ORDER BY id`, [assetId]);
    if (rows.length !== 1) return null;                       // duplicates are handled by R0, never merged
    const id = rows[0].id as number;
    const old = await c.query(`SELECT entry_index, tx_hash FROM batch_entries WHERE batch_id=$1`, [id]);
    const txOf = new Map(old.rows.map((r) => [r.entry_index as number, r.tx_hash as string]));
    await c.query(`DELETE FROM batch_entries WHERE batch_id=$1`, [id]);
    await c.query(`UPDATE batches SET gtin=$2, batch_no=$3, claimed_mfr_org=$4, quantity=$5, expiry=$6, importer_vkh=$7,
        utxo_tx_hash=$8, utxo_index=$9, entry_count=$10, datum_cbor=$11, datum_hash=$12 WHERE id=$1`,
      [id, d.gtin, d.batchNo, d.claimedMfrOrg, d.quantity, new Date(d.expiry), d.importer, utxo.txHash, utxo.outputIndex,
       d.entries.length, datumCbor, datumHashOf(datumCbor)]);
    for (const [k, te] of d.entries.entries()) {
      const e: any = te.entry;
      await c.query(`INSERT INTO batch_entries(batch_id,entry_index,entry_type,signer_vkh,payload,doc_hash,at,tx_hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [id, k, e.type, e.signer ?? null, JSON.stringify(e), docHashOf(e), new Date(te.at), txOf.get(k) ?? utxo.txHash]);
    }
    return id;
  });
}

export async function syncBatches(forceRecolourAll = false) {
  const utxos = await provider.fetchAddressUTxOs(ctx.seal.address);
  const reg = await loadRegistry();
  const touched = new Set<number>();
  for (const u of utxos) { const id = await upsertRecord(u); if (id) touched.add(id); }
  const ids = forceRecolourAll ? (await q(`SELECT id FROM batches`)).map((r) => r.id as number) : [...touched];
  for (const id of ids) await recolour(id, reg);
  // expiry (R4) changes with time even without a tx: recolour batches that expired since the last run
  for (const r of await q(`SELECT id FROM batches WHERE expiry < now() AND colour <> 'RED'`)) await recolour(r.id, reg);
  await q(`INSERT INTO chain_cursor(source) VALUES ('cardano_batches') ON CONFLICT (source) DO UPDATE SET updated_at=now()`);
}
