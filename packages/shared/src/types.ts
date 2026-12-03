// @medseal/shared - TypeScript mirror of the on-chain types (decoded form)
// SPDX-License-Identifier: Apache-2.0
// Hex strings are lowercase, without 0x. Times are POSIX milliseconds.

export type Hex = string;
export type Role = 'Manufacturer' | 'Importer' | 'Regulator' | 'Customs' | 'Lab' | 'Relayer';
export const ROLES: Role[] = ['Manufacturer', 'Importer', 'Regulator', 'Customs', 'Lab', 'Relayer'];
export type RevokeReason = 'Rotated' | 'Retired' | 'Compromised';
export const REVOKE_REASONS: RevokeReason[] = ['Rotated', 'Retired', 'Compromised'];

export interface SignerEntry {
  vkh: Hex;                  // 28 bytes
  vk: Hex | null;            // 32 bytes, required for Relayer
  role: Role;
  orgId: Hex;                // 32 bytes
  activeFrom: number;
  revokedAt: number | null;
  revokedReason: RevokeReason | null;
}

export interface RegistryDatum {
  governors: Hex[];
  threshold: number;
  signers: SignerEntry[];
  relayerThreshold: number;
  midnightContract: Hex;     // 32 bytes
  nonce: number;
}

export type RegistryAction =
  | { kind: 'AddSigner'; entry: SignerEntry }
  | { kind: 'RevokeSigner'; vkh: Hex; reason: RevokeReason }
  | { kind: 'RotateKey'; old: Hex; newEntry: SignerEntry }
  | { kind: 'UpdateGovernance'; governors: Hex[]; threshold: number }
  | { kind: 'UpdateConfig'; relayerThreshold: number; midnightContract: Hex };

export type RegStatus = { kind: 'Registered'; regNoHash: Hex } | { kind: 'Waiver'; worIdHash: Hex };
export type LabOutcome = 'Pass' | 'Fail';
export type DecisionKind =
  | { kind: 'Withhold' }
  | { kind: 'Recall' }
  | { kind: 'ClearFail'; entryIndex: number }
  | { kind: 'ClearAlert'; entryIndex: number };

export type Entry =
  | { type: 'ManufacturerAttest'; signer: Hex; docHash: Hex }
  | { type: 'RegulatorAttest'; signer: Hex; status: RegStatus; docHash: Hex }
  | { type: 'CustomsAttest'; signer: Hex; entryHash: Hex }
  | { type: 'LabResult'; signer: Hex; outcome: LabOutcome; reportHash: Hex }
  | { type: 'Distribution'; signer: Hex; noteHash: Hex }
  | { type: 'Decision'; signer: Hex; decision: DecisionKind; docHash: Hex }
  | { type: 'Alert'; alertSeq: number; hospitalCount: number; midnightTxRef: Hex };

export type EntryType = Entry['type'];
export const ENTRY_TYPES: EntryType[] = [
  'ManufacturerAttest', 'RegulatorAttest', 'CustomsAttest', 'LabResult', 'Distribution', 'Decision', 'Alert',
];

export interface TimedEntry { entry: Entry; at: number }

export interface BatchDatum {
  batchKey: Hex;             // 32 bytes = asset name
  gtin: string;              // ASCII digits (GTIN-14)
  batchNo: string;           // ASCII
  claimedMfrOrg: Hex;        // 32 bytes
  quantity: number;
  expiry: number;
  importer: Hex;             // 28 bytes
  entries: TimedEntry[];
}

export interface AlertMsg {
  networkTag: string;        // ASCII, e.g. "medseal:preprod:v1"
  midnightContract: Hex;
  batchKey: Hex;
  hospitalCount: number;
  alertSeq: number;
  midnightTxRef: Hex;        // 32 bytes
}

export interface RelayerSig { vk: Hex; sig: Hex }

export type Colour = 'GREEN' | 'AMBER' | 'RED' | 'GREY';
