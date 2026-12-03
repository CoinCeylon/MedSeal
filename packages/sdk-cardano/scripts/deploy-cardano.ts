// One-time Cardano Preprod deployment: registry NFT (one-shot) + reference scripts.
// Usage: DEPLOYER_MNEMONIC="..." GOV_MNEMONICS="m1|m2|m3" \
//        npx tsx scripts/deploy-cardano.ts scripts/initial-registry.json
// Preprod reads and submits go through public Koios. An existing Blockfrost project id is optional.
// Prints the .env values (REGISTRY_SEED_TX, REGISTRY_SEED_INDEX, REF_SCRIPT_TX, policy ids). TESTNET ONLY.
// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { BlockfrostProvider, KoiosProvider, MeshWallet, deserializeAddress } from '@meshsdk/core';
import type { RegistryDatum } from '../../shared/src/index.js';
import { batchSealScript, registryScript } from '../src/config.js';
import { buildDeployRefScripts, buildRegistryMint, type Ctx } from '../src/txs.js';

const need = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`${k} missing`); return v; };
const blockfrostId = process.env.BLOCKFROST_CARDANO_PROJECT_ID;
const provider = blockfrostId ? new BlockfrostProvider(blockfrostId) : new KoiosProvider('preprod');
const mk = async (m: string) => { const w = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider,
  key: { type: 'mnemonic', words: m.trim().split(/\s+/) } }); await w.init(); return w; };
const waitTx = (h: string) => new Promise<void>((res) => provider.onTxConfirmed(h, () => res(), 100));

const deployer = await mk(need('DEPLOYER_MNEMONIC'));
const govs = await Promise.all(need('GOV_MNEMONICS').split('|').map(mk));
const bp = JSON.parse(readFileSync(new URL('../../../contracts/cardano/plutus.json', import.meta.url), 'utf8'));
const initial: RegistryDatum = JSON.parse(readFileSync(process.argv[2], 'utf8'));
initial.governors = await Promise.all(govs.map(async (g) => deserializeAddress(await g.getChangeAddress()).pubKeyHash));
initial.nonce = 0;

const [seed] = await deployer.getUtxos();                     // consumed by the mint => policy can never mint again
const registry = registryScript(bp, seed.input.txHash, seed.input.outputIndex, 0);
const seal = batchSealScript(bp, registry.hash, process.env.NETWORK_TAG ?? 'medseal:preprod:v1', 0);
const ctx: Ctx = { provider, registry, seal, refScripts: { registry: { txHash: '', outputIndex: 1 }, seal: { txHash: '', outputIndex: 0 } } };

// 1) registry mint: every governor listed as required signer signs (threshold of them would also do)
let tx = await buildRegistryMint(ctx, deployer, seed, initial, initial.governors);
for (const g of govs) tx = await g.signTx(tx, true);
const regTx = await deployer.submitTx(await deployer.signTx(tx, true));
console.log('registry mint tx', regTx); await waitTx(regTx);

// 2) reference scripts (55 tADA locked forever at the batch_seal address, datum-less => unspendable)
const refTx = await deployer.submitTx(await deployer.signTx(await buildDeployRefScripts(ctx, deployer)));
console.log('ref scripts tx', refTx); await waitTx(refTx);

console.log(`\n# paste into .env\nREGISTRY_SEED_TX=${seed.input.txHash}\nREGISTRY_SEED_INDEX=${seed.input.outputIndex}\nREF_SCRIPT_TX=${refTx}
REF_SEAL_INDEX=0\nREF_REGISTRY_INDEX=1\n# info\nREGISTRY_POLICY=${registry.hash}\nBATCH_SEAL_POLICY=${seal.hash}\nBATCH_SEAL_ADDRESS=${seal.address}`);
