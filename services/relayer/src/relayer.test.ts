// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ed25519 } from '@noble/curves/ed25519';
import { alertPayloadHex } from '../../../packages/shared/src/index.js';
import { decideSignature, deliverOnce, signAlert, type RelayJob } from './relayer.js';

const sk = Buffer.from('11'.repeat(32), 'hex');
const vk = Buffer.from(ed25519.getPublicKey(sk)).toString('hex');
const batchKey = '33'.repeat(32);
const local = signAlert('medseal:preprod:v1', '22'.repeat(32), { batchKey, hospitalCount: 3, alertSeq: 1 }, '44'.repeat(32), sk);

function flip(hex: string) {
  const n = (parseInt(hex.at(-1)!, 16) ^ 1).toString(16);
  return hex.slice(0, -1) + n;
}

function job(payloadHex: string, status = 'pending'): RelayJob {
  return { id: 7, batchKey, alertSeq: 1, msg: { text: 'do not trust this' }, payloadHex, status };
}

function api(items: RelayJob[], posts: unknown[]): typeof fetch {
  return async (_url, init) => {
    if (init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)));
      return new Response('{"accepted":true}', { status: 200 });
    }
    return new Response(JSON.stringify({ items }), { status: 200 });
  };
}

describe('relayer payload check', () => {
  it('refuses a flipped payloadHex and does not post a signature', async () => {
    const flipped = flip(local.payloadHex);
    const decision = decideSignature(job(flipped), local, vk);
    assert.equal(decision.action, 'refuse');
    if (decision.action === 'refuse') assert.equal(decision.code, 'PAYLOAD_MISMATCH');
    const posts: unknown[] = [];
    const pending = [local];
    await deliverOnce(pending, vk, 'http://api.test', api([job(flipped)], posts));
    assert.deepEqual(posts, []);
    assert.equal(pending.length, 1);
  });

  it('signs a genuine job with the payload recomputed from the Midnight alert', async () => {
    const decision = decideSignature(job(local.payloadHex), local, vk);
    assert.equal(decision.action, 'sign');
    if (decision.action !== 'sign') return;
    assert.equal(decision.body.payloadHex, alertPayloadHex(local.msg));
    assert.equal(decision.body.vk, vk);
    assert.equal(ed25519.verify(
      Buffer.from(decision.body.sig, 'hex'), Buffer.from(decision.body.payloadHex, 'hex'), Buffer.from(vk, 'hex'),
    ), true);
    const posts: unknown[] = [];
    const pending = [local];
    await deliverOnce(pending, vk, 'http://api.test', api([job(local.payloadHex, 'signing')], posts));
    assert.deepEqual(posts, [decision.body]);
    assert.equal(pending.length, 0);
  });
});
