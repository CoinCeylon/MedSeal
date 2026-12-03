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
  it('integrity endpoint reports the audit chain and open incidents', async () => {
    const i = (await app.inject({ url: '/v1/integrity' })).json();
    expect(i.audit.ok).toBe(true);
    expect(i.openIncidents.length).toBeGreaterThan(0);
  });
});
