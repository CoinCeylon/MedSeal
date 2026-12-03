// SPDX-License-Identifier: Apache-2.0
// One HTTP client for the public screens and, later, the portals. Import this file from both.
// Every error is { error: { code, message, details } }. A safety colour comes only from checkBatch.
import type { ChainProvider, Pins } from '../../../../packages/sdk-cardano/src/index.js';
import { PINNED_KEYS } from './offline.js';
import type { CheckResult } from './verify.js';
export type { CheckResult };

const ENV = (import.meta as unknown as { env?: Record<string, string> }).env ?? {};

/** Origin of the public API, with no trailing slash. Empty means same origin. */
export const API_BASE = (ENV.VITE_API_BASE ?? '').replace(/\/$/, '');
/** Issuer origin for API-36 and API-37. Falls back to the public API origin. */
export const ISSUER_BASE = (ENV.VITE_ISSUER_BASE || ENV.VITE_API_BASE || '').replace(/\/$/, '');
/** Snapshot keys pinned in this build. The API's key list is informational and is not used here. */
export const SNAPSHOT_KEYS = PINNED_KEYS;

export interface ApiFailure { status: number; code: string; message: string; details: unknown }
export class ApiClientError extends Error {
  status: number; code: string; details: unknown;
  constructor(failure: ApiFailure) {
    super(failure.message);
    this.name = 'ApiClientError';
    this.status = failure.status;
    this.code = failure.code;
    this.details = failure.details;
  }
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export function parseError(status: number, body: unknown): ApiFailure {
  const error = body && typeof body === 'object' && 'error' in body
    ? (body as { error?: { code?: unknown; message?: unknown; details?: unknown } }).error : undefined;
  return {
    status,
    code: typeof error?.code === 'string' ? error.code : 'HTTP',
    message: typeof error?.message === 'string' ? error.message : 'Request failed',
    details: error && 'details' in error ? error.details ?? null : null,
  };
}

export async function apiJson<T>(path: string, init?: RequestInit, base = API_BASE, doFetch: FetchLike = fetch): Promise<T> {
  const res = await doFetch(`${base}${path}`, init);
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new ApiClientError(parseError(res.status, body));
  return body as T;
}

const jsonBody = (body: unknown): RequestInit => ({
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

/** D4's public calls. Portals import the same functions. */
export const api = {
  health: () => apiJson('/v1/health'),
  lookup: (gtin: string, batchNo: string) => apiJson(`/v1/batches/lookup?gtin=${encodeURIComponent(gtin)}&batchNo=${encodeURIComponent(batchNo)}`),
  alerts: (status: 'active' | 'all' = 'active') => apiJson(`/v1/alerts?status=${status}`),
  midnight: (batchKey: string) => apiJson(`/v1/midnight/batches/${batchKey}`),
  document: (docHash: string) => apiJson(`/v1/documents/${docHash}`),
  summary: () => apiJson('/v1/stats/summary'),
  waivers: () => apiJson('/v1/stats/waivers-monthly'),
  snapshot: () => apiJson('/v1/snapshot/latest'),
  disputes: () => apiJson('/v1/disputes'),
  integrity: () => apiJson('/v1/integrity'),
  relayJobs: (status?: string) => apiJson(`/v1/relay/jobs${status ? `?status=${encodeURIComponent(status)}` : ''}`),
  labelCheck: (body: unknown) => apiJson('/v1/ai/label-checks', jsonBody(body)),
  scanEvent: (body: unknown) => apiJson('/v1/scan-events', jsonBody(body)),
  unitProof: (batchKey: string, serial: string) => apiJson(`/v1/units/${batchKey}/proof?serial=${encodeURIComponent(serial)}`),
  unitScan: (body: unknown) => apiJson('/v1/units/scan', jsonBody(body)),
  enrolStart: (body: unknown) => apiJson('/issuer/v1/enrol/start', jsonBody(body), ISSUER_BASE),
  enrolComplete: (body: unknown) => apiJson('/issuer/v1/enrol/complete', jsonBody(body), ISSUER_BASE),
};

/**
 * Two named providers are required. One provider is not a quorum, so it is not used.
 * The chain check then fails closed inside checkBatch.
 */
export async function chainProviders(config = ENV.VITE_CHAIN_PROVIDERS ?? ''): Promise<ChainProvider[]> {
  const names = config.split(',').map((part) => part.trim()).filter(Boolean);
  if (names.length < 2) return [];
  const { providersFromConfig } = await import('../../../../packages/sdk-cardano/src/index.js');
  return providersFromConfig(config);
}

/**
 * Banner text already produced by checkBatch / decideDisplay. Screens show `display.banner`.
 * They do not invent a GREEN phrase.
 * - wrong policy: RED, "This code is not from the MedSeal registry."
 * - VERIFIED: chain colour, banner null (an API A4 on a chain GREEN stays AMBER)
 * - CHAIN_MISMATCH: chain colour, "Server data differs from the blockchain. Showing the blockchain result; do not rely on the server answer."
 * - chain missing while the API has a row: GREY, "The server has a record the blockchain does not. Do not use; report this pack."
 * - chain unreachable and the API says GREEN: GREY UNVERIFIED, "Server says all checks passed, but this could not be confirmed on the blockchain. Treat as unverified."
 * - chain unreachable and the API says RED or AMBER: that colour, "Not yet confirmed on the blockchain."
 * - chain unreachable and no API body: GREY, "Cannot check right now. Do not rely on this result."
 * - API 404 BATCH_NOT_FOUND and the chain has no record: GREY, "Not registered"
 */
export const NOT_REGISTERED = 'Not registered';

export async function loadCheckedBatch(assetId: string, deps: {
  fetch?: FetchLike; providers?: ChainProvider[]; pins?: Pins; now?: number;
} = {}): Promise<CheckResult> {
  const { checkBatch, PINS } = await import('./verify.js');
  const doFetch = deps.fetch ?? fetch;
  let notFound = false;
  const apiCall = async (path: string) => {
    const res = await doFetch(`${API_BASE}${path}`);
    if (res.status === 404) {
      const body = await res.clone().json().catch(() => null);
      if (parseError(res.status, body).code === 'BATCH_NOT_FOUND') notFound = true;
    }
    return res;
  };
  const result = await checkBatch(assetId, {
    api: apiCall, providers: deps.providers ?? await chainProviders(), pins: deps.pins ?? PINS, now: deps.now,
  });
  const missingOnChain = !!result.chain && !result.chain.ok && result.chain.failure === 'NOT_FOUND';
  if (notFound && missingOnChain && result.display.colour === 'GREY') {
    return { ...result, display: { state: 'UNVERIFIED', colour: 'GREY', rule: 'U', banner: NOT_REGISTERED } };
  }
  return result;
}
