// @medseal/sdk-cardano - Plutus data encoders/decoders (Mesh "JSON" data)
// Constructor indexes MUST follow declaration order in contracts/cardano/lib/medseal/types.ak
// SPDX-License-Identifier: Apache-2.0
import { byteString, conStr, conStr0, integer, list, none, some, type PlutusData } from '@meshsdk/core';
import {
  type AlertMsg, type BatchDatum, type Entry, type RegistryAction, type RegistryDatum, type RelayerSig,
  type SignerEntry, type TimedEntry, ROLES, REVOKE_REASONS, enc, toHex,
} from '../../shared/src/index.js';

const bs = (hex: string) => byteString(hex);
const ascii = (s: string) => byteString(toHex(enc(s)));
const opt = <T extends PlutusData>(v: T | null) => (v === null ? none() : some(v));
const unit = (n: number) => conStr(n, []);

export const roleData = (r: SignerEntry['role']) => unit(ROLES.indexOf(r));
export const reasonData = (r: NonNullable<SignerEntry['revokedReason']>) => unit(REVOKE_REASONS.indexOf(r));

export const signerEntryData = (s: SignerEntry) => conStr0([
  bs(s.vkh), opt(s.vk === null ? null : bs(s.vk)), roleData(s.role), bs(s.orgId), integer(s.activeFrom),
  opt(s.revokedAt === null ? null : integer(s.revokedAt)), opt(s.revokedReason === null ? null : reasonData(s.revokedReason)),
]);

export const registryDatumData = (d: RegistryDatum) => conStr0([
  list(d.governors.map(bs)), integer(d.threshold), list(d.signers.map(signerEntryData)),
  integer(d.relayerThreshold), bs(d.midnightContract), integer(d.nonce),
]);

export function registryActionData(a: RegistryAction) {
  switch (a.kind) {
    case 'AddSigner': return conStr(0, [signerEntryData(a.entry)]);
    case 'RevokeSigner': return conStr(1, [bs(a.vkh), reasonData(a.reason)]);
    case 'RotateKey': return conStr(2, [bs(a.old), signerEntryData(a.newEntry)]);
    case 'UpdateGovernance': return conStr(3, [list(a.governors.map(bs)), integer(a.threshold)]);
    case 'UpdateConfig': return conStr(4, [integer(a.relayerThreshold), bs(a.midnightContract)]);
  }
}

export function entryData(e: Entry) {
  switch (e.type) {
    case 'ManufacturerAttest': return conStr(0, [bs(e.signer), bs(e.docHash)]);
    case 'RegulatorAttest': return conStr(1, [bs(e.signer),
      e.status.kind === 'Registered' ? conStr(0, [bs(e.status.regNoHash)]) : conStr(1, [bs(e.status.worIdHash)]), bs(e.docHash)]);
    case 'CustomsAttest': return conStr(2, [bs(e.signer), bs(e.entryHash)]);
    case 'LabResult': return conStr(3, [bs(e.signer), unit(e.outcome === 'Pass' ? 0 : 1), bs(e.reportHash)]);
    case 'Distribution': return conStr(4, [bs(e.signer), bs(e.noteHash)]);
    case 'Decision': {
      const d = e.decision;
      const k = d.kind === 'Withhold' ? unit(0) : d.kind === 'Recall' ? unit(1)
        : d.kind === 'ClearFail' ? conStr(2, [integer(d.entryIndex)]) : conStr(3, [integer(d.entryIndex)]);
      return conStr(5, [bs(e.signer), k, bs(e.docHash)]);
    }
    case 'Alert': return conStr(6, [integer(e.alertSeq), integer(e.hospitalCount), bs(e.midnightTxRef)]);
  }
}

export const timedEntryData = (t: TimedEntry) => conStr0([entryData(t.entry), integer(t.at)]);

export const batchDatumData = (b: BatchDatum) => conStr0([
  bs(b.batchKey), ascii(b.gtin), ascii(b.batchNo), bs(b.claimedMfrOrg), integer(b.quantity), integer(b.expiry),
  bs(b.importer), list(b.entries.map(timedEntryData)),
]);

export const mintBatchRedeemer = (b: BatchDatum) => conStr0([batchDatumData(b)]);
export const appendRedeemer = (e: Entry) => conStr(0, [entryData(e)]);

export const alertMsgData = (m: AlertMsg) => conStr0([
  ascii(m.networkTag), bs(m.midnightContract), bs(m.batchKey), integer(m.hospitalCount), integer(m.alertSeq), bs(m.midnightTxRef),
]);
export const attachAlertRedeemer = (m: AlertMsg, sigs: RelayerSig[]) =>
  conStr(1, [alertMsgData(m), list(sigs.map((s) => conStr0([bs(s.vk), bs(s.sig)])))]);
