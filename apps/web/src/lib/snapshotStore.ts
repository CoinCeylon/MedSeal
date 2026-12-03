// SPDX-License-Identifier: Apache-2.0
// The only offline safety record is a signed snapshot. An API batch response is never stored here.
import { openDB } from 'idb';
import { validSignerCount, type SignedSnapshot } from '../../../../packages/shared/src/index.js';
import { API_BASE } from './api.js';
import { PINNED_KEYS, SNAPSHOT_THRESHOLD } from './offline.js';

export const SNAPSHOT_EVERY_MS = 10 * 60 * 1000;
const DB = 'medseal';
const STORE = 'kv';
const KEY = 'snapshot';

export interface SnapshotStore {
  get(): Promise<SignedSnapshot | null>;
  set(snap: SignedSnapshot): Promise<void>;
}

/** Accept a snapshot only when k pinned keys signed it. API-20 keys are not consulted. */
export function verifiedSnapshot(raw: unknown, pinned = PINNED_KEYS, k = SNAPSHOT_THRESHOLD): SignedSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Partial<SignedSnapshot>;
  if (typeof row.body !== 'string' || !Array.isArray(row.signatures)) return null;
  const snap = { body: row.body, signatures: row.signatures.filter((sig) => sig && typeof sig.keyId === 'string' && typeof sig.sig === 'string') };
  return validSignerCount(snap, pinned) >= k ? snap : null;
}

export function memorySnapshotStore(): SnapshotStore & { raw: SignedSnapshot | null } {
  const box: SnapshotStore & { raw: SignedSnapshot | null } = {
    raw: null,
    async get() { return box.raw ? { body: box.raw.body, signatures: box.raw.signatures } : null; },
    async set(snap) { box.raw = { body: snap.body, signatures: snap.signatures.map((sig) => ({ keyId: sig.keyId, sig: sig.sig })) }; },
  };
  return box;
}

async function db() {
  return openDB(DB, 1, { upgrade(database) { if (!database.objectStoreNames.contains(STORE)) database.createObjectStore(STORE); } });
}

export const idbSnapshotStore: SnapshotStore = {
  async get() {
    const row = await (await db()).get(STORE, KEY);
    if (!row || typeof row.body !== 'string' || !Array.isArray(row.signatures)) return null;
    return { body: row.body, signatures: row.signatures };
  },
  async set(snap) {
    await (await db()).put(STORE, { body: snap.body, signatures: snap.signatures.map((sig) => ({ keyId: sig.keyId, sig: sig.sig })) }, KEY);
  },
};

export async function refreshSnapshot(doFetch: typeof fetch = fetch, store: SnapshotStore = idbSnapshotStore): Promise<boolean> {
  try {
    const res = await doFetch(`${API_BASE}/v1/snapshot/latest`);
    if (!res.ok) return false;
    const snap = verifiedSnapshot(await res.json());
    if (!snap) return false;
    await store.set(snap);
    return true;
  } catch { return false; }
}

export function startSnapshotRefresh(pull: () => Promise<boolean> = () => refreshSnapshot()): ReturnType<typeof setInterval> {
  void pull();
  return setInterval(() => { void pull(); }, SNAPSHOT_EVERY_MS);
}
