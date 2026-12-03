// Clinician report app: connect Midnight Lace, build providers, submit an anonymous report.
// Mirrors midnight-examples/leaderboard/ui (Midnight.js 5.0.1, DApp connector 4.x).
// SPDX-License-Identifier: Apache-2.0
import { type ContractAddress, fromHex, toHex } from '@midnight-ntwrk/midnight-js-protocol/v9/compact-runtime';
import * as ledgerV9 from '@midnight-ntwrk/midnight-js-protocol/v9';
import { type ConnectedAPI, type InitialAPI } from '@midnight-ntwrk/dapp-connector-api';
import { FetchZkConfigProvider } from '@midnight-ntwrk/midnight-js-fetch-zk-config-provider';
import { httpClientProofProvider } from '@midnight-ntwrk/midnight-js-http-client-proof-provider';
import { indexerPublicDataProvider } from '@midnight-ntwrk/midnight-js-indexer-public-data-provider';
import { createLedger9MidnightProvider, createLedger9WalletProvider, type LedgerTransaction, type NetworkId,
  type PrivateStateProvider } from '@midnight-ntwrk/midnight-js-types';
import { findDeployedContract } from '@midnight-ntwrk/midnight-js-contracts';
import semver from 'semver';
import { CompiledReports, PRIVATE_STATE_ID, clinicianState, type MedSealPrivateState, type ReportCircuitKeys,
  type ReportProviders, type PrivateStateId } from './contract.js';

export const COMPATIBLE_CONNECTOR_API_VERSION = '4.x';
/** Local Midnight proof server. D4 must reach this before RP-4 can submit. */
export const LOCAL_PROOF_SERVER = 'http://127.0.0.1:6300';
/** Demo mode waits a random time in `[0, DEMO_MAX_DELAY_MS)`. */
export const DEMO_MAX_DELAY_MS = 30_000;
const PRIVACY_MAX_DELAY_MS = 30 * 60_000;
const TX_TTL_SECONDS = 3600;

/**
 * D4 RP-4 calls, in order:
 * 1. `connectLace('preview')` — Midnight Lace. Returns the connected wallet API.
 * 2. `buildBrowserProviders(api, privateStateProvider, zkBaseUrl, 'preview', LOCAL_PROOF_SERVER)` —
 *    proofs go to the local proof server. Lace only balances and submits.
 * 3. `buildReportPayload({ batchKey, category })` — `batchKey` is 64 hex chars, `category` is 1..5.
 *    Any `text`, `notes`, `licenceNo`, name, or hospital name on the input is dropped.
 * 4. `submitReport(providers, contractAddress, csk, hsk, leafIndex, batchKey, category, { demo: true })` —
 *    demo default waits 0–30 seconds. `{ demo: false }` waits 0–30 minutes.
 *    The chain call is only `submitReport(batchKey, category)`. One report per clinician and
 *    hospital de-duplication happen on the contract, not here.
 */

declare global { interface Window { midnight?: Record<string, InitialAPI> } }

export async function connectLace(networkId: NetworkId = 'preview' as NetworkId): Promise<ConnectedAPI> {
  const w = Object.values(window.midnight ?? {}).find((x) => !!x && 'apiVersion' in x &&
    semver.satisfies(x.apiVersion, COMPATIBLE_CONNECTOR_API_VERSION));
  if (!w) throw new Error('MIDNIGHT_WALLET_NOT_FOUND');
  return w.connect(networkId);
}

/**
 * Builds providers. `privateStateProvider` must be the encrypted IndexedDB provider from
 * apps/web/lib/midnight/idb-private-state.ts (csk/hsk never leave the device).
 */
export async function buildBrowserProviders(api: ConnectedAPI, privateStateProvider: PrivateStateProvider<PrivateStateId, MedSealPrivateState>,
  zkBaseUrl: string, networkId: NetworkId = 'preview' as NetworkId, proofServerUrl = LOCAL_PROOF_SERVER): Promise<ReportProviders> {
  const config = await api.getConfiguration();
  const addrs = await api.getShieldedAddresses();
  const zkConfigProvider = new FetchZkConfigProvider<ReportCircuitKeys>(zkBaseUrl, { fetchFunc: fetch.bind(window) });
  const proofProvider = httpClientProofProvider(proofServerUrl, zkConfigProvider);
  return {
    privateStateProvider,
    zkConfigProvider,
    proofProvider,
    publicDataProvider: indexerPublicDataProvider(config.indexerUri, config.indexerWsUri,
      WebSocket as unknown as Parameters<typeof indexerPublicDataProvider>[2]),
    walletProvider: createLedger9WalletProvider({
      getCoinPublicKey: () => addrs.shieldedCoinPublicKey as ledgerV9.CoinPublicKey,
      getEncryptionPublicKey: () => addrs.shieldedEncryptionPublicKey as ledgerV9.EncPublicKey,
      balanceTx: async (tx: LedgerTransaction<'Unbound', 'v9'>): Promise<ledgerV9.FinalizedTransaction> => {
        const r = await api.balanceUnsealedTransaction(toHex(tx.serialize()));
        return ledgerV9.Transaction.deserialize('signature', 'proof', 'binding', fromHex(r.tx));
      },
    }),
    midnightProvider: createLedger9MidnightProvider(async (tx: LedgerTransaction<'Finalized', 'v9'>) => {
      const bytes = tx.serialize();
      await api.submitTransaction(toHex(bytes));
      return ledgerV9.Transaction.deserialize('signature', 'proof', 'binding', bytes).identifiers()[0];
    }),
    config: { networkId, ttlSeconds: TX_TTL_SECONDS },
  };
}

export interface ReportPayload { batchKey: string; category: 1 | 2 | 3 | 4 | 5 }

/**
 * Arguments that may be sent for one report. Anything else on `input` is ignored,
 * including `text`, `notes`, `licenceNo`, a clinician name, and a hospital name.
 */
export function buildReportPayload(input: { batchKey: string; category: number } & Record<string, unknown>): ReportPayload {
  if (!/^[0-9a-f]{64}$/.test(input.batchKey)) throw new Error('BAD_BATCH_KEY');
  if (input.category !== 1 && input.category !== 2 && input.category !== 3 && input.category !== 4 && input.category !== 5) {
    throw new Error('BAD_CATEGORY');
  }
  return { batchKey: input.batchKey, category: input.category };
}

/** Demo mode (the default) waits 0–30 seconds. `demo: false` waits 0–30 minutes. `maxDelayMs` overrides both. */
export function reportDelayMs(opts: { demo?: boolean; maxDelayMs?: number; random?: () => number } = {}): number {
  const max = opts.maxDelayMs ?? ((opts.demo ?? true) ? DEMO_MAX_DELAY_MS : PRIVACY_MAX_DELAY_MS);
  const unit = opts.random?.() ?? (crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32);
  return Math.floor(unit * max);
}

/**
 * Submit one anonymous report. Category: 1..5 (see reports.compact).
 * The ZK proof hides who reported. Demo mode also waits a random 0–30 seconds so a click
 * is not tied to the transaction time. Pass `{ demo: false }` for the 0–30 minute wait.
 * The proof is requested from the local proof server (port 6300).
 */
export async function submitReport(providers: ReportProviders, contractAddress: ContractAddress,
  csk: Uint8Array, hsk: Uint8Array, leafIndex: bigint | null, batchKeyHex: string, category: 1 | 2 | 3 | 4 | 5,
  opts: { demo?: boolean; maxDelayMs?: number; sleep?: (ms: number) => Promise<void>; random?: () => number } = {}) {
  const payload = buildReportPayload({ batchKey: batchKeyHex, category });
  await (opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(reportDelayMs(opts));
  const deployed = await findDeployedContract(providers, {
    contractAddress, compiledContract: CompiledReports, privateStateId: PRIVATE_STATE_ID,
    initialPrivateState: clinicianState(csk, hsk, leafIndex),
  });
  const r = await deployed.callTx.submitReport(fromHex(payload.batchKey), BigInt(payload.category));
  return { txId: r.public.txId, txHash: r.public.txHash, blockHeight: r.public.blockHeight };
}
