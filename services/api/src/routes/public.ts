// SPDX-License-Identifier: Apache-2.0
// Public, unauthenticated read endpoints (dashboard, scanner, auditors).
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ctx } from '../chain.js';
import { pool, q } from '../db.js';
import { E } from '../errors.js';
import { loadRegistry } from '../repo.js';
import { addSignature, latestSnapshot, pinnedKeys, storeSnapshot } from '../snapshot.js';
import { verifyAuditChain } from '../audit.js';
import { env } from '../env.js';

export async function publicRoutes(app: FastifyInstance) {
  app.get('/v1/health', async () => {
    const cur = await q(`SELECT source, last_slot, last_block, updated_at FROM chain_cursor`);
    const db = (await pool.query('SELECT 1')).rowCount === 1;
    const lag = cur.map((c) => ({ source: c.source, secondsBehind: Math.round((Date.now() - c.updated_at.getTime()) / 1000) }));
    return { status: db && lag.every((l) => l.secondsBehind < 300) ? 'ok' : 'degraded', db, sync: lag,
      scripts: { batchSealPolicy: ctx.seal.hash, batchSealAddress: ctx.seal.address, registryPolicy: ctx.registry.hash } };
  });

  app.get('/v1/registry', async () => {
    const reg = await loadRegistry();
    const labels = await q(`SELECT vkh, label FROM signers`);
    const l = new Map(labels.map((x) => [x.vkh, x.label]));
    return { ...reg, signers: reg.signers.map((s) => ({ ...s, label: l.get(s.vkh) ?? null })) };
  });
  app.get('/v1/registry/history', async () =>
    ({ items: await q(`SELECT nonce, tx_hash, action, threshold, relayer_threshold, block_time FROM registry_versions ORDER BY nonce DESC`) }));
  app.get('/v1/organisations', async () => ({ items: await q(`SELECT org_id, canonical_id, display_name, country_iso2, kind FROM organisations ORDER BY display_name`) }));

  app.get('/v1/alerts', async (req) => {
    const { status } = z.object({ status: z.enum(['active', 'all']).default('active') }).parse(req.query);
    const rows = await q(`SELECT b.asset_id, b.gtin, b.batch_no, e.entry_index, e.payload, e.at, e.tx_hash,
        (SELECT min(d.at) FROM batch_entries d WHERE d.batch_id=e.batch_id AND d.entry_type='Decision' AND d.at >= e.at) AS first_decision_at,
        EXISTS (SELECT 1 FROM batch_entries c WHERE c.batch_id=e.batch_id AND c.entry_type='Decision'
                AND c.payload->'decision'->>'kind'='ClearAlert' AND (c.payload->'decision'->>'entryIndex')::int=e.entry_index) AS cleared
      FROM batch_entries e JOIN batches b ON b.id=e.batch_id WHERE e.entry_type='Alert' ORDER BY e.at DESC`);
    const items = rows.filter((r) => status === 'all' || !r.cleared).map((r) => ({ assetId: r.asset_id, gtin: r.gtin, batchNo: r.batch_no,
      entryIndex: r.entry_index, alertSeq: r.payload.alertSeq, hospitalCount: r.payload.hospitalCount, raisedAt: r.at.toISOString(),
      cardanoTx: r.tx_hash, cleared: r.cleared,
      responseSeconds: r.first_decision_at ? Math.round((r.first_decision_at - r.at) / 1000) : null }));
    return { items };
  });

  app.get('/v1/midnight/batches/:batchKey', async (req) => {
    const { batchKey } = z.object({ batchKey: z.string().regex(/^[0-9a-f]{64}$/) }).parse(req.params);
    const [c] = await q(`SELECT report_count, hospital_count, updated_at FROM midnight_counts WHERE batch_key=$1`, [batchKey]);
    const [a] = await q(`SELECT alert_seq, midnight_tx_hash, detected_at FROM midnight_alerts WHERE batch_key=$1`, [batchKey]);
    return { batchKey, reportCount: c?.report_count ?? 0, hospitalCount: c?.hospital_count ?? 0, source: 'server-reported',
      alert: a ? { alertSeq: a.alert_seq, midnightTxHash: a.midnight_tx_hash, detectedAt: a.detected_at.toISOString() } : null };
  });

  app.get('/v1/stats/summary', async () => {
    const [s] = await q(`SELECT count(*)::int AS batches,
        count(*) FILTER (WHERE colour='RED')::int AS red, count(*) FILTER (WHERE colour='AMBER')::int AS amber,
        count(*) FILTER (WHERE colour='GREEN')::int AS green,
        (SELECT count(DISTINCT batch_id)::int FROM batch_entries WHERE entry_type='RegulatorAttest' AND payload->'status'->>'kind'='Waiver') AS waivers,
        (SELECT count(*)::int FROM batch_entries WHERE entry_type='LabResult' AND payload->>'outcome'='Fail') AS lab_fails,
        (SELECT count(*)::int FROM batch_entries WHERE entry_type='Alert') AS alerts,
        (SELECT count(*)::int FROM midnight_alerts) AS midnight_alerts FROM batches`);
    return { ...s, watchdogOk: s.alerts === s.midnight_alerts };
  });
  app.get('/v1/stats/waivers-monthly', async () => ({ items: await q(`SELECT to_char(date_trunc('month', at),'YYYY-MM') AS month,
      count(*) FILTER (WHERE payload->'status'->>'kind'='Waiver')::int AS waiver,
      count(*) FILTER (WHERE payload->'status'->>'kind'='Registered')::int AS registered
    FROM batch_entries WHERE entry_type='RegulatorAttest' GROUP BY 1 ORDER BY 1`) }));

  // v2 snapshots: built and signed from the CHAIN by services/snapshot-signer (+ co-signers). The API stores only.
  app.get('/v1/snapshot/latest', async (_req, reply) => {
    const s = await latestSnapshot();
    if (!s) throw E.notFound('SNAPSHOT_NOT_READY', 'No snapshot yet');
    reply.header('Cache-Control', 'public, max-age=300');
    return s;
  });
  app.get('/v1/snapshot/keys', async () => ({ alg: 'Ed25519', threshold: env.SNAPSHOT_THRESHOLD, keys: pinnedKeys(),
    note: 'Informational. Clients must PIN keys at build time (VITE_SNAPSHOT_KEYS), never fetch them from here.' }));
  const publisher = (auth?: string) => {
    if (!env.SNAPSHOT_PUBLISH_TOKEN || auth !== `Bearer ${env.SNAPSHOT_PUBLISH_TOKEN}`) throw E.unauthorized('Publisher token required');
  };
  app.post('/v1/snapshots', async (req) => {
    publisher(req.headers.authorization);
    const b = z.object({ body: z.string().max(5_000_000), signatures: z.array(z.object({ keyId: z.string().max(40), sig: z.string().regex(/^[0-9a-f]{128}$/) })).min(1) })
      .parse(req.body);
    return storeSnapshot(b);
  });
  // co-signers: anyone may POST a signature; it is stored only if it verifies against a pinned key
  app.post('/v1/snapshots/:id/signatures', async (req) => {
    const { id } = z.object({ id: z.coerce.number().int() }).parse(req.params);
    const b = z.object({ keyId: z.string().max(40), sig: z.string().regex(/^[0-9a-f]{128}$/) }).parse(req.body);
    await addSignature(id, b.keyId, b.sig);
    return { stored: true };
  });
  // integrity status: open reconciliation incidents, audit-chain check, last on-chain anchor
  app.get('/v1/integrity', async () => {
    const incidents = await q(`SELECT id, kind, asset_id, action, detected_at FROM integrity_incidents WHERE resolved_at IS NULL
      ORDER BY detected_at DESC LIMIT 50`);
    const [counts] = await q(`SELECT count(*) FILTER (WHERE integrity_status='verified')::int AS verified,
      count(*) FILTER (WHERE integrity_status='mismatch')::int AS mismatch, count(*) FILTER (WHERE integrity_status='unchecked')::int AS unchecked FROM batches`);
    const audit = await verifyAuditChain();
    const [anchor] = await q(`SELECT seq, head, tx_hash, anchored_at FROM audit_anchors ORDER BY seq DESC LIMIT 1`);
    return { batches: counts, openIncidents: incidents, audit: { ok: audit.ok, head: audit.head, seq: audit.seq, brokenAt: audit.brokenAt ?? null },
      lastAnchor: anchor ?? null };
  });
  app.get('/v1/disputes', async () => ({ items: await q(`SELECT b.asset_id, m.mfr_vkh, m.statement, m.doc_hash, m.created_at
      FROM manufacturer_disputes m JOIN batches b ON b.id=m.batch_id ORDER BY m.created_at DESC`) }));
}
