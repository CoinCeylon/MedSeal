// Transaction builders (Mesh SDK 1.9.x, Plutus V3, Preprod)
// SPDX-License-Identifier: Apache-2.0
import {
  BlockfrostProvider, KoiosProvider, MeshTxBuilder, SLOT_CONFIG_NETWORK, serializeData, slotToBeginUnixTime, unixTimeToEnclosingSlot,
  type UTxO,
} from '@meshsdk/core';
import {
  type AlertMsg, type BatchDatum, type Entry, type RegistryAction, type RegistryDatum, type RelayerSig, sortSigs,
} from '../../shared/src/index.js';
import {
  appendRedeemer, attachAlertRedeemer, batchDatumData, mintBatchRedeemer, registryActionData, registryDatumData, timedEntryData,
} from './data.js';
import { REGISTRY_TOKEN_HEX, type ScriptInfo } from './config.js';
import { decodeBatchDatum, decodeRegistryDatum } from './decode.js';

/** Floor for the ADA locked with each record. The real minimum grows with the datum (see minRecordLovelace). */
export const RECORD_LOVELACE = '3000000';
/** Protocol parameter coinsPerUTxOByte on Preprod (and mainnet), checked 1 Dec 2026 via Koios epoch_params. */
const COINS_PER_UTXO_BYTE = 4310n;

/**
 * Min-ADA for a record output: (160 + output bytes) * coinsPerUTxOByte. We over-estimate the non-datum part
 * (address + NFT value + CBOR framing) as 200 bytes. Each entry adds roughly 100-130 bytes (~0.5 tADA).
 * The validator only forbids REDUCING lovelace, so every append may top the record up.
 */
export function minRecordLovelace(d: BatchDatum): bigint {
  const datumBytes = BigInt(serializeData(batchDatumData(d), 'JSON').length / 2);
  const min = (160n + 200n + datumBytes) * COINS_PER_UTXO_BYTE;
  return min > BigInt(RECORD_LOVELACE) ? min : BigInt(RECORD_LOVELACE);
}

/** Same rule for the registry UTxO (grows ~120 bytes per signer entry; floor 5 tADA). */
export function minRegistryLovelace(d: RegistryDatum): bigint {
  const min = (160n + 200n + BigInt(serializeData(registryDatumData(d), 'JSON').length / 2)) * COINS_PER_UTXO_BYTE;
  return min > 5_000_000n ? min : 5_000_000n;
}
const VALIDITY_MS = 5 * 60_000;           // validator allows <= 10 min
const SLOT = SLOT_CONFIG_NETWORK.preprod;

export interface Ctx {
  provider: BlockfrostProvider | KoiosProvider;
  registry: ScriptInfo;
  seal: ScriptInfo;
  /** UTxOs that hold the reference scripts (deployed once, see scripts/deploy-refs.ts) */
  refScripts: { registry: { txHash: string; outputIndex: number }; seal: { txHash: string; outputIndex: number } };
}

export interface WalletLike {
  getUtxos(): Promise<UTxO[]>;
  getCollateral(): Promise<UTxO[]>;
  getChangeAddress(): Promise<string>;
  signTx(tx: string, partialSign?: boolean): Promise<string>;
  submitTx(tx: string): Promise<string>;
}

/** Validity window: the lower bound (start of slot) is the entry's `at` timestamp. */
export function validity(nowMs = Date.now()) {
  const fromSlot = unixTimeToEnclosingSlot(nowMs - 60_000, SLOT);       // 1 min clock-skew margin
  const toSlot = fromSlot + Math.floor(VALIDITY_MS / 1000);
  return { fromSlot, toSlot, at: slotToBeginUnixTime(fromSlot, SLOT) };
}

const newBuilder = (c: Ctx) => new MeshTxBuilder({ fetcher: c.provider, evaluator: c.provider, submitter: c.provider });

export async function fetchRegistry(c: Ctx): Promise<{ utxo: UTxO; datum: RegistryDatum }> {
  const [utxo] = await c.provider.fetchAddressUTxOs(c.registry.address, c.registry.hash + REGISTRY_TOKEN_HEX);
  if (!utxo?.output.plutusData) throw new Error('REGISTRY_NOT_FOUND');
  return { utxo, datum: decodeRegistryDatum(utxo.output.plutusData) };
}

export async function fetchBatch(c: Ctx, batchKey: string): Promise<{ utxo: UTxO; datum: BatchDatum }> {
  const utxos = await c.provider.fetchAddressUTxOs(c.seal.address, c.seal.hash + batchKey);
  if (utxos.length === 0) throw new Error('BATCH_NOT_FOUND');
  if (utxos.length > 1) throw new Error('CONFLICTING_RECORDS');
  const utxo = utxos[0];
  return { utxo, datum: decodeBatchDatum(utxo.output.plutusData!) };
}

/** MintBatch - importer/MSD creates the record. Returns unsigned tx CBOR. */
export async function buildMintBatch(c: Ctx, w: WalletLike, importerVkh: string, header: Omit<BatchDatum, 'entries'>) {
  const datum: BatchDatum = { ...header, entries: [] };
  const reg = await fetchRegistry(c);
  const v = validity();
  const [col] = await w.getCollateral();
  const tx = newBuilder(c)
    .mintPlutusScriptV3()
    .mint('1', c.seal.hash, datum.batchKey)
    .mintTxInReference(c.refScripts.seal.txHash, c.refScripts.seal.outputIndex)
    .mintRedeemerValue(mintBatchRedeemer(datum), 'JSON')
    .readOnlyTxInReference(reg.utxo.input.txHash, reg.utxo.input.outputIndex)
    .txOut(c.seal.address, [{ unit: 'lovelace', quantity: minRecordLovelace(datum).toString() }, { unit: c.seal.hash + datum.batchKey, quantity: '1' }])
    .txOutInlineDatumValue(batchDatumData(datum), 'JSON')
    .requiredSignerHash(importerVkh)
    .invalidBefore(v.fromSlot).invalidHereafter(v.toSlot)
    .txInCollateral(col.input.txHash, col.input.outputIndex, col.output.amount, col.output.address)
    .changeAddress(await w.getChangeAddress())
    .selectUtxosFrom(await w.getUtxos());
  return tx.complete();
}

/** Shared tail of Append / AttachAlert: spend the record, re-lock with entries ++ [new]. */
async function buildSpend(c: Ctx, w: WalletLike, batchKey: string, redeemer: object, newEntry: Entry, signer: string | null,
  coSigners: string[] = []) {
  const { utxo, datum } = await fetchBatch(c, batchKey);
  const reg = await fetchRegistry(c);
  const v = validity();
  const next: BatchDatum = { ...datum, entries: [...datum.entries, { entry: newEntry, at: v.at }] };
  const current = BigInt(utxo.output.amount.find((a) => a.unit === 'lovelace')!.quantity);
  const needed = minRecordLovelace(next);
  const lovelace = (current > needed ? current : needed).toString();   // never reduce, top up when the datum grows
  const [col] = await w.getCollateral();
  let tx = newBuilder(c)
    .spendingPlutusScriptV3()
    .txIn(utxo.input.txHash, utxo.input.outputIndex, utxo.output.amount, utxo.output.address)
    .spendingTxInReference(c.refScripts.seal.txHash, c.refScripts.seal.outputIndex)
    .txInInlineDatumPresent()
    .txInRedeemerValue(redeemer as never, 'JSON')
    .readOnlyTxInReference(reg.utxo.input.txHash, reg.utxo.input.outputIndex)
    .txOut(c.seal.address, [{ unit: 'lovelace', quantity: lovelace }, { unit: c.seal.hash + batchKey, quantity: '1' }])
    .txOutInlineDatumValue(batchDatumData(next), 'JSON')
    .invalidBefore(v.fromSlot).invalidHereafter(v.toSlot)
    .txInCollateral(col.input.txHash, col.input.outputIndex, col.output.amount, col.output.address)
    .changeAddress(await w.getChangeAddress())
    .selectUtxosFrom(await w.getUtxos());
  if (signer) tx = tx.requiredSignerHash(signer);
  for (const k of coSigners) if (k !== signer) tx = tx.requiredSignerHash(k);
  return { unsigned: await tx.complete(), at: v.at, entryIndex: datum.entries.length };
}

/**
 * Append - manufacturer, regulator, Customs, lab or importer adds one signed entry.
 * ClearFail / ClearAlert need a SECOND active regulator (two-person rule): pass its key hash in
 * coSigners; each regulator signs with signTx(cbor, true) and the API merges the witnesses
 * (POST /v1/cosign). Each signer runs checkIntent() on the CBOR before signing.
 */
export const buildAppend = (c: Ctx, w: WalletLike, batchKey: string, entry: Exclude<Entry, { type: 'Alert' }>, coSigners: string[] = []) =>
  buildSpend(c, w, batchKey, appendRedeemer(entry), entry, entry.signer, coSigners);

/** Metadata label for audit-log anchors (MedSeal). */
export const ANCHOR_LABEL = 6713;

/**
 * Anchor the head of the database audit hash chain in tx metadata (daily job). Anyone can later
 * compare the DB's audit_log with the anchored head; a rewritten history no longer matches.
 */
export async function buildAnchor(c: Ctx, w: WalletLike, a: { seq: number; head: string; at: string }) {
  return newBuilder(c)
    .metadataValue(ANCHOR_LABEL, { v: 1, kind: 'audit-head', seq: a.seq, head: a.head, at: a.at })
    .changeAddress(await w.getChangeAddress())
    .selectUtxosFrom(await w.getUtxos())
    .complete();
}

/** AttachAlert - anyone submits with >= k relayer signatures (sorted by vk). */
export const buildAttachAlert = (c: Ctx, w: WalletLike, msg: AlertMsg, sigs: RelayerSig[]) =>
  buildSpend(c, w, msg.batchKey, attachAlertRedeemer(msg, sortSigs(sigs)),
    { type: 'Alert', alertSeq: msg.alertSeq, hospitalCount: msg.hospitalCount, midnightTxRef: msg.midnightTxRef }, null);

/** Apply a registry action off-chain exactly like the validator's `apply` does. */
export function applyAction(old: RegistryDatum, a: RegistryAction, t: number): RegistryDatum {
  const bumped = { ...old, nonce: old.nonce + 1 };
  const revoke = (vkh: string, reason: 'Rotated' | 'Retired' | 'Compromised') =>
    old.signers.map((s) => (s.vkh === vkh && s.revokedAt === null ? { ...s, revokedAt: t, revokedReason: reason } : s));
  switch (a.kind) {
    case 'AddSigner': return { ...bumped, signers: [...old.signers, a.entry] };
    case 'RevokeSigner': return { ...bumped, signers: revoke(a.vkh, a.reason) };
    case 'RotateKey': return { ...bumped, signers: [...revoke(a.old, 'Rotated'), a.newEntry] };
    case 'UpdateGovernance': return { ...bumped, governors: a.governors, threshold: a.threshold };
    case 'UpdateConfig': return { ...bumped, relayerThreshold: a.relayerThreshold, midnightContract: a.midnightContract };
  }
}

/**
 * Registry governance tx. Lists ALL governor key hashes that will sign as required signers,
 * then each governor calls wallet.signTx(cbor, true) (partial) in the governance console and
 * the console merges the witness sets before submit (see apps/web/governance).
 */
export async function buildRegistryUpdate(c: Ctx, w: WalletLike, action: RegistryAction, signingGovernors: string[]) {
  const reg = await fetchRegistry(c);
  const v = validity();
  // new signer entries must have active_from >= tx lower bound
  const fix = (a: RegistryAction): RegistryAction =>
    a.kind === 'AddSigner' ? { ...a, entry: { ...a.entry, activeFrom: Math.max(a.entry.activeFrom, v.at) } }
      : a.kind === 'RotateKey' ? { ...a, newEntry: { ...a.newEntry, activeFrom: Math.max(a.newEntry.activeFrom, v.at) } } : a;
  const act = fix(action);
  const next = applyAction(reg.datum, act, v.at);
  const cur = BigInt(reg.utxo.output.amount.find((x) => x.unit === 'lovelace')!.quantity);
  const lovelace = (cur > minRegistryLovelace(next) ? cur : minRegistryLovelace(next)).toString();
  const [col] = await w.getCollateral();
  let tx = newBuilder(c)
    .spendingPlutusScriptV3()
    .txIn(reg.utxo.input.txHash, reg.utxo.input.outputIndex, reg.utxo.output.amount, reg.utxo.output.address)
    .spendingTxInReference(c.refScripts.registry.txHash, c.refScripts.registry.outputIndex)
    .txInInlineDatumPresent()
    .txInRedeemerValue(registryActionData(act), 'JSON')
    .txOut(c.registry.address, [{ unit: 'lovelace', quantity: lovelace }, { unit: c.registry.hash + REGISTRY_TOKEN_HEX, quantity: '1' }])
    .txOutInlineDatumValue(registryDatumData(next), 'JSON')
    .invalidBefore(v.fromSlot).invalidHereafter(v.toSlot)
    .txInCollateral(col.input.txHash, col.input.outputIndex, col.output.amount, col.output.address)
    .changeAddress(await w.getChangeAddress())
    .selectUtxosFrom(await w.getUtxos());
  for (const g of signingGovernors) tx = tx.requiredSignerHash(g);
  return { unsigned: await tx.complete(), next };
}

/** One-shot deployment of the registry thread NFT (run once by scripts/deploy.ts). */
export async function buildRegistryMint(c: Ctx, w: WalletLike, seed: UTxO, initial: RegistryDatum, signingGovernors: string[]) {
  const [col] = await w.getCollateral();
  let tx = newBuilder(c)
    .txIn(seed.input.txHash, seed.input.outputIndex, seed.output.amount, seed.output.address)
    .mintPlutusScriptV3()
    .mint('1', c.registry.hash, REGISTRY_TOKEN_HEX)
    .mintingScript(c.registry.cbor)
    .mintRedeemerValue(registryDatumData(initial), 'JSON')
    .txOut(c.registry.address, [{ unit: 'lovelace', quantity: minRegistryLovelace(initial).toString() }, { unit: c.registry.hash + REGISTRY_TOKEN_HEX, quantity: '1' }])
    .txOutInlineDatumValue(registryDatumData(initial), 'JSON')
    .txInCollateral(col.input.txHash, col.input.outputIndex, col.output.amount, col.output.address)
    .changeAddress(await w.getChangeAddress())
    .selectUtxosFrom(await w.getUtxos());
  for (const g of signingGovernors) tx = tx.requiredSignerHash(g);
  return tx.complete();
}

/**
 * Lock both scripts as reference scripts at the batch_seal address WITHOUT a datum:
 * the spend handler fails on `expect Some(datum)`, so these UTxOs can never be spent.
 */
export async function buildDeployRefScripts(c: Ctx, w: WalletLike) {
  return newBuilder(c)
    .txOut(c.seal.address, [{ unit: 'lovelace', quantity: '30000000' }]).txOutReferenceScript(c.seal.cbor, 'V3')
    .txOut(c.seal.address, [{ unit: 'lovelace', quantity: '25000000' }]).txOutReferenceScript(c.registry.cbor, 'V3')
    .changeAddress(await w.getChangeAddress())
    .selectUtxosFrom(await w.getUtxos())
    .complete();
}

export { timedEntryData };
