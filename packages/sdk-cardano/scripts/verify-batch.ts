// Independent command-line verifier. Anyone (journalist, auditor, hospital IT) can check a batch
// against the chain with providers of their choice, without trusting MedSeal's API or database.
// SPDX-License-Identifier: Apache-2.0
// Usage:
//   npx tsx scripts/verify-batch.ts <batchKey|assetId|QR> --seal <policy> --registry <policy> \
//       --providers koios,kupo:http://localhost:1442 [--api https://host/v1] [--inclusion]
// Exit 0: quorum agrees, and the API matches when --api is set.
// Exit 3: the chain is consistent and the API disagrees. Exit 1: chain check failed. Exit 2: bad arguments.
// The API is never the source of truth. Quorum is 2. A provider tip older than 10 minutes is ignored.
import { decodeQr, decideDisplay } from '../../shared/src/index.js';
import { verifyBatchOnChain, verifyInclusion } from '../src/chainVerify.js';
import { providersFromConfig } from '../src/providers.js';

const usage = `usage: verify-batch.ts <batchKey|assetId|QR> --seal <policy> --registry <policy> [--providers koios,kupo:http://host:1442] [--api https://host/v1] [--inclusion]

Chain check uses verifyBatchOnChain. Quorum is 2. Tip must be within 10 minutes. Policies are the --seal and --registry pins, not values from the API.

  batchKey   64 hex asset name
  assetId    120 hex: the 56-hex seal policy, then the 64-hex batch key. The policy must equal --seal.
  QR         MedSeal URL or MS1/MS2 text
  --api      optional base that already includes /v1, for example https://host/v1
  --inclusion  recompute the tx id from raw CBOR and check the inline datum

exit 0  providers agree, and the API matches when --api was passed
exit 3  the chain record is consistent and the API disagrees
exit 1  the chain check failed, or the API could not be read
exit 2  bad arguments`;

const args = process.argv.slice(2);
const opt = (k: string) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const target = args[0];
if (!target || target === '--help' || !opt('seal') || !opt('registry')) {
  console.error(usage);
  process.exit(2);
}
const seal = opt('seal')!.toLowerCase();
const registry = opt('registry')!.toLowerCase();
const raw = target.trim().toLowerCase();
let assetName: string;
if (/^[0-9a-f]{64}$/.test(raw)) assetName = raw;
else if (/^[0-9a-f]{120}$/.test(raw)) {
  if (raw.slice(0, 56) !== seal) { console.error('assetId policy does not equal --seal'); process.exit(2); }
  assetName = raw.slice(56);
} else {
  try {
    const qr = decodeQr(target.trim());
    if (qr.policyId !== seal) { console.error('QR policy does not equal --seal'); process.exit(2); }
    assetName = qr.assetName;
  } catch (e) { console.error((e as Error).message); process.exit(2); }
}
const providers = providersFromConfig(opt('providers') ?? 'koios');
const pins = { sealPolicy: seal, registryPolicy: registry, network: 'preprod' as const };

const r = await verifyBatchOnChain(assetName, providers, pins, { quorum: 2 });
for (const p of r.providers) console.log(`provider ${p.name}: ${p.ok ? 'ok' : `FAILED (${p.error})`}`);
if (!r.ok) { console.log(`chain check: ${r.failure}${r.detail ? ` - ${r.detail}` : ''}`); process.exit(1); }
console.log(`record UTxO  ${r.utxo!.txHash}#${r.utxo!.outputIndex}`);
console.log(`datum hash   ${r.datumHash}`);
console.log(`chain colour ${r.colour!.colour} (${r.colour!.rule})`);
for (const x of r.colour!.reasons) console.log(`  - ${x.rule} ${x.code}: ${x.message}`);
console.log(`verify on chain: ${r.explorer}`);
if (args.includes('--inclusion')) {
  let ok = false;
  for (const p of providers) {
    try { if (await verifyInclusion(p, r.utxo!.txHash, r.utxo!.outputIndex, r.datumCbor!)) { ok = true; break; } } catch { /* next */ }
  }
  console.log(`inclusion (tx hash recomputed from raw body, datum bytes match): ${ok ? 'OK' : 'NOT CONFIRMED'}`);
}
const api = opt('api');
if (api) {
  let res: Response;
  try { res = await fetch(`${api.replace(/\/$/, '')}/batches/${pins.sealPolicy}${assetName}`); }
  catch (e) { console.error(`API unread: ${(e as Error).message}`); process.exit(1); }
  const j = res.ok ? await res.json() : null;
  const d = decideDisplay(j ? { colour: j.colour, rule: j.rule, utxo: j.proof?.utxo, datumHash: j.proof?.datumHash } : null,
    { colour: r.colour!.colour, rule: r.colour!.rule, utxo: r.utxo!, datumHash: r.datumHash! });
  console.log(`API comparison: ${d.state}${d.banner ? ` - ${d.banner}` : ''}`);
  if (d.state === 'CHAIN_MISMATCH') process.exit(3);
}
process.exit(0);
