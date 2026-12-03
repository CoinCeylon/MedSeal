// SPDX-License-Identifier: Apache-2.0
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BatchSearch } from './BatchSearch.js';
import { ColourPanel } from './ColourPanel.js';
import { ReasonList } from './ReasonList.js';
import { TrustBadge } from './TrustBadge.js';
import { D4_SCREEN_IDS } from '../routes/pages.js';

describe('display components', () => {
  it('renders the four colour phrases from props', () => {
    const html = ['GREEN', 'AMBER', 'RED', 'GREY'].map((colour) => renderToStaticMarkup(<ColourPanel colour={colour as 'GREEN'} />)).join('');
    expect(html).toContain('SAFE TO USE');
    expect(html).toContain('CAUTION');
    expect(html).toContain('DO NOT USE');
    expect(html).toContain('UNKNOWN');
  });
  it('shows a verified explorer link and the other trust states', () => {
    expect(renderToStaticMarkup(<TrustBadge state="VERIFIED" explorer="https://preprod.cardanoscan.io/transaction/u1" />)).toContain('Verified on chain');
    expect(renderToStaticMarkup(<TrustBadge state="VERIFIED" explorer="https://preprod.cardanoscan.io/transaction/u1" />)).toContain('https://preprod.cardanoscan.io/transaction/u1');
    expect(renderToStaticMarkup(<TrustBadge state="CHAIN_MISMATCH" />)).toContain('CHAIN_MISMATCH');
    expect(renderToStaticMarkup(<TrustBadge state="UNVERIFIED" />)).toContain('UNVERIFIED');
  });
  it('lists RED reasons before AMBER and keeps A4 advisory', () => {
    const html = renderToStaticMarkup(<ReasonList reasons={[
      { rule: 'A4', colour: 'AMBER', message: 'ignored' },
      { rule: 'R2', colour: 'RED', message: 'Waiver without a manufacturer' },
    ]} />);
    expect(html.indexOf('R2')).toBeLessThan(html.indexOf('A4'));
    expect(html).toContain('Unusual pattern detected (advisory)');
  });
  it('batch search is a form and does not embed a request', () => {
    const html = renderToStaticMarkup(<BatchSearch />);
    expect(html).toContain('<form');
    expect(html).not.toContain('fetch(');
  });
  it('names all 17 screens', () => {
    expect(new Set(D4_SCREEN_IDS).size).toBe(17);
  });
});
