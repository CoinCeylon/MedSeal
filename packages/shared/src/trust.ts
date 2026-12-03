// @medseal/shared - how a client combines its OWN chain check with what the API says.
// SPDX-License-Identifier: Apache-2.0
// Rule of the system: the chain is the source of truth for every safety-relevant field.
// The API (and its database) is a cache. If they differ, the chain wins and the user is told.
import type { Colour } from './types.js';

export type TrustState = 'VERIFIED' | 'CHAIN_MISMATCH' | 'UNVERIFIED';

export interface ApiClaim { colour: Colour; rule: string; utxo?: { txHash: string; outputIndex: number }; datumHash?: string }
export interface ChainFacts { colour: Colour; rule: string; utxo: { txHash: string; outputIndex: number }; datumHash: string }

export interface Display {
  state: TrustState;
  /** colour to SHOW. Never GREEN unless the chain itself says GREEN. */
  colour: Colour;
  rule: string;
  banner: string | null;
}

/** A4 (AI advisory) exists only off-chain: an API A4 AMBER is consistent with chain GREEN. */
const sameVerdict = (api: ApiClaim, chain: ChainFacts) =>
  api.colour === chain.colour || (api.rule === 'A4' && chain.colour === 'GREEN');

export function decideDisplay(api: ApiClaim | null, chain: ChainFacts | null): Display {
  if (chain) {
    const proofMatches = !api?.utxo || (api.utxo.txHash === chain.utxo.txHash &&
      api.utxo.outputIndex === chain.utxo.outputIndex && (!api.datumHash || api.datumHash === chain.datumHash));
    if (api && sameVerdict(api, chain) && proofMatches) {
      // keep the API's A4 advisory on top of a chain GREEN (AI may only raise caution)
      const showApi = api.rule === 'A4' && chain.colour === 'GREEN';
      return { state: 'VERIFIED', colour: showApi ? 'AMBER' : chain.colour, rule: showApi ? 'A4' : chain.rule, banner: null };
    }
    return { state: 'CHAIN_MISMATCH', colour: chain.colour, rule: chain.rule,
      banner: 'Server data differs from the blockchain. Showing the blockchain result; do not rely on the server answer.' };
  }
  // Chain unreachable: fail safe. RED/AMBER from the API are shown (a false RED is safe);
  // a GREEN is NOT shown as green, because a compromised server could fake it.
  if (!api) return { state: 'UNVERIFIED', colour: 'GREY', rule: 'U', banner: 'Cannot check right now. Do not rely on this result.' };
  if (api.colour === 'GREEN')
    return { state: 'UNVERIFIED', colour: 'GREY', rule: 'U',
      banner: 'Server says all checks passed, but this could not be confirmed on the blockchain. Treat as unverified.' };
  return { state: 'UNVERIFIED', colour: api.colour, rule: api.rule, banner: 'Not yet confirmed on the blockchain.' };
}
