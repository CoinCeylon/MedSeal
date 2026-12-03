// SPDX-License-Identifier: Apache-2.0
// SC-6. Membership comes from the shared Merkle check. A unit warning never recolours the batch.
import { decodeQr, encodeQrUrl, unitLeaf, verifyUnitProof, type UnitProof } from '../../../../packages/shared/src/index.js';
import { ApiClientError } from './api.js';

export type UnitMembership = 'member' | 'not-member' | 'no-units';
export interface UnitView {
  serial: string;
  member: UnitMembership;
  warnings: string[];
  dispensedOk: boolean | null;
}

/** A v2 serial is accepted only when the shared QR helpers accept it. */
export function unitSerial(assetParam: string, raw: string | null, network: 'preprod' | 'mainnet' = 'preprod'): string | null {
  if (!raw) return null;
  const dot = assetParam.indexOf('.');
  const policyId = dot > 0 ? assetParam.slice(0, dot) : assetParam.slice(0, 56);
  const assetName = dot > 0 ? assetParam.slice(dot + 1) : assetParam.slice(56);
  try {
    return decodeQr(encodeQrUrl({ network, policyId, assetName, serial: raw.toUpperCase() })).serial ?? null;
  } catch {
    return null;
  }
}

export function membershipOf(serial: string, body: unknown): UnitMembership {
  if (!body || typeof body !== 'object') return 'not-member';
  const row = body as { member?: boolean; doc?: unknown; scratchCommit?: unknown; proof?: UnitProof };
  if (row.member !== true || typeof row.doc !== 'string' || typeof row.scratchCommit !== 'string' || !row.proof) return 'not-member';
  try {
    const root = (JSON.parse(row.doc) as { unitRoot?: string }).unitRoot;
    if (!root) return 'not-member';
    return verifyUnitProof(unitLeaf(serial, row.scratchCommit), row.proof, root) ? 'member' : 'not-member';
  } catch {
    return 'not-member';
  }
}

export async function loadUnit(batchKey: string, serial: string,
  proof: (batchKey: string, serial: string) => Promise<unknown>,
  scan: (body: unknown) => Promise<unknown>): Promise<UnitView> {
  let member: UnitMembership = 'not-member';
  try {
    member = membershipOf(serial, await proof(batchKey, serial));
  } catch (error) {
    member = error instanceof ApiClientError && error.code === 'NO_UNITS' ? 'no-units' : 'not-member';
  }
  let warnings: string[] = [];
  let dispensedOk: boolean | null = null;
  try {
    const recorded = await scan({ batchKey, serial }) as { warnings?: unknown; dispensedOk?: unknown };
    warnings = Array.isArray(recorded?.warnings) ? recorded.warnings.filter((item): item is string => typeof item === 'string') : [];
    dispensedOk = typeof recorded?.dispensedOk === 'boolean' ? recorded.dispensedOk : null;
  } catch { /* a failed scan record does not hide membership */ }
  return { serial, member, warnings, dispensedOk };
}

/** Unit outcomes are advisory. This does not call a colour override. */
export function unchangedColour<T extends { colour: string; state: string }>(
  model: T, _view: UnitView, recolour?: (model: T, view: UnitView) => T,
): T {
  return model;
}
