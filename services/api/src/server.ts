// SPDX-License-Identifier: Apache-2.0
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import Fastify from 'fastify';
import { ZodError } from 'zod';
import { authRoutes } from './auth.js';
import { env } from './env.js';
import { ApiError } from './errors.js';
import { aiRoutes } from './routes/ai.js';
import { batchRoutes } from './routes/batches.js';
import { disputeRoutes } from './routes/disputes.js';
import { documentRoutes } from './routes/documents.js';
import { governanceRoutes } from './routes/governance.js';
import { publicRoutes } from './routes/public.js';
import { relayRoutes } from './routes/relay.js';
import { scanRoutes } from './routes/scan.js';
import { txRoutes } from './routes/tx.js';
import { cosignRoutes } from './routes/cosign.js';
import { unitRoutes } from './routes/units.js';

import { clientKey } from './clientKey.js';
export { clientKey };
export async function buildApp() {
  // logger redacts auth headers; request IPs are NOT logged (PDPA data minimisation)
  const app = Fastify({ logger: { level: 'info', redact: ['req.headers.authorization'],
    serializers: { req: (r) => ({ method: r.method, url: r.url }) } }, bodyLimit: 1_048_576, maxParamLength: 200, trustProxy: true });   // trust Caddy's X-Forwarded-For (rate-limit key only)   // assetId = 120 hex chars (Fastify default limit is 100)
  await app.register(cors, { origin: env.CORS_ORIGINS.split(',') });
  await app.register(rateLimit, { max: 300, timeWindow: '1 minute', keyGenerator: (req) => clientKey(req.ip) });
  await app.register(multipart);
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ZodError) return reply.status(400).send({ error: { code: 'VALIDATION', message: 'Invalid request', details: err.issues } });
    if (err instanceof ApiError) return reply.status(err.status).send({ error: { code: err.code, message: err.message, details: err.details } });
    const e = err as { statusCode?: number; message?: string };
    if (e.statusCode === 429) return reply.status(429).send({ error: { code: 'RATE_LIMITED', message: 'Too many requests' } });
    app.log.error(err);
    return reply.status(500).send({ error: { code: 'INTERNAL', message: 'Internal error' } });
  });
  for (const r of [authRoutes, publicRoutes, batchRoutes, txRoutes, documentRoutes, relayRoutes, aiRoutes, scanRoutes, governanceRoutes, disputeRoutes, cosignRoutes, unitRoutes])
    await app.register(r);
  return app;
}

if (process.argv[1]?.endsWith('server.ts')) {
  const app = await buildApp();
  await app.listen({ port: env.PORT, host: '0.0.0.0' });
}
