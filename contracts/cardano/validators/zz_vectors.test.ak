//// SPDX-License-Identifier: Apache-2.0

use aiken/cbor
use medseal/types.{
  BatchDatum, Fail, LabResult, RegulatorAttest, TimedEntry, Waiver,
}

test print_vector() {
  let d = BatchDatum {
    batch_key: #"4716ff43ea57a3e40cd611d970bbcc483fbd1f4f9f781078b213306bb640f25a",
    gtin: "08901234567890",
    batch_no: "IG2310A",
    claimed_mfr_org: #"ee9077ce6e9383a68957d5b2292970bc49de439c54a0520d2b070eadf5dae4cb",
    quantity: 6195,
    expiry: 1796536000000,
    importer: #"01010101010101010101010101010101010101010101010101010101",
    entries: [
      TimedEntry {
        entry: RegulatorAttest {
          signer: #"04040404040404040404040404040404040404040404040404040404",
          status: Waiver {
            wor_id_hash: #"0000000000000000000000000000000000000000000000000000000000000001",
          },
          doc_hash: #"0000000000000000000000000000000000000000000000000000000000000001",
        },
        at: 1765000000000,
      },
      TimedEntry {
        entry: LabResult {
          signer: #"06060606060606060606060606060606060606060606060606060606",
          outcome: Fail,
          report_hash: #"0000000000000000000000000000000000000000000000000000000000000001",
        },
        at: 1765000100000,
      },
    ],
  }
  trace cbor.serialise(d)
  True
}
