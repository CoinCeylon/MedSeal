// SPDX-License-Identifier: Apache-2.0
import type { TrustState } from '../../../../packages/shared/src/index.js';
import { t, type Locale } from '../i18n.js';

export function TrustBadge({ state, explorer, locale = 'en' }: { state: TrustState; explorer?: string | null; locale?: Locale }) {
  return (
    <p className="trust-badge" data-trust={state}>
      {t(`trust.${state}`, locale)}
      {state === 'VERIFIED' && explorer ? <> <a href={explorer}>{t('trust.explorer', locale)}</a></> : null}
    </p>
  );
}
