// SPDX-License-Identifier: Apache-2.0
import { useState, type FormEvent } from 'react';
import { t, type Locale } from '../i18n.js';

export function BatchSearch({ locale = 'en', onSearch }: {
  locale?: Locale; onSearch?: (query: { gtin: string; batchNo: string }) => void;
}) {
  const [gtin, setGtin] = useState('');
  const [batchNo, setBatchNo] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSearch?.({ gtin, batchNo });
  };
  return (
    <form className="batch-search" onSubmit={submit}>
      <label>{t('search.gtin', locale)} <input name="gtin" value={gtin} onChange={(event) => setGtin(event.target.value)} /></label>
      <label>{t('search.batch', locale)} <input name="batchNo" value={batchNo} onChange={(event) => setBatchNo(event.target.value)} /></label>
      <button type="submit">{t('search.submit', locale)}</button>
    </form>
  );
}
