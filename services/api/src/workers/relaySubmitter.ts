// SPDX-License-Identifier: Apache-2.0
// Submits AttachAlert once >= relayer_threshold valid signatures are collected. Anyone may submit
// (the validator checks the signatures), so this service holds only a small testnet fee wallet.
import { MeshWallet, buildAttachAlert } from '../../../../packages/sdk-cardano/src/index.js';
import type { AlertMsg, RelayerSig } from '../../../../packages/shared/src/index.js';
import { ctx, provider } from '../chain.js';
import { q } from '../db.js';
import { env } from '../env.js';

let wallet: MeshWallet | null = null;
async function getWallet() {
  if (wallet) return wallet;
  if (!env.SUBMITTER_MNEMONIC) throw new Error('SUBMITTER_MNEMONIC not set');
  wallet = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider,
    key: { type: 'mnemonic', words: env.SUBMITTER_MNEMONIC.trim().split(/\s+/) } });
  await wallet.init();
  return wallet;
}

export async function submitReadyJobs() {
  const jobs = await q(`SELECT j.id, j.msg, json_agg(json_build_object('vk', s.relayer_vk, 'sig', s.signature)) AS sigs
    FROM relay_jobs j JOIN relay_signatures s ON s.job_id=j.id WHERE j.status='ready' AND j.attempts < 5 GROUP BY j.id ORDER BY j.id`);
  for (const j of jobs) {
    try {
      const w = await getWallet();
      const { unsigned } = await buildAttachAlert(ctx, w, j.msg as AlertMsg, j.sigs as RelayerSig[]);
      const txHash = await w.submitTx(await w.signTx(unsigned));
      await q(`UPDATE relay_jobs SET status='submitted', cardano_tx_hash=$2, attempts=attempts+1, updated_at=now() WHERE id=$1`, [j.id, txHash]);
    } catch (e) {
      await q(`UPDATE relay_jobs SET attempts=attempts+1, last_error=$2, status=CASE WHEN attempts+1>=5 THEN 'failed'::relay_status ELSE status END,
               updated_at=now() WHERE id=$1`, [j.id, String(e).slice(0, 500)]);
    }
  }
  // a submitted tx that never landed (e.g. record UTxO was spent by someone else first) goes back to ready
  await q(`UPDATE relay_jobs SET status='ready' WHERE status='submitted' AND updated_at < now() - interval '10 minutes'`);
}
