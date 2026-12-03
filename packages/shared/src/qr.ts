// SPDX-License-Identifier: Apache-2.0
// QR payloads:  https://medseal.lk/b/<policyId>.<assetName>?n=preprod&c=<crc16>
//               MS1|preprod|<policyId>|<assetName>|<crc16>
// v2 (per-unit): https://medseal.lk/b/<policyId>.<assetName>?n=preprod&s=<serial>&c=<crc16>
//               MS2|preprod|<policyId>|<assetName>|<serial>|<crc16>
// The serial makes every pack unique, so copies of one QR show up as duplicate scans.
import { enc } from './bytes.js';

export interface QrRef { network: 'preprod' | 'mainnet'; policyId: string; assetName: string; serial?: string }
const SERIAL = /^[A-Z0-9]{6,20}$/;

/** CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF), 4 lowercase hex chars. */
export function crc16(s: string): string {
  let crc = 0xffff;
  for (const b of enc(s)) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).padStart(4, '0');
}

const body = (r: QrRef) => `${r.network}|${r.policyId}|${r.assetName}` + (r.serial ? `|${r.serial}` : '');
const checkSerial = (s?: string) => { if (s !== undefined && !SERIAL.test(s)) throw new Error('QR_SERIAL'); };

export const encodeQrUrl = (r: QrRef, base = 'https://medseal.lk') => {
  checkSerial(r.serial);
  return `${base}/b/${r.policyId}.${r.assetName}?n=${r.network}${r.serial ? `&s=${r.serial}` : ''}&c=${crc16(body(r))}`;
};

export const encodeQrCompact = (r: QrRef) => { checkSerial(r.serial); return `${r.serial ? 'MS2' : 'MS1'}|${body(r)}|${crc16(body(r))}`; };

export function decodeQr(text: string): QrRef {
  const t = text.trim();
  let r: QrRef; let c: string;
  const m = t.match(/^https?:\/\/[^/]+\/b\/([0-9a-f]{56})\.([0-9a-f]{64})\?n=(preprod|mainnet)(?:&s=([A-Z0-9]{6,20}))?&c=([0-9a-f]{4})$/);
  if (m) {
    r = { policyId: m[1], assetName: m[2], network: m[3] as QrRef['network'] };
    if (m[4]) r.serial = m[4];
    c = m[5];
  } else {
    const p = t.split('|');
    const v2 = p[0] === 'MS2';
    if (!((p[0] === 'MS1' && p.length === 5) || (v2 && p.length === 6))) throw new Error('QR_FORMAT');
    if (!/^[0-9a-f]{56}$/.test(p[2]) || !/^[0-9a-f]{64}$/.test(p[3])) throw new Error('QR_FORMAT');
    if (p[1] !== 'preprod' && p[1] !== 'mainnet') throw new Error('QR_NETWORK');
    r = { network: p[1], policyId: p[2], assetName: p[3] };
    if (v2) { if (!SERIAL.test(p[4])) throw new Error('QR_SERIAL'); r.serial = p[4]; }
    c = p[p.length - 1];
  }
  if (crc16(body(r)) !== c) throw new Error('QR_CRC');
  return r;
}
