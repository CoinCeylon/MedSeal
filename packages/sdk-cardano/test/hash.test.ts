// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { batchSealScript } from '../src/config.js';
it('Mesh applyParamsToScript hash == aiken blueprint apply hash', () => {
  const bp = JSON.parse(readFileSync(new URL('../../../contracts/cardano/plutus.json', import.meta.url), 'utf8'));
  expect(batchSealScript(bp, 'aa'.repeat(28), 'medseal:preprod:v1').hash).toBe('c3fd7d3f375e67a1e1a52f34206ac96405d23efecdc507895ac64b9b');
});
