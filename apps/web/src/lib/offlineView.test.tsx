// SPDX-License-Identifier: Apache-2.0
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { canonicalSnapshot, signSnapshot, snapshotPubkey } from '../../../../packages/shared/src/index.js';
import { ResultBody } from '../components/ResultPanel.js';
import type { CheckResult } from './api.js';
import { modelWhenUnconfirmed, toOfflineModel } from './offlineView.js';
import { memorySnapshotStore, refreshSnapshot, SNAPSHOT_EVERY_MS, verifiedSnapshot } from './snapshotStore.js';

const SK1 = '07'.repeat(32), SK2 = '08'.repeat(32);
const pk = { ops: snapshotPubkey(SK1), nmra: snapshotPubkey(SK2) };
const A = 'ab'.repeat(60);
const now = Date.parse('2026-12-10T10:00:00Z');
const P = { u: '11'.repeat(32) + '#0', d: '22'.repeat(32) };
const mk = (batches: object[]) => {
  const body = canonicalSnapshot({ v: 2, network: 'preprod', policyId: 'ab'.repeat(28), createdAt: '2026-12-10T06:00:00Z',
    maxAgeHours: 24, greenMaxAgeHours: 6, chainTip: { slot: 1, hash: '00'.repeat(32) },
    batches: batches.map((b) => ({ ...P, ...b })) as never });
  return { body, signatures: [[SK1, 'ops'], [SK2, 'nmra']].map(([sk, id]) => signSnapshot(body, sk, id)) };
};
const page = (model: ReturnType<typeof toOfflineModel>) =>
  renderToStaticMarkup(<MemoryRouter><ResultBody model={model} assetParam={A} /></MemoryRouter>);

describe('SC-4 offline result', () => {
  it('keeps a known RED batch and shows when the snapshot was made', () => {
    const html = page(toOfflineModel(A, mk([{ a: A, c: 'RED', r: 'R2', e: '2027-03-31', n: 'IG2310A' }]), now, pk, 2));
    expect(html).toContain('SC-4');
    expect(html).toContain('DO NOT USE');
    expect(html).toContain('as of 2026-12-10T06:00:00Z');
    expect(html).not.toContain('SAFE TO USE');
  });

  it('a batch missing from the snapshot is GREY', () => {
    const html = page(toOfflineModel('cd'.repeat(60), mk([]), now, pk, 2));
    expect(html).toContain('NOT_IN_SNAPSHOT');
    expect(html).toContain('UNKNOWN');
    expect(html).not.toContain('SAFE TO USE');
  });

  it('an edited snapshot body is GREY BAD_SIGNATURE', async () => {
    const store = memorySnapshotStore();
    const good = mk([{ a: A, c: 'RED', r: 'R2', e: '2027-03-31', n: 'IG2310A' }]);
    await store.set(good);
    const saved = await store.get();
    await store.set({ ...saved!, body: saved!.body.replace('"RED"', '"GREEN"') });
    const html = page(toOfflineModel(A, await store.get(), now, pk, 2));
    expect(html).toContain('BAD_SIGNATURE');
    expect(html).not.toContain('SAFE TO USE');
  });

  it('does not treat an unsigned API record as a snapshot', async () => {
    const store = memorySnapshotStore();
    const saved = await refreshSnapshot(async () => new Response(JSON.stringify({ colour: 'GREEN', rule: 'G' }), { status: 200 }), store);
    expect(saved).toBe(false);
    expect(await store.get()).toBeNull();
    expect(verifiedSnapshot({ colour: 'GREEN' }, pk, 2)).toBeNull();
    expect(SNAPSHOT_EVERY_MS).toBe(600_000);
  });

  it('uses the signed RED snapshot when the chain check is only grey', async () => {
    const snap = mk([{ a: A, c: 'RED', r: 'R2', e: '2027-03-31', n: 'IG2310A' }]);
    const grey: CheckResult = { display: { state: 'UNVERIFIED', colour: 'GREY', rule: 'U', banner: 'Could not confirm on the blockchain' },
      chain: null, api: { colour: 'GREEN' }, explorer: null };
    const model = await modelWhenUnconfirmed(A, grey, async () => snap, now, pk, 2);
    expect(model.colour).toBe('RED');
    expect(page(model)).toContain('as of 2026-12-10T06:00:00Z');
  });
});
