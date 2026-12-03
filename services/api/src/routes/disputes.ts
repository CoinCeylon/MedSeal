// SPDX-License-Identifier: Apache-2.0
// "We did NOT make this batch": no on-chain entry is written (R2 keeps the batch RED); the manufacturer's
// signed statement is published here and on the dashboard so the regulator must respond.
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { checkSignature } from '../../../../packages/sdk-cardano/src/index.js';
import { requireRole } from '../auth.js';
import { q } from '../db.js';
import { E } from '../errors.js';

export async function disputeRoutes(app: FastifyInstance) {
  app.post('/v1/manufacturer/disputes', async (req) => {
    const me = await requireRole(req, ['Manufacturer']);
    const b = z.object({ assetId: z.string().regex(/^[0-9a-f]{120}$/), statement: z.string().min(10).max(2000),
      docHash: z.string().regex(/^[0-9a-f]{64}$/).optional(), address: z.string(),
      signature: z.string().regex(/^[0-9a-f]+$/).optional(), sig_cose: z.string().regex(/^[0-9a-f]+$/).optional(),
      key: z.string().regex(/^[0-9a-f]+$/) }).refine((v) => !!(v.sig_cose ?? v.signature), { message: 'sig_cose is required' }).parse(req.body);
    const sig = b.sig_cose ?? b.signature!;
    const [batch] = await q(`SELECT id, claimed_mfr_org FROM batches WHERE asset_id=$1`, [b.assetId]);
    if (!batch) throw E.notFound('BATCH_NOT_FOUND', 'Unknown batch');
    if (batch.claimed_mfr_org !== me.orgId) throw E.forbidden('This batch does not name your organisation');
    const digest = createHash('sha256').update(b.statement).digest('hex');
    let signed = false;
    try { signed = await checkSignature(digest, { signature: sig, key: b.key }, b.address); } catch { signed = false; }
    if (!signed) throw E.badRequest('BAD_SIGNATURE', 'COSE signature invalid');
    await q(`INSERT INTO manufacturer_disputes(batch_id, mfr_vkh, statement, doc_hash, sig_cose) VALUES ($1,$2,$3,$4,$5)
             ON CONFLICT (batch_id, mfr_vkh) DO NOTHING`, [batch.id, me.vkh, b.statement, b.docHash ?? null, sig]);
    return { published: true };
  });
}
