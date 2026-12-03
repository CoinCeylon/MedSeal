// SPDX-License-Identifier: Apache-2.0
// Credential issuer (registrar). Separate host, separate DB, NOT reachable from the public API.
// Flow: the HOSPITAL generates its secret hsk on its own device and registers only the commitment
// H("medseal:hosp", hsk) here (-> registerHospital on Midnight). The hospital admin hands staff the hsk
// and a one-time code in person. The clinician's device calls /enrol/start with code + licence number,
// computes leaf = leafOf(pkOf(csk), hsk) locally, and /enrol/complete sends ONLY the leaf.
// The issuer never holds hsk, so it cannot compute hospital nullifiers (privacy gap I2 closed).
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import pg from 'pg';
import pino, { type DestinationStream } from 'pino';
import { z, ZodError } from 'zod';
import { enrolLeaf, nodeProviders, preprodEnv, registerHospital } from '../../../packages/sdk-midnight/src/node.js';

const envSchema = z.object({
  PORT: z.coerce.number().default(8090), ISSUER_DATABASE_URL: z.string().url(),
  ISSUER_ADMIN_TOKEN: z.string().min(32), ISSUER_PEPPER: z.string().min(32),
  REGISTRAR_SK: z.string().regex(/^[0-9a-f]{64}$/), REGISTRAR_WALLET_SEED: z.string().regex(/^[0-9a-f]{64}$/),
  MIDNIGHT_CONTRACT_ADDRESS: z.string().regex(/^[0-9a-f]{64}$/),
  PROOF_SERVER_URL: z.string().url().default('http://proof-server:6300'), ZK_PATH: z.string().default('/app/zk/reports'),
  PRIVATE_STORE_PASSWORD: z.string().min(16),
  LICENCE_ALLOWLIST: z.string().default(''),                 // MVP: comma list of "COUNCIL:NUMBER" demo licences
});

export type IssuerEnv = z.infer<typeof envSchema>;

type SqlClient = {
  query: (sql: string, params?: unknown[]) => Promise<{ rowCount: number | null; rows: Record<string, unknown>[] }>;
  release?: () => void;
};

export interface IssuerDeps {
  db: SqlClient & { connect?: () => Promise<SqlClient> };
  /** Midnight registerHospital for one commitment. Production wires the real registrar wallet. */
  registerOnChain: (commitment: string) => Promise<{ txHash: string; blockHeight: bigint | number }>;
  enrolOnChain: (leaf: string) => Promise<{ txHash: string; blockHeight: bigint | number }>;
  env: IssuerEnv;
}

const SECRET_LOG = /seed|mnemonic|password|\bhsk\b|\bcsk\b|licen[cs]e/i;

/** Wallet libraries print the registrar seed inside the log message. Drop those lines. */
export function issuerLogger(dest?: DestinationStream) {
  const options = {
    hooks: {
      logMethod(this: unknown, args: unknown[], method: (...a: unknown[]) => void) {
        const text = args.map((a) => {
          if (typeof a === 'string') return a;
          try { return JSON.stringify(a); } catch { return ''; }
        }).join(' ');
        if (SECRET_LOG.test(text)) method.call(this, 'redacted');
        else method.apply(this, args);
      },
    },
  };
  return dest ? pino(options, dest) : pino(options);
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from(randomBytes(12), (b) => CODE_ALPHABET[b % 32]).join('').replace(/(.{3})(.{3})(.{6})/, '$1-$2-$3');
const isUnique = (err: unknown) => typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505';

export async function buildIssuer(deps: IssuerDeps): Promise<FastifyInstance> {
  const { db, env } = deps;
  const licenceHmac = (council: string, no: string) => createHmac('sha256', env.ISSUER_PEPPER).update(`${council}:${no.trim().toUpperCase()}`).digest('hex');
  const allow = new Set(env.LICENCE_ALLOWLIST.split(',').filter(Boolean).map((x) => { const [c, n] = x.split(':'); return licenceHmac(c, n); }));
  const admin = (r: FastifyRequest) => { const t = Buffer.from(String(r.headers['x-admin-token'] ?? '')); const e = Buffer.from(env.ISSUER_ADMIN_TOKEN);
    if (t.length !== e.length || !timingSafeEqual(t, e)) throw Object.assign(new Error('forbidden'), { statusCode: 403 }); };

  const app = Fastify({ trustProxy: true, logger: { serializers: { req: (r) => ({ method: r.method, url: r.url }) } } });
  const rlSalt = randomBytes(16);
  await app.register(rateLimit, { max: 60, timeWindow: '1 minute', keyGenerator: (req) => createHash('sha256').update(rlSalt).update(req.ip).digest('hex').slice(0, 32) });
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ZodError) {
      return reply.status(400).send({ error: { code: 'VALIDATION', message: 'Invalid request', details: err.issues } });
    }
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status === 403) return reply.status(403).send({ error: { code: 'FORBIDDEN', message: 'forbidden' } });
    return reply.status(status).send({ error: { code: 'UPSTREAM', message: 'request failed' } });
  });

  // Register a vetted hospital. Body carries the COMMITMENT made on the hospital's own device, never hsk.
  app.post('/issuer/v1/hospitals', async (req, reply) => {
    admin(req);
    const b = z.object({ hospitalCode: z.string().regex(/^[A-Z0-9-]{3,16}$/), name: z.string().min(3), districtCode: z.string().regex(/^[A-Z]{2}$/),
      commitment: z.string().regex(/^[0-9a-f]{64}$/) }).strict().parse(req.body);
    try {
      await db.query(`INSERT INTO hospitals(hospital_code,name,district_code,commitment) VALUES ($1,$2,$3,$4)`,
        [b.hospitalCode, b.name, b.districtCode, b.commitment]);
    } catch (err) {
      if (isUnique(err)) return reply.status(409).send({ error: { code: 'COMMITMENT_TAKEN', message: 'Hospital or commitment already registered' } });
      throw err;
    }
    const tx = await deps.registerOnChain(b.commitment);
    await db.query(`UPDATE hospitals SET registered_tx=$2 WHERE hospital_code=$1`, [b.hospitalCode, tx.txHash]);
    return { created: b.hospitalCode, midnightTxHash: tx.txHash };
  });

  app.post('/issuer/v1/tokens', async (req, reply) => {
    admin(req);
    const b = z.object({ hospitalCode: z.string(), count: z.number().int().min(1).max(200), validDays: z.number().int().min(1).max(30).default(7) }).parse(req.body);
    const hospital = await db.query(`SELECT 1 FROM hospitals WHERE hospital_code=$1`, [b.hospitalCode]);
    if (!hospital.rowCount) return reply.status(404).send({ error: { code: 'HOSPITAL_NOT_FOUND', message: 'Unknown hospital' } });
    const codes: string[] = [];
    for (let i = 0; i < b.count; i++) {
      const code = newCode(); codes.push(code);
      await db.query(`INSERT INTO enrol_tokens(token_hash,hospital_code,expires_at) VALUES ($1,$2, now() + make_interval(days => $3))`,
        [createHash('sha256').update(code).digest('hex'), b.hospitalCode, b.validDays]);
    }
    return { codes, note: 'Shown once. Hand out in person; codes are stored only as SHA-256.' };
  });

  app.post('/issuer/v1/enrol/start', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req, reply) => {
    const b = z.object({ code: z.string().regex(/^[A-Z2-9]{3}-[A-Z2-9]{3}-[A-Z2-9]{6}$/), council: z.enum(['SLMC', 'SLNC', 'PHARM']),
      licenceNo: z.string().min(3).max(20) }).parse(req.body);
    const h = licenceHmac(b.council, b.licenceNo);
    if (!allow.has(h)) return reply.status(403).send({ error: { code: 'LICENCE_NOT_VERIFIED', message: 'Licence could not be verified' } });
    const c: SqlClient = db.connect ? await db.connect() : db;
    try {
      await c.query('BEGIN');
      const t = await c.query(`UPDATE enrol_tokens SET used_at=now() WHERE token_hash=$1 AND used_at IS NULL AND expires_at > now() RETURNING hospital_code`,
        [createHash('sha256').update(b.code).digest('hex')]);
      if (!t.rowCount) { await c.query('ROLLBACK'); return reply.status(400).send({ error: { code: 'CODE_INVALID', message: 'Code unknown, used or expired' } }); }
      const e = await c.query(`INSERT INTO enrolments(licence_hmac,council,hospital_code,status) VALUES ($1,$2,$3,'verified')
        ON CONFLICT (licence_hmac) DO NOTHING RETURNING id`, [h, b.council, t.rows[0].hospital_code]);
      if (!e.rowCount) { await c.query('ROLLBACK'); return reply.status(409).send({ error: { code: 'ALREADY_ENROLLED', message: 'This licence is already enrolled' } }); }
      await c.query('COMMIT');
      return { enrolmentId: Number(e.rows[0].id), hospitalCode: t.rows[0].hospital_code };
    } catch (err) { await c.query('ROLLBACK'); throw err; } finally { if (db.connect) c.release?.(); }
  });

  app.post('/issuer/v1/enrol/complete', async (req, reply) => {
    const b = z.object({ enrolmentId: z.number().int(), leaf: z.string().regex(/^[0-9a-f]{64}$/) }).parse(req.body);
    const r = await db.query(`UPDATE enrolments SET status='enrolled', enrolled_at=now() WHERE id=$1 AND status='verified' RETURNING id`, [b.enrolmentId]);
    if (!r.rowCount) return reply.status(409).send({ error: { code: 'ENROLMENT_STATE', message: 'Not in verified state' } });
    const tx = await deps.enrolOnChain(b.leaf);
    await db.query(`UPDATE enrolments SET midnight_tx=$2 WHERE id=$1`, [b.enrolmentId, tx.txHash]);   // the leaf itself is NOT stored
    return { midnightTxHash: tx.txHash, blockHeight: Number(tx.blockHeight) };
  });

  return app;
}

const startedDirectly = process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url;
if (startedDirectly) {
  const env = envSchema.parse(process.env);
  const db = new pg.Pool({ connectionString: env.ISSUER_DATABASE_URL });
  let providers: Awaited<ReturnType<typeof nodeProviders>>['providers'] | null = null;
  const midnight = async () => providers ??= (await nodeProviders(issuerLogger(), preprodEnv(env.PROOF_SERVER_URL),
    env.REGISTRAR_WALLET_SEED, env.ZK_PATH, env.PRIVATE_STORE_PASSWORD)).providers;
  const app = await buildIssuer({
    db, env,
    registerOnChain: async (commitment) => registerHospital(await midnight(), env.MIDNIGHT_CONTRACT_ADDRESS, Buffer.from(env.REGISTRAR_SK, 'hex'), Buffer.from(commitment, 'hex')),
    enrolOnChain: async (leaf) => enrolLeaf(await midnight(), env.MIDNIGHT_CONTRACT_ADDRESS, Buffer.from(env.REGISTRAR_SK, 'hex'), Buffer.from(leaf, 'hex')),
  });
  await app.listen({ port: env.PORT, host: '0.0.0.0' });
}
