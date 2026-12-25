/** Why a Team share of a connection waits for its owner: it was changed since, or it is turned off. */
export const SHARED_CONNECTION_REFUSAL_CODES_V1 = ['shared_connection_changed', 'shared_connection_off'] as const;
export type SharedConnectionRefusalCodeV1 = typeof SHARED_CONNECTION_REFUSAL_CODES_V1[number];

export function isSharedConnectionRefusalCodeV1(code: unknown): code is SharedConnectionRefusalCodeV1 {
  return SHARED_CONNECTION_REFUSAL_CODES_V1.some(candidate => candidate === code);
}
