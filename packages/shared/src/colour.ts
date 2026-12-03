// @medseal/shared - the ONE colour engine used by API, scanner (online + offline) and dashboard.
// SPDX-License-Identifier: Apache-2.0
// Rules are evaluated in order; the first match decides the colour. All RED rules are
// checked first so the reasons list is complete. AI advice can only turn GREEN into AMBER.
import type { BatchDatum, Colour, Entry, RegistryDatum, SignerEntry, TimedEntry } from './types.js';

export type RuleId = 'R0' | 'R1' | 'R2' | 'R3' | 'R4' | 'A1' | 'A2' | 'A3' | 'A4' | 'A5' | 'G' | 'U';

export interface Reason { rule: RuleId; colour: Colour; code: string; message: string; entryIndex?: number }

export interface ColourInput {
  batch: BatchDatum;
  registry: RegistryDatum;
  /** number of on-chain records with this batch_key (indexer count) */
  duplicateCount: number;
  now: number;
  /** optional AI advisory (never changes on-chain facts) */
  ai?: { risk: number; modelVersion: string; topFactors: string[] } | null;
  config?: Partial<ColourConfig>;
}

export interface ColourConfig {
  waiverStaysAmberAfterPass: boolean;   // policy choice A2
  aiAmberThreshold: number;             // A4: risk >= this turns GREEN into AMBER
  aiEnabled: boolean;
  /** A5: entries signed within this many hours of the signer's activeFrom are AMBER (stolen/phished new key window) */
  newSignerGraceHours: number;
  /** R3: the PASS that lets a FAIL be cleared must come from a lab of a DIFFERENT organisation (mirrors the validator) */
  independentRetest: boolean;
}
export const DEFAULT_CONFIG: ColourConfig = {
  waiverStaysAmberAfterPass: true, aiAmberThreshold: 0.8, aiEnabled: true, newSignerGraceHours: 24, independentRetest: true,
};

export interface ColourResult { colour: Colour; rule: RuleId; reasons: Reason[]; missing: string[] }

const signerOf = (e: Entry) => ('signer' in e ? e.signer : null);
const findSigner = (reg: RegistryDatum, vkh: string) => reg.signers.find((s) => s.vkh === vkh) ?? null;
const activeAt = (s: SignerEntry, t: number) => s.activeFrom <= t && (s.revokedAt === null || t < s.revokedAt);

export function computeColour(input: ColourInput): ColourResult {
  const cfg = { ...DEFAULT_CONFIG, ...input.config };
  const { batch, registry, now } = input;
  const E = batch.entries;
  const reasons: Reason[] = [];
  const idx = (pred: (te: TimedEntry) => boolean) => E.map((te, i) => (pred(te) ? i : -1)).filter((i) => i >= 0);

  // R0 duplicate records
  if (input.duplicateCount > 1)
    reasons.push({ rule: 'R0', colour: 'RED', code: 'CONFLICTING_RECORDS', message: 'Conflicting records: do not use' });

  // R1 active alert / withhold / recall
  for (const i of idx((te) => te.entry.type === 'Alert')) {
    const cleared = E.some((te, j) => j > i && te.entry.type === 'Decision' &&
      te.entry.decision.kind === 'ClearAlert' && te.entry.decision.entryIndex === i);
    if (!cleared) reasons.push({ rule: 'R1', colour: 'RED', code: 'SAFETY_ALERT', entryIndex: i,
      message: 'Safety alert: reports from 3 or more hospitals' });
  }
  for (const i of idx((te) => te.entry.type === 'Decision' && (te.entry.decision.kind === 'Withhold' || te.entry.decision.kind === 'Recall'))) {
    const k = (E[i].entry as Extract<Entry, { type: 'Decision' }>).decision.kind;
    reasons.push({ rule: 'R1', colour: 'RED', code: k === 'Recall' ? 'RECALLED' : 'WITHHELD', entryIndex: i,
      message: k === 'Recall' ? 'Recalled by the regulator' : 'Withheld by the regulator' });
  }

  // R2 manufacturer confirmation (validator already enforces org match; re-checked here)
  const mfrOk = E.some((te) => {
    if (te.entry.type !== 'ManufacturerAttest') return false;
    const s = findSigner(registry, te.entry.signer);
    return !!s && s.role === 'Manufacturer' && s.orgId === batch.claimedMfrOrg && activeAt(s, te.at);
  });
  if (!mfrOk) reasons.push({ rule: 'R2', colour: 'RED', code: 'NO_MANUFACTURER',
    message: 'Manufacturer has not confirmed this batch exists' });

  // R3 sticky FAIL: needs a later PASS AND a later ClearFail pointing at it
  for (const i of idx((te) => te.entry.type === 'LabResult' && te.entry.outcome === 'Fail')) {
    const failOrg = findSigner(registry, (E[i].entry as Extract<Entry, { type: 'LabResult' }>).signer)?.orgId ?? '';
    const laterPass = E.some((te, j) => j > i && te.entry.type === 'LabResult' && te.entry.outcome === 'Pass' &&
      (!cfg.independentRetest || (findSigner(registry, te.entry.signer)?.orgId ?? '') !== failOrg));
    const cleared = E.some((te, j) => j > i && te.entry.type === 'Decision' &&
      te.entry.decision.kind === 'ClearFail' && te.entry.decision.entryIndex === i);
    if (!(laterPass && cleared)) reasons.push({ rule: 'R3', colour: 'RED', code: 'LAB_FAIL', entryIndex: i,
      message: 'Failed quality test' });
  }

  // R4 expiry
  if (now > batch.expiry) reasons.push({ rule: 'R4', colour: 'RED', code: 'EXPIRED', message: 'Expired' });

  // A1 compromised signer on any required attestation
  E.forEach((te, i) => {
    const v = signerOf(te.entry); if (!v) return;
    const s = findSigner(registry, v);
    if (s && s.revokedReason === 'Compromised')
      reasons.push({ rule: 'A1', colour: 'AMBER', code: 'SIGNER_COMPROMISED', entryIndex: i, message: 'Signature under review' });
  });

  // A5 brand-new signer key: a phished or wrongly added key is most dangerous right after it is
  // added. Positive attestations made inside the grace window stay AMBER until it passes.
  if (cfg.newSignerGraceHours > 0) {
    const grace = cfg.newSignerGraceHours * 3600_000;
    E.forEach((te, i) => {
      const positive = te.entry.type === 'ManufacturerAttest' || te.entry.type === 'RegulatorAttest' ||
        te.entry.type === 'CustomsAttest' || (te.entry.type === 'LabResult' && te.entry.outcome === 'Pass') ||
        (te.entry.type === 'Decision' && (te.entry.decision.kind === 'ClearFail' || te.entry.decision.kind === 'ClearAlert'));
      const v = signerOf(te.entry); if (!positive || !v) return;
      const s = findSigner(registry, v);
      if (s && te.at - s.activeFrom < grace && now - s.activeFrom < grace)
        reasons.push({ rule: 'A5', colour: 'AMBER', code: 'NEW_SIGNER', entryIndex: i,
          message: `Signed by a key added less than ${cfg.newSignerGraceHours} hours ago (cooling-off period)` });
    });
  }

  // A2 waiver
  const regAtt = E.filter((te) => te.entry.type === 'RegulatorAttest');
  const latestReg = regAtt.at(-1)?.entry as Extract<Entry, { type: 'RegulatorAttest' }> | undefined;
  const hasPass = E.some((te) => te.entry.type === 'LabResult' && te.entry.outcome === 'Pass');
  if (latestReg?.status.kind === 'Waiver' && (cfg.waiverStaysAmberAfterPass || !hasPass))
    reasons.push({ rule: 'A2', colour: 'AMBER', code: 'WAIVER', message: 'Imported under a registration waiver' });

  // A3 missing checks
  const missing: string[] = [];
  if (!latestReg) missing.push('RegulatorAttest');
  if (!E.some((te) => te.entry.type === 'CustomsAttest')) missing.push('CustomsAttest');
  if (!hasPass) missing.push('LabResult(Pass)');
  if (missing.length) reasons.push({ rule: 'A3', colour: 'AMBER', code: 'CHECK_PENDING',
    message: `Check pending: ${missing.join(', ')}` });

  const firstRed = reasons.find((r) => r.colour === 'RED');
  if (firstRed) return { colour: 'RED', rule: firstRed.rule, reasons, missing };
  const firstAmber = reasons.find((r) => r.colour === 'AMBER');
  if (firstAmber) return { colour: 'AMBER', rule: firstAmber.rule, reasons, missing };

  // A4 AI advisory: may only lift GREEN to AMBER, never to RED, never lower anything
  if (cfg.aiEnabled && input.ai && input.ai.risk >= cfg.aiAmberThreshold) {
    reasons.push({ rule: 'A4', colour: 'AMBER', code: 'AI_ADVISORY',
      message: `Unusual pattern detected (advisory, model ${input.ai.modelVersion}): ${input.ai.topFactors.join('; ')}` });
    return { colour: 'AMBER', rule: 'A4', reasons, missing };
  }
  return { colour: 'GREEN', rule: 'G', reasons: [{ rule: 'G', colour: 'GREEN', code: 'ALL_CHECKS_PASSED',
    message: 'All required checks passed, no active alerts' }], missing };
}
