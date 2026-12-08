/**
 * The fact a provider-native open boundary attaches when it proved that the requested native
 * conversation no longer exists (the provider answered "not found", or a provider whose load must
 * be preceded by listing did not list it). The Session's transcript is intact, so it can continue
 * with history in a fresh native session, but not natively. Ordinary startup, auth, transport and
 * quota failures prove nothing about the conversation and never carry it.
 */
export function markAgentNativeSessionMissing<T extends object>(error: T): T {
  return Object.assign(error, { happierNativeSessionMissing: true as const });
}

export function isAgentNativeSessionMissingError(error: unknown): boolean {
  return typeof error === 'object'
    && error !== null
    && (error as Readonly<{ happierNativeSessionMissing?: unknown }>).happierNativeSessionMissing === true;
}
