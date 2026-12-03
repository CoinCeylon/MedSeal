// SPDX-License-Identifier: Apache-2.0
// Midnight watcher: mirrors public counts and turns each NEW alert into a relay job (pending signatures).
import { watchContract } from '../../../../packages/sdk-midnight/src/watch.js';
import { alertPayloadHex, type AlertMsg } from '../../../../packages/shared/src/index.js';
import { q } from '../db.js';
import { env } from '../env.js';

export async function startMidnightWatcher(wsUrl: string, deployHeight: number) {
  const seen = new Set((await q(`SELECT batch_key FROM midnight_alerts`)).map((r) => r.batch_key as string));
  const [cur] = await q(`SELECT last_block FROM chain_cursor WHERE source='midnight_reports'`);
  const from = Number(cur?.last_block ?? deployHeight);
  const restart = () => setTimeout(() => void startMidnightWatcher(wsUrl, deployHeight), 10_000);
  watchContract(wsUrl, env.MIDNIGHT_CONTRACT_ADDRESS, from, seen, async (ev) => {
    for (const { batch_key } of await q(`SELECT DISTINCT batch_key FROM batches`)) {
      const c = ev.counts(batch_key);
      if (c.reportCount > 0)
        await q(`INSERT INTO midnight_counts(batch_key,report_count,hospital_count) VALUES ($1,$2,$3)
          ON CONFLICT (batch_key) DO UPDATE SET report_count=$2, hospital_count=$3, updated_at=now()`, [batch_key, c.reportCount, c.hospitalCount]);
    }
    for (const a of ev.newAlerts) {
      const msg: AlertMsg = { networkTag: env.NETWORK_TAG, midnightContract: env.MIDNIGHT_CONTRACT_ADDRESS, batchKey: a.batchKey,
        hospitalCount: a.hospitalCount, alertSeq: a.alertSeq, midnightTxRef: ev.txHash };
      await q(`INSERT INTO midnight_alerts(batch_key,alert_seq,hospital_count,report_count,midnight_tx_hash,block_height)
        VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`, [a.batchKey, a.alertSeq, a.hospitalCount, a.reportCount, ev.txHash, ev.height]);
      await q(`INSERT INTO relay_jobs(batch_key,alert_seq,msg,payload_hex) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
        [a.batchKey, a.alertSeq, JSON.stringify(msg), alertPayloadHex(msg)]);
    }
    await q(`INSERT INTO chain_cursor(source,last_block,last_tx_hash) VALUES ('midnight_reports',$1,$2)
      ON CONFLICT (source) DO UPDATE SET last_block=$1, last_tx_hash=$2, updated_at=now()`, [ev.height, ev.txHash]);
  }, (e) => { console.error('midnight watcher error, restarting in 10 s', e); restart(); });
}
