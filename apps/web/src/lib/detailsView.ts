// SPDX-License-Identifier: Apache-2.0
// SC-7 evidence. Document links are API-11. The colour, when shown, still comes from checkBatch.
import { API_BASE } from './api.js';
import type { TimelineEntry } from '../components/EntryTimeline.js';

export const INDEPENDENT_CHECK = 'To verify independently, run packages/sdk-cardano/scripts/verify-batch.ts with your own providers. The API is not the source of truth.';

export function documentHref(docHash: string, base = API_BASE): string {
  return `${base}/v1/documents/${docHash}`;
}

function asEntry(item: unknown): Record<string, unknown> {
  if (!item || typeof item !== 'object') return {};
  const row = item as Record<string, unknown>;
  return row.entry && typeof row.entry === 'object' ? { ...row, ...(row.entry as Record<string, unknown>) } : row;
}

export function timelineEntries(entries: unknown): TimelineEntry[] {
  if (!Array.isArray(entries)) return [];
  return entries.map((item, index) => {
    const row = asEntry(item);
    const type = typeof row.type === 'string' ? row.type : 'Entry';
    const at = typeof row.at === 'number' ? new Date(row.at).toISOString() : typeof row.at === 'string' ? row.at : '';
    const doc = typeof row.docHash === 'string' ? row.docHash : '';
    return { index: typeof row.index === 'number' ? row.index : index, type, at, summary: doc ? doc.slice(0, 12) : type };
  });
}

export function documentHashes(entries: unknown): string[] {
  if (!Array.isArray(entries)) return [];
  const seen = new Set<string>();
  for (const item of entries) {
    const doc = asEntry(item).docHash;
    if (typeof doc === 'string' && /^[0-9a-f]{64}$/.test(doc)) seen.add(doc);
  }
  return [...seen];
}

/** Chain entries when the chain check succeeded. Otherwise the API list. The colour is chosen elsewhere. */
export function evidenceEntries(chainOk: boolean, chainEntries: unknown, apiEntries: unknown): unknown {
  return chainOk ? chainEntries : apiEntries;
}
