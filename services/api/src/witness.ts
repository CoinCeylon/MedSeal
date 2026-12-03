// SPDX-License-Identifier: Apache-2.0
// Governors sign with BrowserWallet.signTx(unsignedTx, true, false) which returns ONLY a witness set.
// We add each witness set to the unsigned tx; the body (and so the tx hash) never changes.
import { addVKeyWitnessSetToTransaction } from '../../../packages/sdk-cardano/src/index.js';

export const mergeWitnesses = (unsignedTx: string, witnessSets: string[]) =>
  witnessSets.reduce((tx, w) => addVKeyWitnessSetToTransaction(tx, w), unsignedTx);
