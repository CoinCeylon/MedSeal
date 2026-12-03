// SPDX-License-Identifier: Apache-2.0
// AI-3 label check, ON DEVICE (tesseract.js). The photo never leaves the phone; only the comparison
// result {matchScore, mismatches} may be sent (POST /v1/ai/label-checks). Advisory: a mismatch shows a
// warning and is counted for AI-1 features; it never changes the colour by itself.
import { createWorker } from 'tesseract.js';

export interface Expected { batchNo: string; expiry: string /* YYYY-MM-DD */; gtin: string }
export interface LabelResult { matchScore: number; mismatches: { field: 'batch_no' | 'expiry' | 'gtin'; seen: string }[]; modelVersion: string }

const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
/** OCR confusions on packaging print: O/0, I/1, S/5, B/8 */
const fold = (s: string) => norm(s).replace(/O/g, '0').replace(/[IL]/g, '1').replace(/S/g, '5').replace(/B/g, '8');
const expiryForms = (iso: string) => { const [y, m] = iso.split('-'); const MON = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
  return [`${m}/${y}`, `${m}${y}`, `${m}/${y.slice(2)}`, `${MON[+m - 1]}${y}`, `${MON[+m - 1]}${y.slice(2)}`, `${y}-${m}`].map(fold); };

export function compareLabel(ocrText: string, exp: Expected): LabelResult {
  const t = fold(ocrText);
  const checks = [
    { field: 'batch_no' as const, ok: t.includes(fold(exp.batchNo)), want: exp.batchNo },
    { field: 'expiry' as const, ok: expiryForms(exp.expiry).some((f) => t.includes(f)), want: exp.expiry },
    { field: 'gtin' as const, ok: t.includes(exp.gtin) || t.includes(exp.gtin.slice(1)), want: exp.gtin },  // GTIN-13 printed
  ];
  const mismatches = checks.filter((c) => !c.ok).map((c) => ({ field: c.field, seen: nearest(t, fold(c.want)) }));
  return { matchScore: Number(((checks.length - mismatches.length) / checks.length).toFixed(2)), mismatches, modelVersion: 'tesseract-7.0.0-eng' };
}
/** best-effort substring of the OCR text that looks most like the expected value (for the UI hint) */
function nearest(t: string, want: string) {
  let best = '', score = -1;
  for (let i = 0; i + want.length <= t.length; i++) {
    const s = t.slice(i, i + want.length); let m = 0;
    for (let k = 0; k < want.length; k++) if (s[k] === want[k]) m++;
    if (m > score) { score = m; best = s; }
  }
  return best.slice(0, 40);
}

export async function runLabelCheck(image: Blob, exp: Expected): Promise<LabelResult> {
  // Self-hosted (CSP allows only 'self'): copy node_modules/tesseract.js/dist/worker.min.js, the
  // tesseract.js-core folder and eng.traineddata.gz into public/ocr/ at build time (Section 10.8).
  const worker = await createWorker('eng', 1, { workerPath: '/ocr/worker.min.js', corePath: '/ocr/core', langPath: '/ocr/lang' });
  try { const { data } = await worker.recognize(image); return compareLabel(data.text, exp); }
  finally { await worker.terminate(); }
}
