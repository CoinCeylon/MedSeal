//// Tests for signer_registry
//// SPDX-License-Identifier: Apache-2.0

use aiken/collection/list
use aiken/interval
use cardano/address
use cardano/assets
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction,
}
use medseal/types.{
  AddSigner, Compromised, Lab, RegistryDatum, RevokeSigner, SignerEntry,
  UpdateGovernance, registry_token_name,
}
use signer_registry

const seed =
  OutputReference {
    transaction_id: #"0000000000000000000000000000000000000000000000000000000000000000",
    output_index: 0,
  }

const own_ref =
  OutputReference {
    transaction_id: #"0000000000000000000000000000000000000000000000000000000000000001",
    output_index: 0,
  }

const rh = #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const g1 = #"0909"

const g2 = #"0a0a"

const g3 = #"0b0b"

const t0 = 1_765_000_000_000

const mc = #"1111111111111111111111111111111111111111111111111111111111111111"

fn lab(vkh) {
  SignerEntry {
    vkh,
    vk: None,
    role: Lab,
    org_id: #"01",
    active_from: t0,
    revoked_at: None,
    revoked_reason: None,
  }
}

fn reg(signers, nonce) {
  RegistryDatum {
    governors: [g1, g2, g3],
    threshold: 2,
    signers,
    relayer_threshold: 2,
    midnight_contract: mc,
    nonce,
  }
}

fn utxo(d: RegistryDatum) -> Output {
  Output {
    address: address.from_script(rh),
    value: assets.from_lovelace(5_000_000)
      |> assets.add(rh, registry_token_name, 1),
    datum: InlineDatum(d),
    reference_script: None,
  }
}

fn tx(old, new, sigs) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [Input { output_reference: own_ref, output: utxo(old) }],
    outputs: [utxo(new)],
    validity_range: interval.between(t0, t0 + 60_000),
    extra_signatories: sigs,
  }
}

test add_signer_2_of_3() {
  let old = reg([], 0)
  let e = lab(#"0606")
  let new = reg([e], 1)
  signer_registry.signer_registry.spend(
    seed,
    Some(old),
    AddSigner { entry: e },
    own_ref,
    tx(old, new, [g1, g3]),
  )
}

test add_signer_one_governor_fails() fail {
  let old = reg([], 0)
  let e = lab(#"0606")
  signer_registry.signer_registry.spend(
    seed,
    Some(old),
    AddSigner { entry: e },
    own_ref,
    tx(old, reg([e], 1), [g1]),
  )
}

test nonce_must_increment() fail {
  let old = reg([], 4)
  let e = lab(#"0606")
  signer_registry.signer_registry.spend(
    seed,
    Some(old),
    AddSigner { entry: e },
    own_ref,
    tx(old, reg([e], 4), [g1, g2]),
  )
}

test revoke_keeps_history() {
  let e = lab(#"0606")
  let old = reg([e], 1)
  let revoked = SignerEntry {
    ..e,
    revoked_at: Some(t0),
    revoked_reason: Some(Compromised),
  }
  signer_registry.signer_registry.spend(
    seed,
    Some(old),
    RevokeSigner { vkh: #"0606", reason: Compromised },
    own_ref,
    tx(old, reg([revoked], 2), [g2, g3]),
  )
}

test deleting_a_signer_fails() fail {
  let e = lab(#"0606")
  let old = reg([e], 1)
  signer_registry.signer_registry.spend(
    seed,
    Some(old),
    RevokeSigner { vkh: #"0606", reason: Compromised },
    own_ref,
    tx(old, reg([], 2), [g2, g3]),
  )
}

test threshold_above_governor_count_fails() fail {
  let old = reg([], 0)
  let new = RegistryDatum { ..reg([], 1), governors: [g1], threshold: 2 }
  signer_registry.signer_registry.spend(
    seed,
    Some(old),
    UpdateGovernance { governors: [g1], threshold: 2 },
    own_ref,
    tx(old, new, [g1, g2]),
  )
}

test one_shot_mint() {
  let d = reg([], 0)
  let t = Transaction {
    ..transaction.placeholder,
    inputs: [Input { output_reference: seed, output: utxo(d) }],
    outputs: [utxo(d)],
    mint: assets.from_asset(rh, registry_token_name, 1),
    extra_signatories: [g1, g2],
  }
  signer_registry.signer_registry.mint(seed, d, rh, t)
}

test mint_without_seed_fails() fail {
  let d = reg([], 0)
  let t = Transaction {
    ..transaction.placeholder,
    outputs: [utxo(d)],
    mint: assets.from_asset(rh, registry_token_name, 1),
    extra_signatories: [g1, g2],
  }
  signer_registry.signer_registry.mint(seed, d, rh, t)
}

test unused_list_import_guard() {
  list.length([1]) == 1
}

test backdated_signer_fails() fail {
  // a new key may not claim to have been active before it was added
  let old = reg([], 0)
  let e = SignerEntry { ..lab(#"0606"), active_from: t0 - 86_400_000 }
  signer_registry.signer_registry.spend(
    seed,
    Some(old),
    AddSigner { entry: e },
    own_ref,
    tx(old, reg([e], 1), [g1, g3]),
  )
}
