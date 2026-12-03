// SPDX-License-Identifier: Apache-2.0
// T14: three relayer processes, 2-of-3. A payload changed in the job store is refused,
// the job does not become ready, and the submitter's ready query would attach nothing.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ed25519 } from '@noble/curves/ed25519';
import { orgIdOf } from '../../../packages/shared/src/index.js';
import { relayerPublicKeys } from './publicKeys.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const tsx = path.join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const CONTRACT = '22'.repeat(32);
const batchKey = '33'.repeat(32);
const tx = '44'.repeat(32);
const KEYS = ['11', '22', '33'].map((b) => b.repeat(32));
const THRESHOLD = 2;
const submitterWouldAttach = (job: Job) => job.status === 'ready' && job.attempts < 5;

interface Sig { vk: string; sig: string }
interface Job {
  id: number; batchKey: string; alertSeq: number; msg: unknown;
  payloadHex: string; status: string; attempts: number; signatures: Sig[];
}

function flip(hex: string) {
  return hex.slice(0, -1) + ((parseInt(hex.at(-1)!, 16) ^ 1).toString(16));
}

async function bodyOf(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString()) as Sig & { payloadHex: string };
}

/** Same gates as API-30 and the submitter: mismatch stores nothing; only status ready is attached. */
function serve(job: Job) {
  let posts = 0;
  const server = createServer(async (req, res: ServerResponse) => {
    if (req.method === 'GET') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ items: [job] }));
      return;
    }
    posts += 1;
    const b = await bodyOf(req);
    if (b.payloadHex !== job.payloadHex) {
      res.writeHead(409, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'PAYLOAD_MISMATCH', message: 'payload differs', details: null } }));
      return;
    }
    const ok = ed25519.verify(Buffer.from(b.sig, 'hex'), Buffer.from(b.payloadHex, 'hex'), Buffer.from(b.vk, 'hex'));
    if (!ok) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'BAD_SIGNATURE', message: 'bad signature', details: null } }));
      return;
    }
    if (!job.signatures.some((s) => s.vk === b.vk)) job.signatures.push({ vk: b.vk, sig: b.sig });
    if (job.status === 'pending' || job.status === 'signing')
      job.status = job.signatures.length >= THRESHOLD ? 'ready' : 'signing';
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ accepted: true, signatures: job.signatures.length, threshold: THRESHOLD }));
  });
  return new Promise<{ url: string; posts: () => number; close: () => Promise<void> }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr === null || typeof addr === 'string') throw new Error('no port');
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        posts: () => posts,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

function runOne(sk: string, api: string) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, [tsx, path.join(root, 'src', 't14-one.ts')], {
      cwd: root,
      env: {
        ...process.env, RELAYER_SK: sk, API_URL: api, NETWORK_TAG: 'medseal:preprod:v1',
        MIDNIGHT_CONTRACT_ADDRESS: CONTRACT, T14_BATCH_KEY: batchKey, T14_HOSPITAL_COUNT: '3',
        T14_ALERT_SEQ: '1', T14_TX: tx,
      },
    });
    let err = '';
    child.stdout.on('data', (d) => { err += String(d); });
    child.stderr.on('data', (d) => { err += String(d); });
    const timer = setTimeout(() => { child.kill(); reject(new Error('relayer timed out')); }, 30_000);
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(err);
      else reject(new Error(`relayer exit ${code}: ${err}`));
    });
  });
}

describe('T14 three relayers', () => {
  it('refuses a changed payload, stays pending, and gives the submitter nothing to attach', async () => {
    const { signAlert } = await import('./relayer.js');
    const expected = signAlert('medseal:preprod:v1', CONTRACT, { batchKey, hospitalCount: 3, alertSeq: 1 }, tx, Buffer.from(KEYS[0], 'hex')).payloadHex;
    const job: Job = {
      id: 1, batchKey, alertSeq: 1, msg: { changed: true }, payloadHex: flip(expected),
      status: 'pending', attempts: 0, signatures: [],
    };
    const api = await serve(job);
    try {
      const logs = await Promise.all(KEYS.map((sk) => runOne(sk, api.url)));
      assert.equal(api.posts(), 0);
      assert.equal(job.signatures.length, 0);
      assert.equal(submitterWouldAttach(job), false);
      assert.equal(job.status, 'pending');
      assert.equal(logs.every((l) => l.includes('PAYLOAD_MISMATCH')), true);
    } finally { await api.close(); }
  });

  it('two of three genuine signatures make the job ready', async () => {
    const { signAlert } = await import('./relayer.js');
    const expected = signAlert('medseal:preprod:v1', CONTRACT, { batchKey, hospitalCount: 3, alertSeq: 1 }, tx, Buffer.from(KEYS[0], 'hex')).payloadHex;
    const job: Job = {
      id: 1, batchKey, alertSeq: 1, msg: {}, payloadHex: expected,
      status: 'pending', attempts: 0, signatures: [],
    };
    const api = await serve(job);
    try {
      const logs = await Promise.all(KEYS.slice(0, 2).map((sk) => runOne(sk, api.url)));
      assert.equal(job.signatures.length, 2, `status=${job.status} posts=${api.posts()} ${logs.join(' || ')}`);
      assert.equal(submitterWouldAttach(job), true);
      assert.equal(job.status, 'ready');
      const posts = api.posts();
      await runOne(KEYS[2], api.url);
      assert.equal(api.posts(), posts);
      assert.equal(job.signatures.length, 2);
    } finally { await api.close(); }
  });

  it('publishes three relayer verification keys and no private key', () => {
    assert.equal(relayerPublicKeys.length, 3);
    const vks = new Set<string>();
    for (const row of relayerPublicKeys) {
      assert.deepEqual(Object.keys(row).sort(), ['org', 'orgId', 'vk']);
      assert.equal(row.orgId, orgIdOf(row.org));
      assert.match(row.vk, /^[0-9a-f]{64}$/);
      vks.add(row.vk);
    }
    assert.equal(vks.size, 3);
  });
});
