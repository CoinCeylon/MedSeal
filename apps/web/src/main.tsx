// SPDX-License-Identifier: Apache-2.0
import { Buffer } from 'buffer';
import process from 'process';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { startSnapshotRefresh } from './lib/snapshotStore.js';
import './app.css';

startSnapshotRefresh();

const host = globalThis as typeof globalThis & { Buffer: typeof Buffer; process: typeof process; global: typeof globalThis };
host.global = globalThis;
host.Buffer = Buffer;
host.process = process;

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
