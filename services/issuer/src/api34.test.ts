// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildIssuer, type IssuerDeps, type IssuerEnv } from './server.js';

const CODE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{3}-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{3}-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;
const ADMIN = 'admin-token-at-least-32-characters';
const hex = (n: number) => 'ab'.repeat(n);

const env = {
  PORT: 8090,
  ISSUER_DATABASE_URL: 'postgres://issuer:issuer@127.0.0.1:5432/issuer',
  ISSUER_ADMIN_TOKEN: ADMIN,
  ISSUER_PEPPER: 'pepper-at-least-32-characters-long',
  REGISTRAR_SK: hex(32),
  REGISTRAR_WALLET_SEED: hex(32),
  MIDNIGHT_CONTRACT_ADDRESS: hex(32),
  PROOF_SERVER_URL: 'http://127.0.0.1:6300',
  ZK_PATH: '/tmp/zk',
  PRIVATE_STORE_PASSWORD: 'store-password-16',
  LICENCE_ALLOWLIST: '',
} satisfies IssuerEnv;

interface Hospital { code: string; commitment: string }
interface TokenRow { token_hash: string; hospital_code: string; valid_days: number }

function fakeDb() {
  const hospitals: Hospital[] = [];
  const tokens: TokenRow[] = [];
  const db: IssuerDeps['db'] = {
    async query(sql: string, params: unknown[] = []) {
      if (sql.startsWith('INSERT INTO hospitals')) {
        const [code, , , commitment] = params as string[];
        if (hospitals.some((h) => h.code === code || h.commitment === commitment)) {
          throw Object.assign(new Error('duplicate'), { code: '23505' });
        }
        hospitals.push({ code, commitment });
        return { rowCount: 1, rows: [] };
      }
      if (sql.startsWith('UPDATE hospitals')) return { rowCount: 1, rows: [] };
      if (sql.includes('FROM hospitals')) {
        const found = hospitals.filter((h) => h.code === params[0]);
        return { rowCount: found.length, rows: found.map((h) => ({ hospital_code: h.code })) };
      }
      if (sql.startsWith('INSERT INTO enrol_tokens')) {
        tokens.push({ token_hash: String(params[0]), hospital_code: String(params[1]), valid_days: Number(params[2]) });
        return { rowCount: 1, rows: [] };
      }
      throw new Error(`unexpected sql: ${sql}`);
    },
  };
  return { db, hospitals, tokens };
}

async function appFor(state = fakeDb(), chain: string[] = []) {
  const app = await buildIssuer({
    db: state.db,
    env,
    registerOnChain: async (commitment) => { chain.push(commitment); return { txHash: 'cd'.repeat(32), blockHeight: 1 }; },
    enrolOnChain: async () => { throw new Error('enrol is not part of API-34/35'); },
  });
  return { app, ...state, chain };
}

const post = (url: string, body: Record<string, string | number>, token = ADMIN) => ({
  method: 'POST' as const, url, headers: { 'x-admin-token': token, 'content-type': 'application/json' }, payload: body,
});

describe('API-34 and API-35', () => {
  it('rejects a second hospital with the same commitment and does not call Midnight again', async () => {
    const { app, chain } = await appFor();
    const body = { hospitalCode: 'TH-PERA', name: 'Teaching Hospital', districtCode: 'KY', commitment: hex(32) };
    const first = await app.inject(post('/issuer/v1/hospitals', body));
    assert.equal(first.statusCode, 200);
    assert.deepEqual(first.json(), { created: 'TH-PERA', midnightTxHash: 'cd'.repeat(32) });
    const second = await app.inject(post('/issuer/v1/hospitals', { ...body, hospitalCode: 'TH-KAND' }));
    assert.equal(second.statusCode, 409);
    assert.equal(second.json().error.code, 'COMMITMENT_TAKEN');
    assert.equal(chain.length, 1);
    await app.close();
  });

  it('rejects tokens for an unknown hospital and enforces count bounds', async () => {
    const { app, tokens } = await appFor();
    const missing = await app.inject(post('/issuer/v1/tokens', { hospitalCode: 'TH-NONE', count: 1 }));
    assert.equal(missing.statusCode, 404);
    assert.equal(missing.json().error.code, 'HOSPITAL_NOT_FOUND');
    assert.equal(tokens.length, 0);
    for (const count of [0, 201]) {
      const res = await app.inject(post('/issuer/v1/tokens', { hospitalCode: 'TH-PERA', count }));
      assert.equal(res.statusCode, 400);
      assert.equal(res.json().error.code, 'VALIDATION');
    }
    await app.close();
  });

  it('stores only the SHA-256 of each code and defaults validDays to 7', async () => {
    const state = fakeDb();
    state.hospitals.push({ code: 'TH-PERA', commitment: hex(32) });
    const { app, tokens } = await appFor(state);
    const res = await app.inject(post('/issuer/v1/tokens', { hospitalCode: 'TH-PERA', count: 2 }));
    assert.equal(res.statusCode, 200);
    const body = res.json() as { codes: string[]; note: string };
    assert.equal(body.codes.length, 2);
    assert.match(body.note, /SHA-256/);
    for (const code of body.codes) {
      assert.match(code, CODE);
      assert.equal(tokens.some((row) => row.token_hash === code), false);
      assert.equal(tokens.some((row) => row.token_hash === createHash('sha256').update(code).digest('hex')), true);
    }
    assert.ok(tokens.every((row) => row.valid_days === 7 && row.hospital_code === 'TH-PERA'));
    await app.close();
  });

  it('keeps the issuer database to hospitals, enrolments, and enrol_tokens, with no hsk column', () => {
    const init = readFileSync(new URL('../db/migrations/20261201000001_issuer_init.sql', import.meta.url), 'utf8');
    const follow = readFileSync(new URL('../db/migrations/20261201000002_hospital_commitments.sql', import.meta.url), 'utf8');
    const created = [...init.matchAll(/CREATE TABLE (\w+)/g)].map((m) => m[1]).sort();
    assert.deepEqual(created, ['enrol_tokens', 'enrolments', 'hospitals']);
    assert.match(follow, /DROP COLUMN hsk_ciphertext/);
    assert.match(follow, /ADD COLUMN commitment/);
    assert.doesNotMatch(follow, /CREATE TABLE/);
  });
});
