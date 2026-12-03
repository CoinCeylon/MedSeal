// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { canonicalSnapshot, signSnapshot, snapshotPubkey } from '../../../../packages/shared/src/index.js';
import { decideOffline } from './offline';
import { compareLabel } from './labcheck';
import { ruleCategory } from './structurer';

const SK1 = '07'.repeat(32), SK2 = '08'.repeat(32);
const pk = { ops: snapshotPubkey(SK1), nmra: snapshotPubkey(SK2) };
const A = 'ab'.repeat(60);
const P = { u: '11'.repeat(32) + '#0', d: '22'.repeat(32) };
const mk = (createdAt: string, batches: any[], signers: [string, string][] = [[SK1, 'ops'], [SK2, 'nmra']]) => {
  const body = canonicalSnapshot({ v: 2, network: 'preprod', policyId: 'ab'.repeat(28), createdAt, maxAgeHours: 24, greenMaxAgeHours: 6,
    chainTip: { slot: 1, hash: '00'.repeat(32) }, batches: batches.map((b) => ({ ...P, ...b })) });
  return { body, signatures: signers.map(([sk, id]) => signSnapshot(body, sk, id)) };
};
describe('offline decision', () => {
  const now = Date.parse('2026-12-10T10:00:00Z');
  it('RED batch in snapshot stays RED', () =>
    expect(decideOffline(A, mk('2026-12-10T06:00:00Z', [{ a: A, c: 'RED', r: 'R2', e: '2027-03-31', n: 'IG2310A' }]), now, pk, 2)).toMatchObject({ colour: 'RED' }));
  it('missing batch is GREY, never GREEN', () =>
    expect(decideOffline('cd'.repeat(60), mk('2026-12-10T06:00:00Z', []), now, pk, 2)).toEqual({ colour: 'GREY', reason: 'NOT_IN_SNAPSHOT' }));
  it('stale snapshot is GREY', () =>
    expect(decideOffline(A, mk('2026-12-08T06:00:00Z', [{ a: A, c: 'RED', r: 'R2', e: '2027-03-31', n: 'X' }]), now, pk, 2).colour).toBe('GREY'));
  it('GREEN older than 6 h is GREY, while RED of the same age still shows', () => {
    expect(decideOffline(A, mk('2026-12-10T02:00:00Z', [{ a: A, c: 'GREEN', r: 'G', e: '2027-03-31', n: 'X' }]), now, pk, 2)).toEqual({ colour: 'GREY', reason: 'GREEN_STALE' });
    expect(decideOffline(A, mk('2026-12-10T02:00:00Z', [{ a: A, c: 'RED', r: 'R2', e: '2027-03-31', n: 'X' }]), now, pk, 2).colour).toBe('RED');
  });
  it('one signature is not enough when two are required (single key compromise)', () =>
    expect(decideOffline(A, mk('2026-12-10T08:00:00Z', [{ a: A, c: 'GREEN', r: 'G', e: '2027-03-31', n: 'X' }], [[SK1, 'ops']]), now, pk, 2))
      .toEqual({ colour: 'GREY', reason: 'BAD_SIGNATURE' }));
  it('GREEN batch that expired since the snapshot is RED (R4)', () =>
    expect(decideOffline(A, mk('2026-12-10T06:00:00Z', [{ a: A, c: 'GREEN', r: 'G', e: '2026-12-10', n: 'X' }]), now, pk, 2)).toMatchObject({ colour: 'RED', rule: 'R4' }));
  it('tampered snapshot is GREY', () => {
    const s = mk('2026-12-10T06:00:00Z', [{ a: A, c: 'RED', r: 'R2', e: '2027-03-31', n: 'X' }]);
    expect(decideOffline(A, { ...s, body: s.body.replace('"RED"', '"GREEN"') }, now, pk, 2)).toEqual({ colour: 'GREY', reason: 'BAD_SIGNATURE' });
  });
});
describe('label check', () => {
  it('tolerates OCR confusions', () =>
    expect(compareLabel('LOT: IG231OA  EXP 03/2027  GTIN 8901234567890', { batchNo: 'IG2310A', expiry: '2027-03-31', gtin: '08901234567890' }).matchScore).toBe(1));
  it('flags a different batch number', () =>
    expect(compareLabel('LOT: XK7781  EXP 03/2027', { batchNo: 'IG2310A', expiry: '2027-03-31', gtin: '08901234567890' }).mismatches.map((m) => m.field))
      .toEqual(['batch_no', 'gtin']));
});
describe('report structurer fallback rules', () => {
  it('anaphylaxis', () => expect(ruleCategory('urticaria and wheeze 10 min after infusion').category).toBe(1));
  it('death wins', () => expect(ruleCategory('patient died after rash').category).toBe(4));
  it('defect', () => expect(ruleCategory('vial was cloudy with particles').category).toBe(3));
});
