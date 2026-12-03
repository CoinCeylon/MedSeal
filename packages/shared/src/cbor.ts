// @medseal/shared - minimal CBOR reader that keeps the raw byte span of every item.
// SPDX-License-Identifier: Apache-2.0
// Why: a client must check facts against the chain WITHOUT trusting our API or database.
// With raw spans we can (1) recompute a transaction id = blake2b-256(raw body bytes) and
// (2) pull out the exact inline-datum bytes of one output, then hash and decode them.
// Only what Cardano transactions use is supported (no floats, no indefinite maps of maps).
import { blake2b256, fromHex, toHex } from './bytes.js';

export type CborItem =
  | { t: 'uint' | 'nint'; v: bigint; start: number; end: number }
  | { t: 'bytes'; v: Uint8Array; start: number; end: number }
  | { t: 'text'; v: string; start: number; end: number }
  | { t: 'array'; v: CborItem[]; start: number; end: number }
  | { t: 'map'; v: [CborItem, CborItem][]; start: number; end: number }
  | { t: 'tag'; tag: bigint; v: CborItem; start: number; end: number }
  | { t: 'simple'; v: number; start: number; end: number };

export function decodeCbor(buf: Uint8Array, pos = 0): CborItem {
  const start = pos;
  const ib = buf[pos++];
  if (ib === undefined) throw new Error('CBOR_EOF');
  const major = ib >> 5;
  const info = ib & 0x1f;
  const readLen = (): bigint | null => {
    if (info < 24) return BigInt(info);
    const n = info === 24 ? 1 : info === 25 ? 2 : info === 26 ? 4 : info === 27 ? 8 : info === 31 ? -1 : 0;
    if (n === 0) throw new Error('CBOR_BAD_INFO');
    if (n === -1) return null;                      // indefinite length
    if (pos + n > buf.length) throw new Error('CBOR_EOF');
    let v = 0n;
    for (let i = 0; i < n; i++) v = (v << 8n) | BigInt(buf[pos++]);
    return v;
  };
  const isBreak = () => buf[pos] === 0xff;
  switch (major) {
    case 0: case 1: {
      const v = readLen(); if (v === null) throw new Error('CBOR_BAD_INT');
      return { t: major === 0 ? 'uint' : 'nint', v: major === 0 ? v : -1n - v, start, end: pos };
    }
    case 2: case 3: {
      const len = readLen();
      let bytes: Uint8Array;
      if (len === null) {                           // indefinite: concatenate chunks
        const parts: Uint8Array[] = [];
        while (!isBreak()) { const c = decodeCbor(buf, pos); pos = c.end; parts.push(c.t === 'bytes' ? c.v : new TextEncoder().encode((c as { v: string }).v)); }
        pos++;
        bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
        let o = 0; for (const p of parts) { bytes.set(p, o); o += p.length; }
      } else {
        const n = Number(len); if (pos + n > buf.length) throw new Error('CBOR_EOF');
        bytes = buf.slice(pos, pos + n); pos += n;
      }
      return major === 2 ? { t: 'bytes', v: bytes, start, end: pos } : { t: 'text', v: new TextDecoder().decode(bytes), start, end: pos };
    }
    case 4: {
      const len = readLen(); const v: CborItem[] = [];
      if (len === null) { while (!isBreak()) { const c = decodeCbor(buf, pos); pos = c.end; v.push(c); } pos++; }
      else for (let i = 0n; i < len; i++) { const c = decodeCbor(buf, pos); pos = c.end; v.push(c); }
      return { t: 'array', v, start, end: pos };
    }
    case 5: {
      const len = readLen(); const v: [CborItem, CborItem][] = [];
      const one = () => { const k = decodeCbor(buf, pos); pos = k.end; const x = decodeCbor(buf, pos); pos = x.end; v.push([k, x]); };
      if (len === null) { while (!isBreak()) one(); pos++; } else for (let i = 0n; i < len; i++) one();
      return { t: 'map', v, start, end: pos };
    }
    case 6: {
      const tag = readLen(); if (tag === null) throw new Error('CBOR_BAD_TAG');
      const inner = decodeCbor(buf, pos); pos = inner.end;
      return { t: 'tag', tag, v: inner, start, end: pos };
    }
    default:
      if (info >= 24) { const n = info === 24 ? 1 : info === 25 ? 2 : info === 26 ? 4 : 8; pos += n; }
      return { t: 'simple', v: info, start, end: pos };
  }
}

const mapGet = (m: CborItem, key: number) =>
  m.t === 'map' ? m.v.find(([k]) => (k.t === 'uint') && k.v === BigInt(key))?.[1] : undefined;

export interface TxOutputView {
  addressHex: string;
  /** raw CBOR bytes of the inline datum (null if none / datum hash only) */
  inlineDatum: Uint8Array | null;
  datumHash: string | null;
}

export interface TxView {
  /** blake2b-256 of the raw body bytes = the transaction id */
  txHash: string;
  outputs: TxOutputView[];
  /** required signer key hashes (body key 14) */
  requiredSigners: string[];
  fee: bigint;
  validityStart: bigint | null;
  ttl: bigint | null;
}

/** Parse a full transaction (hex CBOR). The tx hash is recomputed from the raw body span. */
export function parseTx(txCborHex: string): TxView {
  const buf = fromHex(txCborHex);
  const top = decodeCbor(buf);
  if (top.t !== 'array' || top.v.length < 3) throw new Error('TX_FORMAT');
  const body = top.v[0];
  if (body.t !== 'map') throw new Error('TX_FORMAT');
  const txHash = toHex(blake2b256(buf.slice(body.start, body.end)));
  const outs = mapGet(body, 1);
  if (!outs || outs.t !== 'array') throw new Error('TX_FORMAT');
  const outputs = outs.v.map((o): TxOutputView => {
    if (o.t === 'array') {                                     // legacy [addr, value, ?datum_hash]
      const a = o.v[0]; const dh = o.v[2];
      return { addressHex: a.t === 'bytes' ? toHex(a.v) : '', inlineDatum: null, datumHash: dh?.t === 'bytes' ? toHex(dh.v) : null };
    }
    const a = mapGet(o, 0); const d = mapGet(o, 2);
    let inlineDatum: Uint8Array | null = null; let datumHash: string | null = null;
    if (d?.t === 'array' && d.v[0]?.t === 'uint') {
      if (d.v[0].v === 1n && d.v[1]?.t === 'tag' && d.v[1].tag === 24n && d.v[1].v.t === 'bytes') {
        inlineDatum = d.v[1].v.v; datumHash = toHex(blake2b256(inlineDatum));
      } else if (d.v[0].v === 0n && d.v[1]?.t === 'bytes') datumHash = toHex(d.v[1].v);
    }
    return { addressHex: a?.t === 'bytes' ? toHex(a.v) : '', inlineDatum, datumHash };
  });
  const rs = mapGet(body, 14);
  let rsItems: CborItem[] = [];
  if (rs?.t === 'array') rsItems = rs.v;
  else if (rs?.t === 'tag' && rs.v.t === 'array') rsItems = rs.v.v;   // tag 258 (set)
  const requiredSigners = rsItems.filter((x) => x.t === 'bytes').map((x) => toHex((x as { v: Uint8Array }).v));
  const fee = mapGet(body, 2); const ttl = mapGet(body, 3); const vs = mapGet(body, 8);
  return {
    txHash, outputs, requiredSigners,
    fee: fee?.t === 'uint' ? fee.v : 0n,
    ttl: ttl?.t === 'uint' ? ttl.v : null,
    validityStart: vs?.t === 'uint' ? vs.v : null,
  };
}

/** blake2b-256 of datum bytes = the datum hash Cardano uses. */
export const datumHashOf = (datumCborHex: string) => toHex(blake2b256(fromHex(datumCborHex)));

/** Payment credential (script or key hash, 28 bytes) of a Shelley address (hex). */
export function paymentCredential(addressHex: string): { kind: 'key' | 'script'; hash: string } {
  const header = parseInt(addressHex.slice(0, 2), 16);
  const type = header >> 4;
  if (type > 7) throw new Error('ADDR_NOT_SHELLEY');
  return { kind: (type & 1) ? 'script' : 'key', hash: addressHex.slice(2, 58) };
}
