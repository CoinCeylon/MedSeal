// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../lib/api.js';
import { batchPath, lookupBatches, targetFromQr, type LookupItem, type ScanPlan } from '../lib/scan.js';
import { t, type Locale } from '../i18n.js';
import { BatchSearch } from './BatchSearch.js';
import { ColourPanel } from './ColourPanel.js';

const reasonKey = {
  GTIN_INVALID: 'scan.gtin',
  BATCH_INVALID: 'scan.batch',
  QR_UNREADABLE: 'scan.unread',
  POLICY_MISMATCH: 'scan.policy',
  NONE: 'scan.none',
} as const;

export function ScanView({ camera, message, loading, choices, offline, preview, locale = 'en', onSearch, onPhoto, onChoose }: {
  camera: 'starting' | 'live' | 'denied';
  message?: string;
  loading?: boolean;
  choices?: LookupItem[];
  offline?: boolean;
  preview?: ReactNode;
  locale?: Locale;
  onSearch?: (query: { gtin: string; batchNo: string }) => void;
  onPhoto?: (file: File) => void;
  onChoose?: (assetId: string) => void;
}) {
  return (
    <section className="scan">
      {preview}
      {camera === 'starting' ? <p role="status">{t('scan.starting', locale)}</p> : null}
      {camera === 'denied' ? <p>{t('scan.camera', locale)}</p> : null}
      <form>
        <label>{t('scan.photo', locale)} <input name="photo" type="file" accept="image/*" onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) onPhoto?.(file);
        }} /></label>
      </form>
      <BatchSearch locale={locale} onSearch={onSearch} />
      {loading ? <p role="status"><span className="spinner" /> {t('scan.checking', locale)}</p> : null}
      {message ? <p role="alert">{message}</p> : null}
      {choices && choices.length > 1 ? (
        <div className="scan-choices">
          <p>{t('scan.choose', locale)}</p>
          {choices.map((item) => (
            <button type="button" key={item.assetId} onClick={() => onChoose?.(item.assetId)}>
              {item.claimedMfrName || t('scan.unknownMfr', locale)}
            </button>
          ))}
        </div>
      ) : null}
      {offline ? (
        <>
          <h2>SC-4</h2>
          <ColourPanel colour="GREY" rule="U" greyVariant="unverified" locale={locale} />
          <p>{t('scan.offline', locale)}</p>
        </>
      ) : null}
    </section>
  );
}

async function readCode(file: Blob): Promise<string> {
  const { BrowserQRCodeReader } = await import('@zxing/browser');
  const url = URL.createObjectURL(file);
  try { return (await new BrowserQRCodeReader().decodeFromImageUrl(url)).getText(); }
  finally { URL.revokeObjectURL(url); }
}

async function startCamera(video: HTMLVideoElement, onText: (text: string) => void) {
  const { BrowserQRCodeReader } = await import('@zxing/browser');
  return new BrowserQRCodeReader().decodeFromConstraints(
    { video: { facingMode: 'environment' } }, video, (result) => { if (result) onText(result.getText()); },
  );
}

const ENV = (import.meta as unknown as { env?: Record<string, string> }).env ?? {};

export function Scanner({ locale = 'en', sealPolicy = ENV.VITE_SEAL_POLICY ?? '', lookup, readImage = readCode, openCamera = startCamera }: {
  locale?: Locale;
  sealPolicy?: string;
  lookup?: (gtin: string, batchNo: string) => Promise<{ items?: LookupItem[] } | null>;
  readImage?: (file: Blob) => Promise<string>;
  openCamera?: (video: HTMLVideoElement, onText: (text: string) => void) => Promise<{ stop: () => void }>;
}) {
  const navigate = useNavigate();
  const videoRef = useRef<HTMLVideoElement>(null);
  const onCode = useRef<(text: string) => void>(() => {});
  const [camera, setCamera] = useState<'starting' | 'live' | 'denied'>('starting');
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);
  const [choices, setChoices] = useState<LookupItem[]>([]);
  const [offline, setOffline] = useState(false);

  const apply = (plan: ScanPlan) => {
    if (plan.kind === 'batch') {
      navigate(batchPath(plan.assetId, plan.serial));
      return;
    }
    setChoices(plan.kind === 'choose' ? plan.items : []);
    setOffline(plan.kind === 'offline');
    setMessage(plan.kind === 'stay' ? (plan.message || t(reasonKey[plan.reason], locale)) : '');
  };
  onCode.current = (text) => apply(targetFromQr(text, sealPolicy));

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let stopped = false;
    let controls: { stop: () => void } | undefined;
    openCamera(video, (text) => { if (!stopped) onCode.current(text); })
      .then((next) => { if (stopped) next.stop(); else { controls = next; setCamera('live'); } })
      .catch(() => { if (!stopped) setCamera('denied'); });
    return () => { stopped = true; controls?.stop(); };
  }, [openCamera]);

  const find = lookup ?? (async (gtin: string, batchNo: string) => api.lookup(gtin, batchNo) as Promise<{ items?: LookupItem[] } | null>);
  return (
    <ScanView camera={camera} message={message} loading={loading} choices={choices} offline={offline} locale={locale}
      preview={<video ref={videoRef} muted playsInline hidden={camera !== 'live'} />}
      onSearch={(query) => {
        setLoading(true);
        setMessage('');
        setOffline(false);
        void lookupBatches(query, { lookup: find }).then((plan) => { setLoading(false); apply(plan); });
      }}
      onPhoto={(file) => {
        void readImage(file).then((text) => apply(targetFromQr(text, sealPolicy))).catch(() => apply({ kind: 'stay', reason: 'QR_UNREADABLE' }));
      }}
      onChoose={(assetId) => apply({ kind: 'batch', assetId })} />
  );
}
