// SPDX-License-Identifier: Apache-2.0
// Build the offline snapshot body FROM THE CHAIN ONLY (no MedSeal API, no MedSeal database).
// Every entry carries its record UTxO and datum hash so anyone can re-check it.
import { verifyBatchOnChain, type ChainProvider, type Pins } from '../../../packages/sdk-cardano/src/index.js';
import { canonicalSnapshot, type SnapshotBodyV2, type SnapshotEntry } from '../../../packages/shared/src/index.js';

export interface BuildOptions { now?: number; maxAgeHours?: number; greenMaxAgeHours?: number }

async function listAssets(providers: ChainProvider[], policy: string): Promise<string[]> {
  const lists = await Promise.all(providers.filter((p) => p.policyAssets).map(async (p) => (await p.policyAssets!(policy)).sort()));
  if (lists.length === 0) throw new Error('NO_PROVIDER_CAN_LIST_ASSETS');
  const first = JSON.stringify(lists[0]);
  if (lists.some((l) => JSON.stringify(l) !== first)) throw new Error('PROVIDERS_DISAGREE_ON_ASSET_LIST');
  return lists[0];
}

/** Throws (and signs nothing) if providers are unreachable or disagree: never sign a partial view. */
export async function buildSnapshotFromChain(providers: ChainProvider[], pins: Pins, o: BuildOptions = {}): Promise<string> {
  const now = o.now ?? Date.now();
  const names = await listAssets(providers, pins.sealPolicy);
  const batches: SnapshotEntry[] = [];
  let tip = { slot: 0, hash: '' };
  for (const a of names) {
    const v = await verifyBatchOnChain(a, providers, pins, { now, colourConfig: { aiEnabled: false } });
    if (!v.ok) {
      if (v.failure === 'NO_PROVIDER' || v.failure === 'PROVIDERS_DISAGREE' || v.failure === 'REGISTRY_MISSING' || v.failure === 'REGISTRY_INVALID')
        throw new Error(`ABORT_${v.failure}`);
      if (v.failure === 'NOT_FOUND') continue;
      // a record that fails structural checks is treated as conflicting: RED
      batches.push({ a: pins.sealPolicy + a, c: 'RED', r: 'R0', e: '1970-01-01', n: '?', u: '-', d: '-' });
      continue;
    }
    if (v.tip && v.tip.slot > tip.slot) tip = { slot: v.tip.slot, hash: v.tip.hash };
    batches.push({ a: pins.sealPolicy + a, c: v.colour!.colour as SnapshotEntry['c'], r: v.colour!.rule,
      e: new Date(v.batch!.expiry).toISOString().slice(0, 10), n: v.batch!.batchNo,
      u: `${v.utxo!.txHash}#${v.utxo!.outputIndex}`, d: v.datumHash! });
  }
  const body: SnapshotBodyV2 = { v: 2, network: pins.network, policyId: pins.sealPolicy, createdAt: new Date(now).toISOString(),
    maxAgeHours: o.maxAgeHours ?? 24, greenMaxAgeHours: o.greenMaxAgeHours ?? 6, chainTip: tip, batches };
  return canonicalSnapshot(body);
}

/** Co-signer check: rebuild from the chain independently; sign only if every entry matches. */
export async function checkSnapshotAgainstChain(bodyText: string, providers: ChainProvider[], pins: Pins, now = Date.now()) {
  const theirs = JSON.parse(bodyText) as SnapshotBodyV2;
  const problems: string[] = [];
  if (theirs.policyId !== pins.sealPolicy || theirs.network !== pins.network) problems.push('wrong policy or network');
  if (now - Date.parse(theirs.createdAt) > 30 * 60_000) problems.push('snapshot older than 30 minutes');
  if (theirs.greenMaxAgeHours > 6 || theirs.maxAgeHours > 24) problems.push('validity longer than policy allows');
  const mine = JSON.parse(await buildSnapshotFromChain(providers, pins, { now })) as SnapshotBodyV2;
  const key = (e: SnapshotEntry) => `${e.a}|${e.c}|${e.r}|${e.e}|${e.n}|${e.u}|${e.d}`;
  const a = new Set(theirs.batches.map(key)); const b = new Set(mine.batches.map(key));
  for (const x of a) if (!b.has(x)) problems.push(`entry not on chain: ${x.slice(0, 80)}`);
  for (const x of b) if (!a.has(x)) problems.push(`entry missing from snapshot: ${x.slice(0, 80)}`);
  return { ok: problems.length === 0, problems };
}
