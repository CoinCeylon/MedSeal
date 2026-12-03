// SPDX-License-Identifier: Apache-2.0
// Scanner decision when the network is unreachable. Safety rules:
//  - NEVER show GREEN from absence of data;
//  - accept a snapshot only with >= k signatures from keys PINNED in this build (the API holds none);
//  - GREEN is trusted for a shorter time (greenMaxAgeHours, 6 h) than RED/AMBER (maxAgeHours, 24 h),
//    because a batch can turn RED at any moment but a RED never turns GREEN by itself.
import {
  parsePinnedKeys, validSignerCount, type SignedSnapshot, type SnapshotBodyV2,
} from '../../../../packages/shared/src/index.js';

const ENV = (import.meta as unknown as { env?: Record<string, string> }).env ?? {};
/** "keyId:ed25519PubHex,..." pinned at build time (VITE_SNAPSHOT_KEYS). Never fetched at runtime. */
export const PINNED_KEYS = parsePinnedKeys(ENV.VITE_SNAPSHOT_KEYS ?? '');
export const SNAPSHOT_THRESHOLD = Number(ENV.VITE_SNAPSHOT_THRESHOLD ?? 2);

export type OfflineResult =
  | { colour: 'RED' | 'AMBER' | 'GREEN'; rule: string; asOf: string; source: 'snapshot'; signers: number; proof: { utxo: string; datumHash: string } }
  | { colour: 'GREY'; reason: 'NO_SNAPSHOT' | 'BAD_SIGNATURE' | 'STALE' | 'NOT_IN_SNAPSHOT' | 'GREEN_STALE' | 'FORMAT' };

export function decideOffline(assetId: string, snap: SignedSnapshot | null, now = Date.now(),
  pinned: Record<string, string> = PINNED_KEYS, k = SNAPSHOT_THRESHOLD): OfflineResult {
  if (!snap) return { colour: 'GREY', reason: 'NO_SNAPSHOT' };
  const signers = validSignerCount(snap, pinned);
  if (signers < k) return { colour: 'GREY', reason: 'BAD_SIGNATURE' };
  let body: SnapshotBodyV2;
  try { body = JSON.parse(snap.body); } catch { return { colour: 'GREY', reason: 'FORMAT' }; }
  if (body.v !== 2) return { colour: 'GREY', reason: 'FORMAT' };
  const age = now - Date.parse(body.createdAt);
  if (age > body.maxAgeHours * 3600_000) return { colour: 'GREY', reason: 'STALE' };
  const hit = body.batches.find((b) => b.a === assetId);
  if (!hit) return { colour: 'GREY', reason: 'NOT_IN_SNAPSHOT' };
  const proof = { utxo: hit.u, datumHash: hit.d };
  if (Date.parse(hit.e) < now) return { colour: 'RED', rule: 'R4', asOf: body.createdAt, source: 'snapshot', signers, proof };
  if (hit.c === 'GREEN' && age > body.greenMaxAgeHours * 3600_000) return { colour: 'GREY', reason: 'GREEN_STALE' };
  return { colour: hit.c, rule: hit.r, asOf: body.createdAt, source: 'snapshot', signers, proof };
}
