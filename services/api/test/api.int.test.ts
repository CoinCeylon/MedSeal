// SPDX-License-Identifier: Apache-2.0
// Integration test against a real PostgreSQL 17 (DATABASE_URL), no chain access needed.
// Run: DATABASE_URL=postgres://... npx vitest run test/api.int.test.ts
import { ed25519 } from '@noble/curves/ed25519';
import { beforeAll, describe, expect, it } from 'vitest';

const sk = (b: number) => new Uint8Array(32).fill(b);
const hex = (u: Uint8Array) => Buffer.from(u).toString('hex');
Object.assign(process.env, {
  BLOCKFROST_CARDANO_PROJECT_ID: 'preprodTEST', MIDNIGHT_INDEXER_URL: 'https://midnight-preprod.blockfrost.io/api/v0?project_id=x',
  MIDNIGHT_CONTRACT_ADDRESS: 'cc'.repeat(32), REGISTRY_SEED_TX: 'aa'.repeat(32), REGISTRY_SEED_INDEX: '0', REF_SCRIPT_TX: 'bb'.repeat(32),
  JWT_SECRET: 'x'.repeat(40), AI_ENABLED: 'true',
  SNAPSHOT_KEYS: `ops:${hex(ed25519.getPublicKey(sk(0x51)))},nmra:${hex(ed25519.getPublicKey(sk(0x52)))}`, SNAPSHOT_THRESHOLD: '2',
  SNAPSHOT_PUBLISH_TOKEN: 'p'.repeat(40), SCAN_CAP_PER_BATCH: '5',
});

let app: Awaited<ReturnType<typeof import('../src/server.js')['buildApp']>>;
let q: typeof import('../src/db.js')['q'];
const BK = '4716ff43ea57a3e40cd611d970bbcc483fbd1f4f9f781078b213306bb640f25a';
const ORG = 'ee9077ce6e9383a68957d5b2292970bc49de439c54a0520d2b070eadf5dae4cb';   // orgIdOf('XX-DEMO-PHARMA-0001'), so BK is its real batch_key

beforeAll(async () => {
  ({ q } = await import('../src/db.js'));
  const { ctx } = await import('../src/chain.js');
  await q(`TRUNCATE registry_versions, signers, batches, batch_entries, relay_jobs, relay_signatures, snapshots, scan_events,
           midnight_counts, midnight_alerts, ai_risk_scores, ai_anomalies, auth_challenges, integrity_incidents, cosign_requests,
           unit_sets, unit_scans, org_notifications, snapshot_signatures, chain_cursor RESTART IDENTITY CASCADE`);
  await q(`INSERT INTO registry_versions VALUES (0,'t0',0,ARRAY[$1,$2,$3],2,2,$4,NULL,'00',1,now())`, ['g1'.replace('g1', 'aa'.repeat(28)), 'ab'.repeat(28), 'ac'.repeat(28), 'cc'.repeat(32)]);
  const signers: [string, string | null, string, string][] = [
    ['01'.repeat(28), null, 'Importer', 'dd'.repeat(32)], ['02'.repeat(28), null, 'Manufacturer', ORG],
    ['04'.repeat(28), null, 'Regulator', 'ee'.repeat(32)], ['05'.repeat(28), null, 'Regulator', 'ee'.repeat(32)],
    ['81'.repeat(28), hex(ed25519.getPublicKey(sk(1))), 'Relayer', 'f1'.repeat(32)],
    ['82'.repeat(28), hex(ed25519.getPublicKey(sk(2))), 'Relayer', 'f2'.repeat(32)],
    ['83'.repeat(28), hex(ed25519.getPublicKey(sk(3))), 'Relayer', 'f3'.repeat(32)]];
  for (const [vkh, vk, role, org] of signers)
    await q(`INSERT INTO signers(vkh,vk,role,org_id,active_from,added_in_nonce) VALUES ($1,$2,$3,$4,now()-interval '1 day',0)`, [vkh, vk, role, org]);
  const [b] = await q(`INSERT INTO batches(policy_id,batch_key,mint_tx_hash,gtin,batch_no,claimed_mfr_org,quantity,expiry,importer_vkh,
      utxo_tx_hash,utxo_index,lovelace,colour,colour_rule,colour_reasons,created_at)
    VALUES ($1,$2,'m1','08901234567890','IG2310A',$3,6195,now()+interval '1 year',$4,'u1',0,3000000,'GREY','U','[]',now()) RETURNING id`,
    [ctx.seal.hash, BK, ORG, '01'.repeat(28)]);
  await q(`INSERT INTO batch_entries VALUES ($1,0,'RegulatorAttest',$2,$3,NULL,now(),'t1')`, [b.id, '04'.repeat(28),
    JSON.stringify({ type: 'RegulatorAttest', signer: '04'.repeat(28), status: { kind: 'Waiver', worIdHash: '00'.repeat(32) }, docHash: '00'.repeat(32) })]);
  const { recolour } = await import('../src/repo.js');
  await recolour(b.id);
  app = await (await import('../src/server.js')).buildApp();
});

describe('MedSeal API', () => {
  it('immunoglobulin pattern: waiver import without manufacturer confirmation is RED (R2) with A2/A3 reasons', async () => {
    const { ctx } = await import('../src/chain.js');
    const r = await app.inject({ method: 'GET', url: `/v1/batches/${ctx.seal.hash}${BK}` });
    expect(r.statusCode).toBe(200);
    const v = r.json();
    expect(v.colour).toBe('RED'); expect(v.rule).toBe('R2');
    expect(v.reasons.map((x: any) => x.rule)).toEqual(expect.arrayContaining(['R2', 'A2', 'A3']));
    expect(v.qr.compact).toMatch(/^MS1\|preprod\|/);
  });
  it('lookup validates GTIN check digit', async () => {
    expect((await app.inject({ url: '/v1/batches/lookup?gtin=08901234567893&batchNo=IG2310A' })).json().error.code).toBe('GTIN_INVALID');
    expect((await app.inject({ url: '/v1/batches/lookup?gtin=08901234567890&batchNo=ig2310a' })).json().items).toHaveLength(1);
  });
  it('unknown asset -> 404 BATCH_NOT_FOUND; malformed -> 400 VALIDATION', async () => {
    expect((await app.inject({ url: `/v1/batches/${'ab'.repeat(60)}` })).json().error.code).toBe('BATCH_NOT_FOUND');
    expect((await app.inject({ url: '/v1/batches/xyz' })).statusCode).toBe(400);
  });
  it('relay: 2 valid relayer signatures make the job ready; wrong key rejected', async () => {
    const payload = 'ab'.repeat(32);
    const [j] = await q(`INSERT INTO relay_jobs(batch_key,alert_seq,msg,payload_hex) VALUES ($1,1,'{}',$2) RETURNING id`, [BK, payload]);
    const sign = (b: number) => ({ vk: hex(ed25519.getPublicKey(sk(b))), sig: hex(ed25519.sign(Buffer.from(payload, 'hex'), sk(b))), payloadHex: payload });
    const bad = await app.inject({ method: 'POST', url: `/v1/relay/jobs/${j.id}/signatures`, payload: sign(9) });
    expect(bad.statusCode).toBe(403);
    await app.inject({ method: 'POST', url: `/v1/relay/jobs/${j.id}/signatures`, payload: sign(1) });
    const r = await app.inject({ method: 'POST', url: `/v1/relay/jobs/${j.id}/signatures`, payload: sign(2) });
    expect(r.json()).toMatchObject({ signatures: 2, threshold: 2 });
    expect((await q(`SELECT status FROM relay_jobs WHERE id=$1`, [j.id]))[0].status).toBe('ready');
    const mism = await app.inject({ method: 'POST', url: `/v1/relay/jobs/${j.id}/signatures`, payload: { ...sign(3), payloadHex: 'cd'.repeat(32) } });
    expect(mism.json().error.code).toBe('PAYLOAD_MISMATCH');
    expect((await q(`SELECT status FROM relay_jobs WHERE id=$1`, [j.id]))[0].status).toBe('ready');
  });
  it('a payload mismatch on a pending job does not make it ready', async () => {
    const payload = 'ef'.repeat(32);
    const [j] = await q(`INSERT INTO relay_jobs(batch_key,alert_seq,msg,payload_hex) VALUES ($1,9,'{}',$2) RETURNING id`, [BK, payload]);
    const r = await app.inject({ method: 'POST', url: `/v1/relay/jobs/${j.id}/signatures`, payload: {
      vk: hex(ed25519.getPublicKey(sk(1))), sig: hex(ed25519.sign(Buffer.from(payload, 'hex'), sk(1))), payloadHex: '11'.repeat(32),
    } });
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe('PAYLOAD_MISMATCH');
    expect((await q(`SELECT status, attempts FROM relay_jobs WHERE id=$1`, [j.id]))[0]).toMatchObject({ status: 'pending', attempts: 0 });
    const listed = (await app.inject({ url: '/v1/relay/jobs?status=pending' })).json();
    const item = listed.items.find((i: { id: string | number }) => String(i.id) === String(j.id));
    expect(item).toMatchObject({ batchKey: BK, alertSeq: 9, payloadHex: payload, status: 'pending', attempts: 0, signatures: [] });
    expect(item).toHaveProperty('cardanoTxHash');
    expect(item).toHaveProperty('lastError');
    expect(item).toHaveProperty('msg');
  });
  it('snapshot v2: API holds no key, stores only snapshots signed by pinned keys, threshold 2', async () => {
    const { canonicalSnapshot, signSnapshot, validSignerCount, parsePinnedKeys } = await import('../../../packages/shared/src/index.js');
    const body = canonicalSnapshot({ v: 2, network: 'preprod', policyId: 'aa'.repeat(28), createdAt: new Date().toISOString(),
      maxAgeHours: 24, greenMaxAgeHours: 6, chainTip: { slot: 1, hash: '00'.repeat(32) },
      batches: [{ a: 'x', c: 'RED', r: 'R2', e: '2027-12-31', n: 'IG2310A', u: '11'.repeat(32) + '#0', d: '22'.repeat(32) }] });
    const auth = { authorization: `Bearer ${'p'.repeat(40)}` };
    const forged = await app.inject({ method: 'POST', url: '/v1/snapshots', headers: auth,
      payload: { body, signatures: [signSnapshot(body, hex(sk(0x07)), 'ops')] } });
    expect(forged.statusCode).toBe(403);                                   // not a pinned key (e.g. a stolen API secret)
    expect((await app.inject({ method: 'POST', url: '/v1/snapshots', payload: { body, signatures: [] } })).statusCode).toBe(401);
    const ok = await app.inject({ method: 'POST', url: '/v1/snapshots', headers: auth, payload: { body, signatures: [signSnapshot(body, hex(sk(0x51)), 'ops')] } });
    expect(ok.json()).toMatchObject({ validSignatures: 1 });
    const co = signSnapshot(body, hex(sk(0x52)), 'nmra');
    expect((await app.inject({ method: 'POST', url: `/v1/snapshots/${ok.json().id}/signatures`, payload: co })).json()).toEqual({ stored: true });
    const s = (await app.inject({ url: '/v1/snapshot/latest' })).json();
    expect(validSignerCount(s, parsePinnedKeys(process.env.SNAPSHOT_KEYS!))).toBe(2);
    expect(validSignerCount({ ...s, body: s.body.replace('"RED"', '"GREEN"') }, parsePinnedKeys(process.env.SNAPSHOT_KEYS!))).toBe(0);
    const messy = await app.inject({ method: 'POST', url: '/v1/snapshots', headers: auth,
      payload: { body: `${body} `, signatures: [signSnapshot(body, hex(sk(0x51)), 'ops')] } });
    expect(messy.statusCode).toBe(400);
    expect(messy.json().error.code).toBe('SNAPSHOT_FORMAT');
  });
  it('scan event stores no IP and truncates time to the hour', async () => {
    const r = await app.inject({ method: 'POST', url: '/v1/scan-events', payload: { batchKey: BK, resultColour: 'RED', districtCode: 'KY' } });
    expect(r.statusCode).toBe(200);
    const [row] = await q(`SELECT * FROM scan_events ORDER BY id DESC LIMIT 1`);
    expect(Object.keys(row)).not.toContain('ip');
    expect(row.scanned_hour.getMinutes()).toBe(0);
  });
  it('portal endpoints need a token; AI risk ≥ 0.8 cannot change a RED batch', async () => {
    expect((await app.inject({ method: 'POST', url: '/v1/tx/append', payload: {} })).statusCode).toBe(400);
    expect((await app.inject({ url: '/v1/ai/anomalies' })).statusCode).toBe(401);
    await q(`INSERT INTO ai_risk_scores VALUES ($1,'iso-forest-1.0',0.95,'["sudden scan spike"]',now())`, [BK]);
    const { recolour } = await import('../src/repo.js');
    const [b] = await q(`SELECT id FROM batches WHERE batch_key=$1`, [BK]);
    expect((await recolour(b.id)).colour).toBe('RED');
  });
  it('health reports script hashes', async () => {
    const h = (await app.inject({ url: '/v1/health' })).json();
    expect(h.scripts.batchSealPolicy).toMatch(/^[0-9a-f]{56}$/);
  });

  it('every answer carries its chain proof and an explorer link', async () => {
    const { ctx } = await import('../src/chain.js');
    const v = (await app.inject({ url: `/v1/batches/${ctx.seal.hash}${BK}` })).json();
    expect(v.proof).toMatchObject({ policyId: ctx.seal.hash, utxo: { txHash: 'u1', outputIndex: 0 }, registryPolicy: ctx.registry.hash });
    expect(v.proof.explorer.record).toBe('https://preprod.cardanoscan.io/transaction/u1');
    expect(v.midnight.source).toBe('server-reported');
  });
  it('least privilege: the API and dashboard DB roles cannot write chain-mirror tables', async () => {
    const { pool } = await import('../src/db.js');
    const c = await pool.connect();
    try {
      for (const role of ['medseal_api', 'medseal_readonly', 'medseal_ai']) {
        await c.query('BEGIN'); await c.query(`SET LOCAL ROLE ${role}`);
        await expect(c.query(`UPDATE batches SET colour='GREEN'`)).rejects.toThrow(/permission denied/);
        await c.query('ROLLBACK');
      }
      await c.query('BEGIN'); await c.query('SET LOCAL ROLE medseal_indexer');
      await c.query(`UPDATE batches SET colour=colour`);                          // the indexer may
      await expect(c.query(`DELETE FROM audit_log`)).rejects.toThrow(/permission denied|append-only/);
      await c.query('ROLLBACK');
    } finally { c.release(); }
  });
  it('audit log: every change is hash-chained; editing history is detected', async () => {
    const { verifyAuditChain } = await import('../src/audit.js');
    await q(`UPDATE batches SET ai_risk=0.1 WHERE batch_key=$1`, [BK]);
    const before = await verifyAuditChain();
    expect(before.ok).toBe(true); expect(before.checked).toBeGreaterThan(0);
    await expect(q(`UPDATE audit_log SET op='X' WHERE seq=$1`, [before.seq])).rejects.toThrow(/append-only/);
    const { pool } = await import('../src/db.js');
    const c = await pool.connect();
    try {   // even a superuser who disables the guard trigger is caught by the hash chain
      await c.query('BEGIN');
      await c.query('ALTER TABLE audit_log DISABLE TRIGGER audit_log_no_update');
      await c.query(`UPDATE audit_log SET row_data = jsonb_set(row_data, '{colour}', '"GREEN"') WHERE seq=$1`, [before.seq]);
      const after = await verifyAuditChain(0, async (t, p) => (await c.query(t, p as unknown[])).rows);
      expect(after.ok).toBe(false); expect(after.brokenAt).toBe(before.seq);
    } finally { await c.query('ROLLBACK'); c.release(); }
  });
  it('reconciliation: a DB tampered to GREEN is caught, flagged, rebuilt from chain and shown RED again', async () => {
    const { ctx } = await import('../src/chain.js');
    const { serializeData, scriptAddress, serializeAddressObj } = await import('@meshsdk/core');
    const { batchDatumData, registryDatumData, REGISTRY_TOKEN_HEX } = await import('../../../packages/sdk-cardano/src/index.js');
    const { loadBatchDatum, loadRegistry } = await import('../src/repo.js');
    const { reconcileBatch } = await import('../src/workers/reconcile.js');
    const [row0] = await q(`SELECT * FROM batches WHERE batch_key=$1`, [BK]);
    const chainDatum = serializeData(batchDatumData((await loadBatchDatum(row0.id)).datum), 'JSON');
    const regDatum = serializeData(registryDatumData(await loadRegistry()), 'JSON');
    const addr = (h: string) => serializeAddressObj(scriptAddress(h), 0);
    const utxo = (policy: string, name: string, d: string, tx: string) => ({ txHash: tx, outputIndex: 0, address: addr(policy), datumCbor: d,
      datumHash: null, assets: [{ unit: 'lovelace', quantity: '3000000' }, { unit: policy + name, quantity: '1' }] });
    const fake = (name: string) => ({ name, tip: async () => ({ slot: 1, hash: 'h', timeMs: Date.now() - 5000 }),
      assetUtxos: async (p: string, n: string) => p === ctx.registry.hash ? [utxo(p, REGISTRY_TOKEN_HEX, regDatum, '33'.repeat(32))]
        : n === BK ? [utxo(p, n, chainDatum, 'u1')] : [] });
    const providers = [fake('koios'), fake('own-node')];
    const { datumHashOf } = await import('../../../packages/shared/src/index.js');
    await q(`UPDATE batches SET datum_hash=$2, datum_cbor=$3 WHERE id=$1`, [row0.id, datumHashOf(chainDatum), chainDatum]);
    expect((await reconcileBatch((await q(`SELECT * FROM batches WHERE id=$1`, [row0.id]))[0], providers)).status).toBe('verified');
    // attacker with DB access: deletes the waiver entry, adds a fake manufacturer attestation and sets GREEN
    await q(`DELETE FROM batch_entries WHERE batch_id=$1`, [row0.id]);
    await q(`UPDATE batches SET colour='GREEN', colour_rule='G' WHERE id=$1`, [row0.id]);
    const [me] = await q(`SELECT current_user AS u`);
    const [who] = await q(`SELECT db_user FROM audit_log WHERE table_name='batches' AND op='UPDATE' AND row_data->>'batch_key'=$1 ORDER BY seq DESC LIMIT 1`, [BK]);
    expect(who.db_user).toBe(me.u);
    const r = await reconcileBatch((await q(`SELECT * FROM batches WHERE id=$1`, [row0.id]))[0], providers);
    expect(r.status).toBe('repaired');
    expect((r as any).diffs.map((d: any) => d.field)).toEqual(expect.arrayContaining(['entries/header', 'colour']));
    const [inc] = await q(`SELECT kind, action FROM integrity_incidents ORDER BY id DESC LIMIT 1`);
    expect(inc).toEqual({ kind: 'COLOUR_MISMATCH', action: 'rebuilt-from-chain' });
    const v = (await app.inject({ url: `/v1/batches/${ctx.seal.hash}${BK}` })).json();
    expect(v.colour).toBe('RED'); expect(v.rule).toBe('R2'); expect(v.proof.integrity).toBe('verified');
  });
  it('fail-safe: a row flagged as mismatching the chain is never served GREEN', async () => {
    const { ctx } = await import('../src/chain.js');
    await q(`UPDATE batches SET colour='GREEN', colour_rule='G', integrity_status='mismatch' WHERE batch_key=$1`, [BK]);
    const v = (await app.inject({ url: `/v1/batches/${ctx.seal.hash}${BK}` })).json();
    expect(v.colour).toBe('GREY'); expect(v.reasons[0].code).toBe('INTEGRITY_HOLD');
    const { recolour } = await import('../src/repo.js');
    const [b] = await q(`SELECT id FROM batches WHERE batch_key=$1`, [BK]);
    await recolour(b.id); await q(`UPDATE batches SET integrity_status='verified' WHERE id=$1`, [b.id]);
  });
  it('scan telemetry is capped per client and batch (anti-spam for the AI)', async () => {
    const send = () => app.inject({ method: 'POST', url: '/v1/scan-events', remoteAddress: '10.9.9.9', payload: { batchKey: 'cd'.repeat(32), resultColour: 'GREEN' } });
    const res = []; for (let i = 0; i < 7; i++) res.push((await send()).json().stored);
    expect(res.filter(Boolean)).toHaveLength(5);
  });
  const token = async (vkh: string, role: string, orgId: string) => {
    const { SignJWT } = await import('jose');
    return new SignJWT({ vkh, role, orgId }).setProtectedHeader({ alg: 'HS256' }).setIssuer('medseal-api').setAudience('medseal-portal')
      .setSubject(vkh).setIssuedAt().setExpirationTime('5m').sign(new TextEncoder().encode('x'.repeat(40)));
  };
  it('two-person rule: ClearFail cannot go through the single-signer endpoint; only listed co-signers may witness', async () => {
    const { ctx } = await import('../src/chain.js');
    const t4 = await token('04'.repeat(28), 'Regulator', 'ee'.repeat(32));
    const w = { changeAddress: 'addr_test1qq', utxos: [{}], collateral: [{}] };
    const r = await app.inject({ method: 'POST', url: '/v1/tx/append', headers: { authorization: `Bearer ${t4}` },
      payload: { assetId: ctx.seal.hash + BK, entry: { type: 'Decision', docHash: '00'.repeat(32), decision: { kind: 'ClearFail', entryIndex: 0 } }, wallet: w } });
    expect(r.json().error.code).toBe('NEEDS_COSIGN');
    const [c] = await q(`INSERT INTO cosign_requests(asset_id, entry, unsigned_tx, required_signers, created_by, expires_at)
      VALUES ($1,'{}','84a0a0f5f6',$2,$3, now() + interval '9 minutes') RETURNING id`, [ctx.seal.hash + BK, ['04'.repeat(28), '05'.repeat(28)], '04'.repeat(28)]);
    expect((await app.inject({ url: `/v1/cosign?for=${'05'.repeat(28)}` })).json().items).toHaveLength(1);
    const outsider = await token('02'.repeat(28), 'Manufacturer', ORG);
    expect((await app.inject({ method: 'POST', url: `/v1/cosign/${c.id}/witness`, headers: { authorization: `Bearer ${outsider}` },
      payload: { witnessCbor: 'a0' } })).statusCode).toBe(403);
    const first = await app.inject({ method: 'POST', url: `/v1/cosign/${c.id}/witness`, headers: { authorization: `Bearer ${t4}` }, payload: { witnessCbor: 'a0' } });
    expect(first.json()).toEqual({ status: 'collecting', have: 1, need: 2 });
  });
  it('per-unit serials: proof is checkable against the anchored doc hash; clones and re-dispensing are flagged', async () => {
    const { scratchCommitOf, unitLeaf, verifyUnitProof, sha256Hex, enc } = await import('../../../packages/shared/src/index.js');
    const tm = await token('02'.repeat(28), 'Manufacturer', ORG);
    const units = ['SN0000001', 'SN0000002', 'SN0000003'].map((serial, i) => ({ serial, scratchCommit: scratchCommitOf(serial, `K7QM2X9PTRV${i}`) }));
    const up = (await app.inject({ method: 'POST', url: '/v1/units', headers: { authorization: `Bearer ${tm}` }, payload: { batchKey: BK, units } })).json();
    expect(sha256Hex(enc(up.doc))).toBe(up.docHash);
    const p = (await app.inject({ url: `/v1/units/${BK}/proof?serial=SN0000002` })).json();
    expect(verifyUnitProof(unitLeaf('SN0000002', p.scratchCommit), p.proof, JSON.parse(p.doc).unitRoot)).toBe(true);
    expect((await app.inject({ url: `/v1/units/${BK}/proof?serial=SN9999999` })).json().member).toBe(false);
    const scan = (body: object) => app.inject({ method: 'POST', url: '/v1/units/scan', payload: { batchKey: BK, serial: 'SN0000002', ...body } });
    await scan({ districtCode: 'CO' });
    expect((await scan({ districtCode: 'JA' })).json().warnings).toContain('MULTI_DISTRICT');
    expect((await scan({ dispensed: { scratchCode: 'WRONGCODE000' } })).json().warnings).toContain('SCRATCH_CODE_WRONG');
    expect((await scan({ dispensed: { scratchCode: 'K7QM2X9PTRV1' } })).json().dispensedOk).toBe(true);
    expect((await scan({})).json().warnings).toContain('ALREADY_DISPENSED');
    const stored = JSON.stringify(await q(`SELECT doc FROM unit_sets WHERE batch_key=$1 UNION ALL
      SELECT serial_hash FROM unit_leaves WHERE batch_key=$1 UNION ALL SELECT serial_hash FROM unit_scans WHERE batch_key=$1`, [BK]));
    expect(stored).not.toContain('SN0000002');
    expect(stored).not.toContain('K7QM2X9PTRV1');
    expect(p).toMatchObject({ member: true, docHash: up.docHash, scratchCommit: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(p.proof.index).toBe(1);
    expect(p.proof.siblings.length).toBeGreaterThan(0);
    expect(p.proof.siblings[0]).toEqual({ hash: expect.stringMatching(/^[0-9a-f]{64}$/), left: expect.any(Boolean) });
    const [before] = await q(`SELECT colour, colour_rule FROM batches WHERE batch_key=$1`, [BK]);
    const flagged = (await scan({ districtCode: 'KY' })).json();
    expect(flagged.warnings).toEqual(expect.arrayContaining(['MULTI_DISTRICT', 'ALREADY_DISPENSED']));
    expect((await q(`SELECT colour, colour_rule FROM batches WHERE batch_key=$1`, [BK]))[0]).toEqual(before);
    expect((await app.inject({ url: `/v1/units/${BK}/proof?serial=SN12` })).statusCode).toBe(400);
    const codes: number[] = [];
    for (let i = 0; i < 31; i++) {
      codes.push((await app.inject({ method: 'POST', url: '/v1/units/scan', remoteAddress: '10.47.47.47', payload: { batchKey: BK, serial: 'SN0000003' } })).statusCode);
    }
    expect(codes[0]).toBe(200);
    expect(codes[29]).toBe(200);
    expect(codes[30]).toBe(429);
  });
  it('key-activity: the organisation is notified of every entry signed with its keys', async () => {
    const { notifyKeyActivity } = await import('../src/workers/keyActivity.js');
    await notifyKeyActivity(async () => undefined);                        // move the cursor past old rows
    await q(`INSERT INTO org_notifications(org_id, webhook_url) VALUES ($1,'https://org.example/hook')`, [ORG]);
    const [b] = await q(`SELECT id FROM batches WHERE batch_key=$1`, [BK]);
    const n = (await q(`SELECT count(*)::int AS n FROM batch_entries WHERE batch_id=$1`, [b.id]))[0].n;
    await q(`INSERT INTO batch_entries VALUES ($1,$2,'ManufacturerAttest',$3,$4,NULL,now(),'t9')`, [b.id, n, '02'.repeat(28),
      JSON.stringify({ type: 'ManufacturerAttest', signer: '02'.repeat(28), docHash: '00'.repeat(32) })]);
    const sent: any[] = [];
    expect(await notifyKeyActivity(async (url, body) => { sent.push({ url, body }); })).toBe(1);
    expect(sent[0]).toMatchObject({ url: 'https://org.example/hook', body: { kind: 'KEY_USED', signerVkh: '02'.repeat(28), txHash: 't9' } });
  });
  it('rejects a mainnet address and returns a five-minute Preprod login challenge', async () => {
    const mainnet = await app.inject({ method: 'POST', url: '/v1/auth/challenge', payload: { address: 'addr1qqexample' } });
    expect(mainnet.statusCode).toBe(400);
    expect(mainnet.json().error.code).toBe('VALIDATION');
    const address = 'addr_test1qqexample';
    const ok = await app.inject({ method: 'POST', url: '/v1/auth/challenge', payload: { address } });
    expect(ok.statusCode).toBe(200);
    const body = ok.json();
    expect(body.nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(body.message.split('\n')).toEqual(['MedSeal LK login', `nonce: ${body.nonce}`, `address: ${address}`, 'This does not move funds.']);
    const left = Date.parse(body.expiresAt) - Date.now();
    expect(left).toBeGreaterThan(4 * 60_000);
    expect(left).toBeLessThan(6 * 60_000);
    const [row] = await q(`SELECT address FROM auth_challenges WHERE nonce=$1`, [body.nonce]);
    expect(row.address).toBe(address);
  });
  it('integrity endpoint reports the audit chain and open incidents', async () => {
    const i = (await app.inject({ url: '/v1/integrity' })).json();
    expect(i.audit).toEqual(expect.objectContaining({ ok: true, brokenAt: null }));
    expect(i.audit.head).toMatch(/^[0-9a-f]{64}$/);
    expect(typeof i.audit.seq).toBe('number');
    expect(i.batches).toEqual(expect.objectContaining({
      verified: expect.any(Number), mismatch: expect.any(Number), unchecked: expect.any(Number),
    }));
    expect(i).toHaveProperty('lastAnchor');
    expect(i.openIncidents.length).toBeGreaterThan(0);
    expect(i.openIncidents[0]).toEqual(expect.objectContaining({
      kind: expect.any(String), action: expect.any(String), detected_at: expect.any(String),
    }));
    expect(i.openIncidents.some((x: { kind: string }) => x.kind === 'COLOUR_MISMATCH')).toBe(true);
    expect(i.openIncidents.some((x: { kind: string }) => x.kind === 'MISSING_IN_DB')).toBe(false);
  });
  it('a database row missing on chain is MISSING_ON_CHAIN and the webhook names that kind', async () => {
    const { serializeData, scriptAddress, serializeAddressObj } = await import('@meshsdk/core');
    const { registryDatumData, REGISTRY_TOKEN_HEX } = await import('../../../packages/sdk-cardano/src/index.js');
    const { loadRegistry } = await import('../src/repo.js');
    const { reconcileBatch } = await import('../src/workers/reconcile.js');
    const { env } = await import('../src/env.js');
    const { ctx } = await import('../src/chain.js');
    const ghost = '12'.repeat(32);
    const [row] = await q(`INSERT INTO batches(policy_id,batch_key,mint_tx_hash,gtin,batch_no,claimed_mfr_org,quantity,expiry,importer_vkh,
        utxo_tx_hash,utxo_index,lovelace,colour,colour_rule,colour_reasons,created_at)
      VALUES ($1,$2,'m-ghost','00000000000000','GHOST1',$3,1,now()+interval '1 year',$4,'u-ghost',0,3000000,'GREEN','G','[]',now()) RETURNING *`,
      [ctx.seal.hash, ghost, ORG, '01'.repeat(28)]);
    const regDatum = serializeData(registryDatumData(await loadRegistry()), 'JSON');
    const addr = serializeAddressObj(scriptAddress(ctx.registry.hash), 0);
    const regUtxo = { txHash: '33'.repeat(32), outputIndex: 0, address: addr, datumCbor: regDatum, datumHash: null,
      assets: [{ unit: 'lovelace', quantity: '3000000' }, { unit: ctx.registry.hash + REGISTRY_TOKEN_HEX, quantity: '1' }] };
    const fake = (name: string) => ({ name, tip: async () => ({ slot: 1, hash: 'h', timeMs: Date.now() - 5000 }),
      assetUtxos: async (p: string) => (p === ctx.registry.hash ? [regUtxo] : []) });
    const prev = env.ALERT_WEBHOOK_URL;
    env.ALERT_WEBHOOK_URL = 'http://127.0.0.1:9/hook';
    const calls: { kind?: string; action?: string; source?: string }[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
      calls.push(JSON.parse(String(init?.body ?? '{}')));
      return new Response('ok');
    }) as typeof fetch;
    try {
      const r = await reconcileBatch(row, [fake('koios'), fake('own-node')]);
      expect(r.status).toBe('mismatch');
    } finally {
      globalThis.fetch = real;
      env.ALERT_WEBHOOK_URL = prev;
    }
    const [inc] = await q(`SELECT kind, action FROM integrity_incidents WHERE asset_id=$1 ORDER BY id DESC LIMIT 1`, [row.asset_id]);
    expect(inc).toEqual({ kind: 'MISSING_ON_CHAIN', action: 'alert-only' });
    expect(calls[0]).toMatchObject({ source: 'medseal-reconcile', kind: 'MISSING_ON_CHAIN', action: 'alert-only' });
    await q(`DELETE FROM batches WHERE id=$1`, [row.id]);
  });
  it('mint and append stay unsigned: empty registry is 503, bad inputs never reach the builder', async () => {
    const { ctx } = await import('../src/chain.js');
    const auth = { authorization: `Bearer ${await token('01'.repeat(28), 'Importer', 'dd'.repeat(32))}` };
    const wallet = { changeAddress: 'addr_test1qq', utxos: [{}], collateral: [{}] };
    const future = '2099-01-01T00:00:00.000Z';
    const mintBody = { gtin: '08901234567890', batchNo: 'IG2310A', claimedMfrOrg: ORG, quantity: 10, expiry: future, wallet };
    const saved = await q(`SELECT * FROM registry_versions`);
    await q(`ALTER TABLE signers DROP CONSTRAINT signers_added_in_nonce_fkey`);
    await q(`DELETE FROM registry_versions`);
    try {
      const mint = await app.inject({ method: 'POST', url: '/v1/tx/mint-batch', headers: auth, payload: mintBody });
      expect(mint.statusCode).toBe(503);
      expect(mint.json().error.code).toBe('REGISTRY_NOT_SYNCED');
      const mfr = { authorization: `Bearer ${await token('02'.repeat(28), 'Manufacturer', ORG)}` };
      const append = await app.inject({ method: 'POST', url: '/v1/tx/append', headers: mfr,
        payload: { assetId: ctx.seal.hash + BK, entry: { type: 'ManufacturerAttest', docHash: '00'.repeat(32) }, wallet } });
      expect(append.statusCode).toBe(503);
      expect(append.json().error.code).toBe('REGISTRY_NOT_SYNCED');
    } finally {
      for (const r of saved) {
        await q(`INSERT INTO registry_versions(nonce,tx_hash,output_index,governors,threshold,relayer_threshold,midnight_contract,action,datum_cbor,slot,block_time)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [r.nonce, r.tx_hash, r.output_index, r.governors, r.threshold, r.relayer_threshold, r.midnight_contract,
            r.action == null ? null : JSON.stringify(r.action), r.datum_cbor, r.slot, r.block_time]);
      }
      await q(`ALTER TABLE signers ADD CONSTRAINT signers_added_in_nonce_fkey FOREIGN KEY (added_in_nonce) REFERENCES registry_versions(nonce)`);
    }
    expect((await app.inject({ method: 'POST', url: '/v1/tx/mint-batch', headers: auth, payload: { ...mintBody, gtin: '08901234567893' } })).json().error.code).toBe('GTIN_INVALID');
    expect((await app.inject({ method: 'POST', url: '/v1/tx/mint-batch', headers: auth, payload: { ...mintBody, expiry: '2020-01-01T00:00:00.000Z' } })).json().error.code).toBe('EXPIRY_PAST');
    expect((await app.inject({ method: 'POST', url: '/v1/tx/mint-batch', headers: auth, payload: { ...mintBody, claimedMfrOrg: '11'.repeat(32) } })).json().error.code).toBe('MFR_UNKNOWN');
    expect((await app.inject({ method: 'POST', url: '/v1/tx/mint-batch', headers: auth, payload: mintBody })).json().error.code).toBe('BATCH_EXISTS');
    const reg = { authorization: `Bearer ${await token('04'.repeat(28), 'Regulator', 'ee'.repeat(32))}` };
    const clear = await app.inject({ method: 'POST', url: '/v1/tx/append', headers: reg, payload: {
      assetId: ctx.seal.hash + BK, wallet,
      entry: { type: 'Decision', docHash: '00'.repeat(32), decision: { kind: 'ClearAlert', entryIndex: 0 } },
    } });
    expect(clear.statusCode).toBe(400);
    expect(clear.json().error.code).toBe('NEEDS_COSIGN');
    const rejected = await app.inject({ method: 'POST', url: '/v1/tx/submit', payload: { signedTx: '00' } });
    expect(rejected.statusCode).toBe(400);
    expect(rejected.json().error.code).toBe('TX_REJECTED');
  });
  it('a second record for the same batch key is RED R0 with the guide field names', async () => {
    const { ctx } = await import('../src/chain.js');
    const [orig] = await q(`SELECT * FROM batches WHERE batch_key=$1 ORDER BY id LIMIT 1`, [BK]);
    await q(`INSERT INTO batches(policy_id,batch_key,mint_tx_hash,gtin,batch_no,claimed_mfr_org,quantity,expiry,importer_vkh,
        utxo_tx_hash,utxo_index,lovelace,colour,colour_rule,colour_reasons,created_at)
      VALUES ($1,$2,'m-dup',$3,$4,$5,$6,$7,$8,'u-dup',0,3000000,'GREY','U','[]',$9)`,
      [orig.policy_id, BK, orig.gtin, orig.batch_no, orig.claimed_mfr_org, orig.quantity, orig.expiry, orig.importer_vkh, orig.created_at]);
    try {
      const assetId = `${ctx.seal.hash}${BK}`;
      const v = (await app.inject({ url: `/v1/batches/${assetId}` })).json();
      expect(v).toMatchObject({
        assetId, batchKey: BK, gtin: '08901234567890', batchNo: 'IG2310A', claimedMfrOrg: ORG,
        importerVkh: orig.importer_vkh, quantity: orig.quantity, colour: 'RED', rule: 'R0', duplicateCount: 2,
        conflictingRecords: ['m1', 'm-dup'],
      });
      expect([null, 'Demo Pharma One (fictional)']).toContain(v.claimedMfrName);
      expect(v.reasons[0]).toMatchObject({ rule: 'R0', code: 'CONFLICTING_RECORDS' });
      expect(v.proof.utxo).toEqual({ txHash: orig.utxo_tx_hash, outputIndex: orig.utxo_index });
      expect(v.proof).toHaveProperty('datumHash');
      expect(v.proof.explorer.mint).toMatch(/^https:\/\/preprod\.cardanoscan\.io\/transaction\//);
      expect(v.midnight.source).toBe('server-reported');
      expect(Array.isArray(v.entries)).toBe(true);
      const looked = (await app.inject({ url: '/v1/batches/lookup?gtin=08901234567890&batchNo=ig2310a' })).json();
      expect(looked.items).toHaveLength(2);
      expect(looked.items.every((i: { colour: string; rule: string }) => i.colour === 'RED' && i.rule === 'R0')).toBe(true);
      const listed = (await app.inject({ url: '/v1/batches?gtin=08901234567890' })).json();
      expect(listed.items.every((i: { colour: string; rule: string }) => i.colour === 'RED' && i.rule === 'R0')).toBe(true);
    } finally {
      await q(`DELETE FROM batches WHERE mint_tx_hash='m-dup'`);
    }
  });
  it('unknown document is DOC_NOT_FOUND; midnight counts and stats use the guide fields', async () => {
    const missing = await app.inject({ url: `/v1/documents/${'ab'.repeat(32)}` });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error.code).toBe('DOC_NOT_FOUND');
    expect((await app.inject({ url: '/v1/documents/xyz' })).statusCode).toBe(400);
    const key = 'cd'.repeat(32);
    const empty = (await app.inject({ url: `/v1/midnight/batches/${key}` })).json();
    expect(empty).toEqual({ batchKey: key, reportCount: 0, hospitalCount: 0, source: 'server-reported', alert: null });
    await q(`INSERT INTO midnight_counts(batch_key,report_count,hospital_count) VALUES ($1,4,3)`, [key]);
    await q(`INSERT INTO midnight_alerts(batch_key,alert_seq,hospital_count,report_count,midnight_tx_hash,block_height)
      VALUES ($1,1,3,4,$2,10)`, [key, 'ee'.repeat(32)]);
    const filled = (await app.inject({ url: `/v1/midnight/batches/${key}` })).json();
    expect(filled).toMatchObject({ reportCount: 4, hospitalCount: 3, source: 'server-reported',
      alert: { alertSeq: 1, midnightTxHash: 'ee'.repeat(32) } });
    const stats = (await app.inject({ url: '/v1/stats/summary' })).json();
    expect(stats).toEqual(expect.objectContaining({ batches: expect.any(Number), red: expect.any(Number), amber: expect.any(Number),
      green: expect.any(Number), waivers: expect.any(Number), lab_fails: expect.any(Number), alerts: expect.any(Number),
      midnight_alerts: expect.any(Number), watchdogOk: expect.any(Boolean) }));
    const history = (await app.inject({ url: '/v1/registry/history' })).json();
    expect(history.items[0]).toEqual(expect.objectContaining({ nonce: expect.any(Number), tx_hash: expect.any(String),
      threshold: expect.any(Number), relayer_threshold: expect.any(Number) }));
    expect(history.items[0]).toHaveProperty('action');
    expect(history.items[0]).toHaveProperty('block_time');
    const waivers = (await app.inject({ url: '/v1/stats/waivers-monthly' })).json();
    expect(waivers.items[0]).toEqual(expect.objectContaining({ month: expect.stringMatching(/^\d{4}-\d{2}$/), waiver: expect.any(Number), registered: expect.any(Number) }));
    const alerts = (await app.inject({ url: '/v1/alerts?status=all' })).json();
    expect(Array.isArray(alerts.items)).toBe(true);
    const orgs = (await app.inject({ url: '/v1/organisations' })).json();
    expect(Array.isArray(orgs.items)).toBe(true);
    if (orgs.items.length > 0) expect(orgs.items[0]).toEqual(expect.objectContaining({ org_id: expect.any(String), display_name: expect.any(String) }));
  });
  it('anomaly review does not store the note, and a capped scan stays 200', async () => {
    const { ctx } = await import('../src/chain.js');
    const missing = await app.inject({ url: `/v1/ai/risk/${'ab'.repeat(32)}` });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error.code).toBe('NO_SCORE');
    const manifest = (await app.inject({ url: '/v1/ai/models/report-structurer' })).json();
    expect(manifest.id).toBe('medseal-report-structurer-1');
    expect(manifest.network).toMatch(/report text never leaves the device/);
    const [a] = await q(`INSERT INTO ai_anomalies(kind,batch_key,score,details,model_version) VALUES ('scan_spike',$1,0.91,'{}','iso-forest-1.0') RETURNING id`, [BK]);
    const reg = { authorization: `Bearer ${await token('04'.repeat(28), 'Regulator', 'ee'.repeat(32))}` };
    const note = 'regulator note must not be stored';
    const review = await app.inject({ method: 'POST', url: `/v1/ai/anomalies/${a.id}/review`, headers: reg, payload: { status: 'acknowledged', note } });
    expect(review.statusCode).toBe(200);
    expect(review.json()).toMatchObject({ status: 'acknowledged', next: null });
    expect(JSON.stringify(review.json())).not.toContain(note);
    const [row] = await q(`SELECT status, reviewed_by, reviewed_at FROM ai_anomalies WHERE id=$1`, [a.id]);
    expect(row).toMatchObject({ status: 'acknowledged', reviewed_by: '04'.repeat(28) });
    expect(row.reviewed_at).toBeTruthy();
    expect(JSON.stringify(row)).not.toContain(note);
    const listed = (await app.inject({ url: '/v1/ai/anomalies?status=acknowledged', headers: reg })).json();
    expect(listed.items.some((i: { id: string | number }) => String(i.id) === String(a.id))).toBe(true);
    expect(JSON.stringify(listed)).not.toContain(note);
    const tooLong = await app.inject({ method: 'POST', url: `/v1/ai/anomalies/${a.id}/review`, headers: reg, payload: { status: 'dismissed', note: 'n'.repeat(501) } });
    expect(tooLong.statusCode).toBe(400);
    expect(tooLong.json().error.code).toBe('VALIDATION');
    const mfr = { authorization: `Bearer ${await token('02'.repeat(28), 'Manufacturer', ORG)}` };
    const dispute = await app.inject({ method: 'POST', url: '/v1/manufacturer/disputes', headers: mfr, payload: {
      assetId: ctx.seal.hash + BK, statement: 'We did not make this batch', address: 'addr_test1qq', sig_cose: 'ab', key: '00',
    } });
    expect(dispute.statusCode).toBe(400);
    expect(dispute.json().error.code).toBe('BAD_SIGNATURE');
    const send = () => app.inject({ method: 'POST', url: '/v1/scan-events', remoteAddress: '10.8.8.8', payload: { batchKey: 'ee'.repeat(32), resultColour: 'GREY', districtCode: 'KY' } });
    const codes: number[] = [];
    const stored: boolean[] = [];
    for (let i = 0; i < 6; i++) { const r = await send(); codes.push(r.statusCode); stored.push(r.json().stored); }
    expect(codes.every((c) => c === 200)).toBe(true);
    expect(stored.filter(Boolean)).toHaveLength(5);
    expect(stored[5]).toBe(false);
  });
  it('governance proposals use the 2-of-3 status names', async () => {
    const { SignJWT } = await import('jose');
    const { DEFAULT_CONFIG } = await import('../../../packages/shared/src/index.js');
    expect(DEFAULT_CONFIG.newSignerGraceHours).toBe(24);
    const gov = 'aa'.repeat(28);
    const gtok = await new SignJWT({}).setProtectedHeader({ alg: 'HS256' }).setAudience('medseal-governance')
      .setSubject(gov).setIssuedAt().setExpirationTime('5m').sign(new TextEncoder().encode('x'.repeat(40)));
    const headers = { authorization: `Bearer ${gtok}` };
    const action = { kind: 'UpdateConfig', relayerThreshold: 2, midnightContract: 'cc'.repeat(32) };
    const wallet = { changeAddress: 'addr_test1qq', utxos: [{}], collateral: [{}] };
    const below = await app.inject({ method: 'POST', url: '/v1/governance/proposals', headers, payload: { action, signingGovernors: [gov], wallet } });
    expect(below.statusCode).toBe(400);
    expect(below.json().error.code).toBe('BELOW_THRESHOLD');
    const stranger = await app.inject({ method: 'POST', url: '/v1/governance/proposals', headers, payload: { action, signingGovernors: [gov, 'ff'.repeat(28)], wallet } });
    expect(stranger.json().error.code).toBe('NOT_GOVERNOR');
    const closed = await app.inject({ method: 'POST', url: '/v1/governance/proposals/999999/witnesses', headers, payload: { witnessCbor: 'a0' } });
    expect(closed.statusCode).toBe(409);
    expect(closed.json().error.code).toBe('PROPOSAL_CLOSED');
    const names = ['collecting', 'ready', 'submitted', 'confirmed', 'expired', 'cancelled'] as const;
    const ids: Record<string, string> = {};
    for (const status of names) {
      const [row] = await q(`INSERT INTO governance_proposals(action, base_nonce, unsigned_tx, required_signers, status, created_by, expires_at)
        VALUES ($1,0,'00',$2,$3::proposal_status,$4, now() + interval '5 minutes') RETURNING id`, [JSON.stringify(action), [gov], status, gov]);
      ids[status] = String(row.id);
    }
    const [stale] = await q(`INSERT INTO governance_proposals(action, base_nonce, unsigned_tx, required_signers, status, created_by, expires_at)
      VALUES ($1,0,'00',$2,'collecting',$3, now() - interval '1 minute') RETURNING id`, [JSON.stringify(action), [gov], gov]);
    const listed = (await app.inject({ url: '/v1/governance/proposals' })).json();
    for (const status of names) {
      const item = listed.items.find((i: { id: string | number }) => String(i.id) === ids[status]);
      expect(item.status).toBe(status);
    }
    const aged = listed.items.find((i: { id: string | number }) => String(i.id) === String(stale.id));
    expect(aged.status).toBe('expired');
    const again = await app.inject({ method: 'POST', url: `/v1/governance/proposals/${stale.id}/witnesses`, headers, payload: { witnessCbor: 'a0' } });
    expect(again.json().error.code).toBe('PROPOSAL_CLOSED');
  });
  it('co-sign expires in 9 minutes and the list query is named for', async () => {
    const { ctx } = await import('../src/chain.js');
    const { COSIGN_EXPIRY, COSIGN_NOTE } = await import('../src/routes/cosign.js');
    expect(COSIGN_EXPIRY).toBe('9 minutes');
    expect(COSIGN_NOTE).toMatch(/10 minutes/);
    const a = '04'.repeat(28);
    const b = '05'.repeat(28);
    const ta = await token(a, 'Regulator', 'ee'.repeat(32));
    const headers = { authorization: `Bearer ${ta}` };
    const wallet = { changeAddress: 'addr_test1qq', utxos: [{}], collateral: [{}] };
    const body = { assetId: ctx.seal.hash + BK, decision: { kind: 'ClearFail', entryIndex: 0 }, docHash: '00'.repeat(32), coSigner: a, wallet };
    expect((await app.inject({ method: 'POST', url: '/v1/cosign', headers, payload: body })).json().error.code).toBe('SAME_SIGNER');
    expect((await app.inject({ method: 'POST', url: '/v1/cosign', headers, payload: { ...body, coSigner: '02'.repeat(28) } })).json().error.code).toBe('COSIGNER_NOT_REGULATOR');
    expect((await app.inject({ url: '/v1/cosign' })).statusCode).toBe(400);
    expect((await app.inject({ url: `/v1/cosign?vkh=${b}` })).json().error.code).toBe('VALIDATION');
    const [open] = await q(`INSERT INTO cosign_requests(asset_id, entry, unsigned_tx, required_signers, created_by, expires_at)
      VALUES ($1,'{}','84',$2,$3, now() + $4::interval) RETURNING id, created_at, expires_at`, [ctx.seal.hash + BK, [a, b], a, COSIGN_EXPIRY]);
    const minutes = (new Date(open.expires_at).getTime() - new Date(open.created_at).getTime()) / 60_000;
    expect(minutes).toBeGreaterThan(8.9);
    expect(minutes).toBeLessThan(9.1);
    expect((await app.inject({ url: `/v1/cosign?for=${b}` })).json().items.some((i: { id: string | number }) => String(i.id) === String(open.id))).toBe(true);
    const [old] = await q(`INSERT INTO cosign_requests(asset_id, entry, unsigned_tx, required_signers, created_by, expires_at)
      VALUES ($1,'{}','84',$2,$3, now() - interval '1 minute') RETURNING id`, [ctx.seal.hash + BK, [a, b], a]);
    const expired = await app.inject({ method: 'POST', url: `/v1/cosign/${old.id}/witness`, headers, payload: { witnessCbor: 'a0' } });
    expect(expired.statusCode).toBe(409);
    expect(expired.json().error.code).toBe('COSIGN_CLOSED');
    const [done] = await q(`INSERT INTO cosign_requests(asset_id, entry, unsigned_tx, required_signers, status, created_by, expires_at)
      VALUES ($1,'{}','84',$2,'submitted',$3, now() + interval '9 minutes') RETURNING id`, [ctx.seal.hash + BK, [a, b], a]);
    expect((await app.inject({ method: 'POST', url: `/v1/cosign/${done.id}/witness`, headers, payload: { witnessCbor: 'a0' } })).json().error.code).toBe('COSIGN_CLOSED');
  });
});
