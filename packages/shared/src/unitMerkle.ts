// @medseal/shared - per-unit serial commitments (anti-cloning, plan item J).
// SPDX-License-Identifier: Apache-2.0
// The manufacturer prints a unique serial on every pack (in the QR) and a secret 12-character
// scratch code under a scratch-off panel. It builds a Merkle tree over
//   leaf = blake2b-256("medseal:unit" || serial || 0x00 || scratchCommit)
//   scratchCommit = blake2b-256("medseal:scratch" || serial || 0x00 || scratchCode)
// and puts the root in the ManufacturerAttest document, whose sha256 is the on-chain doc_hash.
// A scanner checks that a serial belongs to the batch without trusting the server (the root
// is bound to the chain). At dispensing, the pharmacist scratches the panel and enters the
// code: a photo or photocopy of the outside of the pack cannot reveal it.
import { blake2b256, concat, enc, fromHex, toHex } from './bytes.js';

export const scratchCommitOf = (serial: string, scratchCode: string) =>
  toHex(blake2b256(concat(enc('medseal:scratch'), enc(serial), new Uint8Array([0]), enc(scratchCode.toUpperCase()))));

export const unitLeaf = (serial: string, scratchCommit: string) =>
  toHex(blake2b256(concat(enc('medseal:unit'), enc(serial), new Uint8Array([0]), fromHex(scratchCommit))));

const node = (a: string, b: string) => toHex(blake2b256(concat(new Uint8Array([1]), fromHex(a), fromHex(b))));
const leafNode = (l: string) => toHex(blake2b256(concat(new Uint8Array([0]), fromHex(l))));

/** Domain-separated binary Merkle tree (0x00 leaf / 0x01 node prefix; odd node is promoted). */
export function unitRoot(leaves: string[]): string {
  if (leaves.length === 0) throw new Error('EMPTY_UNITS');
  let level = leaves.map(leafNode);
  while (level.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? node(level[i], level[i + 1]) : level[i]);
    level = next;
  }
  return level[0];
}

export interface UnitProof { index: number; siblings: { hash: string; left: boolean }[] }

export function unitProof(leaves: string[], index: number): UnitProof {
  if (index < 0 || index >= leaves.length) throw new Error('UNIT_INDEX');
  let level = leaves.map(leafNode); let i = index;
  const siblings: UnitProof['siblings'] = [];
  while (level.length > 1) {
    const sib = i ^ 1;
    if (sib < level.length) siblings.push({ hash: level[sib], left: sib < i });
    const next: string[] = [];
    for (let k = 0; k < level.length; k += 2) next.push(k + 1 < level.length ? node(level[k], level[k + 1]) : level[k]);
    level = next; i = Math.floor(i / 2);
  }
  return { index, siblings };
}

export function verifyUnitProof(leaf: string, proof: UnitProof, root: string): boolean {
  let h = leafNode(leaf);
  for (const s of proof.siblings) h = s.left ? node(s.hash, h) : node(h, s.hash);
  return h === root;
}

/** The document a manufacturer signs; sha256 of its canonical JSON is the on-chain doc_hash. */
export interface UnitSetDoc { v: 1; batchKey: string; count: number; unitRoot: string; scratch: boolean }
