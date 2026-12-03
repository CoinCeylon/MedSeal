// Binds the compiled Compact contract to its witnesses (Midnight.js 5 / ledger 9).
// SPDX-License-Identifier: Apache-2.0
import { CompiledContract } from '@midnight-ntwrk/midnight-js-protocol/v9/compact-js';
import type { MidnightProviders } from '@midnight-ntwrk/midnight-js-types';
import type { FoundContract } from '@midnight-ntwrk/midnight-js-contracts';
import { Contract, type ImpureCircuits } from '../../../contracts/midnight/managed/reports/contract/index.js';
import { witnesses, type MedSealPrivateState } from '../../../contracts/midnight/src/witnesses.js';

export { ledger, pureCircuits, Contract } from '../../../contracts/midnight/managed/reports/contract/index.js';
export { clinicianState, registrarState, type MedSealPrivateState } from '../../../contracts/midnight/src/witnesses.js';

export const PRIVATE_STATE_ID = 'medsealPrivateState';
export type PrivateStateId = typeof PRIVATE_STATE_ID;
export type ReportCircuitKeys = keyof ImpureCircuits<MedSealPrivateState>;
export type ReportProviders = MidnightProviders<ReportCircuitKeys, PrivateStateId, MedSealPrivateState>;
export type DeployedReports = FoundContract<Contract<MedSealPrivateState>>;

/** `managed/reports` is copied to the web app's /public/zk/reports at build time. */
export const CompiledReports = CompiledContract.make('reports', Contract).pipe(
  CompiledContract.withWitnesses(witnesses),
  CompiledContract.withCompiledFileAssets('./managed/reports'),
);
