// SPDX-License-Identifier: Apache-2.0
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { encodeQrCompact, encodeQrUrl, isValidGtin14, normaliseBatchNo } from '../../../../packages/shared/src/index.js';
import { explorerTx } from '../../../../packages/sdk-cardano/src/index.js';
import { ctx } from '../chain.js';
import { q } from '../db.js';
import { E } from '../errors.js';
import { env } from '../env.js';

const ASSET = /^[0-9a-f]{120}$/;   // policy (56) + batch_key (64)

export async function batchView(row: any) {
  const entries = await q(`SELECT e.entry_index, e.entry_type, e.signer_vkh, e.payload, e.doc_hash, e.at, e.tx_hash,
       s.role AS signer_role, s.label AS signer_label, s.org_id AS signer_org
     FROM batch_entries e LEFT JOIN signers s ON s.vkh = e.signer_vkh WHERE e.batch_id=$1 ORDER BY e.entry_index`, [row.id]);
  const [mc] = await q(`SELECT report_count, hospital_count FROM midnight_counts WHERE batch_key=$1`, [row.batch_key]);
  const [dup] = await q(`SELECT record_count FROM batch_duplicates WHERE batch_key=$1`, [row.batch_key]);
  const duplicateCount = Number(dup?.record_count ?? 1);
  const conflict = duplicateCount > 1;
  const conflicts = conflict
    ? await q(`SELECT mint_tx_hash FROM batches WHERE batch_key=$1 ORDER BY id`, [row.batch_key])
    : [];
  const [org] = await q(`SELECT display_name, canonical_id FROM organisations WHERE org_id=$1`, [row.claimed_mfr_org]);
  const [prod] = await q(`SELECT generic_name, brand_name, strength, dosage_form FROM products WHERE gtin=$1`, [row.gtin]);
  const [reg] = await q(`SELECT tx_hash, output_index, datum_hash, nonce FROM registry_versions ORDER BY nonce DESC LIMIT 1`);
  // A second on-chain record for the same batch key is RED R0 even before the indexer recolours the row.
  // Fail-safe: if reconciliation found that this row disagrees with the chain, never serve GREEN from it.
  const hold = !conflict && row.integrity_status === 'mismatch' && row.colour === 'GREEN';
  const stored = Array.isArray(row.colour_reasons) ? row.colour_reasons : [];
  return {
    assetId: row.asset_id, policyId: row.policy_id, batchKey: row.batch_key,
    gtin: row.gtin, batchNo: row.batch_no, product: prod ?? null,
    claimedMfrOrg: row.claimed_mfr_org, claimedMfrName: org?.display_name ?? null,
    quantity: row.quantity, expiry: row.expiry.toISOString(), importerVkh: row.importer_vkh,
    colour: hold ? 'GREY' : conflict ? 'RED' : row.colour,
    rule: hold ? 'U' : conflict ? 'R0' : row.colour_rule,
    reasons: hold ? [{ rule: 'U', colour: 'GREY', code: 'INTEGRITY_HOLD', message: 'Server data is being re-checked against the blockchain' }]
      : conflict ? [{ rule: 'R0', colour: 'RED', code: 'CONFLICTING_RECORDS', message: 'Conflicting records: do not use' },
        ...stored.filter((r: { rule?: string }) => r.rule !== 'R0')] : stored,
    missing: row.missing_checks,
    aiRisk: row.ai_risk, duplicateCount, conflictingRecords: conflicts.map((r) => r.mint_tx_hash),
    // Midnight counts are SERVER-REPORTED (mirrored by our watcher); the alert itself is proven by the
    // on-chain Alert entry (2-of-3 relayer signatures checked by the validator).
    midnight: { reportCount: mc?.report_count ?? 0, hospitalCount: mc?.hospital_count ?? 0, source: 'server-reported' },
    // Everything a client needs to check this answer against the chain WITHOUT trusting us.
    proof: {
      policyId: row.policy_id, registryPolicy: ctx.registry.hash,
      utxo: { txHash: row.utxo_tx_hash, outputIndex: row.utxo_index },
      datumHash: row.datum_hash ?? null, datumCbor: row.datum_cbor ?? null,
      registryUtxo: reg ? { txHash: reg.tx_hash, outputIndex: reg.output_index } : null,
      registryDatumHash: reg?.datum_hash ?? null, registryNonce: reg?.nonce ?? null,
      integrity: row.integrity_status ?? 'unchecked', integrityCheckedAt: row.integrity_checked_at?.toISOString?.() ?? null,
      explorer: { record: explorerTx('preprod', row.utxo_tx_hash), mint: explorerTx('preprod', row.mint_tx_hash) },
      howToVerify: 'Read this UTxO from Koios, Blockfrost or your own node; blake2b-256(datum bytes) must equal datumHash; '
        + 'recompute the colour with @medseal/shared computeColour. Or run packages/sdk-cardano/scripts/verify-batch.ts.',
    },
    utxo: { txHash: row.utxo_tx_hash, outputIndex: row.utxo_index },
    mintTxHash: row.mint_tx_hash, createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(),
    entries: entries.map((e) => ({ index: e.entry_index, type: e.entry_type, signerVkh: e.signer_vkh,
      signerRole: e.signer_role, signerLabel: e.signer_label, signerOrg: e.signer_org,
      payload: e.payload, docHash: e.doc_hash, at: e.at.toISOString(), txHash: e.tx_hash, explorer: explorerTx('preprod', e.tx_hash) })),
    qr: { url: encodeQrUrl({ network: 'preprod', policyId: row.policy_id, assetName: row.batch_key }, env.PUBLIC_BASE_URL),
          compact: encodeQrCompact({ network: 'preprod', policyId: row.policy_id, assetName: row.batch_key }) },
  };
}

export async function batchRoutes(app: FastifyInstance) {
  app.get('/v1/batches', async (req) => {
    const p = z.object({ colour: z.enum(['GREEN', 'AMBER', 'RED', 'GREY']).optional(), gtin: z.string().regex(/^\d{14}$/).optional(),
      mfrOrg: z.string().regex(/^[0-9a-f]{64}$/).optional(), missing: z.string().optional(),
      limit: z.coerce.number().int().min(1).max(200).default(50), cursor: z.coerce.number().int().optional() }).parse(req.query);
    const rows = await q(`SELECT b.id, b.asset_id, b.gtin, b.batch_no, b.colour, b.colour_rule, b.missing_checks, b.expiry, b.ai_risk,
        b.updated_at, b.integrity_status, d.record_count
      FROM batches b JOIN batch_duplicates d ON d.batch_key = b.batch_key
      WHERE ($1::colour IS NULL OR b.colour=$1) AND ($2::text IS NULL OR b.gtin=$2)
        AND ($3::text IS NULL OR b.claimed_mfr_org=$3) AND ($4::text IS NULL OR $4 = ANY(b.missing_checks))
        AND ($5::bigint IS NULL OR b.id < $5) ORDER BY b.id DESC LIMIT $6`,
      [p.colour ?? null, p.gtin ?? null, p.mfrOrg ?? null, p.missing ?? null, p.cursor ?? null, p.limit]);
    const conflict = (r: any) => Number(r.record_count) > 1;
    const hold = (r: any) => !conflict(r) && r.integrity_status === 'mismatch' && r.colour === 'GREEN';
    return { items: rows.map((r) => ({ assetId: r.asset_id, gtin: r.gtin, batchNo: r.batch_no,
      colour: conflict(r) ? 'RED' : hold(r) ? 'GREY' : r.colour,
      rule: conflict(r) ? 'R0' : hold(r) ? 'U' : r.colour_rule,
      missing: r.missing_checks, expiry: r.expiry.toISOString(), aiRisk: r.ai_risk,
      integrity: r.integrity_status })),
      nextCursor: rows.length === p.limit ? rows.at(-1)!.id : null };
  });

  // manual entry fallback (label damaged / no QR): GTIN + batch number -> 0..n records (one per claimed manufacturer)
  app.get('/v1/batches/lookup', async (req) => {
    const p = z.object({ gtin: z.string(), batchNo: z.string().min(1).max(20) }).parse(req.query);
    if (!isValidGtin14(p.gtin)) throw E.badRequest('GTIN_INVALID', 'GTIN-14 check digit is wrong');
    const rows = await q(`SELECT * FROM batches WHERE gtin=$1 AND batch_no=$2 ORDER BY id`, [p.gtin, normaliseBatchNo(p.batchNo)]);
    return { items: await Promise.all(rows.map(batchView)) };
  });

  app.get('/v1/batches/:assetId', async (req) => {
    const { assetId } = z.object({ assetId: z.string().regex(ASSET) }).parse(req.params);
    const rows = await q(`SELECT * FROM batches WHERE asset_id=$1 ORDER BY id`, [assetId]);
    if (rows.length === 0) throw E.notFound('BATCH_NOT_FOUND', 'No MedSeal record for this code');
    return batchView(rows[0]);
  });
}
