// Cross-language vectors: TS encoders must produce byte-identical CBOR to Aiken.
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { serializeData } from '@meshsdk/core';
import { batchDatumData } from '../src/data.js';
import { decodeBatchDatum } from '../src/decode.js';
import { alertPayloadHex, batchKeyOf, orgIdOf, type BatchDatum } from '../../shared/src/index.js';

const AIKEN_CBOR = 'D8799F58204716FF43EA57A3E40CD611D970BBCC483FBD1F4F9F781078B213306BB640F25A4E303839303132333435363738393047494732333130415820EE9077CE6E9383A68957D5B2292970BC49DE439C54A0520D2B070EADF5DAE4CB1918331B000001A249E3DE00581C010101010101010101010101010101010101010101010101010101019FD8799FD87A9F581C04040404040404040404040404040404040404040404040404040404D87A9F58200000000000000000000000000000000000000000000000000000000000000001FF58200000000000000000000000000000000000000000000000000000000000000001FF1B0000019AF232B200FFD8799FD87C9F581C06060606060606060606060606060606060606060606060606060606D87A8058200000000000000000000000000000000000000000000000000000000000000001FF1B0000019AF23438A0FFFFFF'.toLowerCase();
const H1 = '00'.repeat(31) + '01';

const datum: BatchDatum = {
  batchKey: '4716ff43ea57a3e40cd611d970bbcc483fbd1f4f9f781078b213306bb640f25a',
  gtin: '08901234567890', batchNo: 'IG2310A',
  claimedMfrOrg: 'ee9077ce6e9383a68957d5b2292970bc49de439c54a0520d2b070eadf5dae4cb',
  quantity: 6195, expiry: 1796536000000, importer: '01'.repeat(28),
  entries: [
    { entry: { type: 'RegulatorAttest', signer: '04'.repeat(28), status: { kind: 'Waiver', worIdHash: H1 }, docHash: H1 }, at: 1765000000000 },
    { entry: { type: 'LabResult', signer: '06'.repeat(28), outcome: 'Fail', reportHash: H1 }, at: 1765000100000 },
  ],
};

describe('cross-language vectors', () => {
  it('org id and batch key match Aiken checks.batch_key_of', () => {
    const org = orgIdOf('XX-DEMO-PHARMA-0001');
    expect(org).toBe(datum.claimedMfrOrg);
    expect(batchKeyOf('08901234567890', 'IG2310A', org)).toBe(datum.batchKey);
  });
  it('BatchDatum CBOR is byte-identical to Aiken cbor.serialise', () => {
    expect(serializeData(batchDatumData(datum), 'JSON').toLowerCase()).toBe(AIKEN_CBOR);
  });
  it('decoder round-trips', () => {
    expect(decodeBatchDatum(AIKEN_CBOR)).toEqual(datum);
  });
  it('alert payload matches the vector signed in the Aiken tests', () => {
    expect(alertPayloadHex({ networkTag: 'medseal:preprod:v1', midnightContract: '11'.repeat(32), batchKey: datum.batchKey,
      hospitalCount: 3, alertSeq: 1, midnightTxRef: '22'.repeat(32) }))
      .toBe('c21902030802c93e339d93d3f1b9f58bada337c7c7319450aaf083201dca08ab');
  });
});

describe('min-ADA sizing', () => {
  it('grows with entries and never drops below the 3 tADA floor', async () => {
    const { minRecordLovelace } = await import('../src/txs.js');
    const empty = minRecordLovelace({ ...datum, entries: [] });
    const two = minRecordLovelace(datum);
    const many = minRecordLovelace({ ...datum, entries: Array(20).fill(datum.entries[1]) });
    expect(empty).toBe(3_000_000n);
    expect(two).toBeGreaterThanOrEqual(empty);
    expect(many).toBeGreaterThan(two);
    expect(Number(many) / 1e6).toBeLessThan(15);
  });
});
