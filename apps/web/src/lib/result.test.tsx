// SPDX-License-Identifier: Apache-2.0
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { ResultBody } from '../components/ResultPanel.js';
import type { CheckResult } from './api.js';
import { screenBanner, toAssetId, toResultModel, waitingModel } from './resultView.js';

const show = (result: CheckResult, reportEnabled = false) =>
  renderToStaticMarkup(<MemoryRouter><ResultBody model={toResultModel(result, {
    reports: { reportCount: 4, hospitalCount: 3 },
    alerts: [{ alertSeq: 1, hospitalCount: 3 }],
  })} assetParam="c3.ab" reportEnabled={reportEnabled} /></MemoryRouter>);

const row = (display: CheckResult['display'], api: CheckResult['api'] = null): CheckResult =>
  ({ display, chain: null, api, explorer: display.state === 'VERIFIED' ? 'https://preprod.cardanoscan.io/transaction/u1' : null });

describe('SC-2 result view', () => {
  it('shows a verified chain colour with the verified badge', () => {
    const html = show(row({ state: 'VERIFIED', colour: 'RED', rule: 'R2', banner: null }, {
      gtin: '08901234567890', batchNo: 'IG2310A', expiry: '2027-01-01', product: { generic_name: 'Paracetamol' },
      entries: [
        { type: 'ManufacturerAttest', payload: { type: 'ManufacturerAttest' } },
        { type: 'RegulatorAttest', payload: { type: 'RegulatorAttest', status: { kind: 'Waiver' } } },
        { type: 'CustomsAttest' },
        { type: 'LabResult', payload: { type: 'LabResult', outcome: 'Fail' } },
      ],
      reasons: [{ rule: 'A4', colour: 'AMBER', message: 'ignored' }, { rule: 'R2', colour: 'RED', message: 'No manufacturer' }],
    }));
    expect(html).toContain('DO NOT USE');
    expect(html).toContain('Verified on chain');
    expect(html).toContain('https://preprod.cardanoscan.io/transaction/u1');
    expect(html).toContain('Paracetamol');
    expect(html).toContain('Waiver');
    expect(html).toContain('server-reported');
    expect(html.indexOf('R2')).toBeLessThan(html.indexOf('Unusual pattern detected (advisory)'));
    expect(html).not.toContain('SC-3');
    expect(html).not.toContain('>Report reaction<');
  });

  it('shows the chain colour and a red mismatch banner', () => {
    const html = show(row({
      state: 'CHAIN_MISMATCH', colour: 'RED', rule: 'R2',
      banner: 'Server data differs from the blockchain. Showing the blockchain result; do not rely on the server answer.',
    }));
    expect(html).toContain('SC-3');
    expect(html).toContain('DO NOT USE');
    expect(html).toContain('The database cannot lie.');
    expect(html).not.toContain('SAFE TO USE');
  });

  it('shows an unconfirmed result as GREY', () => {
    const html = show(row({
      state: 'UNVERIFIED', colour: 'GREY', rule: 'U',
      banner: 'Server says all checks passed, but this could not be confirmed on the blockchain. Treat as unverified.',
    }));
    expect(html).toContain('UNKNOWN');
    expect(html).toContain('Could not confirm on the blockchain');
    expect(html).not.toContain('SAFE TO USE');
    expect(screenBanner({ state: 'UNVERIFIED', colour: 'GREY', rule: 'U', banner: 'Not registered' })).toBe('Not registered');
  });

  it('keeps an unconfirmed RED', () => {
    const html = show(row({ state: 'UNVERIFIED', colour: 'RED', rule: 'R2', banner: 'Not yet confirmed on the blockchain.' }));
    expect(html).toContain('DO NOT USE');
    expect(html).toContain('Not yet confirmed on the blockchain.');
  });

  it('shows the report link only when the report app is enabled', () => {
    const verified = row({ state: 'VERIFIED', colour: 'AMBER', rule: 'A2', banner: null });
    expect(show(verified, true)).toContain('Report reaction');
    expect(toAssetId('c3c3.abcd')).toBe('c3c3abcd');
    expect(waitingModel().colour).toBe('GREY');
  });
});
