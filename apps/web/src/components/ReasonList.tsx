// SPDX-License-Identifier: Apache-2.0
import type { Colour, RuleId } from '../../../../packages/shared/src/index.js';
import { t, type Locale } from '../i18n.js';

export interface ListedReason { rule: RuleId; colour: Colour; message: string }

const rank = (colour: Colour) => (colour === 'RED' ? 0 : colour === 'AMBER' ? 1 : 2);

export function ReasonList({ reasons, locale = 'en' }: { reasons: ListedReason[]; locale?: Locale }) {
  const ordered = [...reasons].sort((a, b) => rank(a.colour) - rank(b.colour));
  return (
    <ul className="reason-list">
      {ordered.map((reason) => (
        <li key={`${reason.rule}-${reason.message}`} data-colour={reason.colour}>
          <span>{reason.rule}</span> {reason.rule === 'A4' ? t('reason.A4', locale) : reason.message}
        </li>
      ))}
    </ul>
  );
}
