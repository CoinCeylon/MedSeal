// SPDX-License-Identifier: Apache-2.0
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { encodeQrCompact } from '../../../../packages/shared/src/index.js';
import { ScanView } from '../components/ScanPanel.js';
import { batchPath, lookupBatches, targetFromQr } from './scan';

const SEAL = 'c3'.repeat(28);
const NAME = 'ab'.repeat(32);
const one = { assetId: `${SEAL}${NAME}`, claimedMfrName: 'Demo Pharma One (fictional)', gtin: '08901234567890', batchNo: 'IG2310A' };
const two = { ...one, assetId: `${'d4'.repeat(28)}${NAME}`, claimedMfrName: 'Demo Pharma Two (fictional)' };

describe('SC-1 scan decisions', () => {
  it('blocks an invalid GTIN before lookup', async () => {
    const lookup = vi.fn();
    const plan = await lookupBatches({ gtin: '12345678901234', batchNo: 'IG2310A' }, { lookup });
    expect(plan).toEqual({ kind: 'stay', reason: 'GTIN_INVALID' });
    expect(lookup).not.toHaveBeenCalled();
  });

  it('pads a GTIN-13 and normalises the batch number', async () => {
    const lookup = vi.fn(async () => ({ items: [] }));
    await lookupBatches({ gtin: '8901234567890', batchNo: 'ig 2310a' }, { lookup });
    expect(lookup).toHaveBeenCalledWith('08901234567890', 'IG2310A');
  });

  it('does not look up a QR from another policy', () => {
    const lookup = vi.fn();
    const text = encodeQrCompact({ network: 'preprod', policyId: 'dd'.repeat(28), assetName: NAME });
    const plan = targetFromQr(text, SEAL);
    if (plan.kind === 'batch') lookup();
    expect(plan).toEqual({ kind: 'stay', reason: 'POLICY_MISMATCH' });
    expect(lookup).not.toHaveBeenCalled();
  });

  it('keeps an unreadable code on the scan screen', () => {
    expect(targetFromQr('not-a-medseal-code', SEAL)).toEqual({ kind: 'stay', reason: 'QR_UNREADABLE' });
  });

  it('sends a MedSeal QR to the batch route', () => {
    const text = encodeQrCompact({ network: 'preprod', policyId: SEAL, assetName: NAME, serial: 'SN000001' });
    const plan = targetFromQr(text, SEAL);
    expect(plan).toMatchObject({ kind: 'batch' });
    if (plan.kind === 'batch') expect(batchPath(plan.assetId, plan.serial)).toBe(`/b/${SEAL}.${NAME}?s=SN000001`);
  });

  it('opens one match and asks when several manufacturers match', async () => {
    const single = await lookupBatches({ gtin: '08901234567890', batchNo: 'IG2310A' }, { lookup: async () => ({ items: [one] }) });
    expect(single).toEqual({ kind: 'batch', assetId: one.assetId });
    expect(batchPath(one.assetId)).toBe(`/b/${SEAL}.${NAME}`);
    const several = await lookupBatches({ gtin: '08901234567890', batchNo: 'IG2310A' }, { lookup: async () => ({ items: [one, two] }) });
    expect(several).toEqual({ kind: 'choose', items: [one, two] });
  });

  it('stops waiting after 4 seconds', async () => {
    vi.useFakeTimers();
    const plan = lookupBatches({ gtin: '08901234567890', batchNo: 'IG2310A' }, { lookup: () => new Promise(() => {}), timeoutMs: 4000 });
    await vi.advanceTimersByTimeAsync(4000);
    await expect(plan).resolves.toEqual({ kind: 'offline' });
    vi.useRealTimers();
  });
});

describe('SC-1 scan view', () => {
  it('shows the camera help and the manual form', () => {
    const html = renderToStaticMarkup(<ScanView camera="denied" />);
    expect(html).toContain('Camera is unavailable');
    expect(html).toContain('Choose a photo');
    expect(html).toContain('Look up');
  });

  it('shows an unreadable code on the same screen', () => {
    const html = renderToStaticMarkup(<ScanView camera="denied" message="This code could not be read. Enter the GTIN and batch number." />);
    expect(html).toContain('This code could not be read');
    expect(html).toContain('Look up');
    expect(html).not.toContain('SAFE TO USE');
  });

  it('lists each manufacturer from the lookup fields', () => {
    const html = renderToStaticMarkup(<ScanView camera="denied" choices={[one, two]} />);
    expect(html.indexOf('Demo Pharma One (fictional)')).toBeGreaterThan(-1);
    expect(html.indexOf('Demo Pharma Two (fictional)')).toBeGreaterThan(-1);
    expect(html).toContain('Choose the manufacturer');
  });

  it('shows an unverified offline result and no safe phrase', () => {
    const html = renderToStaticMarkup(<ScanView camera="denied" offline />);
    expect(html).toContain('SC-4');
    expect(html).toContain('UNKNOWN');
    expect(html).toContain('Cannot check right now');
    expect(html).not.toContain('SAFE TO USE');
  });
});
