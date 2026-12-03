// SPDX-License-Identifier: Apache-2.0
// Snapshot signer: a SEPARATE service (own host, own key, no database access). Two modes:
//   SIGNER_MODE=publish  build from the chain, sign, POST to the API       (MedSeal operations)
//   SIGNER_MODE=cosign   fetch the latest, rebuild from the chain, co-sign (e.g. NMRA, a university)
import { providersFromConfig } from '../../../packages/sdk-cardano/src/index.js';
import { signSnapshot, snapshotPubkey } from '../../../packages/shared/src/index.js';
import { buildSnapshotFromChain, checkSnapshotAgainstChain } from './build.js';

const need = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`missing ${k}`); return v; };
const mode = process.env.SIGNER_MODE ?? 'publish';
// SIGNER_MODE=pubkey: print "<keyId>:<public key hex>" for SNAPSHOT_KEYS / VITE_SNAPSHOT_KEYS, then exit.
if (mode === 'pubkey') { console.log(`${need('SIGNER_KEY_ID')}:${snapshotPubkey(need('SIGNER_SK'))}`); process.exit(0); }
const api = need('API_URL');
const keyId = need('SIGNER_KEY_ID');
const sk = need('SIGNER_SK');                        // Ed25519 seed, hex. Lives only on this host (or an HSM).
const pins = { sealPolicy: need('SEAL_POLICY'), registryPolicy: need('REGISTRY_POLICY'), network: 'preprod' as const };
const providers = providersFromConfig(process.env.CHAIN_PROVIDERS ?? 'koios');

async function once() {
  if (mode === 'publish') {
    const body = await buildSnapshotFromChain(providers, pins);
    const r = await fetch(`${api}/snapshots`, { method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${need('SNAPSHOT_PUBLISH_TOKEN')}` },
      body: JSON.stringify({ body, signatures: [signSnapshot(body, sk, keyId)] }) });
    console.log('[publish]', r.status, await r.text());
  } else {
    const s = await (await fetch(`${api}/snapshot/latest`)).json();
    if (s.signatures?.some((x: { keyId: string }) => x.keyId === keyId)) return;
    const check = await checkSnapshotAgainstChain(s.body, providers, pins);
    if (!check.ok) { console.error('[cosign] REFUSED', check.problems); return; }
    const r = await fetch(`${api}/snapshots/${s.id}/signatures`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(signSnapshot(s.body, sk, keyId)) });
    console.log('[cosign]', r.status);
  }
}
const loop = async () => { try { await once(); } catch (e) { console.error(e); } finally { setTimeout(loop, 10 * 60_000); } };
void loop();
