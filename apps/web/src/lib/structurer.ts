// SPDX-License-Identifier: Apache-2.0
// AI-4 report structurer, ON DEVICE. WebLLM (WebGPU) maps free text to category 1..5. The text never
// leaves the device; only the category the CLINICIAN confirms goes into the Midnight proof.
// Fallback when WebGPU is missing or the model is not downloaded: keyword rules.
import { CreateMLCEngine, type MLCEngine } from '@mlc-ai/web-llm';

export const MODEL_ID = 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC';
// Supply-chain hardening: weights and the WebGPU library are SELF-HOSTED under /models, fetched once at
// build time at a pinned revision and checked against models/SHA256SUMS (infra/fetch-model.sh). The CSP
// therefore needs no third-party origin, and a changed upstream file cannot reach users silently.
const base = () => `${globalThis.location?.origin ?? ''}/models/${MODEL_ID}`;
export const appConfig = () => ({ model_list: [{ model: `${base()}/`, model_id: MODEL_ID,
  model_lib: `${base()}/${MODEL_ID}-ctx4k_cs1k-webgpu.wasm` }], useIndexedDBCache: true });
export type Category = 1 | 2 | 3 | 4 | 5;
export const CATEGORIES: Record<Category, string> = { 1: 'Anaphylaxis / severe allergic reaction', 2: 'No therapeutic effect',
  3: 'Visible defect (colour, particles, packaging)', 4: 'Unexpected death', 5: 'Other serious reaction' };

const SYSTEM = `You classify a clinician's adverse-event note about a medicine batch.
Reply with ONLY one digit:
1 = anaphylaxis or severe allergic reaction (urticaria, wheeze, angioedema, hypotension soon after dose)
2 = no therapeutic effect (drug did not work, no response, levels not reached)
3 = visible defect (discoloured, particles, cloudy, broken seal, wrong label)
4 = unexpected death
5 = other serious reaction
Never repeat patient details.`;

const RULES: [Category, RegExp][] = [
  [4, /\b(died|death|deceased|fatal|passed away)\b/i],
  [1, /\b(anaphyla\w*|urticaria|hives|wheez\w*|angio-?edema|rash|hypotension|bronchospasm|allerg\w*)\b/i],
  [3, /\b(particle\w*|discolou?r\w*|cloudy|turbid|precipitat\w*|crack\w*|broken seal|leak\w*|wrong label|mislabel\w*)\b/i],
  [2, /\b(no effect|not work\w*|ineffective|no response|did not respond|treatment failure|no improvement)\b/i],
];
export function ruleCategory(text: string): { category: Category; confidence: number; method: 'rules' } {
  for (const [c, re] of RULES) if (re.test(text)) return { category: c, confidence: 0.6, method: 'rules' };
  return { category: 5, confidence: 0.3, method: 'rules' };
}

let engine: MLCEngine | null = null;
export const webgpuAvailable = () => typeof navigator !== 'undefined' && 'gpu' in navigator;

export async function loadModel(onProgress: (p: number, text: string) => void) {
  if (!engine) engine = await CreateMLCEngine(MODEL_ID, { appConfig: appConfig(), initProgressCallback: (r) => onProgress(r.progress, r.text) });
  return engine;
}

export async function suggestCategory(text: string): Promise<{ category: Category; confidence: number; method: 'llm' | 'rules' }> {
  if (!engine) return ruleCategory(text);
  const r = await engine.chat.completions.create({ messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: text.slice(0, 2000) }],
    temperature: 0, max_tokens: 2, logprobs: true, top_logprobs: 1 });
  const d = Number(r.choices[0]?.message?.content?.trim().charAt(0));
  if (![1, 2, 3, 4, 5].includes(d)) return ruleCategory(text);
  const lp = r.choices[0]?.logprobs?.content?.[0]?.logprob;
  return { category: d as Category, confidence: lp === undefined ? 0.7 : Number(Math.exp(lp).toFixed(2)), method: 'llm' };
}
