// Independent chain providers. A client uses these to read the chain WITHOUT going through our API.
// SPDX-License-Identifier: Apache-2.0
// Three adapters with one tiny interface: Koios (public, no key), Blockfrost (user's own project
// key) and Kupo (your own node). Use two or more so one provider cannot lie or censor alone.
import { SLOT_CONFIG_NETWORK, slotToBeginUnixTime } from '@meshsdk/core';

export interface RawUtxo {
  txHash: string;
  outputIndex: number;
  address: string;                 // bech32
  datumCbor: string | null;        // inline datum bytes (hex)
  datumHash: string | null;        // as reported by the provider (re-checked by the client)
  assets: { unit: string; quantity: string }[];   // unit = policyId + assetName, 'lovelace'
}
export interface Tip { slot: number; hash: string; timeMs: number }

export interface ChainProvider {
  name: string;
  tip(): Promise<Tip>;
  /** every UNSPENT output holding policyId.assetName */
  assetUtxos(policyId: string, assetName: string): Promise<RawUtxo[]>;
  /** raw signed transaction CBOR, if the provider can return it (used for inclusion checks) */
  txCbor?(txHash: string): Promise<string | null>;
  /** every asset name minted under a policy (used by the snapshot signer) */
  policyAssets?(policyId: string): Promise<string[]>;
}

type Fetch = typeof fetch;
const json = async (r: Response) => { if (!r.ok) throw new Error(`HTTP_${r.status}`); return r.json(); };

/** Koios v1 (https://preprod.koios.rest/api/v1). Optional bearer token for higher limits. */
export function koios(base = 'https://preprod.koios.rest/api/v1', token?: string, f: Fetch = fetch): ChainProvider {
  const h: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json' };
  if (token) h.authorization = `Bearer ${token}`;
  return {
    name: `koios:${new URL(base).host}`,
    async tip() {
      const [t] = await json(await f(`${base}/tip`, { headers: h }));
      return { slot: Number(t.abs_slot), hash: t.hash, timeMs: Number(t.block_time) * 1000 };
    },
    async assetUtxos(policyId, assetName) {
      const rows = await json(await f(`${base}/asset_utxos`, { method: 'POST', headers: h,
        body: JSON.stringify({ _asset_list: [[policyId, assetName]], _extended: true }) }));
      // Koios marks each row with is_spent; never treat a spent output as the live record.
      return (rows as any[]).filter((r) => r.is_spent !== true).map((r) => ({
        txHash: r.tx_hash, outputIndex: Number(r.tx_index), address: r.address,
        datumCbor: r.inline_datum?.bytes ?? null, datumHash: r.datum_hash ?? null,
        assets: [{ unit: 'lovelace', quantity: String(r.value) },
          ...((r.asset_list ?? []) as any[]).map((a) => ({ unit: a.policy_id + a.asset_name, quantity: String(a.quantity) }))],
      }));
    },
    async policyAssets(policyId) {
      const rows = (await json(await f(`${base}/policy_asset_list?_asset_policy=${policyId}`, { headers: h }))) as any[];
      return rows.filter((r) => BigInt(r.total_supply ?? '1') > 0n).map((r) => r.asset_name as string);
    },
    async txCbor(txHash) {
      const rows = await json(await f(`${base}/tx_cbor`, { method: 'POST', headers: h, body: JSON.stringify({ _tx_hashes: [txHash] }) }));
      return rows[0]?.cbor ?? null;
    },
  };
}

/** Blockfrost with the USER'S OWN project id (never our API's key). */
export function blockfrost(projectId: string, base = 'https://cardano-preprod.blockfrost.io/api/v0', f: Fetch = fetch): ChainProvider {
  const h = { project_id: projectId };
  return {
    name: 'blockfrost',
    async tip() {
      const b = await json(await f(`${base}/blocks/latest`, { headers: h }));
      return { slot: Number(b.slot), hash: b.hash, timeMs: Number(b.time) * 1000 };
    },
    async assetUtxos(policyId, assetName) {
      const unit = policyId + assetName;
      const r0 = await f(`${base}/assets/${unit}/addresses`, { headers: h });
      if (r0.status === 404) return [];
      const holders = (await json(r0)) as { address: string }[];
      const out: RawUtxo[] = [];
      for (const { address } of holders) {
        const rows = (await json(await f(`${base}/addresses/${address}/utxos/${unit}`, { headers: h }))) as any[];
        for (const r of rows) out.push({ txHash: r.tx_hash, outputIndex: Number(r.output_index), address,
          datumCbor: r.inline_datum ?? null, datumHash: r.data_hash ?? null,
          assets: (r.amount as any[]).map((a) => ({ unit: a.unit, quantity: String(a.quantity) })) });
      }
      return out;
    },
    async policyAssets(policyId) {
      const out: string[] = [];
      for (let page = 1; ; page++) {
        const rows = (await json(await f(`${base}/assets/policy/${policyId}?page=${page}`, { headers: h }))) as any[];
        out.push(...rows.filter((r) => r.quantity !== '0').map((r) => (r.asset as string).slice(56)));
        if (rows.length < 100) return out;
      }
    },
    async txCbor(txHash) {
      const r = await f(`${base}/txs/${txHash}/cbor`, { headers: h });
      return r.ok ? (await r.json()).cbor : null;
    },
  };
}

/** Kupo on your own node (e.g. http://localhost:1442). Match pattern: policy.asset, unspent only. */
export function kupo(base = 'http://localhost:1442', f: Fetch = fetch): ChainProvider {
  return {
    name: `kupo:${new URL(base).host}`,
    async tip() {
      const [c] = await json(await f(`${base}/checkpoints`));
      const slot = Number(c.slot_no);
      return { slot, hash: c.header_hash, timeMs: slotToBeginUnixTime(slot, SLOT_CONFIG_NETWORK.preprod) };
    },
    async assetUtxos(policyId, assetName) {
      const rows = (await json(await f(`${base}/matches/${policyId}.${assetName}?unspent`))) as any[];
      const out: RawUtxo[] = [];
      for (const r of rows) {
        let datumCbor: string | null = null;
        if (r.datum_type === 'inline' && r.datum_hash) datumCbor = (await json(await f(`${base}/datums/${r.datum_hash}`)))?.datum ?? null;
        out.push({ txHash: r.transaction_id, outputIndex: Number(r.output_index), address: r.address, datumCbor,
          datumHash: r.datum_hash ?? null,
          assets: [{ unit: 'lovelace', quantity: String(r.value.coins) },
            ...Object.entries(r.value.assets ?? {}).map(([k, q]) => ({ unit: k.replace('.', ''), quantity: String(q) }))] });
      }
      return out;
    },
    async policyAssets(policyId) {
      const rows = (await json(await f(`${base}/matches/${policyId}.*?unspent`))) as any[];
      const names = new Set<string>();
      for (const r of rows) for (const k of Object.keys(r.value.assets ?? {})) if (k.startsWith(`${policyId}.`)) names.add(k.slice(57));
      return [...names];
    },
  };
}

/** Build the provider list from a config string: "koios,blockfrost:<id>,kupo:http://host:1442". */
export function providersFromConfig(s: string, f: Fetch = fetch): ChainProvider[] {
  return s.split(',').map((x) => x.trim()).filter(Boolean).map((x) => {
    if (x === 'koios') return koios(undefined, undefined, f);
    if (x.startsWith('koios:')) return koios(x.slice(6), undefined, f);
    if (x.startsWith('blockfrost:')) return blockfrost(x.slice(11), undefined, f);
    if (x.startsWith('kupo:')) return kupo(x.slice(5), f);
    throw new Error(`unknown provider ${x}`);
  });
}
