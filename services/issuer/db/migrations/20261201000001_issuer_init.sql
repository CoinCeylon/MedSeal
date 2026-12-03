-- migrate:up
-- SPDX-License-Identifier: Apache-2.0
-- Credential issuer database (SEPARATE database, separate credentials, never exposed publicly).
-- Holds the minimum needed to stop double enrolment. It does NOT store the credential leaf,
-- so the issuer cannot later link a report to a person even if this DB leaks.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE hospitals (
  hospital_code   text PRIMARY KEY CHECK (hospital_code ~ '^[A-Z0-9-]{3,16}$'),  -- e.g. 'TH-PERA'
  name            text NOT NULL,
  district_code   char(2) NOT NULL,
  hsk_ciphertext  bytea NOT NULL,     -- AES-256-GCM(hsk) under ISSUER_KEK; 12-byte IV prefix
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE enrolments (
  id              bigserial PRIMARY KEY,
  licence_hmac    text NOT NULL UNIQUE,   -- HMAC-SHA256(ISSUER_PEPPER, council || ':' || licence_no)
  council         text NOT NULL CHECK (council IN ('SLMC','SLNC','PHARM')),
  hospital_code   text NOT NULL REFERENCES hospitals(hospital_code),
  status          text NOT NULL CHECK (status IN ('verified','enrolled','revoked')),
  epoch           integer NOT NULL DEFAULT 1,
  midnight_tx     text,
  enrolled_at     timestamptz
);

CREATE TABLE enrol_tokens (               -- one-time codes handed out in person by the hospital
  token_hash      text PRIMARY KEY,       -- SHA-256 of the 12-char code
  hospital_code   text NOT NULL REFERENCES hospitals(hospital_code),
  expires_at      timestamptz NOT NULL,
  used_at         timestamptz
);

-- migrate:down
DROP TABLE IF EXISTS enrol_tokens, enrolments, hospitals;
