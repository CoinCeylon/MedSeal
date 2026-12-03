// SPDX-License-Identifier: Apache-2.0
import { blake2b } from '@noble/hashes/blake2b';
import { sha256 } from '@noble/hashes/sha256';

export const enc = (s: string) => new TextEncoder().encode(s);
export const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
export const fromHex = (h: string) => {
  if (!/^([0-9a-f]{2})*$/i.test(h)) throw new Error('invalid hex');
  return Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
};
export const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
};
/** Big-endian unsigned integer of fixed width (matches Aiken bytearray.from_int_big_endian). */
export const beInt = (n: number | bigint, size: number) => {
  let v = BigInt(n);
  if (v < 0n || v >= 1n << BigInt(size * 8)) throw new Error('int out of range');
  const out = new Uint8Array(size);
  for (let i = size - 1; i >= 0; i--) { out[i] = Number(v & 0xffn); v >>= 8n; }
  return out;
};
export const blake2b256 = (b: Uint8Array) => blake2b(b, { dkLen: 32 });
export const sha256Hex = (b: Uint8Array) => toHex(sha256(b));
