// SPDX-License-Identifier: Apache-2.0
import pg from 'pg';
import { env } from './env.js';

export const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 10 });
export const q = async <T extends pg.QueryResultRow = any>(text: string, params: unknown[] = []) =>
  (await pool.query<T>(text, params)).rows;
export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; }
  catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}
