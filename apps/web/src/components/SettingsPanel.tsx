// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from 'react';
import type { Locale } from '../i18n.js';
import { t } from '../i18n.js';
import { idbSnapshotStore } from '../lib/snapshotStore.js';
import { browserStore, providerStatus, readSettings, snapshotVerifiedAt, writeSettings, type ScannerSettings } from '../lib/settingsStore.js';

const ENV = (import.meta as unknown as { env?: Record<string, string> }).env ?? {};

export function SettingsBody({ settings, providers, verifiedAt, onChange }: {
  settings: ScannerSettings;
  providers: { names: string[]; quorum: boolean };
  verifiedAt: string | null;
  onChange: (next: ScannerSettings) => void;
}) {
  const locale = settings.locale;
  return (
    <form className="settings" onSubmit={(event) => event.preventDefault()}>
      <label>{t('settings.language', locale)}
        <select value={settings.locale} onChange={(event) => onChange({ ...settings, locale: event.target.value as Locale })}>
          <option value="en">EN</option>
          <option value="si">SI</option>
          <option value="ta">TA</option>
        </select>
      </label>
      <p>{t('settings.providers', locale)} {providers.names.join(', ') || '—'}. {providers.quorum ? t('settings.quorum', locale) : t('settings.short', locale)}</p>
      <p>{t('settings.snapshot', locale)} {verifiedAt ?? t('settings.none', locale)}</p>
      <label>
        <input type="checkbox" checked={settings.telemetry} onChange={(event) => onChange({ ...settings, telemetry: event.target.checked })} />
        {t('settings.telemetry', locale)}
      </label>
      {settings.telemetry ? (
        <label>{t('settings.district', locale)}
          <input value={settings.district} maxLength={2} onChange={(event) => onChange({ ...settings, district: event.target.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2) })} />
        </label>
      ) : <p>{t('settings.off', locale)}</p>}
    </form>
  );
}

export function SettingsPanel() {
  const [settings, setSettings] = useState<ScannerSettings>(() => readSettings());
  const [verifiedAt, setVerifiedAt] = useState<string | null>(null);
  useEffect(() => {
    writeSettings(settings);
    document.documentElement.lang = settings.locale;
  }, [settings]);
  useEffect(() => {
    void idbSnapshotStore.get().then((snap) => setVerifiedAt(snapshotVerifiedAt(snap))).catch(() => setVerifiedAt(null));
  }, []);
  return (
    <SettingsBody settings={settings} providers={providerStatus(ENV.VITE_CHAIN_PROVIDERS ?? '')} verifiedAt={verifiedAt} onChange={setSettings} />
  );
}
