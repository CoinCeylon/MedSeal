// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';
import type { LabelResult } from '../lib/labcheck.js';
import { assessLabel, publishLabel } from '../lib/labelView.js';
import type { ResultModel } from '../lib/resultView.js';
import { api } from '../lib/api.js';
import { t, type Locale } from '../i18n.js';

function expectedOf(model: ResultModel) {
  const { batchNo, expiry, gtin } = model.product;
  if (!batchNo || !expiry || !gtin) return null;
  return { batchNo, expiry, gtin };
}

export function LabelSheet({ model, preview = null, locale = 'en', store = api.labelCheck }: {
  model: ResultModel; preview?: LabelResult | null; locale?: Locale;
  store?: (body: unknown) => Promise<unknown>;
}) {
  const expected = expectedOf(model);
  const [printed, setPrinted] = useState('');
  const [result, setResult] = useState<LabelResult | null>(preview);
  const [unread, setUnread] = useState(false);

  async function show(next: LabelResult) {
    setUnread(false);
    setResult(next);
    await publishLabel(model.batchKey, next, store);
  }

  return (
    <aside className="sheet">
      <h2>SC-5</h2>
      <p>{t('result.labelNote', locale)}</p>
      <label>{t('result.labelPhoto', locale)}
        <input type="file" accept="image/*" onChange={(event) => {
          const file = event.target.files?.[0];
          if (!file || !expected) return;
          void import('../lib/labcheck.js').then(({ runLabelCheck }) => runLabelCheck(file, expected))
            .then((next) => show(next))
            .catch(() => { setUnread(true); setResult(null); });
        }} />
      </label>
      <label>{t('result.labelPrinted', locale)}
        <textarea value={printed} onChange={(event) => setPrinted(event.target.value)} />
      </label>
      <button type="button" onClick={() => { if (expected) void show(assessLabel(printed, expected)); }}>{t('result.labelCompare', locale)}</button>
      {!expected ? <p>{t('result.labelMissing', locale)}</p> : null}
      {unread ? <p role="alert">{t('result.labelUnread', locale)}</p> : null}
      {result && result.mismatches.length > 0 ? <p role="alert">{t('result.labelWarn', locale)}</p> : null}
      {result && result.mismatches.length === 0 ? <p>{t('result.labelMatch', locale)}</p> : null}
    </aside>
  );
}
