// SPDX-License-Identifier: Apache-2.0
// MedSeal relayer. Run by 3 INDEPENDENT organisations (e.g. university, professional body, NGO),
// each with its own Ed25519 key registered on-chain as role Relayer. Signs an alert only after
// deriving it ITSELF from the Midnight public state: it never trusts the API's job content.
import { pathToFileURL } from 'node:url';
import { ed25519 } from '@noble/curves/ed25519';
import { z } from 'zod';
import { alertPayloadHex, type AlertMsg } from '../../../packages/shared/src/index.js';

export const envSchema = z.object({
  RELAYER_SK: z.string().regex(/^[0-9a-f]{64}$/),          // keep in a secret store; NEVER commit
  API_URL: z.string().url(),
  MIDNIGHT_INDEXER_WS_URL: z.string().startsWith('wss://'),
  MIDNIGHT_CONTRACT_ADDRESS: z.string().regex(/^[0-9a-f]{64}$/),
  MIDNIGHT_DEPLOY_HEIGHT: z.coerce.number().int().min(0),
  NETWORK_TAG: z.string().default('medseal:preprod:v1'),   // must equal the API's NETWORK_TAG
});

export interface LocalAlert {
  msg: AlertMsg;
  payloadHex: string;
  sig: string;
}

/** Fields API-29 returns. `msg` is present and is not used for the signature. */
export interface RelayJob {
  id: number;
  batchKey: string;
  alertSeq: number;
  msg: unknown;
  payloadHex: string;
  status: string;
}

export type SignDecision =
  | { action: 'wait' }
  | { action: 'ignore' }
  | { action: 'refuse'; code: 'PAYLOAD_MISMATCH' }
  | { action: 'sign'; body: { vk: string; sig: string; payloadHex: string } };

const OPEN = new Set(['pending', 'signing']);

/** Payload and signature from a Midnight alert. The API's payloadHex is not an input. */
export function signAlert(
  networkTag: string,
  midnightContract: string,
  alert: { batchKey: string; hospitalCount: number; alertSeq: number },
  midnightTxRef: string,
  sk: Uint8Array,
): LocalAlert {
  const msg: AlertMsg = {
    networkTag, midnightContract, batchKey: alert.batchKey,
    hospitalCount: alert.hospitalCount, alertSeq: alert.alertSeq, midnightTxRef,
  };
  const payloadHex = alertPayloadHex(msg);
  const sig = Buffer.from(ed25519.sign(Buffer.from(payloadHex, 'hex'), sk)).toString('hex');
  return { msg, payloadHex, sig };
}

/**
 * Compare the API job with the payload this relayer already computed.
 * A different payloadHex is refused. The posted hex is always the local one.
 */
export function decideSignature(job: RelayJob | undefined, local: LocalAlert, vk: string): SignDecision {
  if (!job) return { action: 'wait' };
  if (!OPEN.has(job.status)) return { action: 'ignore' };
  if (job.payloadHex !== local.payloadHex) return { action: 'refuse', code: 'PAYLOAD_MISMATCH' };
  return { action: 'sign', body: { vk, sig: local.sig, payloadHex: local.payloadHex } };
}

export async function deliverOnce(pending: LocalAlert[], vk: string, apiUrl: string, f: typeof fetch = fetch) {
  const r = await f(`${apiUrl}/v1/relay/jobs`);
  const { items } = (await r.json()) as { items: RelayJob[] };
  for (const p of [...pending]) {
    const job = items.find((j) => j.batchKey === p.msg.batchKey && j.alertSeq === p.msg.alertSeq);
    const decision = decideSignature(job, p, vk);
    if (decision.action === 'wait') continue;
    if (decision.action === 'refuse') {
      console.error('PAYLOAD_MISMATCH', { id: job?.id, jobPayload: job?.payloadHex, recomputed: p.payloadHex });
      continue;
    }
    if (decision.action === 'ignore') {
      pending.splice(pending.indexOf(p), 1);
      continue;
    }
    const res = await f(`${apiUrl}/v1/relay/jobs/${job!.id}/signatures`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(decision.body),
    });
    if (res.ok || res.status === 409) pending.splice(pending.indexOf(p), 1);
    console.log(`job ${job!.id}: ${res.status} ${await res.text()}`);
  }
}

async function startRelayer() {
  const env = envSchema.parse(process.env);
  const sk = Buffer.from(env.RELAYER_SK, 'hex');
  const vk = Buffer.from(ed25519.getPublicKey(sk)).toString('hex');
  const pending: LocalAlert[] = [];
  console.log(`relayer vk=${vk} (must be an active Relayer in the registry)`);
  const { watchContract } = await import('../../../packages/sdk-midnight/src/watch.js');
  watchContract(env.MIDNIGHT_INDEXER_WS_URL, env.MIDNIGHT_CONTRACT_ADDRESS, env.MIDNIGHT_DEPLOY_HEIGHT, new Set(), (ev) => {
    for (const a of ev.newAlerts)
      pending.push(signAlert(env.NETWORK_TAG, env.MIDNIGHT_CONTRACT_ADDRESS, a, ev.txHash, sk));
  }, (e) => { console.error(e); process.exit(1); });          // let Docker restart us; replay is idempotent
  setInterval(() => void deliverOnce(pending, vk, env.API_URL).catch(console.error), 15_000);
}

const startedDirectly = process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url;
if (startedDirectly) void startRelayer();
