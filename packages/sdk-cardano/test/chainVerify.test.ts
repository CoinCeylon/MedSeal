// SPDX-License-Identifier: Apache-2.0
// The DB-trust fix, tested: the client reaches the right colour from chain data alone and
// catches lying providers, a forged datum, a wrong script, and a malicious unsigned tx.
import { describe, expect, it } from 'vitest';
import { scriptAddress, serializeAddressObj, serializeData, pubKeyAddress } from '@meshsdk/core';
import { batchDatumData, registryDatumData } from '../src/data.js';
import { verifyBatchOnChain, type Pins } from '../src/chainVerify.js';
import { checkIntent } from '../src/inspectTx.js';
import { REGISTRY_TOKEN_HEX } from '../src/config.js';
import type { ChainProvider, RawUtxo } from '../src/providers.js';
import { batchKeyOf, concat, fromHex, orgIdOf, toHex, type BatchDatum, type Entry, type RegistryDatum } from '../../shared/src/index.js';

const SEAL = 'c3'.repeat(28), REG = 'aa'.repeat(28);
const pins: Pins = { sealPolicy: SEAL, registryPolicy: REG, network: 'preprod' };
const now = 1_765_000_000_000;
const org = orgIdOf('XX-DEMO-PHARMA-0001');
const key = batchKeyOf('08901234567890', 'IG2310A', org);
const H = '00'.repeat(31) + '01';
const sig = (vkh: string, role: any, orgId = H) => ({ vkh, vk: null, role, orgId, activeFrom: 0, revokedAt: null, revokedReason: null });
const registry: RegistryDatum = { governors: ['09'.repeat(28)], threshold: 1, relayerThreshold: 2, midnightContract: H, nonce: 1,
  signers: [sig('01'.repeat(28), 'Importer'), sig('02'.repeat(28), 'Manufacturer', org), sig('04'.repeat(28), 'Regulator'),
    sig('05'.repeat(28), 'Customs'), sig('06'.repeat(28), 'Lab')] };
const entries = (...e: Entry[]) => e.map((entry, i) => ({ entry, at: now - 10_000 + i }));
const M: Entry = { type: 'ManufacturerAttest', signer: '02'.repeat(28), docHash: H };
const R: Entry = { type: 'RegulatorAttest', signer: '04'.repeat(28), status: { kind: 'Registered', regNoHash: H }, docHash: H };
const C: Entry = { type: 'CustomsAttest', signer: '05'.repeat(28), entryHash: H };
const P: Entry = { type: 'LabResult', signer: '06'.repeat(28), outcome: 'Pass', reportHash: H };
const F: Entry = { type: 'LabResult', signer: '06'.repeat(28), outcome: 'Fail', reportHash: H };
const batch = (e: Entry[]): BatchDatum => ({ batchKey: key, gtin: '08901234567890', batchNo: 'IG2310A', claimedMfrOrg: org,
  quantity: 100, expiry: now + 1e10, importer: '01'.repeat(28), entries: entries(...e) });
const addr = (h: string) => serializeAddressObj(scriptAddress(h), 0);
const utxo = (policy: string, name: string, datumCbor: string, txHash = '11'.repeat(32), outputIndex = 0, at = addr(policy)): RawUtxo =>
  ({ txHash, outputIndex, address: at, datumCbor, datumHash: null, assets: [{ unit: 'lovelace', quantity: '3000000' }, { unit: policy + name, quantity: '1' }] });
const regU = utxo(REG, REGISTRY_TOKEN_HEX, serializeData(registryDatumData(registry), 'JSON'), '33'.repeat(32), 0);

function fake(name: string, batchUtxos: RawUtxo[], opt: { tipAge?: number; fail?: boolean } = {}): ChainProvider {
  return {
    name,
    async tip() { if (opt.fail) throw new Error('DOWN'); return { slot: 1, hash: 'h', timeMs: now - (opt.tipAge ?? 20_000) }; },
    async assetUtxos(p, n) { return p === REG && n === REGISTRY_TOKEN_HEX ? [regU] : p === SEAL && n === key ? batchUtxos : []; },
  };
}
const good = (e: Entry[]) => [utxo(SEAL, key, serializeData(batchDatumData(batch(e)), 'JSON'))];

describe('verifyBatchOnChain (no API, no DB)', () => {
  it('GREEN from chain data when two providers agree', async () => {
    const r = await verifyBatchOnChain(key, [fake('a', good([M, R, C, P])), fake('b', good([M, R, C, P]))], pins, { now });
    expect(r.ok).toBe(true); expect(r.colour!.colour).toBe('GREEN');
    expect(r.explorer).toBe(`https://preprod.cardanoscan.io/transaction/${'11'.repeat(32)}`);
  });
  it('a FAIL on chain is RED whatever the server says', async () => {
    const r = await verifyBatchOnChain(key, [fake('a', good([M, R, C, F]))], pins, { now });
    expect(r.colour!.rule).toBe('R3');
  });
  it('providers that disagree are not trusted', async () => {
    const r = await verifyBatchOnChain(key, [fake('a', good([M, R, C, P])), fake('b', good([M, R, C, F]))], pins, { now });
    expect(r.failure).toBe('PROVIDERS_DISAGREE');
  });
  it('quorum not met when one of two providers is down (censorship / outage)', async () => {
    const r = await verifyBatchOnChain(key, [fake('a', good([M])), fake('b', [], { fail: true })], pins, { now });
    expect(r.failure).toBe('NO_PROVIDER');
  });
  it('a stale provider is ignored', async () => {
    const r = await verifyBatchOnChain(key, [fake('a', good([M]), { tipAge: 3600_000 })], pins, { now });
    expect(r.failure).toBe('NO_PROVIDER');
  });
  it('a token at a non-seal address is rejected', async () => {
    const u = good([M, R, C, P]); u[0].address = addr('dd'.repeat(28));
    expect((await verifyBatchOnChain(key, [fake('a', u)], pins, { now })).failure).toBe('BAD_ADDRESS');
  });
  it('a provider-reported datum hash that does not match the bytes is rejected', async () => {
    const u = good([M, R, C, P]); u[0].datumHash = 'ff'.repeat(32);
    expect((await verifyBatchOnChain(key, [fake('a', u)], pins, { now })).failure).toBe('BAD_DATUM_HASH');
  });
  it('two records for one batch => R0 RED', async () => {
    const u = [...good([M, R, C, P]), utxo(SEAL, key, serializeData(batchDatumData(batch([M, R, C, P])), 'JSON'), '22'.repeat(32))];
    expect((await verifyBatchOnChain(key, [fake('a', u)], pins, { now })).colour!.rule).toBe('R0');
  });
});

describe('checkIntent (verify the unsigned tx before signing)', () => {
  // minimal tx CBOR built by hand: body {1: outputs, 2: fee, 14: required signers}
  const head = (m: number, n: number) => n < 24 ? Uint8Array.of((m << 5) | n) : n < 256 ? Uint8Array.of((m << 5) | 24, n)
    : n < 65536 ? Uint8Array.of((m << 5) | 25, n >> 8, n & 255) : Uint8Array.of((m << 5) | 26, n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255);
  const bs = (b: Uint8Array) => concat(head(2, b.length), b);
  const arr = (...x: Uint8Array[]) => concat(head(4, x.length), ...x);
  const map = (...x: Uint8Array[]) => concat(head(5, x.length / 2), ...x);
  const out = (addrHex: string, datum?: string) => datum
    ? map(head(0, 0), bs(fromHex(addrHex)), head(0, 1), head(0, 3_000_000), head(0, 2), arr(head(0, 1), concat(Uint8Array.of(0xd8, 24), bs(fromHex(datum)))))
    : map(head(0, 0), bs(fromHex(addrHex)), head(0, 1), head(0, 5_000_000));
  const me = '0b'.repeat(28);
  const myAddr = serializeAddressObj(pubKeyAddress(me), 0);
  const tx = (outs: Uint8Array[], fee = 200_000, signers = ['06'.repeat(28)], mint?: Uint8Array) => toHex(arr(
    map(head(0, 1), arr(...outs), head(0, 2), head(0, fee),
      ...(mint ? [head(0, 9), mint] : []),
      head(0, 14), arr(...signers.map((s) => bs(fromHex(s))))),
    map(), Uint8Array.of(0xf5), Uint8Array.of(0xf6)));
  const old = batch([M, R, C]);
  const next = (e: Entry) => ({ ...old, entries: [...old.entries, { entry: e, at: now - 30_000 }] });
  const d = (b: BatchDatum) => serializeData(batchDatumData(b), 'JSON');
  const intent = { sealPolicy: SEAL, oldDatum: old, newEntry: P, ownAddresses: [myAddr], requiredSigners: ['06'.repeat(28)], now };
  it('accepts exactly what the user approved', () =>
    { const r = checkIntent(tx([out('70' + SEAL, d(next(P))), out('60' + me)]), intent); expect(r).toMatchObject({ ok: true }); });
  it('rejects a PASS swapped for a different entry by a compromised API', () =>
    expect(checkIntent(tx([out('70' + SEAL, d(next(F))), out('60' + me)]), intent).problems).toContain('new entry differs from what you approved'));
  it('rejects change sent to someone else', () =>
    expect(checkIntent(tx([out('70' + SEAL, d(next(P))), out('60' + 'ee'.repeat(28))]), intent).ok).toBe(false));
  it('rejects a huge fee and extra required signers', () => {
    const r = checkIntent(tx([out('70' + SEAL, d(next(P)))], 9_000_000, ['06'.repeat(28), '07'.repeat(28)]), intent);
    expect(r.problems.length).toBe(2);
  });
  it('exposes the SR-17 fields the sign guard reads', () => {
    const other = 'd4'.repeat(28);
    const mint = map(bs(fromHex(other)), map(bs(fromHex(key)), head(0, 1)));
    const r = checkIntent(tx([out('70' + SEAL, d(next(P))), out('60' + me)], 200_000, ['06'.repeat(28)], mint), intent);
    expect(r.ok).toBe(true);
    expect(r.view).toEqual({
      policies: [SEAL, other].sort(),
      mintedAssetNames: [key],
      scriptOutputCount: 1,
      newEntryType: 'LabResult',
      requiredSigners: ['06'.repeat(28)],
      fee: 200_000n,
    });
  });
});
