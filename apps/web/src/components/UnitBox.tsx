// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import type { ResultModel } from '../lib/resultView.js';
import { loadUnit, type UnitView } from '../lib/unitView.js';
import { t, type Locale } from '../i18n.js';

export function UnitBox({ model, serial, preview = null, locale = 'en',
  proof = api.unitProof, scan = api.unitScan }: {
  model: ResultModel; serial: string; preview?: UnitView | null; locale?: Locale;
  proof?: (batchKey: string, serial: string) => Promise<unknown>;
  scan?: (body: unknown) => Promise<unknown>;
}) {
  const [view, setView] = useState<UnitView | null>(preview);
  const [code, setCode] = useState('');
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    if (preview) return;
    if (!model.batchKey) {
      setView({ serial, member: 'not-member', warnings: [], dispensedOk: null });
      return;
    }
    let stop = false;
    void loadUnit(model.batchKey, serial, proof, scan).then((next) => { if (!stop) setView(next); });
    return () => { stop = true; };
  }, [preview, model.batchKey, serial]);

  async function mark() {
    if (!/^[A-Za-z0-9]{12}$/.test(code) || !model.batchKey) {
      setNote('wrong');
      return;
    }
    try {
      const recorded = await scan({ batchKey: model.batchKey, serial, dispensed: { scratchCode: code } }) as { warnings?: string[]; dispensedOk?: boolean | null };
      setView((current) => current ? {
        ...current,
        warnings: Array.isArray(recorded.warnings) ? recorded.warnings : current.warnings,
        dispensedOk: typeof recorded.dispensedOk === 'boolean' ? recorded.dispensedOk : current.dispensedOk,
      } : current);
      setNote(null);
    } catch { setNote('unread'); }
  }

  return (
    <section data-unit="v2">
      <h2>SC-6</h2>
      <p>{t('result.unit', locale)} {serial}</p>
      {view?.member === 'member' ? <p>{t('result.unitMember', locale)}</p> : null}
      {view?.member === 'not-member' ? <p>{t('result.unitMissing', locale)}</p> : null}
      {view?.member === 'no-units' ? <p>{t('result.unitNone', locale)}</p> : null}
      {view?.warnings.includes('ALREADY_DISPENSED') ? <p>{t('result.unitDispensed', locale)}</p> : null}
      {view?.warnings.includes('MULTI_DISTRICT') ? <p>{t('result.unitDistricts', locale)}</p> : null}
      {view?.warnings.includes('MANY_SCANS') ? <p>{t('result.unitMany', locale)}</p> : null}
      {view?.warnings.includes('SCRATCH_CODE_WRONG') || note === 'wrong' ? <p>{t('result.unitWrong', locale)}</p> : null}
      {view?.member === 'member' ? (
        <form onSubmit={(event) => { event.preventDefault(); void mark(); }}>
          <label>{t('result.unitScratch', locale)}
            <input value={code} onChange={(event) => setCode(event.target.value)} autoComplete="off" />
          </label>
          <button type="submit">{t('result.unitMark', locale)}</button>
        </form>
      ) : null}
    </section>
  );
}
