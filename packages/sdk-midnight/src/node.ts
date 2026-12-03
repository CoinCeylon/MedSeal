// Node-side providers for the credential issuer (registrar) and deploy scripts.
// Uses testkit-js MidnightWalletProvider (Wallet SDK 2.0.1) with a seed from Docker secrets.
// SPDX-License-Identifier: Apache-2.0
import { MidnightWalletProvider, type EnvironmentConfiguration } from '@midnight-ntwrk/testkit-js';
import { createLedger9MidnightProvider, createLedger9WalletProvider } from '@midnight-ntwrk/midnight-js-types';
import { indexerPublicDataProvider } from '@midnight-ntwrk/midnight-js-indexer-public-data-provider';
import { httpClientProofProvider } from '@midnight-ntwrk/midnight-js-http-client-proof-provider';
import { NodeZkConfigProvider } from '@midnight-ntwrk/midnight-js-node-zk-config-provider';
import { levelPrivateStateProvider } from '@midnight-ntwrk/midnight-js-level-private-state-provider';
import { deployContract, findDeployedContract } from '@midnight-ntwrk/midnight-js-contracts';
import type { ContractAddress } from '@midnight-ntwrk/midnight-js-protocol/v9/compact-runtime';
import { type Logger } from 'pino';
import { CompiledReports, PRIVATE_STATE_ID, pureCircuits, registrarState, type ReportCircuitKeys, type ReportProviders } from './contract.js';

/**
 * Midnight Preview public node and indexer. No Blockfrost token.
 * The function name stays `preprodEnv` so the issuer import does not change.
 * Cardano remains on Cardano Preprod. This object is only the Midnight chain.
 */
export function preprodEnv(proofServer = 'http://127.0.0.1:6300'): EnvironmentConfiguration {
  return {
    walletNetworkId: 'preview' as EnvironmentConfiguration['walletNetworkId'],
    networkId: 'preview',
    indexer: 'https://indexer.preview.midnight.network/api/v4/graphql',
    indexerWS: 'wss://indexer.preview.midnight.network/api/v4/graphql/ws',
    node: 'https://rpc.preview.midnight.network',
    nodeWS: 'wss://rpc.preview.midnight.network',
    proofServer,
    faucet: 'https://faucet.preview.midnight.network/',
  };
}

export async function nodeProviders(logger: Logger, env: EnvironmentConfiguration, walletSeedHex: string,
  zkPath: string, storePassword: string): Promise<{ providers: ReportProviders; wallet: MidnightWalletProvider }> {
  const wallet = await MidnightWalletProvider.build(logger, env, walletSeedHex);
  await wallet.start(true); // waits until the wallet is synced and funded
  const zkConfigProvider = new NodeZkConfigProvider<ReportCircuitKeys>(zkPath);
  const providers: ReportProviders = {
    privateStateProvider: levelPrivateStateProvider({ privateStateStoreName: 'medseal-issuer',
      privateStoragePasswordProvider: () => storePassword, accountId: wallet.getCoinPublicKey() }),
    publicDataProvider: indexerPublicDataProvider(env.indexer, env.indexerWS),
    zkConfigProvider,
    proofProvider: httpClientProofProvider(env.proofServer, zkConfigProvider),
    walletProvider: createLedger9WalletProvider(wallet),
    midnightProvider: createLedger9MidnightProvider((tx) => wallet.submitTx(tx)),
    config: { networkId: env.networkId, ttlSeconds: 3600 },
  };
  return { providers, wallet };
}

/** Deploy the reports contract once (scripts/deploy-midnight.ts). */
export async function deployReports(p: ReportProviders, registrarSk: Uint8Array, threshold = 3) {
  const d = await deployContract(p, {
    compiledContract: CompiledReports, privateStateId: PRIVATE_STATE_ID,
    initialPrivateState: registrarState(registrarSk),
    args: [pureCircuits.pkOf(registrarSk), BigInt(threshold)],
  });
  return d.deployTxData.public.contractAddress;
}

/** Registrar enrols one credential leaf = leafOf(pkOf(csk), hsk). The device later finds its own
 *  index with credentials.findPathForLeaf(leaf), so the issuer never needs to remember the leaf. */
export async function enrolLeaf(p: ReportProviders, address: ContractAddress, registrarSk: Uint8Array, leaf: Uint8Array) {
  const c = await findDeployedContract(p, { contractAddress: address, compiledContract: CompiledReports,
    privateStateId: PRIVATE_STATE_ID, initialPrivateState: registrarState(registrarSk) });
  const r = await c.callTx.enrol(leaf);
  return { txHash: r.public.txHash, blockHeight: r.public.blockHeight };
}

/** Registrar registers one vetted hospital by its COMMITMENT H("medseal:hosp", hsk). The hospital
 *  generated hsk itself (apps/web hospital-admin) and never sends it to anyone but its own staff. */
export async function registerHospital(p: ReportProviders, address: ContractAddress, registrarSk: Uint8Array, commitment: Uint8Array) {
  const c = await findDeployedContract(p, { contractAddress: address, compiledContract: CompiledReports,
    privateStateId: PRIVATE_STATE_ID, initialPrivateState: registrarState(registrarSk) });
  const r = await c.callTx.registerHospital(commitment);
  return { txHash: r.public.txHash, blockHeight: r.public.blockHeight };
}
