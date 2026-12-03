// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from 'react';
import { loadCheckedBatch } from '../lib/api.js';
import { documentHashes, documentHref, evidenceEntries, INDEPENDENT_CHECK, timelineEntries } from '../lib/detailsView.js';
import { modelWhenUnconfirmed } from '../lib/offlineView.js';
import { RESULT_TIMEOUT_MS, toAssetId, toResultModel, waitingModel, type ResultModel } from '../lib/resultView.js';
import { idbSnapshotStore } from '../lib/snapshotStore.js';
import type { TimelineEntry } from './EntryTimeline.js';
import { EntryTimeline } from './EntryTimeline.js';
import { ColourPanel } from './ColourPanel.js';
import { TrustBadge } from './TrustBadge.js';
import { t, type Locale } from '../i18n.js';

export function DetailsBody({ model, entries, documents, locale = 'en' }: {
  model: ResultModel; entries: TimelineEntry[]; documents: string[]; locale?: Locale;
}) {
  return (
    <section className="details">
      <ColourPanel colour={model.colour} rule={model.rule} locale={locale} greyVariant={model.greyVariant ?? (model.state === 'UNVERIFIED' ? 'unverified' : 'unknown')} />
      <TrustBadge state={model.state} explorer={model.explorer} locale={locale} />
      {model.explorer ? <p><a href={model.explorer}>{t('trust.explorer', locale)}</a></p> : null}
      <EntryTimeline entries={entries} />
      <ul>
        {documents.map((doc) => <li key={doc}><a href={documentHref(doc)}>{doc}</a></li>)}
      </ul>
      <p>{INDEPENDENT_CHECK}</p>
    </section>
  );
}

export function DetailsPanel({ assetParam, locale = 'en', load = loadCheckedBatch }: {
  assetParam: string; locale?: Locale; load?: typeof loadCheckedBatch;
}) {
  const [model, setModel] = useState<ResultModel | null>(null);
  const [entries, setEntries] = useState<unknown>([]);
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
      const next = await modelWhenUnconfirmed(id, result, () => idbSnapshotStore.get());
      if (stop) return;
      setEntries(evidenceEntries(Boolean(result.chain?.ok), result.chain?.batch?.entries, result.api?.entries));
      setModel(next.offline ? next : toResultModel(result));
    }).catch(async () => {
      if (!stop) setModel(await modelWhenUnconfirmed(id, null, () => idbSnapshotStore.get()));
    });
    return () => { stop = true; clearTimeout(timer); };
  }, [assetParam, load]);
  if (!model) return <p role="status">{t('scan.checking', locale)}</p>;
  return <DetailsBody model={model} entries={timelineEntries(entries)} documents={documentHashes(entries)} locale={locale} />;
}
