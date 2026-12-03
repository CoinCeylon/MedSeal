// SPDX-License-Identifier: Apache-2.0
// Tests for the security-hardening helpers: CBOR spans, unit Merkle proofs, multi-sig snapshots, trust display.
import { describe, expect, it } from 'vitest';
import {
  blake2b256, canonicalSnapshot, concat, decideDisplay, fromHex, paymentCredential, parsePinnedKeys, parseTx, signSnapshot,
  scratchCommitOf, snapshotPubkey, toHex, unitLeaf, unitProof, unitRoot, validSignerCount, verifyUnitProof, type SnapshotBodyV2,
} from '../src/index.js';

// --- tiny CBOR encoder used only to build fixtures ---
const head = (major: number, n: number) => n < 24 ? Uint8Array.of((major << 5) | n)
  : n < 256 ? Uint8Array.of((major << 5) | 24, n) : n < 65536 ? Uint8Array.of((major << 5) | 25, n >> 8, n & 255)
  : Uint8Array.of((major << 5) | 26, (n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255);
const u = (n: number) => head(0, n);
const bs = (b: Uint8Array) => concat(head(2, b.length), b);
const arr = (...xs: Uint8Array[]) => concat(head(4, xs.length), ...xs);
const map = (...kv: Uint8Array[]) => concat(head(5, kv.length / 2), ...kv);
const tag = (t: number, x: Uint8Array) => concat(head(6, t), x);

const SCRIPT = 'ab'.repeat(28);
const addr = fromHex('70' + SCRIPT);                       // enterprise script address, testnet
const datum = fromHex('d8799f4401020304ff');                 // Constr 0 [#01020304]
const body = map(
  u(0), arr(arr(bs(fromHex('11'.repeat(32))), u(0))),
  u(1), arr(map(u(0), bs(addr), u(1), u(2_000_000), u(2), arr(u(1), tag(24, bs(datum))))),
  u(2), u(180_000),
  u(14), arr(bs(fromHex('01'.repeat(28)))),
);
const tx = arr(body, map(), Uint8Array.of(0xf5), Uint8Array.of(0xf6));

describe('CBOR transaction view', () => {
  const v = parseTx(toHex(tx));
  it('tx hash = blake2b-256(raw body bytes)', () => expect(v.txHash).toBe(toHex(blake2b256(body))));
  it('extracts the exact inline datum and its hash', () => {
    expect(toHex(v.outputs[0].inlineDatum!)).toBe(toHex(datum));
    expect(v.outputs[0].datumHash).toBe(toHex(blake2b256(datum)));
  });
  it('reads fee, required signers and script credential', () => {
    expect(v.fee).toBe(180_000n);
    expect(v.requiredSigners).toEqual(['01'.repeat(28)]);
    expect(paymentCredential(v.outputs[0].addressHex)).toEqual({ kind: 'script', hash: SCRIPT });
  });
  it('a tampered body no longer matches the claimed hash', () => {
    const bad = Uint8Array.from(tx); bad[bad.length - 20] ^= 1;
    expect(parseTx(toHex(bad)).txHash).not.toBe(v.txHash);
  });
});

describe('per-unit serial Merkle tree', () => {
  const sn = (i: number) => `SN${String(i).padStart(6, '0')}`;
  const commits = Array.from({ length: 7 }, (_, i) => scratchCommitOf(sn(i), `K7QM2X9PTR${i}A`));
  const leaves = commits.map((c, i) => unitLeaf(sn(i), c));
  const root = unitRoot(leaves);
  it('every unit proves membership', () => leaves.forEach((l, i) => expect(verifyUnitProof(l, unitProof(leaves, i), root)).toBe(true)));
  it('an invented serial does not', () => expect(verifyUnitProof(unitLeaf('SN999999', commits[0]), unitProof(leaves, 0), root)).toBe(false));
  it('only the real scratch code matches the committed value', () => {
    expect(scratchCommitOf(sn(3), 'k7qm2x9ptr3a')).toBe(commits[3]);
    expect(scratchCommitOf(sn(3), 'WRONGCODE000')).not.toBe(commits[3]);
  });
});

describe('multi-signature snapshot (v2)', () => {
  const sk1 = '01'.repeat(32), sk2 = '02'.repeat(32), skApi = '09'.repeat(32);
  const pinned = parsePinnedKeys(`ops:${snapshotPubkey(sk1)},nmra:${snapshotPubkey(sk2)}`);
  const body: SnapshotBodyV2 = { v: 2, network: 'preprod', policyId: SCRIPT, createdAt: '2026-12-01T00:00:00.000Z',
    maxAgeHours: 24, greenMaxAgeHours: 6, chainTip: { slot: 1, hash: '00'.repeat(32) },
    batches: [{ a: 'x', c: 'RED', r: 'R2', e: '2027-01-01', n: 'B1', u: '11'.repeat(32) + '#0', d: '22'.repeat(32) }] };
  const text = canonicalSnapshot(body);
  it('counts distinct pinned signers', () =>
    expect(validSignerCount({ body: text, signatures: [signSnapshot(text, sk1, 'ops'), signSnapshot(text, sk2, 'nmra'), signSnapshot(text, sk1, 'ops')] }, pinned)).toBe(2));
  it('a key that is not pinned (e.g. the API) counts for nothing', () =>
    expect(validSignerCount({ body: text, signatures: [signSnapshot(text, skApi, 'ops')] }, pinned)).toBe(0));
  it('any change to the body breaks every signature', () => {
    const sig = signSnapshot(text, sk1, 'ops');
    expect(validSignerCount({ body: text.replace('"RED"', '"GREEN"'), signatures: [sig] }, pinned)).toBe(0);
  });
});

describe('trust display (chain is the source of truth)', () => {
  const utxo = { txHash: '11'.repeat(32), outputIndex: 0 };
  const chainGreen = { colour: 'GREEN' as const, rule: 'G', utxo, datumHash: 'd1' };
  it('VERIFIED when API and chain agree', () =>
    expect(decideDisplay({ colour: 'GREEN', rule: 'G', utxo, datumHash: 'd1' }, chainGreen).state).toBe('VERIFIED'));
  it('a tampered DB saying GREEN for a chain RED shows RED + mismatch', () => {
    const d = decideDisplay({ colour: 'GREEN', rule: 'G' }, { ...chainGreen, colour: 'RED', rule: 'R2' });
    expect(d).toMatchObject({ state: 'CHAIN_MISMATCH', colour: 'RED' });
  });
  it('a wrong proof (other UTxO) is a mismatch even if colours agree', () =>
    expect(decideDisplay({ colour: 'GREEN', rule: 'G', utxo: { ...utxo, outputIndex: 1 } }, chainGreen).state).toBe('CHAIN_MISMATCH'));
  it('API A4 advisory on top of chain GREEN is consistent and stays AMBER', () =>
    expect(decideDisplay({ colour: 'AMBER', rule: 'A4', utxo }, chainGreen)).toMatchObject({ state: 'VERIFIED', colour: 'AMBER' }));
  it('chain unreachable: API GREEN is shown GREY, never green', () =>
    expect(decideDisplay({ colour: 'GREEN', rule: 'G' }, null)).toMatchObject({ state: 'UNVERIFIED', colour: 'GREY' }));
  it('chain unreachable: API RED is still shown (fail-safe)', () =>
    expect(decideDisplay({ colour: 'RED', rule: 'R1' }, null).colour).toBe('RED'));
});
