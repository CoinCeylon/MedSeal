// SPDX-License-Identifier: Apache-2.0
// AI endpoints. ALL outputs are advisory: they can only lift GREEN to AMBER (rule A4) and never write on-chain.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireRole } from '../auth.js';
import { q } from '../db.js';
import { E } from '../errors.js';

export const REPORT_STRUCTURER_MANIFEST = {
  id: 'medseal-report-structurer-1', runtime: '@mlc-ai/web-llm@0.2.89', model: 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC',
  approxDownloadMB: 1000, vramRequiredMB: 1630, lowEndFallbackModel: 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC', runsOn: 'device (WebGPU)', network: 'model weights only, report text never leaves the device',
  categories: { 1: 'Anaphylaxis / severe allergic reaction', 2: 'No therapeutic effect', 3: 'Visible defect (colour, particles, packaging)',
    4: 'Unexpected death', 5: 'Other serious reaction' },
  fallback: 'keyword rules (same categories) when WebGPU is unavailable',
};

export async function aiRoutes(app: FastifyInstance) {
  app.get('/v1/ai/risk/:batchKey', async (req) => {
    const { batchKey } = z.object({ batchKey: z.string().regex(/^[0-9a-f]{64}$/) }).parse(req.params);
    const [r] = await q(`SELECT risk, model_version, top_factors, computed_at FROM ai_risk_scores WHERE batch_key=$1 ORDER BY computed_at DESC LIMIT 1`, [batchKey]);
    if (!r) throw E.notFound('NO_SCORE', 'Not scored yet');
    return { batchKey, risk: r.risk, modelVersion: r.model_version, topFactors: r.top_factors, computedAt: r.computed_at.toISOString(),
      advisory: true, amberThreshold: 0.8 };
  });

  app.get('/v1/ai/anomalies', async (req) => {
    await requireRole(req, ['Regulator']);
    const { status } = z.object({ status: z.enum(['open', 'acknowledged', 'dismissed', 'escalated']).default('open') }).parse(req.query);
    return { items: await q(`SELECT * FROM ai_anomalies WHERE status=$1 ORDER BY score DESC, detected_at DESC LIMIT 200`, [status]) };
  });

  app.post('/v1/ai/anomalies/:id/review', async (req) => {
    const me = await requireRole(req, ['Regulator']);
    const { id } = z.object({ id: z.coerce.number().int() }).parse(req.params);
    const { status } = z.object({ status: z.enum(['acknowledged', 'dismissed', 'escalated']), note: z.string().max(500).optional() }).parse(req.body);
    const [r] = await q(`UPDATE ai_anomalies SET status=$2, reviewed_by=$3, reviewed_at=now() WHERE id=$1 RETURNING id, status`, [id, status, me.vkh]);
    if (!r) throw E.notFound('ANOMALY_NOT_FOUND', 'Unknown anomaly');
    return { ...r, next: status === 'escalated' ? 'Sign a Decision (Withhold/Recall) in the NMRA portal to act on-chain.' : null };
  });

  // anonymous: the scanner sends ONLY the comparison result, never the photo
  app.post('/v1/ai/label-checks', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const b = z.object({ batchKey: z.string().regex(/^[0-9a-f]{64}$/), matchScore: z.number().min(0).max(1),
      mismatches: z.array(z.object({ field: z.enum(['batch_no', 'expiry', 'gtin', 'product_name']), seen: z.string().max(40) })).max(4),
      modelVersion: z.string().max(40) }).parse(req.body);
    await q(`INSERT INTO label_checks(batch_key, match_score, mismatches, model_version) VALUES ($1,$2,$3,$4)`,
      [b.batchKey, b.matchScore, JSON.stringify(b.mismatches), b.modelVersion]);
    return { stored: true };
  });

  app.get('/v1/ai/models/report-structurer', async () => REPORT_STRUCTURER_MANIFEST);
}
