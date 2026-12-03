// SPDX-License-Identifier: Apache-2.0
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Sim, assertNotInPublicState, expectRejects } from './sim.js';
import { Contract, ledger, pureCircuits } from '../managed/reports/contract/index.js';
import { witnesses, clinicianState, registrarState } from '../src/witnesses.js';

const b32 = () => new Uint8Array(randomBytes(32));
const REG_SK = b32();
const BATCH = b32();
const H = [b32(), b32(), b32()];               // hospital secrets
const C = [b32(), b32(), b32(), b32()];        // clinician secrets

async function deploy() {
  const sim = await Sim.deploy({
    contract: new Contract(witnesses),
    ledger,
    privateState: registrarState(REG_SK),
    args: [pureCircuits.pkOf(REG_SK), 3n],
  });
  await registerHospitals(sim);
  return sim;
}
async function registerHospitals(sim: any, hs: Uint8Array[] = H) {
  sim.privateState = registrarState(REG_SK);
  for (const h of hs) await sim.call('registerHospital', pureCircuits.hospitalCommitment(h));
}
async function enrol(sim: any, csk: Uint8Array, hsk: Uint8Array) {
  sim.privateState = registrarState(REG_SK);
  await sim.call('enrol', pureCircuits.leafOf(pureCircuits.pkOf(csk), hsk));
}
async function report(sim: any, csk: Uint8Array, hsk: Uint8Array, cat = 1n) {
  sim.privateState = clinicianState(csk, hsk, null);
  return sim.call('submitReport', BATCH, cat);
}

describe('MedSeal reports contract', () => {
  it('only the registrar can enrol', async () => {
    const sim = await deploy();
    sim.privateState = registrarState(b32());
    await expectRejects(() => sim.call('enrol', b32()), 'not registrar');
  });

  it('rejects reports from non-enrolled clinicians', async () => {
    const sim = await deploy();
    await enrol(sim, C[0], H[0]);
    await expectRejects(() => report(sim, C[1], H[1]), 'credential not found');
  });

  it('one report per clinician per batch', async () => {
    const sim = await deploy();
    await enrol(sim, C[0], H[0]);
    await report(sim, C[0], H[0]);
    await expectRejects(() => report(sim, C[0], H[0]), 'already reported this batch');
  });

  it('two clinicians of the same hospital count as one hospital', async () => {
    const sim = await deploy();
    await enrol(sim, C[0], H[0]);
    await enrol(sim, C[1], H[0]);
    await report(sim, C[0], H[0]);
    const { ledger: l } = await report(sim, C[1], H[0]);
    expect(l.reportCount.lookup(BATCH).read()).toBe(2n);
    expect(l.hospitalCount.lookup(BATCH).read()).toBe(1n);
    expect(l.alerts.member(BATCH)).toBe(false);
  });

  it('three distinct hospitals raise exactly one alert', async () => {
    const sim = await deploy();
    for (let i = 0; i < 3; i++) await enrol(sim, C[i], H[i]);
    await enrol(sim, C[3], H[0]);
    await report(sim, C[0], H[0]);
    await report(sim, C[1], H[1]);
    let { ledger: l } = await report(sim, C[2], H[2], 4n);
    expect(l.hospitalCount.lookup(BATCH).read()).toBe(3n);
    expect(l.alerts.member(BATCH)).toBe(true);
    expect(l.alerts.lookup(BATCH)).toBe(1n);
    ({ ledger: l } = await report(sim, C[3], H[0]));
    expect(l.alertSeqCounter).toBe(1n);            // no second alert
    expect(l.reportCount.lookup(BATCH).read()).toBe(4n);
    expect(l.categoryCount.lookup(pureCircuits.categoryKey(BATCH, 4n)).read()).toBe(1n);
    assertNotInPublicState(l, { c0: C[0], c1: C[1], c2: C[2], h0: H[0], h1: H[1], h2: H[2] });
  });

  it('an invented hospital secret is rejected (no Sybil hospitals)', async () => {
    const sim = await deploy();
    const fake = b32();
    await enrol(sim, C[0], fake);                  // registrar cannot tell: it only sees a hash
    await expectRejects(() => report(sim, C[0], fake), 'hospital not found');
  });

  it('only the registrar can register hospitals, and it never sees hsk', async () => {
    const sim = await deploy();
    sim.privateState = registrarState(b32());
    await expectRejects(() => sim.call('registerHospital', b32()), 'not registrar');
    const { ledger: l } = await report(await (async () => { await enrol(sim, C[0], H[0]); return sim; })(), C[0], H[0]);
    assertNotInPublicState(l, { h0: H[0] });
  });

  it('rejects an invalid category', async () => {
    const sim = await deploy();
    await enrol(sim, C[0], H[0]);
    await expectRejects(() => report(sim, C[0], H[0], 9n), 'bad category');
  });
});
