// Decode inline datums (CBOR hex from Blockfrost/Kupo) into @medseal/shared types.
// SPDX-License-Identifier: Apache-2.0
import { deserializeDatum } from '@meshsdk/core';
import {
  type BatchDatum, type DecisionKind, type Entry, type RegistryDatum, type SignerEntry,
  ROLES, REVOKE_REASONS, fromHex,
} from '../../shared/src/index.js';

type J = { constructor?: number | bigint; fields?: J[]; bytes?: string; int?: number | bigint; list?: J[] };
const c = (j: J) => Number(j.constructor);
const b = (j: J) => { if (j.bytes === undefined) throw new Error('expected bytes'); return j.bytes; };
const n = (j: J) => { if (j.int === undefined) throw new Error('expected int'); return Number(j.int); };
const l = (j: J) => { if (!j.list) throw new Error('expected list'); return j.list; };
const opt = <T>(j: J, f: (x: J) => T): T | null => (c(j) === 0 ? f(j.fields![0]) : null);
const ascii = (j: J) => new TextDecoder().decode(fromHex(b(j)));

const signer = (j: J): SignerEntry => {
  const f = j.fields!;
  return { vkh: b(f[0]), vk: opt(f[1], b), role: ROLES[c(f[2])], orgId: b(f[3]), activeFrom: n(f[4]),
    revokedAt: opt(f[5], n), revokedReason: opt(f[6], (x) => REVOKE_REASONS[c(x)]) };
};

export function decodeRegistryDatum(cborHex: string): RegistryDatum {
  const f = (deserializeDatum(cborHex) as J).fields!;
  return { governors: l(f[0]).map(b), threshold: n(f[1]), signers: l(f[2]).map(signer),
    relayerThreshold: n(f[3]), midnightContract: b(f[4]), nonce: n(f[5]) };
}

const decision = (j: J): DecisionKind => {
  switch (c(j)) {
    case 0: return { kind: 'Withhold' };
    case 1: return { kind: 'Recall' };
    case 2: return { kind: 'ClearFail', entryIndex: n(j.fields![0]) };
    default: return { kind: 'ClearAlert', entryIndex: n(j.fields![0]) };
  }
};

export function decodeEntry(j: J): Entry {
  const f = j.fields!;
  switch (c(j)) {
    case 0: return { type: 'ManufacturerAttest', signer: b(f[0]), docHash: b(f[1]) };
    case 1: return { type: 'RegulatorAttest', signer: b(f[0]), docHash: b(f[2]),
      status: c(f[1]) === 0 ? { kind: 'Registered', regNoHash: b(f[1].fields![0]) } : { kind: 'Waiver', worIdHash: b(f[1].fields![0]) } };
    case 2: return { type: 'CustomsAttest', signer: b(f[0]), entryHash: b(f[1]) };
    case 3: return { type: 'LabResult', signer: b(f[0]), outcome: c(f[1]) === 0 ? 'Pass' : 'Fail', reportHash: b(f[2]) };
    case 4: return { type: 'Distribution', signer: b(f[0]), noteHash: b(f[1]) };
    case 5: return { type: 'Decision', signer: b(f[0]), decision: decision(f[1]), docHash: b(f[2]) };
    case 6: return { type: 'Alert', alertSeq: n(f[0]), hospitalCount: n(f[1]), midnightTxRef: b(f[2]) };
    default: throw new Error('unknown entry constructor');
  }
}

export function decodeBatchDatum(cborHex: string): BatchDatum {
  const f = (deserializeDatum(cborHex) as J).fields!;
  return { batchKey: b(f[0]), gtin: ascii(f[1]), batchNo: ascii(f[2]), claimedMfrOrg: b(f[3]), quantity: n(f[4]),
    expiry: n(f[5]), importer: b(f[6]),
    entries: l(f[7]).map((te) => ({ entry: decodeEntry(te.fields![0]), at: n(te.fields![1]) })) };
}
