// SPDX-License-Identifier: Apache-2.0
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildReportPayload, DEMO_MAX_DELAY_MS, reportDelayMs } from './browser.js';

const BATCH = 'ab'.repeat(32);

describe('browser report payload', () => {
  it('drops text and notes even when a caller passes them', () => {
    const payload = buildReportPayload({
      batchKey: BATCH, category: 2, text: 'ward note about a patient', notes: 'visible defect on the vial',
      licenceNo: '12345', clinicianName: 'Nurse Silva', hospitalName: 'Teaching Hospital',
    });
    assert.deepEqual(payload, { batchKey: BATCH, category: 2 });
    assert.equal('text' in payload, false);
    assert.equal('notes' in payload, false);
    assert.equal(JSON.stringify(payload).includes('ward note'), false);
    assert.equal(JSON.stringify(payload).includes('12345'), false);
  });

  it('rejects a batch key that is not 64 hex characters', () => {
    assert.throws(() => buildReportPayload({ batchKey: 'zz', category: 1 }), /BAD_BATCH_KEY/);
  });

  it('uses a 0–30 second wait in demo mode and a 0–30 minute wait otherwise', () => {
    assert.equal(reportDelayMs({ demo: true, random: () => 0 }), 0);
    assert.equal(reportDelayMs({ random: () => 0.5 }), 15_000);
    assert.equal(reportDelayMs({ demo: true, random: () => 0.999 }), Math.floor(0.999 * DEMO_MAX_DELAY_MS));
    assert.ok(reportDelayMs({ demo: true, random: () => 0.999 }) < 30_000);
    assert.equal(reportDelayMs({ demo: false, random: () => 0.5 }), 15 * 60_000);
  });
});
