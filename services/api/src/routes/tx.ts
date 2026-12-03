// SPDX-License-Identifier: Apache-2.0
// Unsigned-transaction builders. The browser wallet (CIP-30) signs; the API never holds signer keys.
// Blockfrost keys stay on the server, which is why building happens here and not in the browser.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { buildAppend, buildMintBatch, type UTxO, type WalletLike } from '../../../../packages/sdk-cardano/src/index.js';
import { batchKeyOf, isValidGtin14, normaliseBatchNo, type Entry, type Role } from '../../../../packages/shared/src/index.js';
import { requireRole } from '../auth.js';
import { ctx, provider } from '../chain.js';
import { q } from '../db.js';
import { E } from '../errors.js';
import { loadRegistry } from '../repo.js';

const H = (n: number) => z.string().regex(new RegExp(`^[0-9a-f]{${n * 2}}$`));
const WalletIn = z.object({ changeAddress: z.string().startsWith('addr_test1'),
  utxos: z.array(z.any()).min(1), collateral: z.array(z.any()).min(1) });

/** Adapter: the client sends Mesh-shaped UTxOs from BrowserWallet.getUtxos()/getCollateral(). */
const walletFrom = (w: z.infer<typeof WalletIn>): WalletLike => ({
  getUtxos: async () => w.utxos as UTxO[], getCollateral: async () => w.collateral as UTxO[],
  getChangeAddress: async () => w.changeAddress,
  signTx: async () => { throw new Error('server never signs'); }, submitTx: async () => { throw new Error('use /v1/tx/submit'); },
});

const EntryIn = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ManufacturerAttest'), docHash: H(32) }),
  z.object({ type: z.literal('RegulatorAttest'), docHash: H(32), status: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('Registered'), regNoHash: H(32) }), z.object({ kind: z.literal('Waiver'), worIdHash: H(32) })]) }),
  z.object({ type: z.literal('CustomsAttest'), entryHash: H(32) }),
  z.object({ type: z.literal('LabResult'), outcome: z.enum(['Pass', 'Fail']), reportHash: H(32) }),
  z.object({ type: z.literal('Distribution'), noteHash: H(32) }),
  z.object({ type: z.literal('Decision'), docHash: H(32), decision: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('Withhold') }), z.object({ kind: z.literal('Recall') }),
    z.object({ kind: z.literal('ClearFail'), entryIndex: z.number().int().min(0) }),
    z.object({ kind: z.literal('ClearAlert'), entryIndex: z.number().int().min(0) })]) }),
]);
const ROLE_FOR: Record<z.infer<typeof EntryIn>['type'], Role> = { ManufacturerAttest: 'Manufacturer', RegulatorAttest: 'Regulator',
  CustomsAttest: 'Customs', LabResult: 'Lab', Distribution: 'Importer', Decision: 'Regulator' };

export async function txRoutes(app: FastifyInstance) {
  app.post('/v1/tx/mint-batch', async (req) => {
    const me = await requireRole(req, ['Importer']);
    const b = z.object({ gtin: z.string(), batchNo: z.string().min(1).max(20).regex(/^[A-Za-z0-9\-\/ ]+$/),
      claimedMfrOrg: H(32), quantity: z.number().int().min(1).max(10_000_000), expiry: z.string().datetime(),
      wallet: WalletIn }).parse(req.body);
    await loadRegistry();
    if (!isValidGtin14(b.gtin)) throw E.badRequest('GTIN_INVALID', 'GTIN-14 check digit is wrong');
    const expiry = Date.parse(b.expiry);
    if (expiry <= Date.now()) throw E.badRequest('EXPIRY_PAST', 'Expiry must be in the future');
    const [org] = await q(`SELECT 1 FROM signers WHERE org_id=$1 AND role='Manufacturer'`, [b.claimedMfrOrg]);
    if (!org) throw E.badRequest('MFR_UNKNOWN', 'Claimed manufacturer has no registered key (record would stay RED)');
    const batchNo = normaliseBatchNo(b.batchNo);
    const batchKey = batchKeyOf(b.gtin, batchNo, b.claimedMfrOrg);
    const [dup] = await q(`SELECT 1 FROM batches WHERE batch_key=$1`, [batchKey]);
    if (dup) throw E.conflict('BATCH_EXISTS', 'A record for this GTIN + batch + manufacturer already exists');
    const unsignedTx = await buildMintBatch(ctx, walletFrom(b.wallet), me.vkh,
      { batchKey, gtin: b.gtin, batchNo, claimedMfrOrg: b.claimedMfrOrg, quantity: b.quantity, expiry, importer: me.vkh });
    return { unsignedTx, batchKey, assetId: ctx.seal.hash + batchKey };
  });

  app.post('/v1/tx/append', async (req) => {
    const b = z.object({ assetId: z.string().regex(/^[0-9a-f]{120}$/), entry: EntryIn, wallet: WalletIn }).parse(req.body);
    const me = await requireRole(req, [ROLE_FOR[b.entry.type]]);
    await loadRegistry();
    if (b.entry.type === 'Distribution') {           // only the importer that minted may add distribution notes
      const [r] = await q(`SELECT importer_vkh FROM batches WHERE asset_id=$1`, [b.assetId]);
      if (r?.importer_vkh !== me.vkh) throw E.forbidden('Only the importing account can add distribution notes');
    }
    if (b.entry.type === 'Decision' && (b.entry.decision.kind === 'ClearFail' || b.entry.decision.kind === 'ClearAlert'))
      throw E.badRequest('NEEDS_COSIGN', 'Clearing a FAIL or an alert needs two regulators: use POST /v1/cosign');
    const entry = { ...b.entry, signer: me.vkh } as Exclude<Entry, { type: 'Alert' }>;
    const r = await buildAppend(ctx, walletFrom(b.wallet), b.assetId.slice(56), entry);
    return { unsignedTx: r.unsigned, entryIndex: r.entryIndex, at: new Date(r.at).toISOString() };
  });

  app.post('/v1/tx/submit', async (req) => {
    const { signedTx } = z.object({ signedTx: z.string().regex(/^[0-9a-f]+$/) }).parse(req.body);
    try { return { txHash: await provider.submitTx(signedTx) }; }
    catch (e) { throw E.badRequest('TX_REJECTED', 'The node rejected the transaction', String(e)); }
  });
}
