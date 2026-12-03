-- migrate:up
-- SPDX-License-Identifier: Apache-2.0
-- Security hardening (guide Section 14). The database is a CACHE of the chain, never a source
-- of truth. This migration (1) stores the raw chain proof for every record so clients can check
-- it, (2) splits database rights so only the indexer can write chain-mirror tables, (3) adds a
-- hash-chained, append-only audit log, (4) records integrity incidents found by reconciliation,
-- and (5) adds tables for co-signed decisions, per-unit serials and multi-signature snapshots.

-- (1) chain proof columns, filled by the indexer from the raw UTxO
ALTER TABLE batches
  ADD COLUMN datum_cbor          text,
  ADD COLUMN datum_hash          hex32,
  ADD COLUMN integrity_status    text NOT NULL DEFAULT 'unchecked'
             CHECK (integrity_status IN ('unchecked','verified','mismatch')),
  ADD COLUMN integrity_checked_at timestamptz;
ALTER TABLE registry_versions ADD COLUMN datum_hash hex32;

-- (4) what reconciliation found
CREATE TABLE integrity_incidents (
  id           bigserial PRIMARY KEY,
  kind         text NOT NULL,               -- DATUM_MISMATCH | COLOUR_MISMATCH | MISSING_IN_DB | AUDIT_CHAIN_BROKEN | ANCHOR_MISMATCH
  asset_id     text,
  db_value     jsonb,
  chain_value  jsonb,
  action       text NOT NULL,               -- e.g. 'rebuilt-from-chain', 'alert-only'
  detected_at  timestamptz NOT NULL DEFAULT now(),
  resolved_at  timestamptz
);
CREATE INDEX integrity_incidents_open_idx ON integrity_incidents(detected_at DESC) WHERE resolved_at IS NULL;

-- (3) append-only, hash-chained audit log of every change to safety-relevant tables
CREATE TABLE audit_log (
  seq        bigserial PRIMARY KEY,
  at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  db_user    text NOT NULL DEFAULT current_user,
  table_name text NOT NULL,
  op         text NOT NULL,
  row_data   jsonb NOT NULL,
  prev_hash  hex32 NOT NULL,
  hash       hex32 NOT NULL
);
CREATE TABLE audit_anchors (                -- daily head of audit_log written into Cardano tx metadata
  seq        bigint PRIMARY KEY REFERENCES audit_log(seq),
  head       hex32 NOT NULL,
  tx_hash    hex32,
  anchored_at timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION audit_row() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  prev text;
  rec  jsonb;
  h    text;
BEGIN
  PERFORM pg_advisory_xact_lock(6713);      -- one writer at a time keeps the chain linear
  SELECT hash INTO prev FROM audit_log ORDER BY seq DESC LIMIT 1;
  prev := coalesce(prev, repeat('0', 64));
  rec := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  h := encode(sha256(convert_to(prev || '|' || TG_TABLE_NAME || '|' || TG_OP || '|' || rec::text, 'UTF8')), 'hex');
  INSERT INTO audit_log(table_name, op, row_data, prev_hash, hash) VALUES (TG_TABLE_NAME, TG_OP, rec, prev, h);
  RETURN NULL;
END $$;

CREATE FUNCTION audit_log_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only';
END $$;
CREATE TRIGGER audit_log_no_update BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_log_immutable();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log FOR EACH STATEMENT EXECUTE FUNCTION audit_log_immutable();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['registry_versions','signers','batches','batch_entries','midnight_counts','midnight_alerts',
                           'snapshots'] LOOP
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row()',
                   t || '_audit', t);
  END LOOP;
END $$;

-- (5a) two-person rule: a decision that needs a second regulator's signature
CREATE TABLE cosign_requests (
  id               bigserial PRIMARY KEY,
  asset_id         text NOT NULL,
  entry            jsonb NOT NULL,
  unsigned_tx      text NOT NULL,
  required_signers text[] NOT NULL,
  created_by       hex28 NOT NULL,
  status           text NOT NULL DEFAULT 'collecting' CHECK (status IN ('collecting','submitted','expired','failed')),
  tx_hash          text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL
);
CREATE TABLE cosign_witnesses (
  request_id   bigint NOT NULL REFERENCES cosign_requests(id) ON DELETE CASCADE,
  signer_vkh   hex28 NOT NULL,
  witness_cbor text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (request_id, signer_vkh)
);

-- (5b) per-unit serials (anti-cloning). Only hashes are stored, never the serials or scratch codes.
CREATE TABLE unit_sets (
  batch_key    hex32 PRIMARY KEY,
  doc          text NOT NULL,               -- exact canonical UnitSetDoc JSON; sha256(doc) = on-chain doc_hash
  doc_hash     hex32 NOT NULL,
  unit_root    hex32 NOT NULL,
  unit_count   integer NOT NULL CHECK (unit_count > 0),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE unit_leaves (
  batch_key     hex32 NOT NULL REFERENCES unit_sets(batch_key) ON DELETE CASCADE,
  idx           integer NOT NULL,
  leaf          hex32 NOT NULL,
  scratch_commit hex32 NOT NULL,
  serial_hash   hex32 NOT NULL,             -- blake2b(serial): lookup key, the serial itself is not stored
  PRIMARY KEY (batch_key, idx),
  UNIQUE (batch_key, serial_hash)
);
CREATE TABLE unit_scans (                   -- advisory clone detection; district only, no IP, hour precision
  batch_key    hex32 NOT NULL,
  serial_hash  hex32 NOT NULL,
  scan_count   integer NOT NULL DEFAULT 0,
  districts    text[] NOT NULL DEFAULT '{}',
  first_hour   timestamptz NOT NULL,
  last_hour    timestamptz NOT NULL,
  dispensed_at timestamptz,                 -- set when the scratch code was verified at dispensing
  PRIMARY KEY (batch_key, serial_hash)
);

-- (5c) multi-signature snapshots (v2). The API only STORES them; it holds no snapshot key.
ALTER TABLE snapshots ALTER COLUMN signature DROP NOT NULL, ALTER COLUMN key_id DROP NOT NULL,
  ADD COLUMN version integer NOT NULL DEFAULT 1;
CREATE TABLE snapshot_signatures (
  snapshot_id bigint NOT NULL REFERENCES snapshots(id) ON DELETE CASCADE,
  key_id      text NOT NULL,
  sig         text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (snapshot_id, key_id)
);
CREATE TRIGGER snapshot_signatures_audit AFTER INSERT OR UPDATE OR DELETE ON snapshot_signatures
  FOR EACH ROW EXECUTE FUNCTION audit_row();

ALTER TABLE chain_cursor DROP CONSTRAINT chain_cursor_source_check,
  ADD CONSTRAINT chain_cursor_source_check CHECK (source IN ('cardano_registry','cardano_batches','midnight_reports','key_activity'));

-- key-activity notifications: an organisation is told about every entry signed with its keys
CREATE TABLE org_notifications (
  org_id      hex32 PRIMARY KEY,
  webhook_url text NOT NULL CHECK (webhook_url LIKE 'https://%'),
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- (2) least-privilege roles. Created NOLOGIN; operations sets passwords with
--   ALTER ROLE medseal_indexer LOGIN PASSWORD '...';  (see infra/db-roles.sql)
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['medseal_indexer','medseal_api','medseal_ai','medseal_readonly'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('CREATE ROLE %I NOLOGIN', r); END IF;
  END LOOP;
END $$;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO medseal_indexer, medseal_api, medseal_ai, medseal_readonly;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO medseal_indexer, medseal_api, medseal_ai, medseal_readonly;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO medseal_indexer, medseal_api, medseal_ai;

-- indexer/worker: the ONLY writer of chain-mirror tables
GRANT INSERT, UPDATE, DELETE ON chain_cursor, registry_versions, signers, batches, batch_entries,
  midnight_counts, midnight_alerts, integrity_incidents, audit_anchors, unit_scans TO medseal_indexer;
GRANT INSERT, UPDATE ON relay_jobs, relay_signatures TO medseal_indexer;
GRANT DELETE ON scan_events, label_checks, auth_challenges, snapshots, snapshot_signatures TO medseal_indexer;   -- retention job

-- API: telemetry, documents, auth, disputes, governance, relay, co-sign, units, snapshot storage. NOT chain tables.
GRANT INSERT ON scan_events, label_checks, documents, manufacturer_disputes, snapshots, snapshot_signatures,
  unit_sets, unit_leaves TO medseal_api;
GRANT INSERT, UPDATE ON auth_challenges, governance_proposals, governance_witnesses, relay_jobs, relay_signatures,
  cosign_requests, cosign_witnesses, unit_scans TO medseal_api;
GRANT UPDATE ON documents TO medseal_api;

-- AI service: reads telemetry and records, writes only its own advisory tables
GRANT INSERT, UPDATE ON ai_risk_scores, ai_anomalies TO medseal_ai;

-- nobody (except the owner, i.e. the migration superuser) may rewrite the audit log
REVOKE UPDATE, DELETE, TRUNCATE ON audit_log FROM medseal_indexer, medseal_api, medseal_ai, medseal_readonly;

-- migrate:down
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM medseal_indexer, medseal_api, medseal_ai, medseal_readonly;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM medseal_indexer, medseal_api, medseal_ai, medseal_readonly;
REVOKE USAGE ON SCHEMA public FROM medseal_indexer, medseal_api, medseal_ai, medseal_readonly;
DROP TABLE IF EXISTS org_notifications, snapshot_signatures, unit_scans, unit_leaves, unit_sets, cosign_witnesses,
  cosign_requests, audit_anchors, integrity_incidents;
DROP TRIGGER IF EXISTS registry_versions_audit ON registry_versions;
DROP TRIGGER IF EXISTS signers_audit ON signers;
DROP TRIGGER IF EXISTS batches_audit ON batches;
DROP TRIGGER IF EXISTS batch_entries_audit ON batch_entries;
DROP TRIGGER IF EXISTS midnight_counts_audit ON midnight_counts;
DROP TRIGGER IF EXISTS midnight_alerts_audit ON midnight_alerts;
DROP TRIGGER IF EXISTS snapshots_audit ON snapshots;
DROP TABLE IF EXISTS audit_log;
DELETE FROM chain_cursor WHERE source='key_activity';
ALTER TABLE chain_cursor DROP CONSTRAINT chain_cursor_source_check,
  ADD CONSTRAINT chain_cursor_source_check CHECK (source IN ('cardano_registry','cardano_batches','midnight_reports'));
DROP FUNCTION IF EXISTS audit_row(), audit_log_immutable();
DELETE FROM snapshots WHERE signature IS NULL;
ALTER TABLE snapshots DROP COLUMN version, ALTER COLUMN signature SET NOT NULL, ALTER COLUMN key_id SET NOT NULL;
ALTER TABLE registry_versions DROP COLUMN datum_hash;
ALTER TABLE batches DROP COLUMN datum_cbor, DROP COLUMN datum_hash, DROP COLUMN integrity_status, DROP COLUMN integrity_checked_at;
