// SPDX-License-Identifier: Apache-2.0
// Evidence files: SHA-256 goes on-chain (doc_hash), the file goes to IPFS (Kubo RPC), metadata here.
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireRole } from '../auth.js';
import { q } from '../db.js';
import { env } from '../env.js';
import { E } from '../errors.js';

const MIME = ['application/pdf', 'image/png', 'image/jpeg', 'application/json'];
const MAX = 20 * 1024 * 1024;

export async function ipfsAdd(buf: Buffer, name: string): Promise<string> {
  const fd = new FormData();
  fd.append('file', new Blob([new Uint8Array(buf)]), name);
  const r = await fetch(`${env.IPFS_API_URL}/api/v0/add?cid-version=1&pin=true`, { method: 'POST', body: fd });
  if (!r.ok) throw E.upstream('IPFS_ERROR', `IPFS add failed: ${r.status}`);
  return ((await r.json()) as { Hash: string }).Hash;
}

export async function documentRoutes(app: FastifyInstance) {
  app.post('/v1/documents', async (req) => {
    const me = await requireRole(req, ['Manufacturer', 'Importer', 'Regulator', 'Customs', 'Lab']);
    const file = await req.file({ limits: { fileSize: MAX } });
    if (!file) throw E.badRequest('FILE_MISSING', 'multipart field "file" is required');
    if (!MIME.includes(file.mimetype)) throw E.badRequest('MIME_NOT_ALLOWED', `Allowed: ${MIME.join(', ')}`);
    const buf = await file.toBuffer();
    if (file.file.truncated) throw E.badRequest('FILE_TOO_LARGE', 'Max 20 MB');
    const docHash = createHash('sha256').update(buf).digest('hex');
    const [existing] = await q(`SELECT cid FROM documents WHERE doc_hash=$1`, [docHash]);
    const cid = existing?.cid ?? (await ipfsAdd(buf, file.filename));
    await q(`INSERT INTO documents(doc_hash,cid,mime_type,size_bytes,uploaded_by) VALUES ($1,$2,$3,$4,$5)
             ON CONFLICT (doc_hash) DO NOTHING`, [docHash, cid, file.mimetype, buf.length, me.vkh]);
    return { docHash, cid, sizeBytes: buf.length, mimeType: file.mimetype };
  });

  app.get('/v1/documents/:docHash', async (req) => {
    const { docHash } = z.object({ docHash: z.string().regex(/^[0-9a-f]{64}$/) }).parse(req.params);
    const [d] = await q(`SELECT doc_hash, cid, mime_type, size_bytes, encrypted, uploaded_by, uploaded_at FROM documents WHERE doc_hash=$1`, [docHash]);
    if (!d) throw E.notFound('DOC_NOT_FOUND', 'Unknown document hash');
    return { ...d, gatewayUrl: `https://ipfs.io/ipfs/${d.cid}`,
      howToVerify: 'Download the file and compare sha256(file) with docHash and with the on-chain entry.' };
  });
}
