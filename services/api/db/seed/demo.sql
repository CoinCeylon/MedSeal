-- SPDX-License-Identifier: Apache-2.0
-- Demo seed data (public display names only). Run AFTER migrations: psql "$DATABASE_URL" -f db/seed/demo.sql
-- org_id = blake2b_256(upper(canonical_id)) - same as orgIdOf() in @medseal/shared.
INSERT INTO organisations(org_id, canonical_id, display_name, country_iso2, kind, website) VALUES
  ('ef90b8fa3e719447b0c26e679cb16ac484a14ae28105f9f364c6517a74567d2b','LK-NMRA','National Medicines Regulatory Authority','LK','regulator','https://nmra.gov.lk'),
  ('4c2b114a7120b1b01aec37206ade80874a3876782451f88326960b8914000a9b','LK-MSD','Medical Supplies Division','LK','msd',NULL),
  ('4ba4770d2e2a8c920595efef7430b8712c334409ab249643e26570f6ca52c1a2','LK-CUSTOMS','Sri Lanka Customs','LK','customs','https://www.customs.gov.lk'),
  ('bc85c9c64f46e5f1a4466b7d9a2edb0db0124ccf25788dcec75ff22021bc20b2','LK-NMQAL','National Medicines Quality Assurance Laboratory','LK','lab',NULL),
  ('1199b8779c1d36dc8c794240f1771d59f96716cc0cb1e6580c38d4090514b53d','XX-DEMO-LAB-0002','Demo Independent Lab Two (fictional, for re-tests)','XX','lab',NULL),
  ('ee9077ce6e9383a68957d5b2292970bc49de439c54a0520d2b070eadf5dae4cb','XX-DEMO-PHARMA-0001','Demo Pharma One (fictional)','XX','manufacturer',NULL),
  ('00b252a0976ee94615fc77053a5be9e356ffe88ea7059d18caa8afb032ce1981','XX-DEMO-PHARMA-0002','Demo Pharma Two (fictional)','XX','manufacturer',NULL),
  ('4b19c2a93e7cf6a12681bb7e2fea4886360970b852b08fc89bca0a9ef89de1bf','LK-UOP-RELAY','University relayer (demo)','LK','relayer_operator',NULL),
  ('9b049bf9f1f237faedcc207b489c1b5fcce111318ffd258367703428c2a186d6','LK-TEAM-RELAY','MedSeal team relayer (demo)','LK','relayer_operator',NULL),
  ('b3501a89c63448a58b0a615a16c292a441f3297d5f39ac604f099ad0f3e031ef','LK-NGO-RELAY','NGO relayer (demo)','LK','relayer_operator',NULL)
ON CONFLICT (org_id) DO NOTHING;

INSERT INTO products(gtin, generic_name, brand_name, strength, dosage_form, manufacturer_org, label_reference) VALUES
  ('08901234567890','Human Immunoglobulin','DemoGlobulin','5 g / 100 ml','solution for infusion','ee9077ce6e9383a68957d5b2292970bc49de439c54a0520d2b070eadf5dae4cb','{"lines":["HUMAN IMMUNOGLOBULIN","5 g/100 ml"]}'),
  ('05012345678900','Ceftriaxone','DemoCef','1 g','powder for injection','00b252a0976ee94615fc77053a5be9e356ffe88ea7059d18caa8afb032ce1981','{"lines":["CEFTRIAXONE","1 g"]}')
ON CONFLICT (gtin) DO NOTHING;
-- Public labels for signer keys are set by the operator after the indexer has mirrored the registry, e.g.:
-- UPDATE signers SET label='NMRA officer #1' WHERE vkh='<56 hex>';
