// SPDX-License-Identifier: Apache-2.0
// SC-1 decisions. A safety colour is not chosen here. A bad code never reaches the API.
import { decodeQr, isValidGtin14, normaliseBatchNo } from '../../../../packages/shared/src/index.js';
import { ApiClientError } from './api.js';

export const LOOKUP_TIMEOUT_MS = 4_000;

export interface LookupItem {
  assetId: string;
  claimedMfrName: string | null;
  gtin?: string;
  batchNo?: string;
}

export type ScanPlan =
  | { kind: 'stay'; reason: 'GTIN_INVALID' | 'BATCH_INVALID' | 'NONE' | 'QR_UNREADABLE' | 'POLICY_MISMATCH'; message?: string }
  | { kind: 'offline' }
  | { kind: 'batch'; assetId: string; serial?: string }
  | { kind: 'choose'; items: LookupItem[] };

/** GTIN-13 gains a leading 0. Anything that fails the GTIN-14 check digit is refused. */
export function padGtin(raw: string): string | null {
  const digits = raw.replace(/\D/g, '');
  const gtin = digits.length === 13 ? `0${digits}` : digits;
  return isValidGtin14(gtin) ? gtin : null;
}

/** A decoded code goes to the batch route. A bad code or another policy does not call the API. */
export function targetFromQr(text: string, sealPolicy: string): ScanPlan {
  try {
    const ref = decodeQr(text);
    if (ref.network !== 'preprod' || ref.policyId !== sealPolicy) return { kind: 'stay', reason: 'POLICY_MISMATCH' };
    return { kind: 'batch', assetId: `${ref.policyId}.${ref.assetName}`, serial: ref.serial };
  } catch {
    return { kind: 'stay', reason: 'QR_UNREADABLE' };
  }
}

export function batchPath(assetId: string, serial?: string): string {
  const dotted = assetId.includes('.') ? assetId : `${assetId.slice(0, 56)}.${assetId.slice(56)}`;
  return `/b/${dotted}${serial ? `?s=${encodeURIComponent(serial)}` : ''}`;
}

export async function lookupBatches(input: { gtin: string; batchNo: string }, deps: {
  lookup: (gtin: string, batchNo: string) => Promise<{ items?: LookupItem[] } | null>;
  timeoutMs?: number;
}): Promise<ScanPlan> {
  const gtin = padGtin(input.gtin);
  if (!gtin) return { kind: 'stay', reason: 'GTIN_INVALID' };
  const batchNo = normaliseBatchNo(input.batchNo);
  if (batchNo.length < 1 || batchNo.length > 20) return { kind: 'stay', reason: 'BATCH_INVALID' };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const body = await Promise.race([
      deps.lookup(gtin, batchNo),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('TIMEOUT')), deps.timeoutMs ?? LOOKUP_TIMEOUT_MS);
      }),
    ]);
    if (!body || !Array.isArray(body.items)) return { kind: 'offline' };
    const items = body.items.filter((item) => typeof item?.assetId === 'string' && item.assetId.length > 0);
    if (items.length === 0) return { kind: 'stay', reason: 'NONE' };
    if (items.length === 1) return { kind: 'batch', assetId: items[0].assetId };
    return { kind: 'choose', items: items.map((item) => ({
      assetId: item.assetId, claimedMfrName: item.claimedMfrName ?? null, gtin: item.gtin, batchNo: item.batchNo,
    })) };
  } catch (err) {
    if (err instanceof ApiClientError) return { kind: 'stay', reason: 'NONE', message: err.message };
    return { kind: 'offline' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
