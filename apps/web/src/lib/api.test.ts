// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { scriptAddress, serializeAddressObj, serializeData } from '../../../../packages/sdk-cardano/node_modules/@meshsdk/core/dist/index.js';
import { batchDatumData, registryDatumData, REGISTRY_TOKEN_HEX, type ChainProvider } from '../../../../packages/sdk-cardano/src/index.js';
import { batchKeyOf, orgIdOf, type Entry } from '../../../../packages/shared/src/index.js';
import { ApiClientError, apiJson, chainProviders, loadCheckedBatch } from './api';

const SEAL = 'c3'.repeat(28), REG = 'aa'.repeat(28), H = '00'.repeat(31) + '01';
const pins = { sealPolicy: SEAL, registryPolicy: REG, network: 'preprod' as const };
const now = 1_765_000_000_000;
const org = orgIdOf('XX-DEMO-PHARMA-0001');
const key = batchKeyOf('08901234567890', 'IG2310A', org);
const sig = (vkh: string, role: Entry['type'] extends string ? string : never, orgId = H) =>
  ({ vkh, vk: null, role, orgId, activeFrom: 0, revokedAt: null, revokedReason: null });
const reg = { governors: ['09'.repeat(28)], threshold: 1, relayerThreshold: 2, midnightContract: H, nonce: 1,
  signers: [sig('02'.repeat(28), 'Manufacturer', org), sig('04'.repeat(28), 'Regulator'), sig('05'.repeat(28), 'Customs'), sig('06'.repeat(28), 'Lab')] };
const datum = { batchKey: key, gtin: '08901234567890', batchNo: 'IG2310A', claimedMfrOrg: org, quantity: 6195, expiry: now + 1e10,
  importer: '01'.repeat(28), entries: [] };
const addr = (h: string) => serializeAddressObj(scriptAddress(h), 0);
const utxo = (p: string, n: string, d: string, tx: string) => ({ txHash: tx, outputIndex: 0, address: addr(p), datumCbor: d, datumHash: null,
  assets: [{ unit: 'lovelace', quantity: '3000000' }, { unit: p + n, quantity: '1' }] });
const provider = (): ChainProvider => ({ name: 'stub', tip: async () => ({ slot: 1, hash: 'h', timeMs: now - 5000 }),
  assetUtxos: async (p, n) => p === REG
    ? [utxo(REG, REGISTRY_TOKEN_HEX, serializeData(registryDatumData(reg as never), 'JSON'), '33'.repeat(32))]
    : n === key ? [utxo(SEAL, key, serializeData(batchDatumData(datum as never), 'JSON'), '11'.repeat(32))] : [] });
const notFound = () => new Response(JSON.stringify({ error: { code: 'BATCH_NOT_FOUND', message: 'No MedSeal record for this code', details: null } }), { status: 404 });

describe('api client', () => {
  it('reads code, message, and details from the error envelope', async () => {
    const fetch = async () => new Response(JSON.stringify({ error: { code: 'GTIN_INVALID', message: 'GTIN-14 check digit is wrong', details: { gtin: '1' } } }), { status: 400 });
    await expect(apiJson('/v1/batches/lookup', undefined, 'http://api', fetch)).rejects.toMatchObject({
      name: 'ApiClientError', status: 400, code: 'GTIN_INVALID', details: { gtin: '1' },
    });
    await expect(apiJson('/v1/batches/lookup', undefined, 'http://api', fetch)).rejects.toBeInstanceOf(ApiClientError);
  });

  it('ignores a single named provider', async () => {
    expect(await chainProviders('koios')).toEqual([]);
    expect(await chainProviders('koios,kupo:http://127.0.0.1:9')).toHaveLength(2);
  });

  it('a 404 BATCH_NOT_FOUND with no chain record is GREY Not registered', async () => {
    const other = batchKeyOf('08901234567890', 'FAKE1', org);
    const r = await loadCheckedBatch(SEAL + other, { fetch: async () => notFound(), providers: [provider(), provider()], pins, now });
    expect(r.display).toMatchObject({ state: 'UNVERIFIED', colour: 'GREY', banner: 'Not registered' });
  });

  it('a 404 does not hide a batch the chain does have', async () => {
    const r = await loadCheckedBatch(SEAL + key, { fetch: async () => notFound(), providers: [provider(), provider()], pins, now });
    expect(r.display.colour).toBe('RED');
    expect(r.display.banner).not.toBe('Not registered');
  });

  it('a server GREEN is GREY when the chain cannot confirm', async () => {
    const down: ChainProvider = { name: 'down', tip: async () => { throw new Error('DOWN'); }, assetUtxos: async () => [] };
    const r = await loadCheckedBatch(SEAL + key, {
      fetch: async () => new Response(JSON.stringify({ colour: 'GREEN', rule: 'G' }), { status: 200 }),
      providers: [down, down], pins, now,
    });
    expect(r.display).toMatchObject({ state: 'UNVERIFIED', colour: 'GREY' });
  });

  it('a QR for another policy is rejected before lookup', async () => {
    let called = false;
    const r = await loadCheckedBatch('dd'.repeat(28) + key, {
      fetch: async () => { called = true; return new Response('{}', { status: 200 }); },
      providers: [provider(), provider()], pins, now,
    });
    expect(called).toBe(false);
    expect(r.display).toMatchObject({ colour: 'RED', banner: 'This code is not from the MedSeal registry.' });
  });
});
