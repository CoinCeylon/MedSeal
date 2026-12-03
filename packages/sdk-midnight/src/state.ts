// Read and decode the PUBLIC state of the reports contract (no wallet needed).
// Used by the relayers, the indexer and the public dashboard.
// SPDX-License-Identifier: Apache-2.0
import { ContractState, toHex } from '@midnight-ntwrk/midnight-js-protocol/v9/compact-runtime';
import { ledger } from './contract.js';

export interface MidnightAlert { batchKey: string; alertSeq: number; hospitalCount: number; reportCount: number }
export interface ReportsSnapshot {
  enrolled: number; alertSeqCounter: number; alerts: MidnightAlert[];
  counts: { batchKey: string; reportCount: number; hospitalCount: number }[];
}

const QUERY = `query ContractState($address: HexEncoded!) {
  contractAction(address: $address) { state transaction { hash block { height timestamp } } }
}`;

/** indexerUrl e.g. https://indexer.preview.midnight.network/api/v4/graphql */
export async function readReportsState(indexerUrl: string, contractAddress: string): Promise<ReportsSnapshot & { txHash: string; height: number }> {
  const res = await fetch(indexerUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: QUERY, variables: { address: contractAddress } }) });
  const gql = await res.json() as { data?: { contractAction?: { state: string; transaction: { hash: string; block: { height: number } } } }; errors?: { message: string }[] };
  if (gql.errors?.length) throw new Error(`INDEXER: ${gql.errors[0].message}`);
  const a = gql.data?.contractAction;
  if (!a) throw new Error('CONTRACT_NOT_FOUND');
  const l = ledger(ContractState.deserialize(Buffer.from(a.state, 'hex')).data);
  const counts: ReportsSnapshot['counts'] = [];
  // Map<Bytes<32>, Counter> is not iterable from TS; iterate the alerts map and
  // look up counts for batch keys we care about (alerts + batches known to the indexer).
  const alerts: MidnightAlert[] = [];
  for (const [k, seq] of l.alerts) {
    const bk = toHex(k);
    const rc = l.reportCount.member(k) ? Number(l.reportCount.lookup(k).read()) : 0;
    const hc = l.hospitalCount.member(k) ? Number(l.hospitalCount.lookup(k).read()) : 0;
    alerts.push({ batchKey: bk, alertSeq: Number(seq), hospitalCount: hc, reportCount: rc });
    counts.push({ batchKey: bk, reportCount: rc, hospitalCount: hc });
  }
  return { enrolled: Number(l.enrolled), alertSeqCounter: Number(l.alertSeqCounter), alerts, counts,
    txHash: a.transaction.hash, height: a.transaction.block.height };
}

/** Counts for one batch (scanner "reports so far" and dashboard). */
export async function readBatchCounts(indexerUrl: string, contractAddress: string, batchKeyHex: string) {
  const res = await fetch(indexerUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: QUERY, variables: { address: contractAddress } }) });
  const gql = await res.json() as { data?: { contractAction?: { state: string } } };
  const st = gql.data?.contractAction?.state;
  if (!st) throw new Error('CONTRACT_NOT_FOUND');
  const l = ledger(ContractState.deserialize(Buffer.from(st, 'hex')).data);
  const k = Buffer.from(batchKeyHex, 'hex');
  return {
    reportCount: l.reportCount.member(k) ? Number(l.reportCount.lookup(k).read()) : 0,
    hospitalCount: l.hospitalCount.member(k) ? Number(l.hospitalCount.lookup(k).read()) : 0,
    alerted: l.alerts.member(k),
  };
}
