//// MedSeal LK - reusable validation helpers
//// SPDX-License-Identifier: Apache-2.0

use aiken/collection/list
use aiken/crypto.{VerificationKeyHash, blake2b_256, verify_ed25519_signature}
use aiken/interval.{Finite, Interval, IntervalBound}
use aiken/primitive/bytearray
use cardano/address.{Script}
use cardano/assets.{PolicyId}
use cardano/transaction.{InlineDatum, Input, Output, Transaction}
use medseal/types.{
  AlertMsg, Entry, RegistryDatum, RelayerSig, Role, SignerEntry, max_validity_ms,
  registry_token_name,
}

/// Lower bound of the validity range; fails if it is not finite or the
/// range is wider than `max_validity_ms`.
pub fn tx_time(self: Transaction) -> Int {
  expect  
      Interval {
        lower_bound: IntervalBound { bound_type: Finite(lo), .. },
        upper_bound: IntervalBound { bound_type: Finite(hi), .. },
      }
    = self.validity_range
  expect hi - lo <= max_validity_ms
  lo
}

/// Deterministic batch key: blake2b_256(gtin | 0x00 | batch_no | 0x00 | org)
pub fn batch_key_of(
  gtin: ByteArray,
  batch_no: ByteArray,
  org: ByteArray,
) -> ByteArray {
  gtin
    |> bytearray.concat(#"00")
    |> bytearray.concat(batch_no)
    |> bytearray.concat(#"00")
    |> bytearray.concat(org)
    |> blake2b_256
}

/// Find the Signer Registry datum among the reference inputs.
pub fn registry_from_refs(
  self: Transaction,
  registry_policy: PolicyId,
) -> RegistryDatum {
  expect Some(input) = list.find(
    self.reference_inputs,
    fn(i) {
      assets.quantity_of(i.output.value, registry_policy, registry_token_name) == 1
    },
  )
  expect InlineDatum(raw) = input.output.datum
  expect reg: RegistryDatum = raw
  reg
}

pub fn is_active(s: SignerEntry, t: Int) -> Bool {
  s.active_from <= t && when s.revoked_at is {
    None -> True
    Some(r) -> t < r
  }
}

/// True if `vkh` is an active signer with `role` at time `t`; returns its entry.
pub fn find_active(
  reg: RegistryDatum,
  vkh: VerificationKeyHash,
  role: Role,
  t: Int,
) -> Option<SignerEntry> {
  list.find(
    reg.signers,
    fn(s) { s.vkh == vkh && s.role == role && is_active(s, t) },
  )
}

/// Number of distinct ACTIVE signers of `role` that signed the transaction.
pub fn active_role_sigs(
  self: Transaction,
  reg: RegistryDatum,
  role: Role,
  t: Int,
) -> Int {
  list.count(
    reg.signers,
    fn(s) {
      s.role == role && is_active(s, t) && list.has(
        self.extra_signatories,
        s.vkh,
      )
    },
  )
}

/// org_id of a signer (any status); #"" if unknown.
pub fn org_of(reg: RegistryDatum, vkh: VerificationKeyHash) -> ByteArray {
  when list.find(reg.signers, fn(s) { s.vkh == vkh }) is {
    Some(s) -> s.org_id
    None -> #""
  }
}

pub fn signed_by(self: Transaction, vkh: VerificationKeyHash) -> Bool {
  list.has(self.extra_signatories, vkh)
}

/// Number of distinct governors that signed the transaction.
pub fn governor_sigs(
  self: Transaction,
  governors: List<VerificationKeyHash>,
) -> Int {
  list.count(governors, fn(g) { list.has(self.extra_signatories, g) })
}

/// The exact bytes relayers sign:
/// blake2b_256(network_tag | midnight_contract | batch_key | u32(hospital_count)
///             | u64(alert_seq) | midnight_tx_ref)
pub fn alert_payload(msg: AlertMsg) -> ByteArray {
  msg.network_tag
    |> bytearray.concat(msg.midnight_contract)
    |> bytearray.concat(msg.batch_key)
    |> bytearray.concat(bytearray.from_int_big_endian(msg.hospital_count, 4))
    |> bytearray.concat(bytearray.from_int_big_endian(msg.alert_seq, 8))
    |> bytearray.concat(msg.midnight_tx_ref)
    |> blake2b_256
}

/// Count valid relayer signatures. `sigs` must be sorted strictly ascending
/// by `vk` (this guarantees distinct relayers without a quadratic check).
/// Every signature must be valid and belong to an active Relayer.
pub fn valid_relayer_sigs(
  reg: RegistryDatum,
  sigs: List<RelayerSig>,
  payload: ByteArray,
  t: Int,
) -> Int {
  do_valid(reg, sigs, payload, t, #"", 0)
}

fn do_valid(
  reg: RegistryDatum,
  sigs: List<RelayerSig>,
  payload: ByteArray,
  t: Int,
  prev: ByteArray,
  n: Int,
) -> Int {
  when sigs is {
    [] -> n
    [RelayerSig { vk, sig }, ..rest] -> {
      expect bytearray.compare(prev, vk) == Less
      expect
        list.any(
          reg.signers,
          fn(s) {
            s.role == types.Relayer && s.vk == Some(vk) && is_active(s, t)
          },
        )
      expect verify_ed25519_signature(vk, payload, sig)
      do_valid(reg, rest, payload, t, vk, n + 1)
    }
  }
}

/// Exactly one input in the tx is locked by the given script hash.
pub fn single_script_input(self: Transaction, script_hash: ByteArray) -> Bool {
  list.count(
    self.inputs,
    fn(i: Input) { i.output.address.payment_credential == Script(script_hash) },
  ) == 1
}

/// Outputs paying to a given script hash.
pub fn outputs_to_script(
  self: Transaction,
  script_hash: ByteArray,
) -> List<Output> {
  list.filter(
    self.outputs,
    fn(o) { o.address.payment_credential == Script(script_hash) },
  )
}

/// Helper to read the signer of an entry (None for Alert).
pub fn entry_signer(e: Entry) -> Option<VerificationKeyHash> {
  when e is {
    types.ManufacturerAttest { signer, .. } -> Some(signer)
    types.RegulatorAttest { signer, .. } -> Some(signer)
    types.CustomsAttest { signer, .. } -> Some(signer)
    types.LabResult { signer, .. } -> Some(signer)
    types.Distribution { signer, .. } -> Some(signer)
    types.Decision { signer, .. } -> Some(signer)
    types.Alert { .. } -> None
  }
}
