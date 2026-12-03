// Load the Aiken blueprint, apply parameters, derive hashes and addresses.
// SPDX-License-Identifier: Apache-2.0
import {
  applyParamsToScript, byteString, conStr0, integer, resolveScriptHash, serializePlutusScript,
} from '@meshsdk/core';
import { enc, toHex } from '../../shared/src/index.js';

export interface Blueprint { validators: { title: string; compiledCode: string; hash: string }[] }
export interface ScriptInfo { cbor: string; hash: string; address: string }

const code = (bp: Blueprint, title: string) => {
  const v = bp.validators.find((x) => x.title === title);
  if (!v) throw new Error(`validator ${title} not in blueprint`);
  return v.compiledCode;
};

const info = (cbor: string, networkId: 0 | 1): ScriptInfo => ({
  cbor,
  hash: resolveScriptHash(cbor, 'V3'),
  address: serializePlutusScript({ code: cbor, version: 'V3' }, undefined, networkId).address,
});

/** signer_registry(seed: OutputReference) - OutputReference = Constr 0 [tx_id, index] */
export function registryScript(bp: Blueprint, seedTxHash: string, seedIndex: number, networkId: 0 | 1 = 0): ScriptInfo {
  const cbor = applyParamsToScript(code(bp, 'signer_registry.signer_registry.spend'),
    [conStr0([byteString(seedTxHash), integer(seedIndex)])], 'JSON');
  return info(cbor, networkId);
}

/** batch_seal(registry_policy: PolicyId, network_tag: ByteArray) */
export function batchSealScript(bp: Blueprint, registryPolicy: string, networkTag: string, networkId: 0 | 1 = 0): ScriptInfo {
  const cbor = applyParamsToScript(code(bp, 'batch_seal.batch_seal.spend'),
    [byteString(registryPolicy), byteString(toHex(enc(networkTag)))], 'JSON');
  return info(cbor, networkId);
}

export const REGISTRY_TOKEN_HEX = toHex(enc('MEDSEAL_REGISTRY'));
