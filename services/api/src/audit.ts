// SPDX-License-Identifier: Apache-2.0
// Verify the hash chain of audit_log (filled by the audit_row() trigger, migration 3).
// Detects edited or deleted history; the daily on-chain anchor detects a fully rewritten chain.
import { createHash } from 'node:crypto';
import { q } from './db.js';

export async function verifyAuditChain(fromSeq = 0, query: (t: string, p?: unknown[]) => Promise<any[]> = q): Promise<{ ok: boolean; checked: number; head: string; seq: number; brokenAt?: number }> {
  const rows = await query(`SELECT seq, table_name, op, row_data::text AS rec, prev_hash, hash FROM audit_log WHERE seq > $1 ORDER BY seq`, [fromSeq]);
  let prev = fromSeq === 0 ? '0'.repeat(64) : (await query(`SELECT hash FROM audit_log WHERE seq=$1`, [fromSeq]))[0]?.hash;
  for (const r of rows) {
    const seq = Number(r.seq);
    const h = createHash('sha256').update(`${prev}|${r.table_name}|${r.op}|${r.rec}`, 'utf8').digest('hex');
    if (r.prev_hash !== prev || r.hash !== h) return { ok: false, checked: rows.length, head: prev, seq, brokenAt: seq };
    prev = h;   // seq gaps are normal (rolled-back transactions); the hash links are what matter
  }
  const last = rows.at(-1);
  return { ok: true, checked: rows.length, head: prev, seq: last ? Number(last.seq) : fromSeq };
}
