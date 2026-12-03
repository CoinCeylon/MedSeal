//// MedSeal LK - shared on-chain types (Aiken v1.1.24, stdlib v4.0.0, Plutus V3)
//// SPDX-License-Identifier: Apache-2.0

use aiken/crypto.{VerificationKeyHash}

/// Asset name of the Signer Registry thread NFT.
pub const registry_token_name: ByteArray = "MEDSEAL_REGISTRY"

/// Maximum width of a transaction validity range (10 minutes, POSIX ms).
/// Keeps the `at` timestamp of every entry meaningful.
pub const max_validity_ms: Int = 600_000

pub type Role {
  Manufacturer
  Importer
  Regulator
  Customs
  Lab
  Relayer
}

pub type RevokeReason {
  Rotated
  Retired
  Compromised
}

pub type SignerEntry {
  /// blake2b-224 hash of the signer's Ed25519 key (wallet payment key hash)
  vkh: VerificationKeyHash,
  /// full 32-byte Ed25519 public key; REQUIRED for Relayer (message signatures)
  vk: Option<ByteArray>,
  role: Role,
  /// blake2b_256 of the legal organisation identifier, e.g. "LK-NMRA" or "XX-DEMO-PHARMA-0001"
  org_id: ByteArray,
  /// POSIX ms
  active_from: Int,
  revoked_at: Option<Int>,
  revoked_reason: Option<RevokeReason>,
}

pub type RegistryDatum {
  governors: List<VerificationKeyHash>,
  /// k of governors needed for any registry change
  threshold: Int,
  signers: List<SignerEntry>,
  /// k of relayers needed for AttachAlert
  relayer_threshold: Int,
  /// 32-byte Midnight contract address of the reports contract
  midnight_contract: ByteArray,
  /// increments by exactly 1 on every update
  nonce: Int,
}

pub type RegistryAction {
  AddSigner { entry: SignerEntry }
  RevokeSigner { vkh: VerificationKeyHash, reason: RevokeReason }
  RotateKey { old: VerificationKeyHash, new_entry: SignerEntry }
  UpdateGovernance { governors: List<VerificationKeyHash>, threshold: Int }
  UpdateConfig { relayer_threshold: Int, midnight_contract: ByteArray }
}

pub type RegStatus {
  Registered { reg_no_hash: ByteArray }
  Waiver { wor_id_hash: ByteArray }
}

pub type LabOutcome {
  Pass
  Fail
}

pub type DecisionKind {
  Withhold
  Recall
  ClearFail { entry_index: Int }
  ClearAlert { entry_index: Int }
}

pub type Entry {
  ManufacturerAttest { signer: VerificationKeyHash, doc_hash: ByteArray }
  RegulatorAttest {
    signer: VerificationKeyHash,
    status: RegStatus,
    doc_hash: ByteArray,
  }
  CustomsAttest { signer: VerificationKeyHash, entry_hash: ByteArray }
  LabResult {
    signer: VerificationKeyHash,
    outcome: LabOutcome,
    report_hash: ByteArray,
  }
  Distribution { signer: VerificationKeyHash, note_hash: ByteArray }
  Decision {
    signer: VerificationKeyHash,
    kind: DecisionKind,
    doc_hash: ByteArray,
  }
  Alert { alert_seq: Int, hospital_count: Int, midnight_tx_ref: ByteArray }
}

pub type TimedEntry {
  entry: Entry,
  /// tx validity lower bound, POSIX ms
  at: Int,
}

pub type BatchDatum {
  /// = asset name of the batch NFT (32 bytes)
  batch_key: ByteArray,
  /// GS1 GTIN-14 as ASCII digits
  gtin: ByteArray,
  /// batch / lot number as printed on the pack (ASCII)
  batch_no: ByteArray,
  /// org_id of the manufacturer named on the label
  claimed_mfr_org: ByteArray,
  quantity: Int,
  /// POSIX ms
  expiry: Int,
  importer: VerificationKeyHash,
  entries: List<TimedEntry>,
}

pub type BatchMint {
  MintBatch { datum: BatchDatum }
}

/// Midnight -> Cardano alert message, signed by k-of-n relayers.
pub type AlertMsg {
  network_tag: ByteArray,
  midnight_contract: ByteArray,
  batch_key: ByteArray,
  hospital_count: Int,
  alert_seq: Int,
  midnight_tx_ref: ByteArray,
}

pub type RelayerSig {
  vk: ByteArray,
  sig: ByteArray,
}

pub type BatchAction {
  Append { entry: Entry }
  AttachAlert { msg: AlertMsg, sigs: List<RelayerSig> }
}
