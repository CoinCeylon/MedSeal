// SPDX-License-Identifier: Apache-2.0
// SC-8. Telemetry is off until the user opts in. The request has no device id and no IP.
import { validSignerCount, type SignedSnapshot } from '../../../../packages/shared/src/index.js';
import type { Colour } from '../../../../packages/shared/src/index.js';
import type { Locale } from '../i18n.js';
import { PINNED_KEYS, SNAPSHOT_THRESHOLD } from './offline.js';

export interface ScannerSettings { locale: Locale; telemetry: boolean; district: string }
export interface SettingStore { getItem(key: string): string | null; setItem(key: string, value: string): void }

const KEY = 'medseal.scanner';
const LOCALES: Locale[] = ['en', 'si', 'ta'];

export function browserStore(): SettingStore {
  if (typeof localStorage === 'undefined') {
    const mem = new Map<string, string>();
    return { getItem: (key) => mem.get(key) ?? null, setItem: (key, value) => { mem.set(key, value); } };
  }
  return localStorage;
}

export function defaultSettings(): ScannerSettings {
  return { locale: 'en', telemetry: false, district: '' };
}

export function readSettings(store: SettingStore = browserStore()): ScannerSettings {
  const fallback = defaultSettings();
  try {
    const raw = JSON.parse(store.getItem(KEY) ?? '');
    if (!raw || typeof raw !== 'object') return fallback;
    const locale = LOCALES.includes(raw.locale) ? raw.locale as Locale : fallback.locale;
    return { locale, telemetry: raw.telemetry === true, district: typeof raw.district === 'string' ? raw.district : '' };
  } catch {
    return fallback;
  }
}

export function writeSettings(next: ScannerSettings, store: SettingStore = browserStore()): void {
  store.setItem(KEY, JSON.stringify({ locale: next.locale, telemetry: next.telemetry === true, district: next.district }));
}

export function providerStatus(config: string): { names: string[]; quorum: boolean } {
  const names = config.split(',').map((part) => part.trim()).filter(Boolean);
  return { names, quorum: names.length >= 2 };
}

export function snapshotVerifiedAt(snap: SignedSnapshot | null, pinned = PINNED_KEYS, k = SNAPSHOT_THRESHOLD): string | null {
  if (!snap || validSignerCount(snap, pinned) < k) return null;
  try {
    const created = (JSON.parse(snap.body) as { createdAt?: unknown }).createdAt;
    return typeof created === 'string' ? created : null;
  } catch {
    return null;
  }
}

/** API-23. Returns false, and does not call the network, when telemetry is off. */
export async function maybeSendTelemetry(settings: ScannerSettings, batchKey: string | null, colour: Colour,
  post: (body: unknown) => Promise<unknown>): Promise<boolean> {
  if (!settings.telemetry || !batchKey) return false;
  const body: { batchKey: string; resultColour: Colour; labelCheck: 'skipped'; districtCode?: string } = {
    batchKey, resultColour: colour, labelCheck: 'skipped',
  };
  if (/^[A-Z]{2}$/.test(settings.district)) body.districtCode = settings.district;
  await post(body);
  return true;
}
