// SPDX-License-Identifier: Apache-2.0
// Portal login = prove control of a key that is ACTIVE in the on-chain signer registry.
// 1) POST /v1/auth/challenge {address}        -> {nonce, message, expiresAt}
// 2) wallet.signData(address, hex(message))    (CIP-30, COSE_Sign1)
// 3) POST /v1/auth/verify {address, signature, key} -> {token (JWT 15 min), vkh, role, orgId}
// The JWT only gates portal convenience features (uploads, drafts). Every on-chain write is still
// signed by the wallet and checked by the validator, so a stolen JWT cannot forge an entry.
import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { SignJWT, jwtVerify } from 'jose';
import { z } from 'zod';
import { checkSignature, deserializeAddress } from '../../../packages/sdk-cardano/src/index.js';
import type { Role } from '../../../packages/shared/src/index.js';
import { q } from './db.js';
import { env } from './env.js';
import { E } from './errors.js';

const key = new TextEncoder().encode(env.JWT_SECRET);
export interface Principal { vkh: string; role: Role; orgId: string }

export const challengeMessage = (nonce: string, address: string) =>
  `MedSeal LK login\nnonce: ${nonce}\naddress: ${address}\nThis does not move funds.`;

export async function requireRole(req: FastifyRequest, roles: Role[]): Promise<Principal> {
  const h = req.headers.authorization;
  if (!h?.startsWith('Bearer ')) throw E.unauthorized();
  let p: Principal;
  try { p = (await jwtVerify(h.slice(7), key, { issuer: 'medseal-api', audience: 'medseal-portal' })).payload as unknown as Principal; }
  catch { throw E.unauthorized(); }
  // re-check the registry mirror on every call so a revocation takes effect within one indexer cycle
  const [s] = await q<{ role: Role }>(`SELECT role FROM signers WHERE vkh=$1 AND revoked_at IS NULL AND active_from <= now()`, [p.vkh]);
  if (!s || !roles.includes(s.role)) throw E.forbidden();
  return p;
}

export async function authRoutes(app: FastifyInstance) {
  app.post('/v1/auth/challenge', async (req) => {
    const { address } = z.object({ address: z.string().startsWith('addr_test1') }).parse(req.body);
    const nonce = randomBytes(16).toString('hex');
    const expiresAt = new Date(Date.now() + 5 * 60_000);
    await q(`INSERT INTO auth_challenges(nonce,address,expires_at) VALUES ($1,$2,$3)`, [nonce, address, expiresAt]);
    return { nonce, message: challengeMessage(nonce, address), expiresAt: expiresAt.toISOString() };
  });

  app.post('/v1/auth/verify', async (req) => {
    const b = z.object({ address: z.string(), nonce: z.string().regex(/^[0-9a-f]{32}$/),
      signature: z.string().regex(/^[0-9a-f]+$/), key: z.string().regex(/^[0-9a-f]+$/) }).parse(req.body);
    const [c] = await q(`UPDATE auth_challenges SET used_at=now() WHERE nonce=$1 AND address=$2 AND used_at IS NULL
                         AND expires_at > now() RETURNING nonce`, [b.nonce, b.address]);
    if (!c) throw E.badRequest('CHALLENGE_INVALID', 'Challenge unknown, used or expired');
    const msgHex = Buffer.from(challengeMessage(b.nonce, b.address)).toString('hex');
    if (!(await checkSignature(msgHex, { signature: b.signature, key: b.key }, b.address)))
      throw E.unauthorized('Signature does not match address');
    const vkh = deserializeAddress(b.address).pubKeyHash;
    const [s] = await q<{ role: Role; org_id: string }>(
      `SELECT role, org_id FROM signers WHERE vkh=$1 AND revoked_at IS NULL AND active_from <= now()`, [vkh]);
    const [g] = await q(`SELECT 1 FROM registry_versions WHERE nonce=(SELECT max(nonce) FROM registry_versions) AND $1 = ANY(governors)`, [vkh]);
    if (!s && !g) throw E.forbidden('This key is not an active MedSeal signer or governor');
    const jwt = (aud: string, claims: object) => new SignJWT({ vkh, ...claims }).setProtectedHeader({ alg: 'HS256' })
      .setIssuer('medseal-api').setAudience(aud).setSubject(vkh).setIssuedAt().setExpirationTime('15m').sign(key);
    return { token: s ? await jwt('medseal-portal', { role: s.role, orgId: s.org_id }) : null,
      governanceToken: g ? await jwt('medseal-governance', {}) : null,
      vkh, role: s?.role ?? null, orgId: s?.org_id ?? null, isGovernor: !!g, expiresIn: 900 };
  });
}
