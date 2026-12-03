// Deterministic alert detection for relayers and the indexer.
// Every relayer must derive the SAME AlertMsg byte-for-byte, otherwise their signatures will not
// combine. Rule: replay contract actions in order from the deploy block; the first action whose
// state contains alerts[batchKey] defines midnightTxRef = that action's transaction hash.
// SPDX-License-Identifier: Apache-2.0
import { ContractState, toHex } from '@midnight-ntwrk/midnight-js-protocol/v9/compact-runtime';
import { ledger } from './contract.js';

export interface ActionEvent {
  txHash: string; height: number;
  newAlerts: { batchKey: string; alertSeq: number; hospitalCount: number; reportCount: number }[];
  enrolled: number;
  counts: (batchKeyHex: string) => { reportCount: number; hospitalCount: number };
}

const SUB = `subscription Actions($address: HexEncoded!, $offset: BlockOffset) {
  contractActions(address: $address, offset: $offset) { state transaction { hash block { height } } }
}`;

/** Pure step: diff one decoded state against the set of alerts already seen. Exported for unit tests. */
export function diffAlerts(stateHex: string, seen: Set<string>) {
  const l = ledger(ContractState.deserialize(Buffer.from(stateHex, 'hex')).data);
  const newAlerts: ActionEvent['newAlerts'] = [];
  for (const [k, seq] of l.alerts) {
    const bk = toHex(k);
    if (seen.has(bk)) continue;
    seen.add(bk);
    newAlerts.push({ batchKey: bk, alertSeq: Number(seq),
      hospitalCount: Number(l.hospitalCount.lookup(k).read()), reportCount: Number(l.reportCount.lookup(k).read()) });
  }
  const counts = (h: string) => {
    const k = Buffer.from(h, 'hex');
    return { reportCount: l.reportCount.member(k) ? Number(l.reportCount.lookup(k).read()) : 0,
      hospitalCount: l.hospitalCount.member(k) ? Number(l.hospitalCount.lookup(k).read()) : 0 };
  };
  return { newAlerts, enrolled: Number(l.enrolled), counts };
}

/**
 * Subscribe over graphql-transport-ws. wsUrl e.g. wss://indexer.preview.midnight.network/api/v4/graphql/ws
 * Returns a stop() function. Reconnect by calling again with fromHeight = last processed height
 * (the `seen` set makes replays idempotent).
 */
export function watchContract(wsUrl: string, address: string, fromHeight: number, seen: Set<string>,
  onAction: (e: ActionEvent) => Promise<void> | void, onError: (e: unknown) => void): () => void {
  const ws = new WebSocket(wsUrl, 'graphql-transport-ws');
  let chain = Promise.resolve();
  ws.onopen = () => ws.send(JSON.stringify({ type: 'connection_init', payload: {} }));
  ws.onmessage = (m) => {
    const msg = JSON.parse(String(m.data));
    if (msg.type === 'connection_ack')
      ws.send(JSON.stringify({ id: '1', type: 'subscribe', payload: { query: SUB, variables: { address, offset: { height: fromHeight } } } }));
    else if (msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }));
    else if (msg.type === 'next') {
      const a = msg.payload.data.contractActions;
      chain = chain.then(async () => {           // strictly sequential processing
        const d = diffAlerts(a.state, seen);
        await onAction({ txHash: a.transaction.hash, height: a.transaction.block.height, ...d });
      }).catch(onError);
    } else if (msg.type === 'error') onError(new Error(JSON.stringify(msg.payload)));
  };
  ws.onerror = (e) => onError(e);
  return () => ws.close();
}

/**
 * Independent check of a Midnight alert (dashboard "verify" button, relayers, auditors): fetch the
 * contract state from ANY Midnight indexer (or your own node) and read the counters directly, instead
 * of trusting the MedSeal API's mirrored `midnight_counts` (which the UI labels "server-reported").
 */
export async function verifyAlertOnMidnight(indexerHttpUrl: string, contractAddress: string, batchKeyHex: string,
  f: typeof fetch = fetch) {
  const query = `query($a: HexEncoded!) { contractAction(address: $a) { state } }`;
  const r = await f(indexerHttpUrl, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables: { a: contractAddress } }) });
  const stateHex = (await r.json())?.data?.contractAction?.state as string | undefined;
  if (!stateHex) throw new Error('MIDNIGHT_STATE_UNAVAILABLE');
  const l = ledger(ContractState.deserialize(Buffer.from(stateHex, 'hex')).data);
  const k = Buffer.from(batchKeyHex, 'hex');
  const { counts } = diffAlerts(stateHex, new Set());
  return { ...counts(batchKeyHex), alertSeq: l.alerts.member(k) ? Number(l.alerts.lookup(k)) : null,
    hospitalsRegistered: Number(l.hospitalsRegistered), source: indexerHttpUrl };
}
