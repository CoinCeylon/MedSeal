// SPDX-License-Identifier: Apache-2.0
// MedSeal relayer. Run by 3 INDEPENDENT organisations (e.g. university, professional body, NGO),
// each with its own Ed25519 key registered on-chain as role Relayer. Signs an alert only after
// deriving it ITSELF from the Midnight public state: it never trusts the API's job content.
import { ed25519 } from '@noble/curves/ed25519';
import { z } from 'zod';
import { watchContract } from '../../../packages/sdk-midnight/src/watch.js';
import { alertPayloadHex, type AlertMsg } from '../../../packages/shared/src/index.js';

const env = z.object({
  RELAYER_SK: z.string().regex(/^[0-9a-f]{64}$/),          // keep in a secret store; NEVER commit
  API_URL: z.string().url(),
  MIDNIGHT_INDEXER_WS_URL: z.string().startsWith('wss://'),
  MIDNIGHT_CONTRACT_ADDRESS: z.string().regex(/^[0-9a-f]{64}$/),
  MIDNIGHT_DEPLOY_HEIGHT: z.coerce.number().int().min(0),
  NETWORK_TAG: z.string().default('medseal:preprod:v1'),
}).parse(process.env);

const sk = Buffer.from(env.RELAYER_SK, 'hex');
const vk = Buffer.from(ed25519.getPublicKey(sk)).toString('hex');
const pending: { msg: AlertMsg; payloadHex: string; sig: string }[] = [];
console.log(`relayer vk=${vk} (must be an active Relayer in the registry)`);

async function deliver() {
  for (const p of [...pending]) {
    const r = await fetch(`${env.API_URL}/v1/relay/jobs`);
    const { items } = (await r.json()) as { items: { id: number; batchKey: string; alertSeq: number; payloadHex: string }[] };
    const job = items.find((j) => j.batchKey === p.msg.batchKey && j.alertSeq === p.msg.alertSeq);
    if (!job) continue;                                      // API has not seen it yet: retry next round
    if (job.payloadHex !== p.payloadHex) { console.error('PAYLOAD MISMATCH - refusing, alert operators', job, p); continue; }
    const res = await fetch(`${env.API_URL}/v1/relay/jobs/${job.id}/signatures`, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ vk, sig: p.sig, payloadHex: p.payloadHex }) });
    if (res.ok || res.status === 409) pending.splice(pending.indexOf(p), 1);
    console.log(`job ${job.id}: ${res.status} ${await res.text()}`);
  }
}

watchContract(env.MIDNIGHT_INDEXER_WS_URL, env.MIDNIGHT_CONTRACT_ADDRESS, env.MIDNIGHT_DEPLOY_HEIGHT, new Set(), (ev) => {
  for (const a of ev.newAlerts) {
    const msg: AlertMsg = { networkTag: env.NETWORK_TAG, midnightContract: env.MIDNIGHT_CONTRACT_ADDRESS, batchKey: a.batchKey,
      hospitalCount: a.hospitalCount, alertSeq: a.alertSeq, midnightTxRef: ev.txHash };
    const payloadHex = alertPayloadHex(msg);
    pending.push({ msg, payloadHex, sig: Buffer.from(ed25519.sign(Buffer.from(payloadHex, 'hex'), sk)).toString('hex') });
  }
}, (e) => { console.error(e); process.exit(1); });          // let Docker restart us; replay is idempotent

setInterval(() => void deliver().catch(console.error), 15_000);
