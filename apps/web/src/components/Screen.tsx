// SPDX-License-Identifier: Apache-2.0
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

export function Screen({ id, children }: { id: string; children?: ReactNode }) {
  return (
    <main>
      <nav>
        <Link to="/scan">SC-1</Link>
        <Link to="/b/demo.batch">SC-2</Link>
        <Link to="/b/demo.batch/details">SC-7</Link>
        <Link to="/scan/settings">SC-8</Link>
        <Link to="/report/enrol">RP-1</Link>
        <Link to="/report">RP-2</Link>
        <Link to="/report/describe">RP-3</Link>
        <Link to="/report/review">RP-4</Link>
        <Link to="/report/backup">RP-5</Link>
        <Link to="/hospital-admin">HA-1</Link>
        <Link to="/hospital-admin/handover">HA-2</Link>
        <Link to="/dashboard">DB-1</Link>
        <Link to="/dashboard/integrity">DB-2</Link>
      </nav>
      <h1>{id}</h1>
      {children}
    </main>
  );
}
