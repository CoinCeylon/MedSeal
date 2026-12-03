// SPDX-License-Identifier: Apache-2.0
import { createBrowserRouter, RouterProvider } from 'react-router-dom';
import { BatchDetails, BatchPage, ScanHome, ScanSettings, titled } from './routes/pages.js';

export const router = createBrowserRouter([
  { path: '/', element: <ScanHome /> },
  { path: '/scan/settings', element: <ScanSettings /> },
  { path: '/scan', element: <ScanHome /> },
  { path: '/b/:assetId/details', element: <BatchDetails /> },
  { path: '/b/:assetId', element: <BatchPage /> },
  { path: '/report/enrol', element: <Enrol /> },
  { path: '/report/describe', element: <Describe /> },
  { path: '/report/review', element: <Review /> },
  { path: '/report/backup', element: <Backup /> },
  { path: '/report', element: <Report /> },
  { path: '/hospital-admin/handover', element: <Handover /> },
  { path: '/hospital-admin', element: <HospitalAdmin /> },
  { path: '/dashboard/integrity', element: <Integrity /> },
  { path: '/dashboard', element: <Dashboard /> },
]);

function Enrol() { return titled('RP-1')(); }
function Describe() { return titled('RP-3')(); }
function Review() { return titled('RP-4')(); }
function Backup() { return titled('RP-5')(); }
function Report() { return titled('RP-2')(); }
function Handover() { return titled('HA-2')(); }
function HospitalAdmin() { return titled('HA-1')(); }
function Integrity() { return titled('DB-2')(); }
function Dashboard() { return titled('DB-1')(); }

export function App() {
  return <RouterProvider router={router} />;
}
