// SPDX-License-Identifier: Apache-2.0
import type { AlertMsg } from './types.js';
import { beInt, blake2b256, concat, enc, fromHex, toHex } from './bytes.js';

/** Bytes relayers sign. MUST mirror checks.alert_payload in Aiken. */
export function alertPayload(m: AlertMsg): Uint8Array {
  return blake2b256(concat(
    enc(m.networkTag), fromHex(m.midnightContract), fromHex(m.batchKey),
    beInt(m.hospitalCount, 4), beInt(m.alertSeq, 8), fromHex(m.midnightTxRef)));
}
export const alertPayloadHex = (m: AlertMsg) => toHex(alertPayload(m));

/** Validator requires signatures sorted strictly ascending by vk. */
export const sortSigs = <T extends { vk: string }>(s: T[]) =>
  [...new Map(s.map((x) => [x.vk, x])).values()].sort((a, b) => (a.vk < b.vk ? -1 : a.vk > b.vk ? 1 : 0));
