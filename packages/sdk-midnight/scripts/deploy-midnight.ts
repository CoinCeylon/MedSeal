// One-time Midnight Preview deployment of reports.compact. Needs a funded (tNIGHT -> DUST) wallet seed
// and a local proof server on :6300. No Blockfrost project id. Usage:
//   DEPLOYER_SEED=<64 hex> REGISTRAR_SK=<64 hex> PRIVATE_STORE_PASSWORD=... npx tsx scripts/deploy-midnight.ts
// SPDX-License-Identifier: Apache-2.0
import pino from 'pino';
import { deployReports, nodeProviders, preprodEnv } from '../src/node.js';

const need = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`${k} missing`); return v; };
const env = preprodEnv();
const { providers, wallet } = await nodeProviders(pino(), env, need('DEPLOYER_SEED'), '../../contracts/midnight/managed/reports', need('PRIVATE_STORE_PASSWORD'));
const address = await deployReports(providers, Buffer.from(need('REGISTRAR_SK'), 'hex'), Number(process.env.ALERT_THRESHOLD ?? 3));
console.log(`MIDNIGHT_CONTRACT_ADDRESS=${address}`);
await wallet.stop?.();
process.exit(0);
