// SPDX-License-Identifier: Apache-2.0
// Rate-limit key = sha256(daily random salt + client IP), kept in memory only (never logged or stored).
import { createHash, randomBytes } from 'node:crypto';

let salt = { day: '', value: Buffer.alloc(0) };
export const clientKey = (ip: string) => {
  const day = new Date().toISOString().slice(0, 10);
  if (salt.day !== day) salt = { day, value: randomBytes(16) };
  return createHash('sha256').update(salt.value).update(ip).digest('hex').slice(0, 32);
};
