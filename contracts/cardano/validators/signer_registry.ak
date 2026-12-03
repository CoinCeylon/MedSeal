//// MedSeal LK - Signer Registry (thread NFT policy + governed spend)
//// SPDX-License-Identifier: Apache-2.0
////
//// One UTxO at this script's address holds the thread NFT
//// (policy = this script hash, name = "MEDSEAL_REGISTRY") and an inline
//// RegistryDatum. Batch Seal transactions read it as a reference input.

use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/primitive/bytearray
use cardano/address.{Script}
use cardano/assets.{PolicyId}
use cardano/transaction.{InlineDatum, Output, OutputReference, Transaction}
use medseal/checks
use medseal/types.{
  AddSigner, RegistryAction, RegistryDatum, RevokeReason, RevokeSigner,
  RotateKey, SignerEntry, UpdateConfig, UpdateGovernance, registry_token_name,
}

validator signer_registry(seed: OutputReference) {
  /// One-shot mint of the thread NFT at deployment.
  mint(redeemer: RegistryDatum, policy_id: PolicyId, self: Transaction) {
    let initial = redeemer
    // 1. the seed UTxO is consumed -> this policy can only ever mint once
    expect list.any(self.inputs, fn(i) { i.output_reference == seed })
    // 2. exactly one thread token minted under this policy
    expect [Pair(name, 1)] = assets.tokens(self.mint, policy_id)
      |> dict.to_pairs
    expect name == registry_token_name
    // 3. it goes to this script's own address with the initial datum
    expect [out] = checks.outputs_to_script(self, policy_id)
    expect assets.quantity_of(out.value, policy_id, registry_token_name) == 1
    expect InlineDatum(raw) = out.datum
    expect d: RegistryDatum = raw
    and {
      d == initial,
      d.nonce == 0,
      well_formed(d),
      checks.governor_sigs(self, d.governors) >= d.threshold,
    }
  }

  spend(
    datum: Option<RegistryDatum>,
    action: RegistryAction,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    expect Some(old) = datum
    expect Some(own_in) = list.find(
      self.inputs,
      fn(i) { i.output_reference == own_ref },
    )
    expect Script(own_hash) = own_in.output.address.payment_credential
    let t = checks.tx_time(self)

    // k-of-n current governors must sign every change
    expect checks.governor_sigs(self, old.governors) >= old.threshold
    // the input must be THE registry (holds the thread NFT); one script input only
    expect
      assets.quantity_of(own_in.output.value, own_hash, registry_token_name) == 1
    expect checks.single_script_input(self, own_hash)

    // exactly one continuing output, same address, keeps the NFT
    expect [out] = checks.outputs_to_script(self, own_hash)
    expect out.address == own_in.output.address
    expect assets.quantity_of(out.value, own_hash, registry_token_name) == 1
    expect InlineDatum(raw) = out.datum
    expect new: RegistryDatum = raw

    let expected = apply(old, action, t)
    and {
      new == expected,
      well_formed(new),
    }
  }

  else(_) {
    fail
  }
}

/// The datum every action must produce. Entries are never deleted:
/// revocation only sets `revoked_at`; rotation = revoke old + append new.
fn apply(old: RegistryDatum, action: RegistryAction, t: Int) -> RegistryDatum {
  let bumped = RegistryDatum { ..old, nonce: old.nonce + 1 }
  when action is {
    AddSigner { entry } -> {
      expect fresh_entry(old, entry, t)
      RegistryDatum { ..bumped, signers: list.concat(old.signers, [entry]) }
    }
    RevokeSigner { vkh, reason } ->
      RegistryDatum { ..bumped, signers: revoke(old.signers, vkh, reason, t) }
    RotateKey { old: old_vkh, new_entry } -> {
      expect fresh_entry(old, new_entry, t)
      expect Some(prev) = list.find(
        old.signers,
        fn(s) { s.vkh == old_vkh && s.revoked_at == None },
      )
      // the new key must keep the same role and organisation
      expect prev.role == new_entry.role && prev.org_id == new_entry.org_id
      let revoked = revoke(old.signers, old_vkh, types.Rotated, t)
      RegistryDatum { ..bumped, signers: list.concat(revoked, [new_entry]) }
    }
    UpdateGovernance { governors, threshold } ->
      RegistryDatum { ..bumped, governors, threshold }
    UpdateConfig { relayer_threshold, midnight_contract } ->
      RegistryDatum { ..bumped, relayer_threshold, midnight_contract }
  }
}

fn fresh_entry(reg: RegistryDatum, e: SignerEntry, t: Int) -> Bool {
  and {
    // a key hash can appear only once in the whole history
    !list.any(reg.signers, fn(s) { s.vkh == e.vkh }),
    e.revoked_at == None,
    e.revoked_reason == None,
    e.active_from >= t,
    // relayers need the full Ed25519 key to verify message signatures
    when e.role is {
      types.Relayer ->
        when e.vk is {
          Some(vk) -> bytearray.length(vk) == 32
          None -> False
        }
      _ -> True
    },
  }
}

/// Mark exactly one currently-unrevoked entry with `vkh` as revoked at `t`.
fn revoke(
  signers: List<SignerEntry>,
  vkh: VerificationKeyHash,
  reason: RevokeReason,
  t: Int,
) -> List<SignerEntry> {
  expect list.any(signers, fn(s) { s.vkh == vkh && s.revoked_at == None })
  list.map(
    signers,
    fn(s) {
      if s.vkh == vkh && s.revoked_at == None {
        SignerEntry { ..s, revoked_at: Some(t), revoked_reason: Some(reason) }
      } else {
        s
      }
    },
  )
}

fn well_formed(d: RegistryDatum) -> Bool {
  let n = list.length(d.governors)
  and {
    d.threshold >= 1,
    d.threshold <= n,
    d.relayer_threshold >= 1,
    bytearray.length(d.midnight_contract) == 32,
    list.unique(d.governors) == d.governors,
  }
}
