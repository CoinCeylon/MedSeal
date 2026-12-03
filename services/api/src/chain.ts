// SPDX-License-Identifier: Apache-2.0
// Cardano context shared by routes and workers (one Blockfrost provider, derived script addresses).
import { readFileSync } from 'node:fs';
import { BlockfrostProvider, batchSealScript, registryScript, type Ctx } from '../../../packages/sdk-cardano/src/index.js';
import { env } from './env.js';

const bp = JSON.parse(readFileSync(new URL('../../../contracts/cardano/plutus.json', import.meta.url), 'utf8'));
export const provider = new BlockfrostProvider(env.BLOCKFROST_CARDANO_PROJECT_ID);
export const registry = registryScript(bp, env.REGISTRY_SEED_TX, env.REGISTRY_SEED_INDEX, 0);
export const seal = batchSealScript(bp, registry.hash, env.NETWORK_TAG, 0);
export const ctx: Ctx = {
  provider, registry, seal,
  refScripts: { seal: { txHash: env.REF_SCRIPT_TX, outputIndex: env.REF_SEAL_INDEX },
                registry: { txHash: env.REF_SCRIPT_TX, outputIndex: env.REF_REGISTRY_INDEX } },
};
