// SPDX-License-Identifier: Apache-2.0
// End-to-end of the DB-trust fix in the browser: a compromised API cannot make the scanner show GREEN.
import { describe, expect, it } from 'vitest';
import { scriptAddress, serializeAddressObj, serializeData } from '../../../../packages/sdk-cardano/node_modules/@meshsdk/core/dist/index.js';
import { batchDatumData, registryDatumData, REGISTRY_TOKEN_HEX, type ChainProvider } from '../../../../packages/sdk-cardano/src/index.js';
import { batchKeyOf, orgIdOf, type Entry } from '../../../../packages/shared/src/index.js';
import { checkBatch } from './verify';
import { guardedSign } from './signGuard';
import { newHospitalSecret, parseHandoverQr, staffHandoverQr } from './hospitalAdmin';

const SEAL = 'c3'.repeat(28), REG = 'aa'.repeat(28), H = '00'.repeat(31) + '01';
const pins = { sealPolicy: SEAL, registryPolicy: REG, network: 'preprod' as const };
const now = 1_765_000_000_000;
const org = orgIdOf('XX-DEMO-PHARMA-0001');
const key = batchKeyOf('08901234567890', 'IG2310A', org);
const sig = (vkh: string, role: any, orgId = H) => ({ vkh, vk: null, role, orgId, activeFrom: 0, revokedAt: null, revokedReason: null });
const reg = { governors: ['09'.repeat(28)], threshold: 1, relayerThreshold: 2, midnightContract: H, nonce: 1,
  signers: [sig('02'.repeat(28), 'Manufacturer', org), sig('04'.repeat(28), 'Regulator'), sig('05'.repeat(28), 'Customs'), sig('06'.repeat(28), 'Lab')] };
const W: Entry = { type: 'RegulatorAttest', signer: '04'.repeat(28), status: { kind: 'Waiver', worIdHash: H }, docHash: H };
const datum = { batchKey: key, gtin: '08901234567890', batchNo: 'IG2310A', claimedMfrOrg: org, quantity: 6195, expiry: now + 1e10,
  importer: '01'.repeat(28), entries: [{ entry: W, at: now - 1000 }] };      // waiver, no manufacturer: RED R2 on chain
const addr = (h: string) => serializeAddressObj(scriptAddress(h), 0);
const utxo = (p: string, n: string, d: string, tx: string) => ({ txHash: tx, outputIndex: 0, address: addr(p), datumCbor: d, datumHash: null,
  assets: [{ unit: 'lovelace', quantity: '3000000' }, { unit: p + n, quantity: '1' }] });
const provider = (up = true): ChainProvider => ({ name: 'koios', tip: async () => { if (!up) throw new Error('DOWN'); return { slot: 1, hash: 'h', timeMs: now - 5000 }; },
  assetUtxos: async (p, n) => p === REG ? [utxo(REG, REGISTRY_TOKEN_HEX, serializeData(registryDatumData(reg as any), 'JSON'), '33'.repeat(32))]
    : n === key ? [utxo(SEAL, key, serializeData(batchDatumData(datum as any), 'JSON'), '11'.repeat(32))] : [] });
const api = (body: object | null) => async () => new Response(body ? JSON.stringify(body) : '{}', { status: body ? 200 : 404 });
const compromised = api({ colour: 'GREEN', rule: 'G', proof: { utxo: { txHash: '11'.repeat(32), outputIndex: 0 } } });

describe('scanner trust decision', () => {
  it('a tampered API saying GREEN is overruled by the chain (RED R2, mismatch banner)', async () => {
    const r = await checkBatch(SEAL + key, { api: compromised, providers: [provider()], pins, now });
    expect(r.display).toMatchObject({ state: 'CHAIN_MISMATCH', colour: 'RED', rule: 'R2' });
    expect(r.explorer).toBe(`https://preprod.cardanoscan.io/transaction/${'11'.repeat(32)}`);
  });
  it('chain unreachable: the API GREEN is shown as GREY "unverified"', async () => {
    const r = await checkBatch(SEAL + key, { api: compromised, providers: [provider(false)], pins, now });
    expect(r.display).toMatchObject({ state: 'UNVERIFIED', colour: 'GREY' });
  });
  it('honest API + chain agree: VERIFIED', async () => {
    const r = await checkBatch(SEAL + key, { api: api({ colour: 'RED', rule: 'R2', proof: { utxo: { txHash: '11'.repeat(32), outputIndex: 0 } } }), providers: [provider()], pins, now });
    expect(r.display.state).toBe('VERIFIED');
  });
  it('a QR pointing at a different policy is rejected before any lookup', async () => {
    expect((await checkBatch('dd'.repeat(28) + key, { api: compromised, providers: [provider()], pins, now })).display.colour).toBe('RED');
  });
  it('the server has a record that the chain does not: flagged', async () => {
    const other = batchKeyOf('08901234567890', 'FAKE1', org);
    const r = await checkBatch(SEAL + other, { api: compromised, providers: [provider()], pins, now });
    expect(r.display).toMatchObject({ state: 'CHAIN_MISMATCH', colour: 'GREY' });
  });
});

describe('sign guard and hospital admin', () => {
  it('refuses to sign a tx that does not match the intent', async () => {
    let signed = false;
    const wallet = { signTx: async () => { signed = true; return 'w'; } };
    await expect(guardedSign(wallet, '84a0a0f5f6', { sealPolicy: SEAL, oldDatum: datum as any, newEntry: W, ownAddresses: [], requiredSigners: ['04'.repeat(28)], now }))
      .rejects.toThrow(/Refusing to sign/);
    expect(signed).toBe(false);
  });
  it('hospital secret is made locally; only the commitment leaves; staff QR has a check code', () => {
    const s = newHospitalSecret((h) => h.map((x) => x ^ 0xff), (n) => new Uint8Array(n).fill(1));
    expect(s.commitment).toBe('fe'.repeat(32));
    const { qr } = staffHandoverQr('TH-PERA', s.hsk);
    expect(parseHandoverQr(qr)).toEqual({ hospitalCode: 'TH-PERA', hsk: s.hsk });
    expect(() => parseHandoverQr(qr.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')))).toThrow('HANDOVER_CHECK');
  });
});
