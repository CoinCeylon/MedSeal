// SPDX-License-Identifier: Apache-2.0
// Opt-in anonymous scan telemetry. No IP is stored (the reverse proxy does not forward it to the app
// and Fastify trustProxy is off for this route's logging), no device id, time truncated to the hour.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { q } from '../db.js';
import { env } from '../env.js';
import { clientKey } from '../clientKey.js';

// Anti-spam for telemetry that feeds the AI: per (hashed client, batch, day) and per (client, day)
// caps, kept in memory only. Excess events are accepted (202) but NOT stored, so a bot cannot
// inflate scan counts to trigger, or drown out, an AI advisory.
const caps = new Map<string, number>();
let capDay = '';
export function underCap(client: string, batchKey: string): boolean {
  const day = new Date().toISOString().slice(0, 10);
  if (day !== capDay) { caps.clear(); capDay = day; }
  const kb = `${client}:${batchKey}`; const kc = `${client}:*`;
  const nb = caps.get(kb) ?? 0; const nc = caps.get(kc) ?? 0;
  if (nb >= env.SCAN_CAP_PER_BATCH || nc >= env.SCAN_CAP_PER_CLIENT) return false;
  caps.set(kb, nb + 1); caps.set(kc, nc + 1);
  return true;
}

export const DISTRICTS = ['CO', 'GQ', 'KT', 'KY', 'MT', 'NE', 'GL', 'MH', 'HB', 'JA', 'KN', 'MB', 'VA', 'MU', 'BC', 'AM', 'TC',
  'KG', 'PX', 'AD', 'PO', 'BD', 'MJ', 'RP', 'KE'] as const;   // 25 districts, 2-letter codes

export async function scanRoutes(app: FastifyInstance) {
  app.post('/v1/scan-events', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req) => {
    const b = z.object({ batchKey: z.string().regex(/^[0-9a-f]{64}$/), resultColour: z.enum(['GREEN', 'AMBER', 'RED', 'GREY']),
      districtCode: z.enum(DISTRICTS).optional(), facilityType: z.enum(['teaching', 'base', 'district', 'divisional', 'pharmacy', 'other']).optional(),
      labelCheck: z.enum(['match', 'mismatch', 'skipped']).default('skipped') }).parse(req.body);
    if (!underCap(clientKey(req.ip), b.batchKey)) return { stored: false, reason: 'CAP' };
    await q(`INSERT INTO scan_events(batch_key, district_code, facility_type, result_colour, label_check, scanned_hour)
             VALUES ($1,$2,$3,$4,$5, date_trunc('hour', now()))`,
      [b.batchKey, b.districtCode ?? null, b.facilityType ?? null, b.resultColour, b.labelCheck]);
    return { stored: true };
  });
}
