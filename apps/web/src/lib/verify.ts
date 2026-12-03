// SPDX-License-Identifier: Apache-2.0
// What the scanner and the dashboard show for one batch. The browser asks the MedSeal API AND
// reads the chain itself through independent providers (VITE_CHAIN_PROVIDERS, e.g. Koios plus the
// user's own node). The chain wins; a GREEN that only the server vouches for is shown as unverified.
import { providersFromConfig, verifyBatchOnChain, type ChainProvider, type ChainVerification, type Pins }
  from '../../../../packages/sdk-cardano/src/index.js';
import { decideDisplay, type ApiClaim, type Display } from '../../../../packages/shared/src/index.js';

const ENV = (import.meta as unknown as { env?: Record<string, string> }).env ?? {};
/** Pinned at build time - a compromised API cannot point the scanner at a different script. */
export const PINS: Pins = { sealPolicy: ENV.VITE_SEAL_POLICY ?? '', registryPolicy: ENV.VITE_REGISTRY_POLICY ?? '', network: 'preprod' };
export const defaultProviders = () => providersFromConfig(ENV.VITE_CHAIN_PROVIDERS ?? 'koios');

export interface CheckResult { display: Display; chain: ChainVerification | null; api: any | null; explorer: string | null }

export async function checkBatch(assetId: string, deps: {
  api: (path: string) => Promise<Response>; providers?: ChainProvider[]; pins?: Pins; now?: number;
}): Promise<CheckResult> {
  const pins = deps.pins ?? PINS;
  if (assetId.slice(0, 56) !== pins.sealPolicy)        // QR for another policy: not a MedSeal record of this build
    return { display: { state: 'CHAIN_MISMATCH', colour: 'RED', rule: 'R0', banner: 'This code is not from the MedSeal registry.' },
      chain: null, api: null, explorer: null };
  const [apiRes, chain] = await Promise.all([
    deps.api(`/v1/batches/${assetId}`).then(async (r) => (r.ok ? r.json() : null)).catch(() => null),
    verifyBatchOnChain(assetId.slice(56), deps.providers ?? defaultProviders(), pins, { now: deps.now }).catch(() => null),
  ]);
  const claim: ApiClaim | null = apiRes ? { colour: apiRes.colour, rule: apiRes.rule, utxo: apiRes.proof?.utxo, datumHash: apiRes.proof?.datumHash } : null;
  if (chain && !chain.ok && chain.failure === 'NOT_FOUND')
    return { display: { state: claim ? 'CHAIN_MISMATCH' : 'VERIFIED', colour: 'GREY', rule: 'U',
      banner: claim ? 'The server has a record the blockchain does not. Do not use; report this pack.' : 'No MedSeal record for this code.' },
      chain, api: apiRes, explorer: null };
  const facts = chain?.ok ? { colour: chain.colour!.colour, rule: chain.colour!.rule, utxo: chain.utxo!, datumHash: chain.datumHash! } : null;
  return { display: decideDisplay(claim, facts), chain, api: apiRes, explorer: chain?.explorer ?? apiRes?.proof?.explorer?.record ?? null };
}
