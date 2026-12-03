// SPDX-License-Identifier: Apache-2.0
// SC-4. The colour comes from decideOffline. There is no argument for a cached API colour.
import type { RuleId } from '../../../../packages/shared/src/index.js';
import type { SignedSnapshot } from '../../../../packages/shared/src/index.js';
import type { CheckResult } from './api.js';
import { decideOffline, PINNED_KEYS, SNAPSHOT_THRESHOLD } from './offline.js';
import { t } from '../i18n.js';
import { toResultModel, waitingModel, type ResultModel } from './resultView.js';

export function toOfflineModel(assetId: string, snap: SignedSnapshot | null, now = Date.now(),
  pinned = PINNED_KEYS, k = SNAPSHOT_THRESHOLD): ResultModel {
  const decision = decideOffline(assetId, snap, now, pinned, k);
  const base = waitingModel();
  if (decision.colour === 'GREY') {
    return { ...base, offline: true, banner: decision.reason, greyVariant: decision.reason === 'BAD_SIGNATURE' ? 'bad-signature' : 'unverified' };
  }
  return {
    ...base, offline: true, colour: decision.colour, rule: decision.rule as RuleId, state: 'UNVERIFIED',
    banner: `${t('result.asOf')} ${decision.asOf}`, greyVariant: undefined,
  };
}

/** A chain result stands. A grey unconfirmed result uses the signed snapshot instead of the API colour. */
export async function modelWhenUnconfirmed(assetId: string, result: CheckResult | null,
  read: () => Promise<SignedSnapshot | null>, now = Date.now(), pinned = PINNED_KEYS, k = SNAPSHOT_THRESHOLD): Promise<ResultModel> {
  const unconfirmed = !result || (result.display.state === 'UNVERIFIED' && result.display.colour === 'GREY');
  if (!unconfirmed && result) return toResultModel(result);
  const snap = await read().catch(() => null);
  if (!snap) return result ? toResultModel(result) : waitingModel();
  return toOfflineModel(assetId, snap, now, pinned, k);
}
