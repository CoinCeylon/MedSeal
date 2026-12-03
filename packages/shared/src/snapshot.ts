// @medseal/shared - offline snapshot format v2 (multi-signature, built from the CHAIN only).
// SPDX-License-Identifier: Apache-2.0
// Threat closed: in v1 the API signed a snapshot built from its own database, so a DB or API
// compromise could sign a false snapshot. In v2 the body is built by services/snapshot-signer
// (separate host, separate key, reads Koios/Blockfrost/own node - never our DB) and may be
// co-signed by other organisations that rebuilt the same body from the chain. Clients accept a
// snapshot only with >= k valid signatures from keys PINNED at build time. The API key is never
// a snapshot key.
import { ed25519 } from '@noble/curves/ed25519';
import { sha256 } from '@noble/hashes/sha256';
import { enc, fromHex, toHex } from './bytes.js';

export interface SnapshotEntry {
  a: string;                 // assetId (policyId + assetName)
  c: 'GREEN' | 'AMBER' | 'RED';
  r: string;                 // rule id
  e: string;                 // expiry ISO date
  n: string;                 // batch number
  u: string;                 // chain proof: "<txHash>#<index>" of the record UTxO
  d: string;                 // blake2b-256 datum hash of that UTxO
}

export interface SnapshotBodyV2 {
  v: 2;
  network: 'preprod' | 'mainnet';
  policyId: string;
  createdAt: string;
  maxAgeHours: number;       // RED/AMBER entries usable for this long (fail-safe, default 24)
  greenMaxAgeHours: number;  // GREEN entries only this long (default 6) - limits stale-GREEN window
  chainTip: { slot: number; hash: string };
  batches: SnapshotEntry[];
}

export interface SnapshotSig { keyId: string; sig: string }
export interface SignedSnapshot { body: string; signatures: SnapshotSig[] }

/** Canonical JSON: fixed key order, entries sorted by assetId, no whitespace. */
export function canonicalSnapshot(b: SnapshotBodyV2): string {
  const batches = [...b.batches].sort((x, y) => (x.a < y.a ? -1 : x.a > y.a ? 1 : 0))
    .map((x) => ({ a: x.a, c: x.c, r: x.r, e: x.e, n: x.n, u: x.u, d: x.d }));
  return JSON.stringify({ v: 2, network: b.network, policyId: b.policyId, createdAt: b.createdAt,
    maxAgeHours: b.maxAgeHours, greenMaxAgeHours: b.greenMaxAgeHours,
    chainTip: { slot: b.chainTip.slot, hash: b.chainTip.hash }, batches });
}

export const snapshotDigest = (bodyText: string) => sha256(enc(`medseal:snapshot:v2:${bodyText}`));

export const signSnapshot = (bodyText: string, skHex: string, keyId: string): SnapshotSig =>
  ({ keyId, sig: toHex(ed25519.sign(snapshotDigest(bodyText), fromHex(skHex))) });

export const snapshotPubkey = (skHex: string) => toHex(ed25519.getPublicKey(fromHex(skHex)));

/** Count DISTINCT pinned keys with a valid signature. Unknown key ids are ignored. */
export function validSignerCount(snap: SignedSnapshot, pinned: Record<string, string>): number {
  const digest = snapshotDigest(snap.body);
  const ok = new Set<string>();
  for (const s of snap.signatures) {
    const pk = pinned[s.keyId];
    if (!pk || ok.has(s.keyId)) continue;
    try { if (ed25519.verify(fromHex(s.sig), digest, fromHex(pk))) ok.add(s.keyId); } catch { /* bad sig */ }
  }
  return ok.size;
}

/** Parse pinned keys "id1:hex,id2:hex" (VITE_SNAPSHOT_KEYS). */
export const parsePinnedKeys = (s: string): Record<string, string> =>
  Object.fromEntries(s.split(',').map((p) => p.trim()).filter(Boolean).map((p) => p.split(':') as [string, string]));
