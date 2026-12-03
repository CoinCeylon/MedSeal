// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { computeColour, decodeQr, encodeQrCompact, encodeQrUrl, isValidGtin14, type BatchDatum, type RegistryDatum, type Entry } from '../src/index.js';

const H = 'ab'.repeat(32);
const ORG = 'cd'.repeat(32);
const now = 1_765_000_000_000;
const s = (vkh: string, role: any, orgId = H, extra = {}) => ({ vkh, vk: null, role, orgId, activeFrom: 0, revokedAt: null, revokedReason: null, ...extra });
const reg: RegistryDatum = { governors: [], threshold: 1, relayerThreshold: 2, midnightContract: H, nonce: 0,
  signers: [s('m1', 'Manufacturer', ORG), s('m2', 'Manufacturer'), s('r', 'Regulator'), s('c', 'Customs'), s('l', 'Lab'), s('l2', 'Lab', 'ef'.repeat(32)), s('mnew', 'Manufacturer', ORG, { activeFrom: now - 3600_000 }),
    s('lx', 'Lab', H, { revokedAt: now - 1, revokedReason: 'Compromised' })] };
const base = (entries: Entry[]): BatchDatum => ({ batchKey: H, gtin: '08901234567890', batchNo: 'B1', claimedMfrOrg: ORG,
  quantity: 10, expiry: now + 1e10, importer: 'i', entries: entries.map((entry, i) => ({ entry, at: now - 1000 + i })) });
const M: Entry = { type: 'ManufacturerAttest', signer: 'm1', docHash: H };
const REG: Entry = { type: 'RegulatorAttest', signer: 'r', status: { kind: 'Registered', regNoHash: H }, docHash: H };
const WAIV: Entry = { type: 'RegulatorAttest', signer: 'r', status: { kind: 'Waiver', worIdHash: H }, docHash: H };
const CUS: Entry = { type: 'CustomsAttest', signer: 'c', entryHash: H };
const PASS: Entry = { type: 'LabResult', signer: 'l', outcome: 'Pass', reportHash: H };
const FAIL: Entry = { type: 'LabResult', signer: 'l', outcome: 'Fail', reportHash: H };
const PASS2: Entry = { type: 'LabResult', signer: 'l2', outcome: 'Pass', reportHash: H };
const run = (e: Entry[], extra: any = {}) => computeColour({ batch: base(e), registry: reg, duplicateCount: 1, now, ...extra });

describe('colour rules', () => {
  it('G: all checks', () => expect(run([M, REG, CUS, PASS]).colour).toBe('GREEN'));
  it('R0: duplicates', () => expect(run([M, REG, CUS, PASS], { duplicateCount: 2 }).rule).toBe('R0'));
  it('R2: no manufacturer (immunoglobulin pattern)', () => expect(run([WAIV, CUS, PASS]).rule).toBe('R2'));
  it('R2: wrong-org manufacturer does not count', () =>
    expect(run([{ ...M, signer: 'm2' } as Entry, REG, CUS, PASS]).rule).toBe('R2'));
  it('R3: FAIL is sticky even after a PASS', () => expect(run([M, REG, CUS, FAIL, PASS]).rule).toBe('R3'));
  it('R3 cleared only by later independent PASS + ClearFail', () =>
    expect(run([M, REG, CUS, FAIL, PASS2, { type: 'Decision', signer: 'r', decision: { kind: 'ClearFail', entryIndex: 3 }, docHash: H }]).colour).toBe('GREEN'));
  it('R3: a re-test by the SAME lab org cannot clear a FAIL', () =>
    expect(run([M, REG, CUS, FAIL, PASS, { type: 'Decision', signer: 'r', decision: { kind: 'ClearFail', entryIndex: 3 }, docHash: H }]).rule).toBe('R3'));
  it('A5: attestation by a key added 1 h ago stays AMBER', () =>
    expect(run([{ ...M, signer: 'mnew' } as Entry, REG, CUS, PASS]).rule).toBe('A5'));
  it('A5: grace period can be disabled (demo)', () =>
    expect(run([{ ...M, signer: 'mnew' } as Entry, REG, CUS, PASS], { config: { newSignerGraceHours: 0 } }).colour).toBe('GREEN'));
  it('R1: alert', () => expect(run([M, REG, CUS, PASS, { type: 'Alert', alertSeq: 1, hospitalCount: 3, midnightTxRef: H }]).rule).toBe('R1'));
  it('R1: alert cleared', () => expect(run([M, REG, CUS, PASS, { type: 'Alert', alertSeq: 1, hospitalCount: 3, midnightTxRef: H },
    { type: 'Decision', signer: 'r', decision: { kind: 'ClearAlert', entryIndex: 4 }, docHash: H }]).colour).toBe('GREEN'));
  it('R4: expired', () => expect(run([M, REG, CUS, PASS], { now: now + 2e10 }).rule).toBe('R4'));
  it('A1: compromised signer', () => expect(run([M, REG, CUS, { ...PASS, signer: 'lx' } as Entry]).rule).toBe('A1'));
  it('A2: waiver', () => expect(run([M, WAIV, CUS, PASS]).rule).toBe('A2'));
  it('A3: pending', () => expect(run([M, REG]).rule).toBe('A3'));
  it('A4: AI can lift GREEN to AMBER', () =>
    expect(run([M, REG, CUS, PASS], { ai: { risk: 0.9, modelVersion: 'iso-1', topFactors: ['scan spike'] } }).rule).toBe('A4'));
  it('AI can never clear RED', () =>
    expect(run([WAIV], { ai: { risk: 0, modelVersion: 'iso-1', topFactors: [] } }).colour).toBe('RED'));
});

describe('QR and GTIN', () => {
  const r = { network: 'preprod' as const, policyId: 'ab'.repeat(28), assetName: 'cd'.repeat(32) };
  it('round-trips URL and compact', () => {
    expect(decodeQr(encodeQrUrl(r))).toEqual(r);
    expect(decodeQr(encodeQrCompact(r))).toEqual(r);
  });
  it('v2 round-trips with a per-unit serial', () => {
    const r2 = { ...r, serial: 'K7QM2X9PTR' };
    expect(decodeQr(encodeQrUrl(r2))).toEqual(r2);
    expect(decodeQr(encodeQrCompact(r2))).toEqual(r2);
    expect(encodeQrCompact(r2).startsWith('MS2|')).toBe(true);
  });
  it('rejects a bad serial', () => expect(() => encodeQrCompact({ ...r, serial: 'bad serial' })).toThrow('QR_SERIAL'));
  it('detects a corrupted QR', () => expect(() => decodeQr(encodeQrCompact(r).replace('|ab', '|ac'))).toThrow('QR_CRC'));
  it('validates GTIN check digit', () => { expect(isValidGtin14('08901234567890')).toBe(true); expect(isValidGtin14('08901234567893')).toBe(false); });
});
