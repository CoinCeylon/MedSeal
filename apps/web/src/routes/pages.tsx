// SPDX-License-Identifier: Apache-2.0
import { useParams, useSearchParams } from 'react-router-dom';
import { DetailsPanel } from '../components/DetailsPanel.js';
import { BatchResult } from '../components/ResultPanel.js';
import { SettingsPanel } from '../components/SettingsPanel.js';
import { Scanner } from '../components/ScanPanel.js';
import { Screen } from '../components/Screen.js';
import { unitSerial } from '../lib/unitView.js';

export const D4_SCREEN_IDS = ['SC-1', 'SC-2', 'SC-3', 'SC-4', 'SC-5', 'SC-6', 'SC-7', 'SC-8', 'RP-1', 'RP-2', 'RP-3', 'RP-4', 'RP-5', 'HA-1', 'HA-2', 'DB-1', 'DB-2'] as const;

export function ScanHome() {
  return (
    <Screen id="SC-1">
      <Scanner />
    </Screen>
  );
}

export function BatchPage() {
  const { assetId = '' } = useParams();
  const [params] = useSearchParams();
  return (
    <Screen id="SC-2">
      <BatchResult assetParam={assetId} serial={unitSerial(assetId, params.get('s'))} />
    </Screen>
  );
}

export function BatchDetails() {
  const { assetId = '' } = useParams();
  return (
    <Screen id="SC-7">
      <DetailsPanel assetParam={assetId} />
    </Screen>
  );
}

export function ScanSettings() {
  return (
    <Screen id="SC-8">
      <SettingsPanel />
    </Screen>
  );
}

export function titled(id: string) {
  return function Titled() { return <Screen id={id} />; };
}
