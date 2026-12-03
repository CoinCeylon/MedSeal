// SPDX-License-Identifier: Apache-2.0
// One error envelope for every endpoint: { error: { code, message, details? } }
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) { super(message); }
}
export const E = {
  badRequest: (code: string, m: string, d?: unknown) => new ApiError(400, code, m, d),
  unauthorized: (m = 'Missing or invalid token') => new ApiError(401, 'UNAUTHORIZED', m),
  forbidden: (m = 'Your key does not have the role for this action') => new ApiError(403, 'FORBIDDEN', m),
  notFound: (code = 'NOT_FOUND', m = 'Not found') => new ApiError(404, code, m),
  conflict: (code: string, m: string) => new ApiError(409, code, m),
  upstream: (code: string, m: string) => new ApiError(502, code, m),
  unavailable: (code: string, m: string) => new ApiError(503, code, m),
};
