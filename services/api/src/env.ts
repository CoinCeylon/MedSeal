// SPDX-License-Identifier: Apache-2.0
// All configuration comes from environment variables (see .env.example). Fails fast on start.
import { z } from 'zod';

const hex = (n: number) => z.string().regex(new RegExp(`^[0-9a-f]{${n * 2}}$`));
const Env = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(8080),
  DATABASE_URL: z.string().url(),
  PUBLIC_BASE_URL: z.string().url().default('http://localhost:5173'),
  CARDANO_NETWORK: z.literal('preprod').default('preprod'),
  BLOCKFROST_CARDANO_PROJECT_ID: z.string().startsWith('preprod'),
  MIDNIGHT_INDEXER_URL: z.string().url(),            // https://midnight-preprod.blockfrost.io/api/v0?project_id=...
  MIDNIGHT_CONTRACT_ADDRESS: z.string().regex(/^[0-9a-f]+$/),
  NETWORK_TAG: z.string().default('medseal:preprod:v1'),
  REGISTRY_SEED_TX: hex(32), REGISTRY_SEED_INDEX: z.coerce.number().int().min(0),
  REF_SCRIPT_TX: hex(32), REF_SEAL_INDEX: z.coerce.number().default(0), REF_REGISTRY_INDEX: z.coerce.number().default(1),
  JWT_SECRET: z.string().min(32),
  // The API holds NO snapshot signing key. It only stores snapshots signed by services/snapshot-signer
  // and co-signers. Same pinned list the clients use: "keyId:ed25519PubHex,keyId2:hex".
  SNAPSHOT_KEYS: z.string().default(''),
  SNAPSHOT_THRESHOLD: z.coerce.number().int().min(1).default(1),
  SNAPSHOT_PUBLISH_TOKEN: z.string().min(32).optional(),    // bearer token the snapshot signer uses to POST
  // independent providers for reconciliation (NOT the Blockfrost key the indexer uses)
  RECONCILE_PROVIDERS: z.string().default('koios'),
  ALERT_WEBHOOK_URL: z.string().url().optional(),            // integrity incidents go here (ops on-call)
  ANCHOR_MNEMONIC: z.string().optional(),                    // small fee wallet for daily audit-head anchors
  SCAN_CAP_PER_BATCH: z.coerce.number().int().default(5),    // telemetry rows per (client, batch, day)
  SCAN_CAP_PER_CLIENT: z.coerce.number().int().default(200), // telemetry rows per (client, day)
  SUBMITTER_MNEMONIC: z.string().optional(),         // fee wallet for AttachAlert (testnet only)
  IPFS_API_URL: z.string().url().default('http://ipfs:5001'),
  AI_URL: z.string().url().default('http://ai:8000'),
  AI_ENABLED: z.coerce.boolean().default(true),
  CORS_ORIGINS: z.string().default('http://localhost:5173'),
});
export type Env = z.infer<typeof Env>;
export const env: Env = Env.parse(process.env);
