// SPDX-License-Identifier: Apache-2.0
// Per-unit serials (anti-cloning). The manufacturer uploads leaf hashes; the Merkle root sits in a
// document whose sha256 is the doc_hash of its on-chain ManufacturerAttest entry, so a scanner can
// check a serial without trusting us. Scan counts are ADVISORY clone signals, never a colour change.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  blake2b256, enc, scratchCommitOf, sha256Hex, toHex, unitLeaf, unitProof, unitRoot, type UnitSetDoc,
} from '../../../../packages/shared/src/index.js';
import { requireRole } from '../auth.js';
import { q } from '../db.js';
import { E } from '../errors.js';
import { DISTRICTS } from './scan.js';

const H = (n: number) => z.string().regex(new RegExp(`^[0-9a-f]{${n * 2}}$`));
export const serialHash = (serial: string) => toHex(blake2b256(enc(`medseal:serial:${serial}`)));
export const unitDocText = (d: UnitSetDoc) =>
  JSON.stringify({ v: 1, batchKey: d.batchKey, count: d.count, unitRoot: d.unitRoot, scratch: d.scratch });

export async function unitRoutes(app: FastifyInstance) {
  // Manufacturer uploads (serialHash, scratchCommit) pairs. The SERIALS never leave the factory.
  app.post('/v1/units', { bodyLimit: 20 * 1024 * 1024 }, async (req) => {
    const me = await requireRole(req, ['Manufacturer']);
    const b = z.object({ batchKey: H(32), units: z.array(z.object({ serial: z.string().regex(/^[A-Z0-9]{6,20}$/), scratchCommit: H(32) }))
      .min(1).max(200_000) }).parse(req.body);
    const [batch] = await q(`SELECT id, claimed_mfr_org FROM batches WHERE batch_key=$1`, [b.batchKey]);
    if (!batch) throw E.notFound('BATCH_NOT_FOUND', 'Mint the batch record first');
    if (batch.claimed_mfr_org !== me.orgId) throw E.forbidden('Only the claimed manufacturer can register units');
    const leaves = b.units.map((u) => unitLeaf(u.serial, u.scratchCommit));
    const doc: UnitSetDoc = { v: 1, batchKey: b.batchKey, count: leaves.length, unitRoot: unitRoot(leaves), scratch: true };
    const text = unitDocText(doc);
    const docHash = sha256Hex(enc(text));
    await q(`INSERT INTO unit_sets(batch_key, doc, doc_hash, unit_root, unit_count) VALUES ($1,$2,$3,$4,$5)`,
      [b.batchKey, text, docHash, doc.unitRoot, doc.count]);
    for (const [i, u] of b.units.entries())
      await q(`INSERT INTO unit_leaves(batch_key, idx, leaf, scratch_commit, serial_hash) VALUES ($1,$2,$3,$4,$5)`,
        [b.batchKey, i, leaves[i], u.scratchCommit, serialHash(u.serial)]);
    return { doc: text, docHash, unitRoot: doc.unitRoot,
      next: 'Sign a ManufacturerAttest entry with docHash = this docHash (POST /v1/tx/append). Until then units are unanchored.' };
  });

  // Proof that a serial belongs to the batch. The client checks: sha256(doc) == on-chain ManufacturerAttest
  // doc_hash (from ITS OWN chain read), leaf = unitLeaf(serial, scratchCommit), proof -> doc.unitRoot.
  app.get('/v1/units/:batchKey/proof', async (req) => {
    const { batchKey } = z.object({ batchKey: H(32) }).parse(req.params);
    const { serial } = z.object({ serial: z.string().regex(/^[A-Z0-9]{6,20}$/) }).parse(req.query);
    const [set] = await q(`SELECT doc, doc_hash FROM unit_sets WHERE batch_key=$1`, [batchKey]);
    if (!set) throw E.notFound('NO_UNITS', 'This batch has no per-unit serials');
    const [u] = await q(`SELECT idx, scratch_commit FROM unit_leaves WHERE batch_key=$1 AND serial_hash=$2`, [batchKey, serialHash(serial)]);
    if (!u) return { member: false, doc: set.doc, docHash: set.doc_hash };
    const leaves = (await q(`SELECT leaf FROM unit_leaves WHERE batch_key=$1 ORDER BY idx`, [batchKey])).map((r) => r.leaf as string);
    return { member: true, doc: set.doc, docHash: set.doc_hash, scratchCommit: u.scratch_commit, proof: unitProof(leaves, u.idx) };
  });

  // Advisory clone signal: how often and where this serial has been scanned before.
  app.post('/v1/units/scan', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const b = z.object({ batchKey: H(32), serial: z.string().regex(/^[A-Z0-9]{6,20}$/), districtCode: z.enum(DISTRICTS).optional(),
      dispensed: z.object({ scratchCode: z.string().regex(/^[A-Za-z0-9]{12}$/) }).optional() }).parse(req.body);
    const sh = serialHash(b.serial);
    const [prior] = await q(`SELECT scan_count, districts, dispensed_at FROM unit_scans WHERE batch_key=$1 AND serial_hash=$2`, [b.batchKey, sh]);
    let dispensedOk: boolean | null = null;
    if (b.dispensed) {
      const [u] = await q(`SELECT scratch_commit FROM unit_leaves WHERE batch_key=$1 AND serial_hash=$2`, [b.batchKey, sh]);
      dispensedOk = !!u && scratchCommitOf(b.serial, b.dispensed.scratchCode) === u.scratch_commit;
    }
    await q(`INSERT INTO unit_scans(batch_key, serial_hash, scan_count, districts, first_hour, last_hour, dispensed_at)
      VALUES ($1,$2,1,coalesce($3::text[], '{}'),date_trunc('hour',now()),date_trunc('hour',now()), CASE WHEN $4 THEN now() END)
      ON CONFLICT (batch_key, serial_hash) DO UPDATE SET scan_count=unit_scans.scan_count+1,
        districts=CASE WHEN $3::text[] IS NULL THEN unit_scans.districts
          ELSE (SELECT coalesce(array_agg(DISTINCT d), unit_scans.districts) FROM unnest(unit_scans.districts || $3::text[]) d) END,
        last_hour=date_trunc('hour',now()), dispensed_at=coalesce(unit_scans.dispensed_at, CASE WHEN $4 THEN now() END)`,
      [b.batchKey, sh, b.districtCode ? [b.districtCode] : null, dispensedOk === true]);
    const districts = [...new Set([...(prior?.districts ?? []), ...(b.districtCode ? [b.districtCode] : [])])];
    const warnings: string[] = [];
    if (prior?.dispensed_at) warnings.push('ALREADY_DISPENSED');
    if ((prior?.scan_count ?? 0) >= 3) warnings.push('MANY_SCANS');
    if (districts.length > 1) warnings.push('MULTI_DISTRICT');
    if (dispensedOk === false) warnings.push('SCRATCH_CODE_WRONG');
    return { priorScans: prior?.scan_count ?? 0, districts, dispensedOk, warnings,
      note: 'Advisory only. A copied QR passes until copies are scanned; the scratch code proves the pack itself.' };
  });
}
