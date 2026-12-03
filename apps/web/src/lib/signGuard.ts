// SPDX-License-Identifier: Apache-2.0
// Every signing click in the portal goes through here. The unsigned tx came from the API, which may
// be compromised; checkIntent decodes it in the browser and refuses anything the user did not ask for.
import { checkIntent, type Intent } from '../../../../packages/sdk-cardano/src/index.js';

export interface SignerWallet { signTx(tx: string, partial?: boolean): Promise<string> }

export async function guardedSign(wallet: SignerWallet, unsignedTx: string, intent: Intent, partial = false) {
  let r: ReturnType<typeof checkIntent>;
  try { r = checkIntent(unsignedTx, intent); }
  catch (e) { r = { ok: false, problems: [`cannot decode transaction (${(e as Error).message})`], txHash: '' }; }
  if (!r.ok) throw Object.assign(new Error(`Refusing to sign: ${r.problems.join('; ')}`), { problems: r.problems });
  return { witnessOrTx: await wallet.signTx(unsignedTx, partial), txHash: r.txHash };
}
