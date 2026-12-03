// SPDX-License-Identifier: Apache-2.0
// One pass of one relayer, used by the T14 test. It signs the Midnight alert in the environment
// and posts only if that payload matches the job. It does not open the Midnight websocket.
import { ed25519 } from '@noble/curves/ed25519';
import { deliverOnce, signAlert } from './relayer.js';

const skHex = process.env.RELAYER_SK ?? '';
const api = process.env.API_URL ?? '';
const tag = process.env.NETWORK_TAG ?? '';
const contract = process.env.MIDNIGHT_CONTRACT_ADDRESS ?? '';
const batchKey = process.env.T14_BATCH_KEY ?? '';
const tx = process.env.T14_TX ?? '';
const hospitalCount = Number(process.env.T14_HOSPITAL_COUNT);
const alertSeq = Number(process.env.T14_ALERT_SEQ);
const hex32 = /^[0-9a-f]{64}$/;
if (!hex32.test(skHex) || !api || !tag || !hex32.test(contract) || !hex32.test(batchKey) || !hex32.test(tx)
  || !Number.isInteger(hospitalCount) || !Number.isInteger(alertSeq)) {
  console.error('T14_ENV');
  process.exit(1);
}

const sk = Buffer.from(skHex, 'hex');
const vk = Buffer.from(ed25519.getPublicKey(sk)).toString('hex');
const local = signAlert(tag, contract, { batchKey, hospitalCount, alertSeq }, tx, sk);
await deliverOnce([local], vk, api);
