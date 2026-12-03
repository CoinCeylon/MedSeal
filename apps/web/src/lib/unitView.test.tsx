// SPDX-License-Identifier: Apache-2.0
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { scratchCommitOf, unitLeaf, unitProof, unitRoot } from '../../../../packages/shared/src/index.js';
import { ResultBody } from '../components/ResultPanel.js';
import type { CheckResult } from './api.js';
import { toResultModel } from './resultView.js';
import { loadUnit, membershipOf, unchangedColour, unitSerial } from './unitView.js';

const policy = 'ab'.repeat(28);
const asset = 'cd'.repeat(32);
const serials = ['SN0000001', 'SN0000002', 'SN0000003'];
const commits = serials.map((serial, i) => scratchCommitOf(serial, `K7QM2X9PTR${i}A`));
const leaves = serials.map((serial, i) => unitLeaf(serial, commits[i]));
const doc = JSON.stringify({ v: 1, batchKey: 'ab'.repeat(32), count: 3, unitRoot: unitRoot(leaves), scratch: true });
const proofBody = { member: true, doc, scratchCommit: commits[1], proof: unitProof(leaves, 1) };
const red: CheckResult = {
  display: { state: 'VERIFIED', colour: 'RED', rule: 'R2', banner: null },
  chain: null, explorer: null,
  api: { batchKey: 'ab'.repeat(32), batchNo: 'IG2310A', gtin: '08901234567890', expiry: '2027-03-31' },
};

const show = (view: { serial: string; member: 'member' | 'not-member' | 'no-units'; warnings: string[]; dispensedOk: boolean | null }) => {
  const model = toResultModel(red);
  const kept = unchangedColour(model, view, vi.fn());
  return renderToStaticMarkup(<MemoryRouter><ResultBody model={kept} assetParam={`${policy}.${asset}`} serial={view.serial} unitPreview={view} /></MemoryRouter>);
};

describe('SC-6 unit check', () => {
  it('reads a v2 serial with the shared QR helpers', () => {
    expect(unitSerial(`${policy}.${asset}`, 'sn0000002')).toBe('SN0000002');
    expect(unitSerial(`${policy}.${asset}`, 'NO')).toBeNull();
    expect(membershipOf('SN0000002', proofBody)).toBe('member');
    expect(membershipOf('SN9999999', { member: false, doc })).toBe('not-member');
  });

  it('renders member, missing, dispensed, and multi-district without changing the colour', async () => {
    const recolour = vi.fn();
    const view = await loadUnit('ab'.repeat(32), 'SN0000002', async () => proofBody, async () => ({ warnings: ['MULTI_DISTRICT'], dispensedOk: null }));
    const model = unchangedColour(toResultModel(red), view, recolour);
    expect(recolour).not.toHaveBeenCalled();
    expect(model).toMatchObject({ colour: 'RED', state: 'VERIFIED', rule: 'R2' });
    const member = show({ serial: 'SN0000002', member: 'member', warnings: [], dispensedOk: null });
    const missing = show({ serial: 'SN9999999', member: 'not-member', warnings: [], dispensedOk: null });
    const dispensed = show({ serial: 'SN0000002', member: 'member', warnings: ['ALREADY_DISPENSED'], dispensedOk: true });
    const districts = show({ serial: 'SN0000002', member: 'member', warnings: ['MULTI_DISTRICT'], dispensedOk: null });
    for (const html of [member, missing, dispensed, districts]) {
      expect(html).toContain('data-colour="RED"');
      expect(html).toContain('DO NOT USE');
      expect(html).toContain('SC-6');
      expect(html).not.toContain('SAFE TO USE');
    }
    expect(member).toContain('Member of this batch');
    expect(member).toContain('Mark dispensed');
    expect(missing).toContain('Not a member of this batch');
    expect(missing).not.toContain('Mark dispensed');
    expect(dispensed).toContain('Already dispensed');
    expect(districts).toContain('Seen in more than one district');
  });
});
