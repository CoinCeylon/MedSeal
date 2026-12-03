// SPDX-License-Identifier: Apache-2.0
// Key-activity notices: every new on-chain entry is reported to the signer's own organisation.
// A stolen or phished key used by someone else is noticed within minutes, not at the next audit.
// (Independent of us, an organisation can also watch its key hashes with Koios; see guide 14.)
import { q } from '../db.js';

export async function notifyKeyActivity(post: (url: string, body: object) => Promise<unknown> = (url, body) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })) {
  const [cur] = await q(`SELECT last_slot FROM chain_cursor WHERE source='key_activity'`);
  const from = Number(cur?.last_slot ?? 0);
  const rows = await q(`SELECT l.seq, l.row_data, s.org_id, n.webhook_url, b.asset_id
    FROM audit_log l
    JOIN signers s ON s.vkh = l.row_data->>'signer_vkh'
    JOIN org_notifications n ON n.org_id = s.org_id
    JOIN batches b ON b.id = (l.row_data->>'batch_id')::bigint
    WHERE l.table_name='batch_entries' AND l.op='INSERT' AND l.seq > $1 ORDER BY l.seq LIMIT 500`, [from]);
  for (const r of rows)
    await post(r.webhook_url, { kind: 'KEY_USED', signerVkh: r.row_data.signer_vkh, assetId: r.asset_id,
      entryType: r.row_data.entry_type, entryIndex: r.row_data.entry_index, txHash: r.row_data.tx_hash,
      at: r.row_data.at, note: 'If your organisation did not sign this, revoke the key now (registry RevokeSigner, reason Compromised).' })
      .catch((e) => console.error('[key-activity]', e));
  const [max] = await q(`SELECT max(seq) AS m FROM audit_log`);
  await q(`INSERT INTO chain_cursor(source, last_slot) VALUES ('key_activity', $1)
    ON CONFLICT (source) DO UPDATE SET last_slot=$1, updated_at=now()`, [Number(max?.m ?? from)]);
  return rows.length;
}
