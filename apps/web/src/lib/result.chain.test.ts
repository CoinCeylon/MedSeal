// SPDX-License-Identifier: Apache-2.0
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { scriptAddress, serializeAddressObj, serializeData } from '../../../../packages/sdk-cardano/node_modules/@meshsdk/core/dist/index.js';
import { batchDatumData, registryDatumData, REGISTRY_TOKEN_HEX, type ChainProvider } from '../../../../packages/sdk-cardano/src/index.js';
import { batchKeyOf, orgIdOf } from '../../../../packages/shared/src/index.js';
import { ResultBody } from '../components/ResultPanel.js';
import { loadCheckedBatch } from './api.js';
import { toResultModel } from './resultView.js';

const SEAL = 'c3'.repeat(28), REG = 'aa'.repeat(28), H = '00'.repeat(31) + '01';
const pins = { sealPolicy: SEAL, registryPolicy: REG, network: 'preprod' as const };
const now = 1_765_000_000_000;
const org = orgIdOf('XX-DEMO-PHARMA-0001');
const key = batchKeyOf('08901234567890', 'IG2310A', org);
const sig = (vkh: string, role: string, orgId = H) => ({ vkh, vk: null, role, orgId, activeFrom: 0, revokedAt: null, revokedReason: null });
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
const green = async () => new Response(JSON.stringify({ colour: 'GREEN', rule: 'G', proof: { utxo: { txHash: '11'.repeat(32), outputIndex: 0 } } }), { status: 200 });
const html = (result: Awaited<ReturnType<typeof loadCheckedBatch>>) =>
  renderToStaticMarkup(createElement(MemoryRouter, null, createElement(ResultBody, { model: toResultModel(result), assetParam: `${SEAL}.${key}` })));

describe('SC-2 chain fixtures', () => {
  it('a blocked provider leaves a server GREEN as GREY', async () => {
    const down: ChainProvider = { name: 'down', tip: async () => { throw new Error('DOWN'); }, assetUtxos: async () => [] };
    const result = await loadCheckedBatch(SEAL + key, { fetch: green, providers: [down, down], pins, now });
    const page = await html(result);
    expect(result.display).toMatchObject({ state: 'UNVERIFIED', colour: 'GREY' });
    expect(page).toContain('Could not confirm on the blockchain');
    expect(page).not.toContain('SAFE TO USE');
  });

  it('an API GREEN over a chain RED shows RED and the mismatch banner', async () => {
    const result = await loadCheckedBatch(SEAL + key, { fetch: green, providers: [provider(), provider()], pins, now });
    const page = await html(result);
    expect(result.display).toMatchObject({ state: 'CHAIN_MISMATCH', colour: 'RED' });
    expect(page).toContain('SC-3');
    expect(page).toContain('DO NOT USE');
    expect(page).toContain('The database cannot lie.');
    expect(page).not.toContain('SAFE TO USE');
  });
});
