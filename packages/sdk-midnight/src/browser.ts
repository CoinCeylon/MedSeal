// Clinician report app: connect Midnight Lace, build providers, submit an anonymous report.
// Mirrors midnight-examples/leaderboard/ui (Midnight.js 5.0.1, DApp connector 4.x).
// SPDX-License-Identifier: Apache-2.0
import { type ContractAddress, fromHex, toHex } from '@midnight-ntwrk/midnight-js-protocol/v9/compact-runtime';
import * as ledgerV9 from '@midnight-ntwrk/midnight-js-protocol/v9';
import { type ConnectedAPI, type InitialAPI } from '@midnight-ntwrk/dapp-connector-api';
import { FetchZkConfigProvider } from '@midnight-ntwrk/midnight-js-fetch-zk-config-provider';
import { dappConnectorProofProvider } from '@midnight-ntwrk/midnight-js-dapp-connector-proof-provider';
import { indexerPublicDataProvider } from '@midnight-ntwrk/midnight-js-indexer-public-data-provider';
import { createLedger9MidnightProvider, createLedger9WalletProvider, type LedgerTransaction, type NetworkId,
  type PrivateStateProvider } from '@midnight-ntwrk/midnight-js-types';
import { findDeployedContract } from '@midnight-ntwrk/midnight-js-contracts';
import semver from 'semver';
import { CompiledReports, PRIVATE_STATE_ID, clinicianState, type MedSealPrivateState, type ReportCircuitKeys,
  type ReportProviders, type PrivateStateId } from './contract.js';

export const COMPATIBLE_CONNECTOR_API_VERSION = '4.x';
const TX_TTL_SECONDS = 3600;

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
  zkBaseUrl: string, networkId: NetworkId = 'preview' as NetworkId): Promise<ReportProviders> {
  const config = await api.getConfiguration();
  const addrs = await api.getShieldedAddresses();
  const zkConfigProvider = new FetchZkConfigProvider<ReportCircuitKeys>(zkBaseUrl, { fetchFunc: fetch.bind(window) });
  const proofProvider = await dappConnectorProofProvider(api, zkConfigProvider, ledgerV9.CostModel.initialCostModel());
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

/**
 * Submit one anonymous report. Category: 1..5 (see reports.compact).
 * Network-metadata hardening: the ZK proof hides WHO reported, but timing and IP could still link a
 * report to a ward. The report is held for a random 0-`maxDelayMs` delay (default up to 30 min) before
 * submission, and the app advises using hospital Wi-Fi via Tor/VPN; the proof is built locally either way.
 */
export async function submitReport(providers: ReportProviders, contractAddress: ContractAddress,
  csk: Uint8Array, hsk: Uint8Array, leafIndex: bigint | null, batchKeyHex: string, category: 1 | 2 | 3 | 4 | 5,
  opts: { maxDelayMs?: number; sleep?: (ms: number) => Promise<void> } = {}) {
  const max = opts.maxDelayMs ?? 30 * 60_000;
  const delay = Math.floor((crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32) * max);
  await (opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(delay);
  const deployed = await findDeployedContract(providers, {
    contractAddress, compiledContract: CompiledReports, privateStateId: PRIVATE_STATE_ID,
    initialPrivateState: clinicianState(csk, hsk, leafIndex),
  });
  const r = await deployed.callTx.submitReport(fromHex(batchKeyHex), BigInt(category));
  return { txId: r.public.txId, txHash: r.public.txHash, blockHeight: r.public.blockHeight };
}
