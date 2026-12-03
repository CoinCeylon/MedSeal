// SPDX-License-Identifier: Apache-2.0
// Relay coordination. Relayers authenticate with the Ed25519 signature itself: a signature is only
// accepted if it verifies over the job payload under an ACTIVE Relayer vk from the registry.
// The API cannot forge or alter a job: relayers recompute msg + payload from Midnight before signing.
import { ed25519 } from '@noble/curves/ed25519';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { q } from '../db.js';
import { E } from '../errors.js';

export async function relayRoutes(app: FastifyInstance) {
  app.get('/v1/relay/jobs', async (req) => {
    const { status } = z.object({ status: z.enum(['pending', 'signing', 'ready', 'submitted', 'confirmed', 'failed']).optional() }).parse(req.query);
    const jobs = await q(`SELECT j.*, coalesce(json_agg(json_build_object('vk', s.relayer_vk, 'sig', s.signature))
        FILTER (WHERE s.job_id IS NOT NULL), '[]') AS signatures
      FROM relay_jobs j LEFT JOIN relay_signatures s ON s.job_id=j.id
      WHERE ($1::relay_status IS NULL OR j.status=$1) GROUP BY j.id ORDER BY j.id`, [status ?? null]);
    return { items: jobs.map((j) => ({ id: j.id, batchKey: j.batch_key, alertSeq: j.alert_seq, msg: j.msg, payloadHex: j.payload_hex,
      status: j.status, cardanoTxHash: j.cardano_tx_hash, attempts: j.attempts, lastError: j.last_error, signatures: j.signatures })) };
  });

  app.post('/v1/relay/jobs/:id/signatures', async (req) => {
    const { id } = z.object({ id: z.coerce.number().int() }).parse(req.params);
    const b = z.object({ vk: z.string().regex(/^[0-9a-f]{64}$/), sig: z.string().regex(/^[0-9a-f]{128}$/),
      payloadHex: z.string().regex(/^[0-9a-f]{64}$/) }).parse(req.body);
    const [job] = await q(`SELECT * FROM relay_jobs WHERE id=$1`, [id]);
    if (!job) throw E.notFound('JOB_NOT_FOUND', 'Unknown relay job');
    if (job.payload_hex !== b.payloadHex)    // relayer computed a different payload => do not mix, flag it
      throw E.conflict('PAYLOAD_MISMATCH', 'Your independently computed payload differs from the job. Investigate before signing.');
    const [r] = await q(`SELECT 1 FROM signers WHERE vk=$1 AND role='Relayer' AND revoked_at IS NULL AND active_from <= now()`, [b.vk]);
    if (!r) throw E.forbidden('vk is not an active Relayer');
    if (!ed25519.verify(Buffer.from(b.sig, 'hex'), Buffer.from(b.payloadHex, 'hex'), Buffer.from(b.vk, 'hex')))
      throw E.badRequest('BAD_SIGNATURE', 'Signature does not verify over payload');
    await q(`INSERT INTO relay_signatures(job_id, relayer_vk, signature) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [id, b.vk, b.sig]);
    const [{ n }] = await q(`SELECT count(*)::int AS n FROM relay_signatures WHERE job_id=$1`, [id]);
    const [{ k }] = await q(`SELECT relayer_threshold AS k FROM registry_versions ORDER BY nonce DESC LIMIT 1`);
    await q(`UPDATE relay_jobs SET status = CASE WHEN $2 >= $3 THEN 'ready'::relay_status ELSE 'signing'::relay_status END,
             updated_at=now() WHERE id=$1 AND status IN ('pending','signing')`, [id, n, k]);
    return { accepted: true, signatures: n, threshold: k };
  });
}
