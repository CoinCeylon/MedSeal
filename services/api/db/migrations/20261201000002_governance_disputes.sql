-- migrate:up
-- SPDX-License-Identifier: Apache-2.0
-- Off-chain coordination tables. Nothing here is a source of truth: the registry UTxO is.
CREATE TYPE proposal_status AS ENUM ('collecting','ready','submitted','confirmed','expired','cancelled');

-- A governance proposal = one unsigned registry-update tx that governors sign partially.
CREATE TABLE governance_proposals (
  id               bigserial PRIMARY KEY,
  action           jsonb NOT NULL,                 -- RegistryAction (TS shape from @medseal/shared)
  base_nonce       integer NOT NULL,               -- registry nonce the tx spends; stale if nonce moved
  unsigned_tx      text NOT NULL,                  -- CBOR hex from buildRegistryUpdate
  required_signers text[] NOT NULL,                -- governor vkhs listed as required signers
  status           proposal_status NOT NULL DEFAULT 'collecting',
  created_by       hex28 NOT NULL,
  tx_hash          text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL            -- = tx validity upper bound
);
CREATE TABLE governance_witnesses (
  proposal_id   bigint NOT NULL REFERENCES governance_proposals(id) ON DELETE CASCADE,
  governor_vkh  hex28 NOT NULL,
  witness_cbor  text NOT NULL,                     -- result of wallet.signTx(cbor, true)
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (proposal_id, governor_vkh)
);

-- "We did NOT make this batch" - a manufacturer denial (public, shown on the dashboard).
CREATE TABLE manufacturer_disputes (
  id           bigserial PRIMARY KEY,
  batch_id     bigint NOT NULL REFERENCES batches(id),
  mfr_vkh      hex28 NOT NULL,
  statement    text NOT NULL CHECK (length(statement) BETWEEN 10 AND 2000),
  doc_hash     hex32,
  sig_cose     text NOT NULL,                      -- CIP-30 signData over sha256(statement)
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (batch_id, mfr_vkh)
);

-- migrate:down
DROP TABLE IF EXISTS manufacturer_disputes, governance_witnesses, governance_proposals;
DROP TYPE IF EXISTS proposal_status;
