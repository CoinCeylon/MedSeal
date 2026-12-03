// Check an UNSIGNED transaction from the API before the wallet signs it (anti-phishing / anti-API-compromise).
// SPDX-License-Identifier: Apache-2.0
// A compromised API could hand a signer a transaction that writes a different entry, pays an
// attacker, or burns a huge fee. The signer's browser decodes the raw CBOR itself and refuses
// to sign unless the tx does EXACTLY what the user clicked.
import { deserializeAddress } from '@meshsdk/core';
import { decodeCbor, fromHex, paymentCredential, parseTx, toHex, type BatchDatum, type CborItem, type Entry } from '../../shared/src/index.js';
import { decodeBatchDatum } from './decode.js';

export interface Intent {
  sealPolicy: string;
  /** record as the CLIENT read it from the chain (verifyBatchOnChain), not as the API says */
  oldDatum: BatchDatum;
  newEntry: Entry;
  /** bech32 addresses of the signer's own wallet: all non-script outputs must go here */
  ownAddresses: string[];
  /** key hashes that must be (and may only be) required signers */
  requiredSigners: string[];
  maxFeeLovelace?: bigint;
  now?: number;
}

/** SR-17. What the unsigned transaction actually does, read from its CBOR. */
export interface UnsignedTxView {
  /** Script-output policies, mint policies, and policies in output values. Sorted, unique. */
  policies: string[];
  /** Asset names minted with a positive quantity. */
  mintedAssetNames: string[];
  scriptOutputCount: number;
  /** Type of the one appended entry, or null when this tx does not append exactly one. */
  newEntryType: Entry['type'] | null;
  requiredSigners: string[];
  fee: bigint;
}

export interface IntentResult {
  ok: boolean;
  problems: string[];
  txHash: string;
  /**
   * Present on every return from checkIntent. Omitted only when decoding throws
   * before this function returns (see the sign-guard catch in the web app).
   */
  view?: UnsignedTxView;
}

const bodyField = (body: CborItem, key: bigint) =>
  body.t === 'map' ? body.v.find(([k]) => k.t === 'uint' && k.v === key)?.[1] : undefined;

/** Policies and positive mints. parseTx does not keep the mint map or output values. */
function readAssets(txCborHex: string, policies: Set<string>, mintedAssetNames: string[]): void {
  const top = decodeCbor(fromHex(txCborHex));
  if (top.t !== 'array' || top.v[0]?.t !== 'map') return;
  const body = top.v[0];
  const mint = bodyField(body, 9n);
  if (mint?.t === 'map') {
    for (const [pol, assets] of mint.v) {
      if (pol.t !== 'bytes' || assets.t !== 'map') continue;
      policies.add(toHex(pol.v));
      for (const [name, qty] of assets.v) {
        if (name.t === 'bytes' && qty.t === 'uint' && qty.v > 0n) mintedAssetNames.push(toHex(name.v));
      }
    }
  }
  const outs = bodyField(body, 1n);
  if (outs?.t !== 'array') return;
  for (const o of outs.v) {
    const val = o.t === 'array' ? o.v[1] : o.t === 'map' ? bodyField(o, 1n) : undefined;
    const multi = val?.t === 'array' ? val.v[1] : undefined;
    if (multi?.t !== 'map') continue;
    for (const [pol] of multi.v) if (pol.t === 'bytes') policies.add(toHex(pol.v));
  }
}

/** Deep equality independent of object key order. */
const canon = (x: unknown): unknown => Array.isArray(x) ? x.map(canon)
  : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, canon(v)])) : x;
const same = (a: unknown, b: unknown) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
const credOf = (bech: string) => { const d = deserializeAddress(bech); return d.pubKeyHash || d.scriptHash; };

export function checkIntent(unsignedTxHex: string, i: Intent): IntentResult {
  const v = parseTx(unsignedTxHex);
  const problems: string[] = [];
  const now = i.now ?? Date.now();
  const own = new Set(i.ownAddresses.map(credOf));
  let newEntryType: Entry['type'] | null = null;

  const toScript = v.outputs.filter((o) => { try { return paymentCredential(o.addressHex).hash === i.sealPolicy; } catch { return false; } });
  if (toScript.length !== 1) problems.push(`expected 1 output to the seal script, found ${toScript.length}`);
  else if (!toScript[0].inlineDatum) problems.push('seal output has no inline datum');
  else {
    const next = decodeBatchDatum(toHex(toScript[0].inlineDatum));
    const { entries: oldE, ...oldHeader } = i.oldDatum;
    const { entries: newE, ...newHeader } = next;
    if (!same(oldHeader, newHeader)) problems.push('record header changed');
    if (newE.length !== oldE.length + 1) problems.push(`entry count ${newE.length}, expected ${oldE.length + 1}`);
    else {
      if (!same(newE.slice(0, -1), oldE)) problems.push('existing entries were modified');
      const last = newE[newE.length - 1];
      newEntryType = last.entry.type;
      if (!same(last.entry, i.newEntry)) problems.push('new entry differs from what you approved');
      if (last.at > now + 60_000 || last.at < now - 15 * 60_000) problems.push('entry timestamp outside the allowed window');
    }
  }
  for (const o of v.outputs) {
    if (toScript.includes(o)) continue;
    let c: string;
    try { c = paymentCredential(o.addressHex).hash; } catch { problems.push('output to a non-Shelley address'); continue; }
    if (!own.has(c)) problems.push(`output pays an address that is not yours (${c.slice(0, 12)}...)`);
  }
  const max = i.maxFeeLovelace ?? 2_000_000n;
  if (v.fee > max) problems.push(`fee ${v.fee} lovelace exceeds ${max}`);
  const want = [...i.requiredSigners].sort(); const got = [...v.requiredSigners].sort();
  if (!same(want, got)) problems.push(`required signers ${got.join(',')} differ from expected ${want.join(',')}`);

  const policies = new Set<string>();
  let scriptOutputCount = 0;
  for (const o of v.outputs) {
    try {
      const c = paymentCredential(o.addressHex);
      if (c.kind === 'script') { scriptOutputCount++; policies.add(c.hash); }
    } catch { /* a non-Shelley output is already a problem */ }
  }
  const mintedAssetNames: string[] = [];
  readAssets(unsignedTxHex, policies, mintedAssetNames);
  const view: UnsignedTxView = {
    policies: [...policies].sort(),
    mintedAssetNames,
    scriptOutputCount,
    newEntryType,
    requiredSigners: v.requiredSigners,
    fee: v.fee,
  };
  return { ok: problems.length === 0, problems, txHash: v.txHash, view };
}

