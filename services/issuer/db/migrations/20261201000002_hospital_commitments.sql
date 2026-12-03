-- migrate:up
-- SPDX-License-Identifier: Apache-2.0
-- Privacy gap I2 closed: the issuer no longer holds any hospital secret. Hospitals generate hsk
-- themselves and register only the commitment H("medseal:hosp", hsk) (also public on Midnight).
-- Existing hospitals must re-register with a fresh, hospital-generated hsk (old hsk values were
-- known to the issuer and are retired).
ALTER TABLE hospitals DROP COLUMN hsk_ciphertext,
  ADD COLUMN commitment text UNIQUE CHECK (commitment ~ '^[0-9a-f]{64}$'),
  ADD COLUMN registered_tx text;

-- migrate:down
ALTER TABLE hospitals DROP COLUMN registered_tx, DROP COLUMN commitment, ADD COLUMN hsk_ciphertext bytea;
