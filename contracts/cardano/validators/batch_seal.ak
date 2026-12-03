//// MedSeal LK - Batch Seal: batch NFT minting policy + append-only record
//// SPDX-License-Identifier: Apache-2.0
////
//// Multi-purpose validator: policy id == script hash == payment credential of
//// every batch record. Each batch is ONE UTxO holding exactly one batch NFT
//// (asset name = batch_key) and an inline BatchDatum. There is no burn path and
//// no way to move the NFT away: records can only be appended to.

use aiken/collection/dict
use aiken/collection/list
use aiken/primitive/bytearray
use cardano/address.{Script}
use cardano/assets.{PolicyId}
use cardano/transaction.{InlineDatum, OutputReference, Transaction}
use medseal/checks
use medseal/types.{
  Alert, AlertMsg, Append, AttachAlert, BatchAction, BatchDatum, BatchMint,
  ClearAlert, ClearFail, CustomsAttest, Decision, Distribution, Entry, Fail,
  LabResult, ManufacturerAttest, MintBatch, RegistryDatum, RegulatorAttest,
  TimedEntry,
}

validator batch_seal(registry_policy: PolicyId, network_tag: ByteArray) {
  /// MintBatch: create a new batch record (importer / MSD).
  mint(redeemer: BatchMint, policy_id: PolicyId, self: Transaction) {
    let MintBatch { datum } = redeemer
    let t = checks.tx_time(self)
    let reg = checks.registry_from_refs(self, registry_policy)

    // exactly one token of this policy, named batch_key, quantity 1
    expect [Pair(name, 1)] = assets.tokens(self.mint, policy_id)
      |> dict.to_pairs
    // exactly one output at our script address, holding the NFT + datum
    expect [out] = checks.outputs_to_script(self, policy_id)
    expect InlineDatum(raw) = out.datum
    expect d: BatchDatum = raw

    and {
      name == datum.batch_key,
      bytearray.length(datum.batch_key) == 32,
      datum.batch_key == checks.batch_key_of(
        datum.gtin,
        datum.batch_no,
        datum.claimed_mfr_org,
      ),
      d == datum,
      datum.entries == [],
      datum.quantity > 0,
      datum.expiry > t,
      assets.quantity_of(out.value, policy_id, name) == 1,
      // creator must be an active Importer (MSD or licensed importer) and sign
      checks.signed_by(self, datum.importer),
      checks.find_active(reg, datum.importer, types.Importer, t) != None,
    }
  }

  spend(
    datum: Option<BatchDatum>,
    action: BatchAction,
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
    let reg = checks.registry_from_refs(self, registry_policy)

    // one batch per transaction (prevents double satisfaction)
    expect checks.single_script_input(self, own_hash)
    // the spent UTxO really is this batch's record
    expect assets.quantity_of(own_in.output.value, own_hash, old.batch_key) == 1

    // exactly one continuing output: same address, NFT kept, ADA not reduced
    expect [out] = checks.outputs_to_script(self, own_hash)
    expect out.address == own_in.output.address
    expect assets.quantity_of(out.value, own_hash, old.batch_key) == 1
    expect
      assets.lovelace_of(out.value) >= assets.lovelace_of(own_in.output.value)
    // nothing may be minted or burned under this policy while spending
    expect dict.is_empty(assets.tokens(self.mint, own_hash))
    expect InlineDatum(raw) = out.datum
    expect new: BatchDatum = raw

    let new_entry = when action is {
      Append { entry } -> {
        expect may_append(old, reg, entry, t, self)
        entry
      }
      AttachAlert { msg, sigs } -> {
        expect valid_alert(old, reg, msg, network_tag)
        expect
          checks.valid_relayer_sigs(reg, sigs, checks.alert_payload(msg), t) >= reg.relayer_threshold
        Alert {
          alert_seq: msg.alert_seq,
          hospital_count: msg.hospital_count,
          midnight_tx_ref: msg.midnight_tx_ref,
        }
      }
    }

    // append-only: header unchanged, entries = old ++ [new]
    new == BatchDatum {
      ..old,
      entries: list.concat(
        old.entries,
        [TimedEntry { entry: new_entry, at: t }],
      ),
    }
  }

  else(_) {
    fail
  }
}

/// Who may append which entry.
fn may_append(
  b: BatchDatum,
  reg: RegistryDatum,
  e: Entry,
  t: Int,
  self: Transaction,
) -> Bool {
  when e is {
    ManufacturerAttest { signer, doc_hash } ->
      when checks.find_active(reg, signer, types.Manufacturer, t) is {
        Some(s) -> and {
            checks.signed_by(self, signer),
            s.org_id == b.claimed_mfr_org,
            bytearray.length(doc_hash) == 32,
            !list.any(
              b.entries,
              fn(te) {
                when te.entry is {
                  ManufacturerAttest { .. } -> True
                  _ -> False
                }
              },
            ),
          }
        None -> False
      }
    RegulatorAttest { signer, doc_hash, .. } -> and {
        checks.signed_by(self, signer),
        checks.find_active(reg, signer, types.Regulator, t) != None,
        bytearray.length(doc_hash) == 32,
      }
    CustomsAttest { signer, entry_hash } -> and {
        checks.signed_by(self, signer),
        checks.find_active(reg, signer, types.Customs, t) != None,
        bytearray.length(entry_hash) == 32,
      }
    LabResult { signer, report_hash, .. } -> and {
        checks.signed_by(self, signer),
        checks.find_active(reg, signer, types.Lab, t) != None,
        bytearray.length(report_hash) == 32,
      }
    Distribution { signer, note_hash } -> and {
        checks.signed_by(self, signer),
        checks.find_active(reg, signer, types.Importer, t) != None,
        bytearray.length(note_hash) == 32,
      }
    Decision { signer, kind, doc_hash } -> and {
        checks.signed_by(self, signer),
        checks.find_active(reg, signer, types.Regulator, t) != None,
        bytearray.length(doc_hash) == 32,
        when kind is {
          // Two-person rule + independent re-test: clearing a FAIL needs a LATER PASS
          // from a lab of a DIFFERENT organisation, and two distinct active regulators.
          ClearFail { entry_index } ->
            when list.at(b.entries, entry_index) is {
              Some(TimedEntry {
                entry: LabResult { outcome: Fail, signer: fail_lab, .. },
                ..
              }) -> and {
                  independent_pass_after(b, reg, entry_index, fail_lab),
                  checks.active_role_sigs(self, reg, types.Regulator, t) >= 2,
                }
              _ -> False
            }
          // Clearing a safety alert also needs two distinct active regulators.
          ClearAlert { entry_index } ->
            when list.at(b.entries, entry_index) is {
              Some(TimedEntry { entry: Alert { .. }, .. }) ->
                checks.active_role_sigs(self, reg, types.Regulator, t) >= 2
              _ -> False
            }
          // Withhold / Recall make a batch RED: fail-safe, one regulator is enough.
          _ -> True
        },
      }
    // alerts only arrive through AttachAlert with relayer signatures
    Alert { .. } -> False
  }
}

/// True if some entry after `fail_index` is a PASS signed by a lab whose org differs
/// from the org of the lab that recorded the FAIL.
fn independent_pass_after(
  b: BatchDatum,
  reg: RegistryDatum,
  fail_index: Int,
  fail_lab: ByteArray,
) -> Bool {
  let fail_org = checks.org_of(reg, fail_lab)
  b.entries
    |> list.drop(fail_index + 1)
    |> list.any(
        fn(te) {
          when te.entry is {
            LabResult { outcome: types.Pass, signer, .. } ->
              checks.org_of(reg, signer) != fail_org
            _ -> False
          }
        },
      )
}

fn valid_alert(
  b: BatchDatum,
  reg: RegistryDatum,
  msg: AlertMsg,
  network_tag: ByteArray,
) -> Bool {
  and {
    msg.network_tag == network_tag,
    msg.midnight_contract == reg.midnight_contract,
    msg.batch_key == b.batch_key,
    msg.hospital_count >= 1,
    msg.alert_seq >= 1,
    !list.any(
      b.entries,
      fn(te) {
        when te.entry is {
          Alert { alert_seq, .. } -> alert_seq == msg.alert_seq
          _ -> False
        }
      },
    ),
  }
}
