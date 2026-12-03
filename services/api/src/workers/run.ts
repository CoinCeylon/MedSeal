// SPDX-License-Identifier: Apache-2.0
// One worker process with fixed schedules. Each loop is idempotent and safe to restart.
import { env } from '../env.js';
import { q } from '../db.js';
import { recolour } from '../repo.js';
import { syncBatches, syncRegistry } from './cardanoIndexer.js';
import { startMidnightWatcher } from './midnightWatcher.js';
import { submitReadyJobs } from './relaySubmitter.js';
import { anchorAuditHead } from './anchor.js';
import { notifyKeyActivity } from './keyActivity.js';
import { reconcileAll } from './reconcile.js';

const every = (ms: number, name: string, fn: () => Promise<unknown>) => {
  const run = async () => { try { await fn(); } catch (e) { console.error(`[${name}]`, e); } finally { setTimeout(run, ms); } };
  void run();
};

every(20_000, 'cardano', async () => { const regChanged = await syncRegistry(); await syncBatches(regChanged); });
every(15_000, 'relay-submit', submitReadyJobs);
// Snapshots are no longer built here: services/snapshot-signer builds them from the chain and signs.
every(5 * 60_000, 'reconcile', reconcileAll);                 // DB vs independent chain read
every(60_000, 'key-activity', () => notifyKeyActivity());
every(24 * 60 * 60_000, 'anchor', anchorAuditHead);           // audit head -> Cardano metadata
every(60 * 60_000, 'ai-score', async () => {
  if (!env.AI_ENABLED) return;
  const r = await fetch(`${env.AI_URL}/v1/jobs/score-all`, { method: 'POST' });     // AI service writes ai_risk_scores
  if (!r.ok) throw new Error(`AI ${r.status}`);
  for (const b of await q(`SELECT id FROM batches`)) await recolour(b.id);
});
every(24 * 60 * 60_000, 'retention', async () => {        // PDPA storage limitation (Section 8.5)
  await q(`DELETE FROM scan_events WHERE scanned_hour < now() - interval '180 days'`);
  await q(`DELETE FROM label_checks WHERE created_at < now() - interval '180 days'`);
  await q(`DELETE FROM auth_challenges WHERE expires_at < now() - interval '1 day'`);
  await q(`DELETE FROM snapshots WHERE id NOT IN (SELECT id FROM snapshots ORDER BY id DESC LIMIT 100)`);
});
const wsUrl = process.env.MIDNIGHT_INDEXER_WS_URL;
if (wsUrl) void startMidnightWatcher(wsUrl, Number(process.env.MIDNIGHT_DEPLOY_HEIGHT ?? 0));
