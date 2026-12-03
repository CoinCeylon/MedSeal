// SPDX-License-Identifier: Apache-2.0
// SC-5. compareLabel owns the match rule. A mismatch is a caution and never a new colour.
import { compareLabel, type Expected, type LabelResult } from './labcheck.js';

export interface StoredLabel { stored: boolean; warning: boolean }

export function assessLabel(ocrText: string, expected: Expected): LabelResult {
  return compareLabel(ocrText, expected);
}

/** POST API-24. A store failure still leaves the warning in place. */
export async function publishLabel(batchKey: string | null, result: LabelResult,
  post: (body: unknown) => Promise<unknown>): Promise<StoredLabel> {
  const warning = result.mismatches.length > 0;
  if (!batchKey) return { stored: false, warning };
  try {
    await post({ batchKey, matchScore: result.matchScore, mismatches: result.mismatches, modelVersion: result.modelVersion });
    return { stored: true, warning };
  } catch {
    return { stored: false, warning };
  }
}
