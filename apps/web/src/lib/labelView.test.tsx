// SPDX-License-Identifier: Apache-2.0
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { ResultBody } from '../components/ResultPanel.js';
import { compareLabel } from './labcheck.js';
import { publishLabel } from './labelView.js';
import { toResultModel } from './resultView.js';
import type { CheckResult } from './api.js';

const expected = { batchNo: 'IG2310A', expiry: '2027-03-31', gtin: '08901234567890' };
const red: CheckResult = {
  display: { state: 'VERIFIED', colour: 'RED', rule: 'R2', banner: null },
  chain: null, explorer: null,
  api: { ...expected, batchKey: 'ab'.repeat(32), product: { generic_name: 'Paracetamol' } },
};

describe('SC-5 label check', () => {
  it('warns on a different lot and leaves the colour unchanged', async () => {
    const found = compareLabel('LOT: XK7781  EXP 03/2027', expected);
    const model = toResultModel(red);
    const stored = await publishLabel(model.batchKey, found, async () => { throw new Error('offline'); });
    const html = renderToStaticMarkup(<MemoryRouter><ResultBody model={model} assetParam="ab.cd" labelPreview={found} /></MemoryRouter>);
    expect(found.mismatches.map((item) => item.field)).toContain('batch_no');
    expect(stored).toEqual({ stored: false, warning: true });
    expect(model.colour).toBe('RED');
    expect(html).toContain('data-colour="RED"');
    expect(html).toContain('DO NOT USE');
    expect(html).toContain('SC-5');
    expect(html).toContain('The printed label does not match this record. This is a caution only.');
    expect(html).toContain('The label check does not change this colour.');
    expect(html).not.toContain('SAFE TO USE');
  });
});
