// SPDX-License-Identifier: Apache-2.0
import { blake2b256, concat, enc, fromHex, toHex } from './bytes.js';

/** org_id = blake2b_256 of the canonical organisation identifier string, e.g. "LK-NMRA". */
export const orgIdOf = (canonicalOrg: string) => toHex(blake2b256(enc(canonicalOrg.trim().toUpperCase())));

/** GTIN-14 check-digit validation (GS1 mod-10). */
export function isValidGtin14(gtin: string): boolean {
  if (!/^\d{14}$/.test(gtin)) return false;
  const d = gtin.split('').map(Number);
  const sum = d.slice(0, 13).reduce((s, x, i) => s + x * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === d[13];
}

/** Normalise a batch/lot number exactly as the validator expects (uppercase ASCII, no spaces). */
export const normaliseBatchNo = (b: string) => b.trim().toUpperCase().replace(/\s+/g, '');

/** batch_key = blake2b_256(gtin | 0x00 | batch_no | 0x00 | claimed_mfr_org) - mirrors checks.batch_key_of */
export function batchKeyOf(gtin: string, batchNo: string, claimedMfrOrgHex: string): string {
  return toHex(blake2b256(concat(enc(gtin), new Uint8Array([0]), enc(normaliseBatchNo(batchNo)),
    new Uint8Array([0]), fromHex(claimedMfrOrgHex))));
}
