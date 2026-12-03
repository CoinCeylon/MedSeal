-- migrate:up
-- SPDX-License-Identifier: Apache-2.0
-- MedSeal LK public cache database (PostgreSQL 17). PUBLIC chain data + anonymous telemetry only.
-- Everything here can be rebuilt from Cardano + Midnight + IPFS (except scan_events and AI outputs).

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE DOMAIN hex28 AS text CHECK (VALUE ~ '^[0-9a-f]{56}$');
CREATE DOMAIN hex32 AS text CHECK (VALUE ~ '^[0-9a-f]{64}$');

CREATE TYPE signer_role   AS ENUM ('Manufacturer','Importer','Regulator','Customs','Lab','Relayer');
CREATE TYPE revoke_reason AS ENUM ('Rotated','Retired','Compromised');
CREATE TYPE entry_type    AS ENUM ('ManufacturerAttest','RegulatorAttest','CustomsAttest','LabResult','Distribution','Decision','Alert');
CREATE TYPE colour        AS ENUM ('GREEN','AMBER','RED','GREY');
CREATE TYPE relay_status  AS ENUM ('pending','signing','ready','submitted','confirmed','failed');
CREATE TYPE anomaly_status AS ENUM ('open','acknowledged','dismissed','escalated');

-- chain sync cursors (one row per source)
CREATE TABLE chain_cursor (
  source        text PRIMARY KEY CHECK (source IN ('cardano_registry','cardano_batches','midnight_reports')),
  last_slot     bigint,
  last_block    bigint,
  last_tx_hash  text,
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- public organisation directory (display names for on-chain org_id hashes)
CREATE TABLE organisations (
  org_id          hex32 PRIMARY KEY,              -- blake2b_256(canonical_id)
  canonical_id    text  NOT NULL UNIQUE,           -- e.g. 'LK-NMRA', 'XX-DEMO-PHARMA-0001'
  display_name    text  NOT NULL,
  country_iso2    char(2) NOT NULL,
  kind            text  NOT NULL CHECK (kind IN ('manufacturer','regulator','customs','lab','importer','msd','relayer_operator','governor')),
  website         text,
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- registry history (one row per registry datum version)
CREATE TABLE registry_versions (
  nonce              integer PRIMARY KEY CHECK (nonce >= 0),
  tx_hash            text NOT NULL UNIQUE,
  output_index       integer NOT NULL,
  governors          text[] NOT NULL,
  threshold          integer NOT NULL CHECK (threshold >= 1),
  relayer_threshold  integer NOT NULL CHECK (relayer_threshold >= 1),
  midnight_contract  hex32 NOT NULL,
  action             jsonb,                       -- decoded RegistryAction that produced this version
  datum_cbor         text NOT NULL,
  slot               bigint NOT NULL,
  block_time         timestamptz NOT NULL
);

-- current signer list (mirror of the latest RegistryDatum.signers)
CREATE TABLE signers (
  vkh             hex28 PRIMARY KEY,
  vk              hex32,
  role            signer_role NOT NULL,
  org_id          hex32 NOT NULL,
  label           text,                            -- public label, e.g. 'NMRA officer #3' (no personal names)
  active_from     timestamptz NOT NULL,
  revoked_at      timestamptz,
  revoked_reason  revoke_reason,
  added_in_nonce  integer NOT NULL REFERENCES registry_versions(nonce),
  CHECK (role <> 'Relayer' OR vk IS NOT NULL),
  CHECK ((revoked_at IS NULL) = (revoked_reason IS NULL))
);
CREATE INDEX signers_org_idx ON signers(org_id);
CREATE INDEX signers_role_idx ON signers(role) WHERE revoked_at IS NULL;

-- optional product catalogue for nicer UI (public; from NMRA register)
CREATE TABLE products (
  gtin            char(14) PRIMARY KEY CHECK (gtin ~ '^[0-9]{14}$'),
  generic_name    text NOT NULL,
  brand_name      text,
  strength        text,
  dosage_form     text,
  manufacturer_org hex32,
  label_reference jsonb                            -- expected label text/colours for the vision check
);

-- one row per on-chain batch record (a duplicate mint creates a second row with the same batch_key)
CREATE TABLE batches (
  id               bigserial PRIMARY KEY,
  policy_id        hex28 NOT NULL,
  batch_key        hex32 NOT NULL,                  -- = asset name
  asset_id         text GENERATED ALWAYS AS (policy_id || batch_key) STORED,
  mint_tx_hash     text NOT NULL UNIQUE,
  gtin             char(14) NOT NULL,
  batch_no         text NOT NULL,
  claimed_mfr_org  hex32 NOT NULL,
  quantity         integer NOT NULL CHECK (quantity > 0),
  expiry           timestamptz NOT NULL,
  importer_vkh     hex28 NOT NULL,
  utxo_tx_hash     text NOT NULL,                   -- current record UTxO
  utxo_index       integer NOT NULL,
  lovelace         bigint NOT NULL,
  entry_count      integer NOT NULL DEFAULT 0,
  colour           colour NOT NULL,
  colour_rule      text NOT NULL,
  colour_reasons   jsonb NOT NULL,
  missing_checks   text[] NOT NULL DEFAULT '{}',
  ai_risk          real CHECK (ai_risk BETWEEN 0 AND 1),
  created_at       timestamptz NOT NULL,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (utxo_tx_hash, utxo_index)
);
CREATE INDEX batches_key_idx    ON batches(batch_key);
CREATE INDEX batches_gtin_no_idx ON batches(gtin, batch_no);
CREATE INDEX batches_colour_idx ON batches(colour) WHERE colour <> 'GREEN';
CREATE INDEX batches_mfr_idx    ON batches(claimed_mfr_org);

CREATE VIEW batch_duplicates AS
  SELECT batch_key, count(*) AS record_count FROM batches GROUP BY batch_key;

-- decoded entries (append-only mirror of BatchDatum.entries)
CREATE TABLE batch_entries (
  batch_id     bigint NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
  entry_index  integer NOT NULL CHECK (entry_index >= 0),
  entry_type   entry_type NOT NULL,
  signer_vkh   hex28,                                -- NULL only for Alert
  payload      jsonb NOT NULL,                       -- full decoded Entry
  doc_hash     hex32,                                -- doc_hash / report_hash / entry_hash / note_hash
  at           timestamptz NOT NULL,                 -- tx validity lower bound
  tx_hash      text NOT NULL,
  PRIMARY KEY (batch_id, entry_index),
  CHECK ((entry_type = 'Alert') = (signer_vkh IS NULL))
);
CREATE INDEX batch_entries_type_idx ON batch_entries(entry_type, at DESC);
CREATE INDEX batch_entries_signer_idx ON batch_entries(signer_vkh);

-- documents whose hashes appear on-chain (files themselves live on IPFS)
CREATE TABLE documents (
  doc_hash      hex32 PRIMARY KEY,                    -- SHA-256 of the exact file bytes
  cid           text NOT NULL,                        -- IPFS CIDv1
  mime_type     text NOT NULL CHECK (mime_type IN ('application/pdf','image/png','image/jpeg','application/json')),
  size_bytes    integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 20971520),
  encrypted     boolean NOT NULL DEFAULT false,
  uploaded_by   hex28 NOT NULL,                       -- signer vkh (from JWT)
  uploaded_at   timestamptz NOT NULL DEFAULT now()
);

-- Midnight public state mirror
CREATE TABLE midnight_counts (
  batch_key       hex32 PRIMARY KEY,
  report_count    integer NOT NULL DEFAULT 0,
  hospital_count  integer NOT NULL DEFAULT 0,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE midnight_alerts (
  batch_key         hex32 PRIMARY KEY,
  alert_seq         integer NOT NULL UNIQUE CHECK (alert_seq >= 1),
  hospital_count    integer NOT NULL,
  report_count      integer NOT NULL,
  midnight_tx_hash  hex32 NOT NULL,
  block_height      bigint NOT NULL,
  detected_at       timestamptz NOT NULL DEFAULT now()
);

-- relay pipeline (Midnight alert -> Cardano AttachAlert)
CREATE TABLE relay_jobs (
  id               bigserial PRIMARY KEY,
  batch_key        hex32 NOT NULL,
  alert_seq        integer NOT NULL,
  msg              jsonb NOT NULL,                     -- AlertMsg
  payload_hex      hex32 NOT NULL,                     -- blake2b_256 payload that relayers sign
  status           relay_status NOT NULL DEFAULT 'pending',
  cardano_tx_hash  text,
  attempts         integer NOT NULL DEFAULT 0,
  last_error       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (batch_key, alert_seq)
);
CREATE TABLE relay_signatures (
  job_id      bigint NOT NULL REFERENCES relay_jobs(id) ON DELETE CASCADE,
  relayer_vk  hex32 NOT NULL,
  signature   text NOT NULL CHECK (signature ~ '^[0-9a-f]{128}$'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (job_id, relayer_vk)
);

-- anonymous scan telemetry (opt-in; NO IP, NO device id, NO user id)
CREATE TABLE scan_events (
  id             bigserial PRIMARY KEY,
  batch_key      hex32 NOT NULL,
  district_code  char(2) CHECK (district_code ~ '^[A-Z]{2}$'),  -- one of 25 districts, coarse
  facility_type  text CHECK (facility_type IN ('teaching','base','district','divisional','pharmacy','other')),
  result_colour  colour NOT NULL,
  label_check    text CHECK (label_check IN ('match','mismatch','skipped')),
  scanned_hour   timestamptz NOT NULL                 -- truncated to the hour on insert
);
CREATE INDEX scan_events_batch_time_idx ON scan_events(batch_key, scanned_hour);
CREATE INDEX scan_events_time_idx ON scan_events(scanned_hour);

-- AI outputs (advisory only)
CREATE TABLE ai_risk_scores (
  batch_key      hex32 NOT NULL,
  model_version  text NOT NULL,
  risk           real NOT NULL CHECK (risk BETWEEN 0 AND 1),
  top_factors    jsonb NOT NULL,
  computed_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (batch_key, model_version)
);
CREATE TABLE ai_anomalies (
  id             bigserial PRIMARY KEY,
  kind           text NOT NULL CHECK (kind IN ('scan_spike','geo_spread','overscan','lab_fail_cluster','waiver_cluster','report_burst','label_mismatch_cluster')),
  batch_key      hex32,
  mfr_org        hex32,
  district_code  char(2),
  score          real NOT NULL,
  details        jsonb NOT NULL,
  model_version  text NOT NULL,
  status         anomaly_status NOT NULL DEFAULT 'open',
  reviewed_by    hex28,                              -- regulator vkh
  reviewed_at    timestamptz,
  detected_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_anomalies_open_idx ON ai_anomalies(detected_at DESC) WHERE status = 'open';
CREATE TABLE label_checks (
  id             bigserial PRIMARY KEY,
  batch_key      hex32 NOT NULL,
  match_score    real NOT NULL CHECK (match_score BETWEEN 0 AND 1),
  mismatches     jsonb NOT NULL,                      -- e.g. [{"field":"batch_no","seen":"IG231OA"}]
  model_version  text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()  -- images are NEVER stored
);

-- signed offline snapshots
CREATE TABLE snapshots (
  id              bigserial PRIMARY KEY,
  created_at      timestamptz NOT NULL DEFAULT now(),
  body            text NOT NULL,                     -- exact canonical JSON text that was signed (NOT jsonb: key order matters)
  body_sha256     hex32 NOT NULL,
  signature       text NOT NULL,                     -- Ed25519 over body_sha256
  key_id          text NOT NULL,
  batch_count     integer NOT NULL
);

-- portal login challenges (CIP-30 signData)
CREATE TABLE auth_challenges (
  nonce        text PRIMARY KEY,
  address      text NOT NULL,
  expires_at   timestamptz NOT NULL,
  used_at      timestamptz
);

-- migrate:down
DROP TABLE IF EXISTS auth_challenges, snapshots, label_checks, ai_anomalies, ai_risk_scores, scan_events,
  relay_signatures, relay_jobs, midnight_alerts, midnight_counts, documents, batch_entries, products,
  signers, registry_versions, organisations, chain_cursor CASCADE;
DROP VIEW IF EXISTS batch_duplicates;
DROP TABLE IF EXISTS batches CASCADE;
DROP TYPE IF EXISTS anomaly_status, relay_status, colour, entry_type, revoke_reason, signer_role;
DROP DOMAIN IF EXISTS hex32, hex28;
