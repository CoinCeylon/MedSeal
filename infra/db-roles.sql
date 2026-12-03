-- SPDX-License-Identifier: Apache-2.0
-- Run after migrations (compose service db-roles). Gives the NOLOGIN roles from migration 3 a login.
-- The migration owner (medseal) stays the only superuser-like account; keep its password offline.
ALTER ROLE medseal_indexer  LOGIN PASSWORD :'pw_indexer';
ALTER ROLE medseal_api      LOGIN PASSWORD :'pw_api';
ALTER ROLE medseal_ai       LOGIN PASSWORD :'pw_ai';
ALTER ROLE medseal_readonly LOGIN PASSWORD :'pw_ro';      -- dashboards / analysts: SELECT only
