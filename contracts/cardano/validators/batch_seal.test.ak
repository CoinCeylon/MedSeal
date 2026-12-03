//// Tests for batch_seal (run with `aiken check`)
//// SPDX-License-Identifier: Apache-2.0

use aiken/collection/list
use aiken/interval
use batch_seal
use cardano/address
use cardano/assets
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction,
}
use medseal/checks
use medseal/types.{
  AlertMsg, Append, AttachAlert, BatchDatum, Customs, Decision, Fail, Importer,
  Lab, LabResult, Manufacturer, ManufacturerAttest, MintBatch, Pass,
  RegistryDatum, Regulator, RegulatorAttest, Relayer, RelayerSig, SignerEntry,
  TimedEntry, Waiver, registry_token_name,
}

// ---------- fixtures ----------
const reg_policy = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const seal_hash = #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const net = "medseal:preprod:v1"

const t0 = 1_765_000_000_000

const mfr_org =
  #"ee9077ce6e9383a68957d5b2292970bc49de439c54a0520d2b070eadf5dae4cb"

const bkey = #"4716ff43ea57a3e40cd611d970bbcc483fbd1f4f9f781078b213306bb640f25a"

const mc = #"1111111111111111111111111111111111111111111111111111111111111111"

const txref =
  #"2222222222222222222222222222222222222222222222222222222222222222"

const h32 = #"0000000000000000000000000000000000000000000000000000000000000001"

const k_imp = #"01010101010101010101010101010101010101010101010101010101"

const k_mfr = #"02020202020202020202020202020202020202020202020202020202"

const k_bad_mfr = #"03030303030303030303030303030303030303030303030303030303"

const k_nmra = #"04040404040404040404040404040404040404040404040404040404"

const k_cus = #"05050505050505050505050505050505050505050505050505050505"

const k_lab = #"06060606060606060606060606060606060606060606060606060606"

const k_nmra2 = #"07070707070707070707070707070707070707070707070707070707"

const k_lab2 = #"08080808080808080808080808080808080808080808080808080808"

const lab2_org =
  #"bc85c9c64f46e5f1a4466b7d9a2edb0db0124ccf25788dcec75ff22021bc20b2"

const vk1 = #"8a88e3dd7409f195fd52db2d3cba5d72ca6709bf1d94121bf3748801b40f6f5c"

const sig1 =
  #"c94606958b061055fd34a5cd03dd18ab29a77a9648ddf5771b1766641b5a4e5268fd686bcb502b8168c661f11aa5e446941733bba0e62871941493c29f5e6a06"

const vk2 = #"8139770ea87d175f56a35466c34c7ecccb8d8a91b4ee37a25df60f5b8fc9b394"

const sig2 =
  #"1f21592f6269e0fc0d3b7bb470f3724ba8f01ef4338779e9191a161df0df15fd1b3aa165221b883e20e92fe1a1779fa563eb0b5eb2fa20854968f11ebc8f6e04"

fn signer(vkh, role, org) {
  SignerEntry {
    vkh,
    vk: None,
    role,
    org_id: org,
    active_from: 0,
    revoked_at: None,
    revoked_reason: None,
  }
}

fn relayer(vkh, vk) {
  SignerEntry {
    vkh,
    vk: Some(vk),
    role: Relayer,
    org_id: h32,
    active_from: 0,
    revoked_at: None,
    revoked_reason: None,
  }
}

fn registry() -> RegistryDatum {
  RegistryDatum {
    governors: [#"0909", #"0a0a", #"0b0b"],
    threshold: 2,
    signers: [
      signer(k_imp, Importer, h32),
      signer(k_mfr, Manufacturer, mfr_org),
      signer(k_bad_mfr, Manufacturer, h32),
      signer(k_nmra, Regulator, h32),
      signer(k_cus, Customs, h32),
      signer(k_lab, Lab, h32),
      signer(k_nmra2, Regulator, h32),
      signer(k_lab2, Lab, lab2_org),
      relayer(#"0c0c", vk1),
      relayer(#"0d0d", vk2),
    ],
    relayer_threshold: 2,
    midnight_contract: mc,
    nonce: 7,
  }
}

fn reg_input() -> Input {
  Input {
    output_reference: OutputReference { transaction_id: h32, output_index: 9 },
    output: Output {
      address: address.from_script(reg_policy),
      value: assets.from_asset(reg_policy, registry_token_name, 1),
      datum: InlineDatum(registry()),
      reference_script: None,
    },
  }
}

fn header() -> BatchDatum {
  BatchDatum {
    batch_key: bkey,
    gtin: "08901234567890",
    batch_no: "IG2310A",
    claimed_mfr_org: mfr_org,
    quantity: 6195,
    expiry: t0 + 31_536_000_000,
    importer: k_imp,
    entries: [],
  }
}

fn seal_out(d: BatchDatum) -> Output {
  Output {
    address: address.from_script(seal_hash),
    value: assets.from_lovelace(2_000_000) |> assets.add(seal_hash, bkey, 1),
    datum: InlineDatum(d),
    reference_script: None,
  }
}

const own_ref = OutputReference { transaction_id: h32, output_index: 0 }

fn spend_tx(old: BatchDatum, new: BatchDatum, signers) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [Input { output_reference: own_ref, output: seal_out(old) }],
    reference_inputs: [reg_input()],
    outputs: [seal_out(new)],
    validity_range: interval.between(t0, t0 + 300_000),
    extra_signatories: signers,
  }
}

fn appended(old: BatchDatum, e) -> BatchDatum {
  BatchDatum {
    ..old,
    entries: list.concat(old.entries, [TimedEntry { entry: e, at: t0 }]),
  }
}

// ---------- unit tests ----------
test batch_key_matches_offchain_vector() {
  checks.batch_key_of("08901234567890", "IG2310A", mfr_org) == bkey
}

test mint_by_active_importer() {
  let d = header()
  let tx = Transaction {
    ..transaction.placeholder,
    reference_inputs: [reg_input()],
    outputs: [seal_out(d)],
    mint: assets.from_asset(seal_hash, bkey, 1),
    validity_range: interval.between(t0, t0 + 300_000),
    extra_signatories: [k_imp],
  }
  batch_seal.batch_seal.mint(
    reg_policy,
    net,
    MintBatch { datum: d },
    seal_hash,
    tx,
  )
}

test mint_by_non_importer_fails() fail {
  let d = BatchDatum { ..header(), importer: k_lab }
  let tx = Transaction {
    ..transaction.placeholder,
    reference_inputs: [reg_input()],
    outputs: [seal_out(d)],
    mint: assets.from_asset(seal_hash, bkey, 1),
    validity_range: interval.between(t0, t0 + 300_000),
    extra_signatories: [k_lab],
  }
  batch_seal.batch_seal.mint(
    reg_policy,
    net,
    MintBatch { datum: d },
    seal_hash,
    tx,
  )
}

test real_manufacturer_can_attest() {
  let e = ManufacturerAttest { signer: k_mfr, doc_hash: h32 }
  let old = header()
  batch_seal.batch_seal.spend(
    reg_policy,
    net,
    Some(old),
    Append { entry: e },
    own_ref,
    spend_tx(old, appended(old, e), [k_mfr]),
  )
}

test other_manufacturer_cannot_attest() fail {
  // the immunoglobulin pattern: a different org's key cannot vouch for the batch
  let e = ManufacturerAttest { signer: k_bad_mfr, doc_hash: h32 }
  let old = header()
  batch_seal.batch_seal.spend(
    reg_policy,
    net,
    Some(old),
    Append { entry: e },
    own_ref,
    spend_tx(old, appended(old, e), [k_bad_mfr]),
  )
}

test attest_without_signature_fails() fail {
  let e = RegulatorAttest {
    signer: k_nmra,
    status: Waiver { wor_id_hash: h32 },
    doc_hash: h32,
  }
  let old = header()
  batch_seal.batch_seal.spend(
    reg_policy,
    net,
    Some(old),
    Append { entry: e },
    own_ref,
    spend_tx(old, appended(old, e), []),
  )
}

test fail_cannot_be_overwritten() fail {
  let fail_e = LabResult { signer: k_lab, outcome: Fail, report_hash: h32 }
  let old = appended(header(), fail_e)
  // attacker tries to replace the FAIL with a PASS
  let pass_e = LabResult { signer: k_lab, outcome: Pass, report_hash: h32 }
  let forged = BatchDatum {
    ..old,
    entries: [TimedEntry { entry: pass_e, at: t0 }],
  }
  batch_seal.batch_seal.spend(
    reg_policy,
    net,
    Some(old),
    Append { entry: pass_e },
    own_ref,
    spend_tx(old, forged, [k_lab]),
  )
}

test clear_fail_must_point_to_a_fail() fail {
  let pass_e = LabResult { signer: k_lab, outcome: Pass, report_hash: h32 }
  let old = appended(header(), pass_e)
  let d = Decision {
    signer: k_nmra,
    kind: types.ClearFail { entry_index: 0 },
    doc_hash: h32,
  }
  batch_seal.batch_seal.spend(
    reg_policy,
    net,
    Some(old),
    Append { entry: d },
    own_ref,
    spend_tx(old, appended(old, d), [k_nmra]),
  )
}

test alert_with_two_relayer_sigs() {
  let msg = AlertMsg {
    network_tag: net,
    midnight_contract: mc,
    batch_key: bkey,
    hospital_count: 3,
    alert_seq: 1,
    midnight_tx_ref: txref,
  }
  let old = header()
  let e = types.Alert {
    alert_seq: 1,
    hospital_count: 3,
    midnight_tx_ref: txref,
  }
  // sorted ascending by vk: vk2 (0x81..) < vk1 (0x8a..)
  batch_seal.batch_seal.spend(
    reg_policy,
    net,
    Some(old),
    AttachAlert {
      msg,
      sigs: [
        RelayerSig { vk: vk2, sig: sig2 },
        RelayerSig { vk: vk1, sig: sig1 },
      ],
    },
    own_ref,
    spend_tx(old, appended(old, e), []),
  )
}

test alert_with_one_sig_fails() fail {
  let msg = AlertMsg {
    network_tag: net,
    midnight_contract: mc,
    batch_key: bkey,
    hospital_count: 3,
    alert_seq: 1,
    midnight_tx_ref: txref,
  }
  let old = header()
  let e = types.Alert {
    alert_seq: 1,
    hospital_count: 3,
    midnight_tx_ref: txref,
  }
  batch_seal.batch_seal.spend(
    reg_policy,
    net,
    Some(old),
    AttachAlert { msg, sigs: [RelayerSig { vk: vk1, sig: sig1 }] },
    own_ref,
    spend_tx(old, appended(old, e), []),
  )
}

test duplicate_relayer_sig_fails() fail {
  let msg = AlertMsg {
    network_tag: net,
    midnight_contract: mc,
    batch_key: bkey,
    hospital_count: 3,
    alert_seq: 1,
    midnight_tx_ref: txref,
  }
  let old = header()
  let e = types.Alert {
    alert_seq: 1,
    hospital_count: 3,
    midnight_tx_ref: txref,
  }
  batch_seal.batch_seal.spend(
    reg_policy,
    net,
    Some(old),
    AttachAlert {
      msg,
      sigs: [
        RelayerSig { vk: vk1, sig: sig1 },
        RelayerSig { vk: vk1, sig: sig1 },
      ],
    },
    own_ref,
    spend_tx(old, appended(old, e), []),
  )
}

test tampered_alert_count_fails() fail {
  // signatures were made over hospital_count = 3
  let msg = AlertMsg {
    network_tag: net,
    midnight_contract: mc,
    batch_key: bkey,
    hospital_count: 9,
    alert_seq: 1,
    midnight_tx_ref: txref,
  }
  let old = header()
  let e = types.Alert {
    alert_seq: 1,
    hospital_count: 9,
    midnight_tx_ref: txref,
  }
  batch_seal.batch_seal.spend(
    reg_policy,
    net,
    Some(old),
    AttachAlert {
      msg,
      sigs: [
        RelayerSig { vk: vk2, sig: sig2 },
        RelayerSig { vk: vk1, sig: sig1 },
      ],
    },
    own_ref,
    spend_tx(old, appended(old, e), []),
  )
}

test alert_via_append_fails() fail {
  let e = types.Alert {
    alert_seq: 1,
    hospital_count: 3,
    midnight_tx_ref: txref,
  }
  let old = header()
  batch_seal.batch_seal.spend(
    reg_policy,
    net,
    Some(old),
    Append { entry: e },
    own_ref,
    spend_tx(old, appended(old, e), [k_nmra]),
  )
}

test customs_attest_ok() {
  let e = types.CustomsAttest { signer: k_cus, entry_hash: h32 }
  let old = header()
  batch_seal.batch_seal.spend(
    reg_policy,
    net,
    Some(old),
    Append { entry: e },
    own_ref,
    spend_tx(old, appended(old, e), [k_cus]),
  )
}

// ---------- hardening: two-person rule + independent re-test ----------
fn failed_then_passed(pass_lab) -> BatchDatum {
  let fail_e = LabResult { signer: k_lab, outcome: Fail, report_hash: h32 }
  let pass_e = LabResult { signer: pass_lab, outcome: Pass, report_hash: h32 }
  appended(appended(header(), fail_e), pass_e)
}

fn clear_fail() {
  Decision {
    signer: k_nmra,
    kind: types.ClearFail { entry_index: 0 },
    doc_hash: h32,
  }
}

test clear_fail_independent_lab_two_regulators() {
  let old = failed_then_passed(k_lab2)
  batch_seal.batch_seal.spend(
    reg_policy,
    net,
    Some(old),
    Append { entry: clear_fail() },
    own_ref,
    spend_tx(old, appended(old, clear_fail()), [k_nmra, k_nmra2]),
  )
}

test clear_fail_one_regulator_fails() fail {
  let old = failed_then_passed(k_lab2)
  batch_seal.batch_seal.spend(
    reg_policy,
    net,
    Some(old),
    Append { entry: clear_fail() },
    own_ref,
    spend_tx(old, appended(old, clear_fail()), [k_nmra]),
  )
}

test clear_fail_same_lab_retest_fails() fail {
  // the lab that recorded the FAIL cannot clear it with its own PASS
  let old = failed_then_passed(k_lab)
  batch_seal.batch_seal.spend(
    reg_policy,
    net,
    Some(old),
    Append { entry: clear_fail() },
    own_ref,
    spend_tx(old, appended(old, clear_fail()), [k_nmra, k_nmra2]),
  )
}

fn with_alert() -> BatchDatum {
  appended(
    header(),
    types.Alert { alert_seq: 1, hospital_count: 3, midnight_tx_ref: txref },
  )
}

fn clear_alert() {
  Decision {
    signer: k_nmra,
    kind: types.ClearAlert { entry_index: 0 },
    doc_hash: h32,
  }
}

test clear_alert_two_regulators() {
  let old = with_alert()
  batch_seal.batch_seal.spend(
    reg_policy,
    net,
    Some(old),
    Append { entry: clear_alert() },
    own_ref,
    spend_tx(old, appended(old, clear_alert()), [k_nmra, k_nmra2]),
  )
}

test clear_alert_one_regulator_fails() fail {
  let old = with_alert()
  batch_seal.batch_seal.spend(
    reg_policy,
    net,
    Some(old),
    Append { entry: clear_alert() },
    own_ref,
    spend_tx(old, appended(old, clear_alert()), [k_nmra]),
  )
}
