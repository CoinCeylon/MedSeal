// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import { describe, it } from 'node:test';
import { issuerLogger } from './server.js';

describe('issuer log', () => {
  it('drops a wallet line that contains the seed and keeps an ordinary line', () => {
    const lines: string[] = [];
    const dest = new Writable({
      write(chunk, _enc, cb) { lines.push(String(chunk)); cb(); },
    });
    const log = issuerLogger(dest);
    log.info('Your wallet seed is: abcdef and your address is public');
    log.info('Sync complete');
    const text = lines.join('\n');
    assert.equal(text.includes('abcdef'), false);
    assert.equal(text.includes('redacted'), true);
    assert.equal(text.includes('Sync complete'), true);
  });
});
