// SPDX-License-Identifier: Apache-2.0
import { precacheAndRoute } from 'workbox-precaching';
import { startSnapshotRefresh } from './lib/snapshotStore.js';

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: Parameters<typeof precacheAndRoute>[0] };

precacheAndRoute(self.__WB_MANIFEST);
self.addEventListener('install', () => { self.skipWaiting(); });
self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim().then(() => { startSnapshotRefresh(); }));
});
