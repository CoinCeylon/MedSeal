// SPDX-License-Identifier: Apache-2.0
// Two-person rule for decisions that make a batch LESS cautious (ClearFail, ClearAlert).
// The validator requires two distinct active Regulator signatures; this flow collects them.
// 1) Regulator A: POST /v1/cosign {assetId, entry, coSigner, wallet} -> unsigned tx listing A and B
// 2) Regulator B: GET /v1/cosign?for=<vkh>, runs checkIntent() locally, signs partially
// 3) each: POST /v1/cosign/:id/witness {witnessCbor}; when all are in, the API merges and submits.
// The API cannot add a signature itself and cannot change the tx body (the hash would change).
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { buildAppend, type UTxO, type WalletLike } from '../../../../packages/sdk-cardano/src/index.js';
import type { Entry } from '../../../../packages/shared/src/index.js';
import { requireRole } from '../auth.js';
import { ctx, provider } from '../chain.js';
import { q } from '../db.js';
import { E } from '../errors.js';
import { mergeWitnesses } from '../witness.js';

const H = (n: number) => z.string().regex(new RegExp(`^[0-9a-f]{${n * 2}}$`));
export const COSIGN_EXPIRY = '9 minutes';
export const COSIGN_NOTE = 'Both regulators must check and sign within the tx validity window (10 minutes).';

export async function cosignRoutes(app: FastifyInstance) {
  app.post('/v1/cosign', async (req) => {
    const me = await requireRole(req, ['Regulator']);
    const b = z.object({
      assetId: z.string().regex(/^[0-9a-f]{120}$/),
      decision: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('ClearFail'), entryIndex: z.number().int().min(0) }),
        z.object({ kind: z.literal('ClearAlert'), entryIndex: z.number().int().min(0) })]),
      docHash: H(32), coSigner: H(28),
      wallet: z.object({ changeAddress: z.string().startsWith('addr_test1'), utxos: z.array(z.any()).min(1), collateral: z.array(z.any()).min(1) }),
    }).parse(req.body);
    if (b.coSigner === me.vkh) throw E.badRequest('SAME_SIGNER', 'The second regulator must be a different key');
    const [co] = await q(`SELECT 1 FROM signers WHERE vkh=$1 AND role='Regulator' AND revoked_at IS NULL AND active_from <= now()`, [b.coSigner]);
    if (!co) throw E.badRequest('COSIGNER_NOT_REGULATOR', 'Co-signer is not an active regulator key');
    const entry = { type: 'Decision', signer: me.vkh, decision: b.decision, docHash: b.docHash } as Exclude<Entry, { type: 'Alert' }>;
    const w: WalletLike = { getUtxos: async () => b.wallet.utxos as UTxO[], getCollateral: async () => b.wallet.collateral as UTxO[],
      getChangeAddress: async () => b.wallet.changeAddress, signTx: async () => '', submitTx: async () => '' };
    const r = await buildAppend(ctx, w, b.assetId.slice(56), entry, [b.coSigner]);
    const [row] = await q(`INSERT INTO cosign_requests(asset_id, entry, unsigned_tx, required_signers, created_by, expires_at)
      VALUES ($1,$2,$3,$4,$5, now() + $6::interval) RETURNING id`,
      [b.assetId, JSON.stringify(entry), r.unsigned, [me.vkh, b.coSigner], me.vkh, COSIGN_EXPIRY]);
    return { id: Number(row.id), unsignedTx: r.unsigned, requiredSigners: [me.vkh, b.coSigner], note: COSIGN_NOTE };
  });

  app.get('/v1/cosign', async (req) => {
    const { for: vkh } = z.object({ for: H(28) }).parse(req.query);
    const items = await q(`SELECT r.id, r.asset_id, r.entry, r.unsigned_tx, r.required_signers, r.created_by, r.expires_at,
        array_remove(array_agg(w.signer_vkh), NULL) AS signed_by
      FROM cosign_requests r LEFT JOIN cosign_witnesses w ON w.request_id = r.id
      WHERE r.status='collecting' AND r.expires_at > now() AND $1 = ANY(r.required_signers)
      GROUP BY r.id ORDER BY r.id DESC`, [vkh]);
    return { items };
  });

  app.post('/v1/cosign/:id/witness', async (req) => {
    const me = await requireRole(req, ['Regulator']);
    const { id } = z.object({ id: z.coerce.number().int() }).parse(req.params);
    const { witnessCbor } = z.object({ witnessCbor: z.string().regex(/^[0-9a-f]+$/) }).parse(req.body);
    const [r] = await q(`SELECT * FROM cosign_requests WHERE id=$1 AND status='collecting' AND expires_at > now()`, [id]);
    if (!r) throw E.conflict('COSIGN_CLOSED', 'Request expired, submitted or unknown');
    if (!r.required_signers.includes(me.vkh)) throw E.forbidden('You are not a required signer of this request');
    await q(`INSERT INTO cosign_witnesses(request_id, signer_vkh, witness_cbor) VALUES ($1,$2,$3)
      ON CONFLICT (request_id, signer_vkh) DO UPDATE SET witness_cbor=$3`, [id, me.vkh, witnessCbor]);
    const ws = await q(`SELECT witness_cbor FROM cosign_witnesses WHERE request_id=$1`, [id]);
    if (ws.length < r.required_signers.length) return { status: 'collecting', have: ws.length, need: r.required_signers.length };
    try {
      const txHash = await provider.submitTx(mergeWitnesses(r.unsigned_tx, ws.map((x) => x.witness_cbor)));
      await q(`UPDATE cosign_requests SET status='submitted', tx_hash=$2 WHERE id=$1`, [id, txHash]);
      return { status: 'submitted', txHash };
    } catch (e) {
      await q(`UPDATE cosign_requests SET status='failed' WHERE id=$1`, [id]);
      throw E.badRequest('TX_REJECTED', 'The node rejected the transaction', String(e));
    }
  });
}
