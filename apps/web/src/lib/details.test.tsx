// SPDX-License-Identifier: Apache-2.0
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { canonicalSnapshot, signSnapshot, snapshotPubkey } from '../../../../packages/shared/src/index.js';
import { DetailsBody } from '../components/DetailsPanel.js';
import { SettingsBody } from '../components/SettingsPanel.js';
import type { CheckResult } from './api.js';
import { documentHashes, documentHref, evidenceEntries, INDEPENDENT_CHECK, timelineEntries } from './detailsView.js';
import { toResultModel } from './resultView.js';
import { defaultSettings, maybeSendTelemetry, providerStatus, readSettings, snapshotVerifiedAt, writeSettings, type SettingStore } from './settingsStore.js';

const doc = 'ab'.repeat(32);
const grey: CheckResult = {
  display: { state: 'UNVERIFIED', colour: 'GREY', rule: 'U', banner: 'Could not confirm on the blockchain' },
  chain: null, explorer: 'https://preprod.cardanoscan.io/transaction/abc',
  api: { colour: 'GREEN', entries: [{ index: 0, type: 'ManufacturerAttest', docHash: doc, at: '2026-12-01T00:00:00.000Z' }] },
};

function memory(): SettingStore {
  const box = new Map<string, string>();
  return { getItem: (key) => box.get(key) ?? null, setItem: (key, value) => { box.set(key, value); } };
}

describe('SC-7 details and SC-8 settings', () => {
  it('shows the chain colour, the document link, and the independent check', () => {
    const model = toResultModel(grey);
    const entries = timelineEntries(evidenceEntries(false, [], grey.api.entries));
    const html = renderToStaticMarkup(<DetailsBody model={model} entries={entries} documents={documentHashes(grey.api.entries)} />);
    expect(model.colour).toBe('GREY');
    expect(html).toContain('UNKNOWN');
    expect(html).toContain('ManufacturerAttest');
    expect(html).toContain(documentHref(doc));
    expect(html).toContain('https://preprod.cardanoscan.io/transaction/abc');
    expect(html).toContain(INDEPENDENT_CHECK);
    expect(html).not.toContain('SAFE TO USE');
    expect(evidenceEntries(true, [{ type: 'LabResult' }], grey.api.entries)).toEqual([{ type: 'LabResult' }]);
  });

  it('does not send telemetry when opt-in is off, and the choice persists', async () => {
    const post = vi.fn(async (_body: unknown) => ({ stored: true }));
    const settings = defaultSettings();
    expect(settings.telemetry).toBe(false);
    expect(await maybeSendTelemetry(settings, 'cd'.repeat(32), 'RED', post)).toBe(false);
    expect(post).not.toHaveBeenCalled();
    const store = memory();
    writeSettings({ locale: 'ta', telemetry: false, district: 'CO' }, store);
    expect(readSettings(store)).toEqual({ locale: 'ta', telemetry: false, district: 'CO' });
    const on = { locale: 'en' as const, telemetry: true, district: 'co' };
    await maybeSendTelemetry({ ...on, district: 'CO' }, 'cd'.repeat(32), 'RED', post);
    expect(post).toHaveBeenCalledWith({ batchKey: 'cd'.repeat(32), resultColour: 'RED', labelCheck: 'skipped', districtCode: 'CO' });
    expect(Object.keys(post.mock.calls[0][0] as Record<string, unknown>)).toEqual(['batchKey', 'resultColour', 'labelCheck', 'districtCode']);
    const off = renderToStaticMarkup(<SettingsBody settings={settings} providers={providerStatus('koios')} verifiedAt={null} onChange={() => undefined} />);
    expect(off).toContain('Telemetry is off');
    expect(off).not.toContain('District');
    expect(off).toContain('Fewer than two providers');
    const sk1 = '07'.repeat(32);
    const body = canonicalSnapshot({ v: 2, network: 'preprod', policyId: 'ab'.repeat(28), createdAt: '2026-12-10T06:00:00Z', maxAgeHours: 24, greenMaxAgeHours: 6, chainTip: { slot: 1, hash: '00'.repeat(32) }, batches: [] });
    const snap = { body, signatures: [signSnapshot(body, sk1, 'ops'), signSnapshot(body, '08'.repeat(32), 'nmra')] };
    expect(snapshotVerifiedAt(snap, { ops: snapshotPubkey(sk1), nmra: snapshotPubkey('08'.repeat(32)) }, 2)).toBe('2026-12-10T06:00:00Z');
  });
});
