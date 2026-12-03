// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, loadCheckedBatch, type CheckResult } from '../lib/api.js';
import { modelWhenUnconfirmed } from '../lib/offlineView.js';
import { RESULT_TIMEOUT_MS, toAssetId, type ResultModel } from '../lib/resultView.js';
import { idbSnapshotStore } from '../lib/snapshotStore.js';
import { maybeSendTelemetry, readSettings } from '../lib/settingsStore.js';
import { t, type Locale } from '../i18n.js';
import { ColourPanel } from './ColourPanel.js';
import { UnitBox } from './UnitBox.js';
import type { UnitView } from '../lib/unitView.js';
import { LabelSheet } from './LabelSheet.js';
import type { LabelResult } from '../lib/labcheck.js';
import { ReasonList } from './ReasonList.js';
import { TrustBadge } from './TrustBadge.js';

const ENV = (import.meta as unknown as { env?: Record<string, string> }).env ?? {};
export const reportAppEnabled = (ENV.VITE_REPORT_APP ?? '') === 'true';

export function ResultBody({ model, assetParam, reportEnabled = false, locale = 'en', labelPreview = null, serial = null, unitPreview = null }: {
  model: ResultModel; assetParam: string; reportEnabled?: boolean; locale?: Locale; labelPreview?: LabelResult | null;
  serial?: string | null; unitPreview?: UnitView | null;
}) {
  const [labelOpen, setLabelOpen] = useState(labelPreview != null);
  return (
    <section className="result" data-trust={model.state}>
      {model.offline ? <h2>SC-4</h2> : null}
      {model.state === 'CHAIN_MISMATCH' ? <h2>SC-3</h2> : null}
      <ColourPanel colour={model.colour} rule={model.rule} locale={locale} greyVariant={model.greyVariant ?? (model.state === 'UNVERIFIED' ? 'unverified' : 'unknown')} />
      <TrustBadge state={model.state} explorer={model.explorer} locale={locale} />
      {model.banner ? <p className={model.state === 'CHAIN_MISMATCH' ? 'mismatch' : 'banner'} role="alert">{model.banner}</p> : null}
      <p className="product-line">
        <span>{t('result.product', locale)} {model.product.name ?? '—'}</span>
        <span>{t('result.batch', locale)} {model.product.batchNo ?? '—'}</span>
        <span>{t('result.gtin', locale)} {model.product.gtin ?? '—'}</span>
        <span>{t('result.expiry', locale)} {model.product.expiry ?? '—'}</span>
      </p>
      <ul className="checks">
        <li>{t('result.manufacturer', locale)} {model.checks.manufacturer}</li>
        <li>{t('result.nmra', locale)} {model.checks.nmra}</li>
        <li>{t('result.customs', locale)} {model.checks.customs}</li>
        <li>{t('result.lab', locale)} {model.checks.lab}</li>
      </ul>
      <ReasonList reasons={model.reasons} locale={locale} />
      {model.reports || model.alerts.length > 0 ? (
        <section className="server-reported">
          <p>{t('result.server', locale)}</p>
          {model.reports ? <p>{t('result.reports', locale)} {model.reports.reportCount}. {t('result.hospitals', locale)} {model.reports.hospitalCount}.</p> : null}
          {model.alerts.map((alert) => <p key={alert.alertSeq}>{t('result.alert', locale)} {alert.alertSeq}. {t('result.hospitals', locale)} {alert.hospitalCount}.</p>)}
        </section>
      ) : null}
      {serial ? <UnitBox model={model} serial={serial} preview={unitPreview} locale={locale} /> : null}
      <p className="result-actions">
        <button type="button" onClick={() => setLabelOpen(true)}>{t('result.label', locale)}</button>
        <Link to={`/b/${assetParam}/details`}>{t('result.details', locale)}</Link>
        {reportEnabled ? <Link to="/report">{t('result.report', locale)}</Link> : null}
        <Link to="/scan">{t('result.next', locale)}</Link>
      </p>
      {labelOpen ? <LabelSheet model={model} preview={labelPreview} locale={locale} /> : null}
    </section>
  );
}

export function BatchResult({ assetParam, locale = 'en', reportEnabled = reportAppEnabled, load = loadCheckedBatch, serial = null }: {
  assetParam: string; locale?: Locale; reportEnabled?: boolean; serial?: string | null;
  load?: typeof loadCheckedBatch;
}) {
  const [model, setModel] = useState<ResultModel | null>(null);
  useEffect(() => {
    if (!model?.batchKey) return;
    void maybeSendTelemetry(readSettings(), model.batchKey, model.colour, api.scanEvent);
  }, [model]);
  useEffect(() => {
    let stop = false;
    setModel(null);
    const id = toAssetId(assetParam);
    const timer = setTimeout(() => {
      void modelWhenUnconfirmed(id, null, () => idbSnapshotStore.get()).then((offline) => {
        if (!stop) setModel((current) => current ?? offline);
      });
    }, RESULT_TIMEOUT_MS);
    load(id).then(async (result) => {
      if (stop) return;
      const alerts = await readServer(result).catch(() => ({ alerts: [], reports: undefined }));
      const next = await modelWhenUnconfirmed(id, result, () => idbSnapshotStore.get());
      if (!stop) setModel({ ...next, alerts: next.offline ? next.alerts : alerts.alerts, reports: next.offline ? next.reports : alerts.reports ?? next.reports });
    }).catch(async () => {
      if (stop) return;
      setModel(await modelWhenUnconfirmed(id, null, () => idbSnapshotStore.get()));
    });
    return () => { stop = true; clearTimeout(timer); };
  }, [assetParam, load]);
  if (!model) return <p role="status"><span className="spinner" /> {t('scan.checking', locale)}</p>;
  return <ResultBody model={model} assetParam={assetParam} reportEnabled={reportEnabled} locale={locale} serial={serial} />;
}

async function readServer(result: CheckResult): Promise<{ alerts: ResultModel['alerts']; reports?: ResultModel['reports'] }> {
  const assetId = typeof result.api?.assetId === 'string' ? result.api.assetId : '';
  const batchKey = result.chain?.ok ? result.chain.batch?.batchKey : result.api?.batchKey;
  const [alertBody, midnight] = await Promise.all([
    assetId ? api.alerts('active').catch(() => null) : Promise.resolve(null),
    typeof batchKey === 'string' ? api.midnight(batchKey).catch(() => null) : Promise.resolve(null),
  ]);
  const items = (alertBody as { items?: { assetId?: string; alertSeq?: number; hospitalCount?: number }[] } | null)?.items ?? [];
  const alerts = items.filter((item) => item.assetId === assetId && typeof item.alertSeq === 'number')
    .map((item) => ({ alertSeq: item.alertSeq as number, hospitalCount: Number(item.hospitalCount ?? 0) }));
  const reports = midnight && typeof midnight === 'object'
    ? { reportCount: Number((midnight as { reportCount?: number }).reportCount ?? 0), hospitalCount: Number((midnight as { hospitalCount?: number }).hospitalCount ?? 0) }
    : undefined;
  return { alerts, reports };
}
