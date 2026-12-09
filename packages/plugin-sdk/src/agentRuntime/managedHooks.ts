import type { AgentSessionRuntime } from './session.js';

type ManagedHooks = NonNullable<AgentSessionRuntime['managedSessionHooks']>;
type HookFailure = Extract<Awaited<ReturnType<ManagedHooks['list']>>, { ok: false }>;

/** Project a correlated JSON-RPC refusal or a transport failure into the Session hook contract. */
export function classifyManagedSessionHookRpcFailure(
  operation: 'list' | 'set_enabled',
  providerErrorCode: number | undefined,
  signal?: AbortSignal,
): HookFailure {
  if (providerErrorCode === -32601) {
    return { ok: false, diagnostic: { code: 'unsupported', retryable: false } };
  }
  if (operation === 'set_enabled') {
    return { ok: false, diagnostic: { code: 'outcome_unknown', retryable: false } };
  }
  return { ok: false, diagnostic: { code: signal?.aborted ? 'canceled' : 'operation_failed', retryable: false } };
}
