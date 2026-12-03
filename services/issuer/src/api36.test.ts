// SPDX-License-Identifier: Apache-2.0
import { createHash, createHmac } from 'node:crypto';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildIssuer, type IssuerDeps, type IssuerEnv } from './server.js';

const PEPPER = 'pepper-at-least-32-characters-long';
const CODE = 'ABC-DEF-GHJKLM';
const CODE_2 = 'XYZ-NPQ-RSTUVW';
const LEAF = 'cd'.repeat(32);
const TX = 'ef'.repeat(32);

const env = {
  PORT: 8090,
  ISSUER_DATABASE_URL: 'postgres://issuer:issuer@127.0.0.1:5432/issuer',
  ISSUER_ADMIN_TOKEN: 'admin-token-at-least-32-characters',
  ISSUER_PEPPER: PEPPER,
  REGISTRAR_SK: 'ab'.repeat(32),
  REGISTRAR_WALLET_SEED: 'ab'.repeat(32),
  MIDNIGHT_CONTRACT_ADDRESS: 'ab'.repeat(32),
  PROOF_SERVER_URL: 'http://127.0.0.1:6300',
  ZK_PATH: '/tmp/zk',
  PRIVATE_STORE_PASSWORD: 'store-password-16',
  LICENCE_ALLOWLIST: 'SLMC:12345,SLNC:23456',
} satisfies IssuerEnv;

interface Token { token_hash: string; hospital_code: string; expires_at: Date; used_at: Date | null }
interface Enrolment {
  id: number; licence_hmac: string; council: string; hospital_code: string;
  status: string; midnight_tx: string | null;
}

function hashCode(code: string) {
  return createHash('sha256').update(code).digest('hex');
}

function licenceHmac(council: string, licenceNo: string) {
  return createHmac('sha256', PEPPER).update(`${council}:${licenceNo.trim().toUpperCase()}`).digest('hex');
}

function enrolDb(tokens: Token[]) {
  const live = { tokens, enrolments: [] as Enrolment[], nextId: 1 };
  let tx: { tokens: Token[]; enrolments: Enrolment[]; nextId: number } | null = null;
  const current = () => tx ?? live;
  const empty = { rowCount: 0, rows: [] as Record<string, unknown>[] };

  async function query(sql: string, params: unknown[] = []) {
    if (sql === 'BEGIN') {
      tx = {
        tokens: live.tokens.map((row) => ({ ...row })),
        enrolments: live.enrolments.map((row) => ({ ...row })),
        nextId: live.nextId,
      };
      return empty;
    }
    if (sql === 'COMMIT') {
      if (tx) { live.tokens = tx.tokens; live.enrolments = tx.enrolments; live.nextId = tx.nextId; tx = null; }
      return empty;
    }
    if (sql === 'ROLLBACK') { tx = null; return empty; }

    const box = current();
    if (sql.startsWith('UPDATE enrol_tokens')) {
      const row = box.tokens.find((item) => item.token_hash === params[0] && item.used_at === null && item.expires_at > new Date());
      if (!row) return empty;
      row.used_at = new Date();
      return { rowCount: 1, rows: [{ hospital_code: row.hospital_code }] };
    }
    if (sql.startsWith('INSERT INTO enrolments')) {
      const [licence_hmac, council, hospital_code] = params as string[];
      if (box.enrolments.some((row) => row.licence_hmac === licence_hmac)) return empty;
      const id = box.nextId++;
      box.enrolments.push({ id, licence_hmac, council, hospital_code, status: 'verified', midnight_tx: null });
      return { rowCount: 1, rows: [{ id }] };
    }
    if (sql.includes("status='enrolled'")) {
      const row = box.enrolments.find((item) => item.id === Number(params[0]) && item.status === 'verified');
      if (!row) return empty;
      row.status = 'enrolled';
      return { rowCount: 1, rows: [{ id: row.id }] };
    }
    if (sql.includes('midnight_tx')) {
      const row = box.enrolments.find((item) => item.id === Number(params[0]));
      if (!row) return empty;
      row.midnight_tx = String(params[1]);
      assert.equal(params.includes(LEAF), false);
      return { rowCount: 1, rows: [] };
    }
    throw new Error(`unexpected sql: ${sql}`);
  }

  const db: IssuerDeps['db'] = { query, async connect() { return { query, release() {} }; } };
  return { db, live };
}

function freshToken(code: string, expires_at = new Date(Date.now() + 86_400_000)): Token {
  return { token_hash: hashCode(code), hospital_code: 'TH-PERA', expires_at, used_at: null };
}

async function appFor(tokens: Token[], leaves: string[] = []) {
  const state = enrolDb(tokens);
  const app = await buildIssuer({
    db: state.db,
    env,
    registerOnChain: async () => { throw new Error('hospital registration is not part of API-36/37'); },
    enrolOnChain: async (leaf) => { leaves.push(leaf); return { txHash: TX, blockHeight: 371558 }; },
  });
  return { app, ...state, leaves };
}

const start = (body: Record<string, string>) => ({
  method: 'POST' as const,
  url: '/issuer/v1/enrol/start',
  headers: { 'content-type': 'application/json' },
  payload: body,
});

describe('API-36 and API-37', () => {
  it('enrols an allow-listed licence and completes with the leaf, storing only the HMAC', async () => {
    const { app, live, leaves } = await appFor([freshToken(CODE)]);
    const started = await app.inject(start({ code: CODE, council: 'SLMC', licenceNo: '12345' }));
    assert.equal(started.statusCode, 200);
    assert.deepEqual(started.json(), { enrolmentId: 1, hospitalCode: 'TH-PERA' });
    const row = live.enrolments[0];
    assert.equal(row.licence_hmac, licenceHmac('SLMC', '12345'));
    assert.equal(JSON.stringify(row).includes('12345'), false);
    assert.equal(row.status, 'verified');

    const done = await app.inject({
      method: 'POST', url: '/issuer/v1/enrol/complete', headers: { 'content-type': 'application/json' },
      payload: { enrolmentId: 1, leaf: LEAF },
    });
    assert.equal(done.statusCode, 200);
    assert.deepEqual(done.json(), { midnightTxHash: TX, blockHeight: 371558 });
    assert.deepEqual(leaves, [LEAF]);
    assert.equal(live.enrolments[0].status, 'enrolled');
    assert.equal(live.enrolments[0].midnight_tx, TX);
    assert.equal('leaf' in live.enrolments[0], false);
    await app.close();
  });

  it('rejects an unknown code and a reused code', async () => {
    const { app, live } = await appFor([freshToken(CODE)]);
    const wrong = await app.inject(start({ code: CODE_2, council: 'SLMC', licenceNo: '12345' }));
    assert.equal(wrong.statusCode, 400);
    assert.equal(wrong.json().error.code, 'CODE_INVALID');
    assert.equal(live.enrolments.length, 0);
    assert.equal(live.tokens[0].used_at, null);

    const first = await app.inject(start({ code: CODE, council: 'SLMC', licenceNo: '12345' }));
    assert.equal(first.statusCode, 200);
    const again = await app.inject(start({ code: CODE, council: 'SLNC', licenceNo: '23456' }));
    assert.equal(again.statusCode, 400);
    assert.equal(again.json().error.code, 'CODE_INVALID');
    assert.equal(live.enrolments.length, 1);
    await app.close();
  });

  it('rejects an unknown licence without consuming the code, and a repeated licence', async () => {
    const { app, live, leaves } = await appFor([freshToken(CODE), freshToken(CODE_2)]);
    const unknown = await app.inject(start({ code: CODE, council: 'PHARM', licenceNo: '99999' }));
    assert.equal(unknown.statusCode, 403);
    assert.equal(unknown.json().error.code, 'LICENCE_NOT_VERIFIED');
    assert.equal(live.tokens.every((row) => row.used_at === null), true);
    assert.equal(live.enrolments.length, 0);

    const first = await app.inject(start({ code: CODE, council: 'SLMC', licenceNo: '12345' }));
    assert.equal(first.statusCode, 200);
    const repeat = await app.inject(start({ code: CODE_2, council: 'SLMC', licenceNo: '12345' }));
    assert.equal(repeat.statusCode, 409);
    assert.equal(repeat.json().error.code, 'ALREADY_ENROLLED');
    assert.equal(live.tokens[1].used_at, null);
    assert.equal(leaves.length, 0);
    await app.close();
  });

  it('rejects complete when the enrolment is not verified', async () => {
    const { app, leaves } = await appFor([freshToken(CODE)]);
    const missing = await app.inject({
      method: 'POST', url: '/issuer/v1/enrol/complete', headers: { 'content-type': 'application/json' },
      payload: { enrolmentId: 9, leaf: LEAF },
    });
    assert.equal(missing.statusCode, 409);
    assert.equal(missing.json().error.code, 'ENROLMENT_STATE');
    assert.equal(leaves.length, 0);

    await app.inject(start({ code: CODE, council: 'SLMC', licenceNo: '12345' }));
    const done = await app.inject({
      method: 'POST', url: '/issuer/v1/enrol/complete', headers: { 'content-type': 'application/json' },
      payload: { enrolmentId: 1, leaf: LEAF },
    });
    assert.equal(done.statusCode, 200);
    const twice = await app.inject({
      method: 'POST', url: '/issuer/v1/enrol/complete', headers: { 'content-type': 'application/json' },
      payload: { enrolmentId: 1, leaf: LEAF },
    });
    assert.equal(twice.statusCode, 409);
    assert.equal(twice.json().error.code, 'ENROLMENT_STATE');
    assert.deepEqual(leaves, [LEAF]);
    await app.close();
  });

  it('limits enrol start to 5 requests per minute', async () => {
    const { app } = await appFor([]);
    const body = start({ code: CODE, council: 'SLMC', licenceNo: '12345' });
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await app.inject(body)).statusCode);
    assert.deepEqual(codes.slice(0, 5), [400, 400, 400, 400, 400]);
    assert.equal(codes[5], 429);
    await app.close();
  });
});
