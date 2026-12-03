// Client-side chain verification: the answer to "what if our database is tampered with?".
// SPDX-License-Identifier: Apache-2.0
// The scanner, the dashboard and the CLI call verifyBatchOnChain() with providers that are
// NOT our API. Every safety-relevant fact (colour, FAIL, RED, seal, signers) is recomputed
// from raw datum bytes read from the chain, using script hashes pinned at build time.
import { deserializeAddress } from '@meshsdk/core';
import {
  batchKeyOf, computeColour, datumHashOf, normaliseBatchNo, parseTx, toHex, type BatchDatum, type ColourConfig, type ColourResult,
  type RegistryDatum,
} from '../../shared/src/index.js';
import { REGISTRY_TOKEN_HEX } from './config.js';
import { decodeBatchDatum, decodeRegistryDatum } from './decode.js';
import type { ChainProvider, RawUtxo, Tip } from './providers.js';

/** Pinned at build time (VITE_SEAL_POLICY etc.). Never taken from the API at runtime. */
export interface Pins { sealPolicy: string; registryPolicy: string; network: 'preprod' | 'mainnet' }

export interface VerifyOptions {
  /** minimum number of providers that must answer AND agree (default: 2 if >= 2 configured, else 1) */
  quorum?: number;
  /** a provider whose tip is older than this is ignored (default 10 min) */
  maxTipAgeMs?: number;
  timeoutMs?: number;
  now?: number;
  colourConfig?: Partial<ColourConfig>;
}

export type VerifyFailure =
  | 'NO_PROVIDER' | 'PROVIDERS_DISAGREE' | 'NOT_FOUND' | 'BAD_ADDRESS' | 'BAD_TOKEN' | 'BAD_DATUM_HASH'
  | 'BAD_BATCH_KEY' | 'REGISTRY_MISSING' | 'REGISTRY_INVALID';

export interface ChainVerification {
  ok: boolean;
  failure?: VerifyFailure;
  detail?: string;
  providers: { name: string; ok: boolean; error?: string; tipAgeMs?: number }[];
  utxo?: { txHash: string; outputIndex: number };
  datumHash?: string;
  datumCbor?: string;
  registryUtxo?: { txHash: string; outputIndex: number };
  registryDatumHash?: string;
  duplicateCount?: number;
  batch?: BatchDatum;
  registry?: RegistryDatum;
  colour?: ColourResult;
  tip?: Tip;
  explorer?: string;
}

export const explorerTx = (network: Pins['network'], txHash: string) =>
  `https://${network === 'preprod' ? 'preprod.' : ''}cardanoscan.io/transaction/${txHash}`;

const withTimeout = <T>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error('TIMEOUT')), ms))]);

/** Order-independent fingerprint of one provider's view, used for the quorum comparison. */
const fingerprint = (us: RawUtxo[]) =>
  us.map((u) => `${u.txHash}#${u.outputIndex}:${u.datumCbor ? datumHashOf(u.datumCbor) : '-'}`).sort().join('|');

const scriptCred = (addr: string) => { try { return deserializeAddress(addr).scriptHash || null; } catch { return null; } };
const qty = (u: RawUtxo, unit: string) => BigInt(u.assets.find((a) => a.unit === unit)?.quantity ?? '0');

export async function verifyBatchOnChain(
  assetName: string, providers: ChainProvider[], pins: Pins, o: VerifyOptions = {},
): Promise<ChainVerification> {
  const now = o.now ?? Date.now();
  const maxTipAge = o.maxTipAgeMs ?? 10 * 60_000;
  const quorum = o.quorum ?? (providers.length >= 2 ? 2 : 1);
  const timeout = o.timeoutMs ?? 8000;

  const views = await Promise.all(providers.map(async (p) => {
    try {
      const [tip, batch, reg] = await withTimeout(Promise.all([
        p.tip(), p.assetUtxos(pins.sealPolicy, assetName), p.assetUtxos(pins.registryPolicy, REGISTRY_TOKEN_HEX),
      ]), timeout);
      const age = now - tip.timeMs;
      if (age > maxTipAge) return { name: p.name, ok: false, error: 'STALE_TIP', tipAgeMs: age };
      return { name: p.name, ok: true, tip, batch, reg, tipAgeMs: age };
    } catch (e) { return { name: p.name, ok: false, error: (e as Error).message }; }
  }));
  const report = views.map(({ name, ok, error, tipAgeMs }) => ({ name, ok, error, tipAgeMs }));
  const good = views.filter((v) => v.ok) as Extract<(typeof views)[number], { batch: RawUtxo[] }>[];
  if (good.length < quorum) return { ok: false, failure: 'NO_PROVIDER', providers: report,
    detail: `${good.length} of ${providers.length} providers answered, quorum ${quorum}` };

  // Quorum: every answering provider must see exactly the same UTxOs and datum bytes.
  const fpB = new Set(good.map((v) => fingerprint(v.batch)));
  const fpR = new Set(good.map((v) => fingerprint(v.reg)));
  if (fpB.size > 1 || fpR.size > 1) return { ok: false, failure: 'PROVIDERS_DISAGREE', providers: report,
    detail: 'providers returned different chain state (possible lying provider or rollback)' };
  const { batch: bu, reg: ru, tip } = good[0];

  // Registry: exactly one thread NFT, at the registry script, with a valid datum.
  const regUnit = pins.registryPolicy + REGISTRY_TOKEN_HEX;
  if (ru.length !== 1) return { ok: false, failure: 'REGISTRY_MISSING', providers: report };
  const r = ru[0];
  if (scriptCred(r.address) !== pins.registryPolicy || qty(r, regUnit) !== 1n || !r.datumCbor)
    return { ok: false, failure: 'REGISTRY_INVALID', providers: report };
  let registry: RegistryDatum;
  try { registry = decodeRegistryDatum(r.datumCbor); } catch { return { ok: false, failure: 'REGISTRY_INVALID', providers: report }; }

  if (bu.length === 0) return { ok: false, failure: 'NOT_FOUND', providers: report, tip };
  const unit = pins.sealPolicy + assetName;
  // Each candidate must sit at the seal script with exactly one NFT and a matching datum.
  for (const u of bu) {
    if (scriptCred(u.address) !== pins.sealPolicy) return { ok: false, failure: 'BAD_ADDRESS', providers: report };
    if (qty(u, unit) !== 1n) return { ok: false, failure: 'BAD_TOKEN', providers: report };
    if (!u.datumCbor) return { ok: false, failure: 'BAD_DATUM_HASH', providers: report };
    if (u.datumHash && u.datumHash !== datumHashOf(u.datumCbor)) return { ok: false, failure: 'BAD_DATUM_HASH', providers: report };
  }
  const u = bu[0];
  const batch = decodeBatchDatum(u.datumCbor!);
  if (batch.batchKey !== assetName || batchKeyOf(batch.gtin, normaliseBatchNo(batch.batchNo), batch.claimedMfrOrg) !== assetName)
    return { ok: false, failure: 'BAD_BATCH_KEY', providers: report };

  // Colour from chain facts only (no AI, no DB). More than one record => R0 RED.
  const colour = computeColour({ batch, registry, duplicateCount: bu.length, now, ai: null, config: o.colourConfig });
  return {
    ok: true, providers: report, tip,
    utxo: { txHash: u.txHash, outputIndex: u.outputIndex }, datumHash: datumHashOf(u.datumCbor!), datumCbor: u.datumCbor!,
    registryUtxo: { txHash: r.txHash, outputIndex: r.outputIndex }, registryDatumHash: datumHashOf(r.datumCbor),
    duplicateCount: bu.length, batch, registry, colour, explorer: explorerTx(pins.network, u.txHash),
  };
}

/**
 * Inclusion check for one output: fetch the raw signed tx from a provider, recompute its id as
 * blake2b-256(body bytes) and check that output `index` carries exactly `datumCbor`. A provider
 * cannot fake this without finding a hash collision. (It proves the datum was CREATED by that
 * tx; that the output is still UNSPENT comes from the provider quorum - Mithril can certify
 * transactions but not the unspent state, so we do not claim more.)
 */
export async function verifyInclusion(p: ChainProvider, txHash: string, index: number, datumCbor: string): Promise<boolean> {
  if (!p.txCbor) return false;
  const cbor = await p.txCbor(txHash);
  if (!cbor) return false;
  const v = parseTx(cbor);
  const o = v.outputs[index];
  return v.txHash === txHash && !!o?.inlineDatum && toHex(o.inlineDatum) === datumCbor.toLowerCase();
}
