// SPDX-License-Identifier: Apache-2.0
// Daily: write the head of the audit hash chain into Cardano tx metadata (label 6713).
// Then even the database owner cannot quietly rewrite history: the anchored head would not match.
import { MeshWallet, buildAnchor } from '../../../../packages/sdk-cardano/src/index.js';
import { ctx, provider } from '../chain.js';
import { q } from '../db.js';
import { env } from '../env.js';

export async function anchorAuditHead() {
  const [head] = await q(`SELECT seq, hash FROM audit_log ORDER BY seq DESC LIMIT 1`);
  if (!head) return null;
  const [done] = await q(`SELECT 1 FROM audit_anchors WHERE seq=$1`, [head.seq]);
  if (done) return null;
  let txHash: string | null = null;
  if (env.ANCHOR_MNEMONIC) {
    const w = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider,
      key: { type: 'mnemonic', words: env.ANCHOR_MNEMONIC.split(' ') } });
    await w.init();
    const unsigned = await buildAnchor(ctx, w, { seq: Number(head.seq), head: head.hash, at: new Date().toISOString() });
    txHash = await w.submitTx(await w.signTx(unsigned));
  }
  await q(`INSERT INTO audit_anchors(seq, head, tx_hash) VALUES ($1,$2,$3)`, [head.seq, head.hash, txHash]);
  return { seq: Number(head.seq), head: head.hash, txHash };
}

/** Auditor check: does the on-chain metadata of an anchor tx match the DB? (Koios, independent of us) */
export async function anchorOnChain(txHash: string, koios = 'https://preprod.koios.rest/api/v1') {
  const r = await fetch(`${koios}/tx_metadata`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ _tx_hashes: [txHash] }) });
  const [m] = await r.json();
  return m?.metadata?.['6713'] as { seq: number; head: string } | undefined;
}
