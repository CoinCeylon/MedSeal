// SPDX-License-Identifier: Apache-2.0
// Hospital-admin screen helpers. The HOSPITAL creates its own secret hsk on this device; only the
// commitment goes to the registrar. Staff receive hsk in person (QR shown on this screen), so no
// server - ours or the registrar's - can ever compute which hospital reported.
import { blake2b } from '@noble/hashes/blake2b';

export interface HospitalSecret { hsk: string; commitment: string }

/** Must equal pureCircuits.hospitalCommitment(hsk) in the Compact contract (checked in tests). */
export type CommitFn = (hsk: Uint8Array) => Uint8Array;

export function newHospitalSecret(commit: CommitFn, rand: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): HospitalSecret {
  const hsk = rand(32);
  return { hsk: hex(hsk), commitment: hex(commit(hsk)) };
}

/** QR text handed to a staff member's device during enrolment, with a short check code to read aloud. */
export function staffHandoverQr(hospitalCode: string, hskHex: string) {
  const check = hex(blake2b(new TextEncoder().encode(`medseal:hsk-check:${hskHex}`), { dkLen: 3 })).toUpperCase();
  return { qr: `MSH1|${hospitalCode}|${hskHex}|${check}`, check };
}

export function parseHandoverQr(text: string): { hospitalCode: string; hsk: string } {
  const p = text.split('|');
  if (p.length !== 4 || p[0] !== 'MSH1' || !/^[0-9a-f]{64}$/.test(p[2])) throw new Error('HANDOVER_FORMAT');
  if (staffHandoverQr(p[1], p[2]).check !== p[3]) throw new Error('HANDOVER_CHECK');
  return { hospitalCode: p[1], hsk: p[2] };
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
