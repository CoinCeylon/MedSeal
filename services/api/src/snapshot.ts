// SPDX-License-Identifier: Apache-2.0
// Offline snapshots v2. The API does NOT build or sign snapshots any more (a compromised API or DB
// could otherwise sign a false one). services/snapshot-signer builds the body from the CHAIN and
// signs it; co-signers add signatures. The API only checks signatures against the pinned keys and
// stores/distributes. Clients re-check against keys pinned in their own build.
import { canonicalSnapshot, parsePinnedKeys, sha256Hex, enc, validSignerCount, type SignedSnapshot, type SnapshotBodyV2 }
  from '../../../packages/shared/src/index.js';
import { q } from './db.js';
import { env } from './env.js';
import { E } from './errors.js';

export const pinnedKeys = () => parsePinnedKeys(env.SNAPSHOT_KEYS);

export async function storeSnapshot(s: SignedSnapshot) {
  let body: SnapshotBodyV2;
  try { body = JSON.parse(s.body); } catch { throw E.badRequest('SNAPSHOT_FORMAT', 'Body is not JSON'); }
  if (body.v !== 2 || canonicalSnapshot(body) !== s.body) throw E.badRequest('SNAPSHOT_FORMAT', 'Body is not canonical v2');
  const n = validSignerCount(s, pinnedKeys());
  if (n < 1) throw E.forbidden('No valid signature from a pinned snapshot key');
  const [row] = await q(`INSERT INTO snapshots(body, body_sha256, signature, key_id, batch_count, version)
    VALUES ($1,$2,NULL,NULL,$3,2) RETURNING id`, [s.body, sha256Hex(enc(s.body)), body.batches.length]);
  for (const sig of s.signatures) await addSignature(row.id, sig.keyId, sig.sig, s.body);
  return { id: Number(row.id), validSignatures: n };
}

export async function addSignature(id: number, keyId: string, sig: string, bodyText?: string) {
  const body = bodyText ?? (await q(`SELECT body FROM snapshots WHERE id=$1`, [id]))[0]?.body;
  if (!body) throw E.notFound('SNAPSHOT_NOT_FOUND', 'Unknown snapshot');
  if (validSignerCount({ body, signatures: [{ keyId, sig }] }, pinnedKeys()) !== 1)
    throw E.forbidden('Signature does not verify against a pinned snapshot key');
  await q(`INSERT INTO snapshot_signatures(snapshot_id, key_id, sig) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [id, keyId, sig]);
}

/** Latest snapshot that has reached the threshold (falls back to the latest one, flagged). */
export async function latestSnapshot() {
  const rows = await q(`SELECT s.id, s.body, s.created_at, coalesce(json_agg(json_build_object('keyId', g.key_id, 'sig', g.sig))
      FILTER (WHERE g.key_id IS NOT NULL), '[]') AS signatures
    FROM snapshots s LEFT JOIN snapshot_signatures g ON g.snapshot_id = s.id
    WHERE s.version = 2 GROUP BY s.id ORDER BY s.id DESC LIMIT 5`);
  const full = rows.find((r) => r.signatures.length >= env.SNAPSHOT_THRESHOLD) ?? rows[0];
  if (!full) return null;
  return { id: Number(full.id), body: full.body as string, signatures: full.signatures as { keyId: string; sig: string }[],
    threshold: env.SNAPSHOT_THRESHOLD };
}
