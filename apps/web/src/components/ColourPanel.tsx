// SPDX-License-Identifier: Apache-2.0
import type { Colour, RuleId } from '../../../../packages/shared/src/index.js';
import { t, type Locale } from '../i18n.js';

export function ColourPanel({ colour, rule, locale = 'en', greyVariant }: {
  colour: Colour; rule?: RuleId; locale?: Locale; greyVariant?: 'unknown' | 'unverified' | 'bad-signature';
}) {
  return (
    <section className="colour-panel" data-colour={colour} data-grey={colour === 'GREY' ? greyVariant ?? 'unknown' : undefined} data-rule={rule}>
      <p className="colour-phrase">{t(`colour.${colour}`, locale)}</p>
      {rule ? <p className="colour-rule">{rule}</p> : null}
    </section>
  );
}
