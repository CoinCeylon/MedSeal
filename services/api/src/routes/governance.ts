// SPDX-License-Identifier: Apache-2.0
// Registry governance: build ONE unsigned tx, collect partial witnesses from governors, merge, submit.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { jwtVerify } from 'jose';
import { z } from 'zod';
import { buildRegistryUpdate, deserializeAddress } from '../../../../packages/sdk-cardano/src/index.js';
import type { RegistryAction } from '../../../../packages/shared/src/index.js';
import { ctx, provider } from '../chain.js';
import { q } from '../db.js';
import { env } from '../env.js';
import { E } from '../errors.js';
import { loadRegistry } from '../repo.js';
import { mergeWitnesses } from '../witness.js';

/** Governors are NOT a signer role: they are the vkhs in RegistryDatum.governors. */
async function requireGovernor(req: FastifyRequest): Promise<string> {
  const h = req.headers.authorization;
  if (!h?.startsWith('Bearer ')) throw E.unauthorized();
  try {
    const { payload } = await jwtVerify(h.slice(7), new TextEncoder().encode(env.JWT_SECRET), { audience: 'medseal-governance' });
    const vkh = String(payload.sub);
    if (!(await loadRegistry()).governors.includes(vkh)) throw E.forbidden('Not a governor');
    return vkh;
  } catch (e) { throw e instanceof Error && 'status' in e ? e : E.unauthorized(); }
}

const Signer = z.object({ vkh: z.string().regex(/^[0-9a-f]{56}$/), vk: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
  role: z.enum(['Manufacturer', 'Importer', 'Regulator', 'Customs', 'Lab', 'Relayer']), orgId: z.string().regex(/^[0-9a-f]{64}$/),
  activeFrom: z.number().int(), revokedAt: z.null(), revokedReason: z.null() });
const Action = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('AddSigner'), entry: Signer }),
  z.object({ kind: z.literal('RevokeSigner'), vkh: z.string().regex(/^[0-9a-f]{56}$/), reason: z.enum(['Rotated', 'Retired', 'Compromised']) }),
  z.object({ kind: z.literal('RotateKey'), old: z.string().regex(/^[0-9a-f]{56}$/), newEntry: Signer }),
  z.object({ kind: z.literal('UpdateGovernance'), governors: z.array(z.string().regex(/^[0-9a-f]{56}$/)).min(1), threshold: z.number().int().min(1) }),
  z.object({ kind: z.literal('UpdateConfig'), relayerThreshold: z.number().int().min(1), midnightContract: z.string().regex(/^[0-9a-f]{64}$/) }),
]);

async function expireProposals() {
  await q(`UPDATE governance_proposals SET status='expired' WHERE status='collecting' AND expires_at <= now()`);
}

export async function governanceRoutes(app: FastifyInstance) {
  app.get('/v1/governance/proposals', async () => {
    await expireProposals();
    return { items: await q(`SELECT p.id, p.action, p.base_nonce, p.status, p.required_signers, p.created_at, p.expires_at, p.tx_hash,
       array_remove(array_agg(w.governor_vkh), NULL) AS signed_by FROM governance_proposals p
       LEFT JOIN governance_witnesses w ON w.proposal_id=p.id GROUP BY p.id ORDER BY p.id DESC`) };
  });

  app.post('/v1/governance/proposals', async (req) => {
    const me = await requireGovernor(req);
    const b = z.object({ action: Action, signingGovernors: z.array(z.string().regex(/^[0-9a-f]{56}$/)).min(1),
      wallet: z.object({ changeAddress: z.string(), utxos: z.array(z.any()), collateral: z.array(z.any()) }) }).parse(req.body);
    const reg = await loadRegistry();
    if (b.signingGovernors.length < reg.threshold) throw E.badRequest('BELOW_THRESHOLD', `Need ${reg.threshold} governors`);
    if (!b.signingGovernors.every((g) => reg.governors.includes(g))) throw E.badRequest('NOT_GOVERNOR', 'Unknown governor in list');
    const w = { getUtxos: async () => b.wallet.utxos, getCollateral: async () => b.wallet.collateral,
      getChangeAddress: async () => b.wallet.changeAddress, signTx: async () => '', submitTx: async () => '' };
    const { unsigned } = await buildRegistryUpdate(ctx, w, b.action as RegistryAction, b.signingGovernors);
    const [p] = await q(`INSERT INTO governance_proposals(action, base_nonce, unsigned_tx, required_signers, created_by, expires_at)
      VALUES ($1,$2,$3,$4,$5, now() + interval '5 minutes') RETURNING id`, [JSON.stringify(b.action), reg.nonce, unsigned, b.signingGovernors, me]);
    return { id: p.id, unsignedTx: unsigned, note: 'Every listed governor must sign within 5 minutes (tx validity window).' };
  });

  app.post('/v1/governance/proposals/:id/witnesses', async (req) => {
    const me = await requireGovernor(req);
    const { id } = z.object({ id: z.coerce.number().int() }).parse(req.params);
    const { witnessCbor } = z.object({ witnessCbor: z.string().regex(/^[0-9a-f]+$/) }).parse(req.body);
    await expireProposals();
    const [p] = await q(`SELECT * FROM governance_proposals WHERE id=$1 AND status='collecting' AND expires_at > now()`, [id]);
    if (!p) throw E.conflict('PROPOSAL_CLOSED', 'Proposal expired, submitted or unknown');
    if (!p.required_signers.includes(me)) throw E.forbidden('You are not a required signer of this proposal');
    await q(`INSERT INTO governance_witnesses VALUES ($1,$2,$3) ON CONFLICT (proposal_id, governor_vkh) DO UPDATE SET witness_cbor=$3`, [id, me, witnessCbor]);
    const ws = await q(`SELECT witness_cbor FROM governance_witnesses WHERE proposal_id=$1`, [id]);
    if (ws.length < p.required_signers.length) return { status: 'collecting', have: ws.length, need: p.required_signers.length };
    const signed = mergeWitnesses(p.unsigned_tx, ws.map((x) => x.witness_cbor));
    const txHash = await provider.submitTx(signed);
    await q(`UPDATE governance_proposals SET status='submitted', tx_hash=$2 WHERE id=$1`, [id, txHash]);
    return { status: 'submitted', txHash };
  });
}
export { deserializeAddress };
