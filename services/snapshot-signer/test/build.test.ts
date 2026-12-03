// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { scriptAddress, serializeAddressObj, serializeData } from '../../../packages/sdk-cardano/node_modules/@meshsdk/core/dist/index.js';
import { batchDatumData, registryDatumData, REGISTRY_TOKEN_HEX, type ChainProvider, type RawUtxo } from '../../../packages/sdk-cardano/src/index.js';
import { batchKeyOf, orgIdOf, type BatchDatum, type Entry, type RegistryDatum } from '../../../packages/shared/src/index.js';
import { buildSnapshotFromChain, checkSnapshotAgainstChain } from '../src/build.js';

const SEAL = 'c3'.repeat(28), REG = 'aa'.repeat(28), H = '00'.repeat(31) + '01';
const pins = { sealPolicy: SEAL, registryPolicy: REG, network: 'preprod' as const };
const now = 1_765_000_000_000;
const org = orgIdOf('XX-DEMO-PHARMA-0001');
const sig = (vkh: string, role: any, orgId = H) => ({ vkh, vk: null, role, orgId, activeFrom: 0, revokedAt: null, revokedReason: null });
const registry: RegistryDatum = { governors: ['09'.repeat(28)], threshold: 1, relayerThreshold: 2, midnightContract: H, nonce: 1,
  signers: [sig('02'.repeat(28), 'Manufacturer', org), sig('04'.repeat(28), 'Regulator'), sig('05'.repeat(28), 'Customs'), sig('06'.repeat(28), 'Lab')] };
const M: Entry = { type: 'ManufacturerAttest', signer: '02'.repeat(28), docHash: H };
const R: Entry = { type: 'RegulatorAttest', signer: '04'.repeat(28), status: { kind: 'Registered', regNoHash: H }, docHash: H };
const C: Entry = { type: 'CustomsAttest', signer: '05'.repeat(28), entryHash: H };
const P: Entry = { type: 'LabResult', signer: '06'.repeat(28), outcome: 'Pass', reportHash: H };
const mk = (batchNo: string, e: Entry[]): BatchDatum => ({ batchKey: batchKeyOf('08901234567890', batchNo, org), gtin: '08901234567890', batchNo,
  claimedMfrOrg: org, quantity: 1, expiry: now + 1e10, importer: '01'.repeat(28), entries: e.map((entry, i) => ({ entry, at: now - 1e5 + i })) });
const green = mk('B1', [M, R, C, P]), red = mk('B2', [R, C, P]);
const addr = (h: string) => serializeAddressObj(scriptAddress(h), 0);
const u = (policy: string, name: string, d: string, tx: string): RawUtxo => ({ txHash: tx, outputIndex: 0, address: addr(policy), datumCbor: d,
  datumHash: null, assets: [{ unit: 'lovelace', quantity: '3000000' }, { unit: policy + name, quantity: '1' }] });
const chain = (batches: BatchDatum[]): ChainProvider => ({
  name: 'fake', tip: async () => ({ slot: 99, hash: 'ab'.repeat(32), timeMs: now - 1000 }),
  policyAssets: async () => batches.map((b) => b.batchKey),
  assetUtxos: async (p, n) => p === REG ? [u(REG, REGISTRY_TOKEN_HEX, serializeData(registryDatumData(registry), 'JSON'), '33'.repeat(32))]
    : batches.filter((b) => b.batchKey === n).map((b, i) => u(SEAL, n, serializeData(batchDatumData(b), 'JSON'), String(i + 1).repeat(64).slice(0, 64))),
});

describe('snapshot signer (chain only)', () => {
  it('builds the body from chain colours with UTxO + datum hash per entry', async () => {
    const body = JSON.parse(await buildSnapshotFromChain([chain([green, red]), chain([green, red])], pins, { now }));
    expect(body.batches.map((b: any) => b.c).sort()).toEqual(['GREEN', 'RED']);
    expect(body.batches.every((b: any) => /^[0-9a-f]{64}#0$/.test(b.u) && /^[0-9a-f]{64}$/.test(b.d))).toBe(true);
    expect(body.greenMaxAgeHours).toBe(6);
  });
  it('refuses to build when providers disagree (never signs a partial view)', async () => {
    await expect(buildSnapshotFromChain([chain([green, red]), chain([green])], pins, { now })).rejects.toThrow(/DISAGREE/);
  });
  it('a co-signer rejects a body where a RED batch was flipped to GREEN', async () => {
    const body = await buildSnapshotFromChain([chain([green, red])], pins, { now });
    expect((await checkSnapshotAgainstChain(body, [chain([green, red])], pins, now)).ok).toBe(true);
    const forged = body.replace('"c":"RED","r":"R2"', '"c":"GREEN","r":"G"');
    const r = await checkSnapshotAgainstChain(forged, [chain([green, red])], pins, now);
    expect(r.ok).toBe(false); expect(r.problems.length).toBe(2);
  });
});
