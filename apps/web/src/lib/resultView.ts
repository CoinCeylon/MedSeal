// SPDX-License-Identifier: Apache-2.0
// What SC-2 shows. The colour and trust state come from checkBatch. This file does not choose GREEN.
import type { Colour, RuleId } from '../../../../packages/shared/src/index.js';
import type { CheckResult } from './verify.js';
import type { ListedReason } from '../components/ReasonList.js';

export const RESULT_TIMEOUT_MS = 4_000;
export const UNCONFIRMED = 'Could not confirm on the blockchain';
export const DATABASE_CANNOT_LIE = 'The database cannot lie.';

export interface ResultChecks { manufacturer: string; nmra: string; customs: string; lab: string }
export interface ResultModel {
  colour: Colour;
  rule?: RuleId;
  state: CheckResult['display']['state'];
  banner: string | null;
  explorer: string | null;
  product: { name: string | null; batchNo: string | null; gtin: string | null; expiry: string | null };
  checks: ResultChecks;
  reasons: ListedReason[];
  reports: { reportCount: number; hospitalCount: number } | null;
  alerts: { alertSeq: number; hospitalCount: number }[];
  offline?: boolean;
  greyVariant?: 'unknown' | 'unverified' | 'bad-signature';
  batchKey: string | null;
}

interface LooseEntry { type?: string; status?: { kind?: string }; outcome?: string; entry?: LooseEntry; payload?: LooseEntry }

export function toAssetId(param: string): string {
  const dot = param.indexOf('.');
  return dot > 0 ? param.slice(0, dot) + param.slice(dot + 1) : param;
}

function unwrap(entry: LooseEntry): LooseEntry {
  return entry.entry ?? entry.payload ?? entry;
}

export function readChecks(entries: unknown[] | null | undefined): ResultChecks {
  const list = (entries ?? []).map((entry) => unwrap(entry as LooseEntry));
  const regs = list.filter((entry) => entry.type === 'RegulatorAttest');
  const kind = regs.at(-1)?.status?.kind;
  const outcome = list.filter((entry) => entry.type === 'LabResult').at(-1)?.outcome;
  return {
    manufacturer: list.some((entry) => entry.type === 'ManufacturerAttest') ? 'Confirmed' : 'Missing',
    nmra: kind === 'Registered' || kind === 'Waiver' ? kind : 'Missing',
    customs: list.some((entry) => entry.type === 'CustomsAttest') ? 'Recorded' : 'Missing',
    lab: outcome === 'Pass' || outcome === 'Fail' ? outcome : 'Missing',
  };
}

export function screenBanner(display: CheckResult['display']): string | null {
  if (display.banner === 'Not registered') return display.banner;
  if (display.state === 'UNVERIFIED' && display.colour === 'GREY') return UNCONFIRMED;
  if (display.state === 'CHAIN_MISMATCH') {
    const text = display.banner ?? '';
    return text.includes(DATABASE_CANNOT_LIE) ? text : `${text} ${DATABASE_CANNOT_LIE}`.trim();
  }
  return display.banner;
}

function asText(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value).toISOString().slice(0, 10);
  if (typeof value === 'string' && value.length > 0) return value.slice(0, 10);
  return null;
}

function reasonsOf(value: unknown): ListedReason[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const row = item as { rule?: RuleId; colour?: Colour; message?: string };
    if (!row.rule || !row.colour) return [];
    return [{ rule: row.rule, colour: row.colour, message: row.message ?? '' }];
  });
}

/** A waiting check is shown as unverified. It is replaced when checkBatch returns. */
export function waitingModel(): ResultModel {
  return {
    colour: 'GREY', rule: 'U', state: 'UNVERIFIED', banner: UNCONFIRMED, explorer: null,
    product: { name: null, batchNo: null, gtin: null, expiry: null },
    checks: { manufacturer: 'Missing', nmra: 'Missing', customs: 'Missing', lab: 'Missing' },
    reasons: [], reports: null, alerts: [], offline: false, batchKey: null,
  };
}

export function toResultModel(result: CheckResult, extra: {
  alerts?: { alertSeq: number; hospitalCount: number }[];
  reports?: { reportCount: number; hospitalCount: number } | null;
} = {}): ResultModel {
  const chain = result.chain?.ok ? result.chain : null;
  const api = result.api ?? {};
  const product = api.product ?? {};
  const midnight = extra.reports !== undefined ? extra.reports : api.midnight
    ? { reportCount: Number(api.midnight.reportCount ?? 0), hospitalCount: Number(api.midnight.hospitalCount ?? 0) }
    : null;
  return {
    colour: result.display.colour,
    rule: result.display.rule as RuleId,
    state: result.display.state,
    banner: screenBanner(result.display),
    explorer: result.explorer,
    product: {
      name: product.generic_name ?? product.genericName ?? product.brand_name ?? product.brandName ?? null,
      batchNo: chain?.batch?.batchNo ?? api.batchNo ?? null,
      gtin: chain?.batch?.gtin ?? api.gtin ?? null,
      expiry: asText(chain?.batch?.expiry ?? api.expiry),
    },
    checks: readChecks(chain?.batch?.entries ?? api.entries),
    reasons: reasonsOf(chain?.colour?.reasons ?? api.reasons),
    reports: midnight,
    alerts: extra.alerts ?? [],
    offline: false,
    batchKey: chain?.batch?.batchKey ?? (typeof api.batchKey === 'string' ? api.batchKey : null),
  };
}
