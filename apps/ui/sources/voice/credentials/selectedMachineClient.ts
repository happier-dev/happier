import { getAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { captureActiveServerAccountScopeCurrentness } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { runWithServerAccountScopeRequestGuard } from '@/sync/runtime/orchestration/serverScopedRpc/serverAccountScopeRequestGuard';
import {
  resolveVoiceExecutionMachineId,
  type VoiceExecutionMachineOverride,
} from '@/voice/settings/executionMachine';

export type VoiceCredentialMachineRpc = typeof machineRpcWithServerScope;

export class VoiceCredentialClientError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = 'VoiceCredentialClientError';
    this.code = code;
  }
}

export type SelectedVoiceMachineClientDeps = Readonly<{
  /**
   * Resolves the Voice daemon target. The optional override asks the resolver
   * for a specific origin machine, still replacement-aware and fail-closed on
   * reachability; injected pins that deliberately ignore it stay exact.
   */
  resolveMachineId: (override?: VoiceExecutionMachineOverride | null) => string | null;
  machineRpc: VoiceCredentialMachineRpc;
}>;

/**
 * One composite Voice operation pinned to its admitted Home, Account and machine.
 *
 * Every phase of an upload, a synthesis download, or a diagnostics export names
 * daemon-side state (`uploadId`, `downloadId`) that exists only on the machine
 * that produced it. Re-reading the mutable automatic target between phases can
 * send `chunk` to a machine that never saw `init`, which answers
 * `transfer_not_found` while the real temporary state stays behind on the
 * initiating machine until its TTL expires.
 */
export type BoundVoiceMachineOperation = Readonly<{
  machineId: string;
  invoke(method: string, payload: unknown, signal?: AbortSignal | null): Promise<unknown>;
}>;

export type AccountVoiceMachineOperation = BoundVoiceMachineOperation & Readonly<{ lifetime: ServerAccountScopeLifetime }>;

export function createSelectedVoiceMachineClient(deps?: Partial<SelectedVoiceMachineClientDeps>) {
  const resolved: SelectedVoiceMachineClientDeps = {
    // Shared speech clients are constructed while the sync/Voice import graph
    // is still initializing. Read defaults only when an operation needs them.
    resolveMachineId: (override) => resolveVoiceExecutionMachineId(override),
    machineRpc: (request) => machineRpcWithServerScope(request),
    ...deps,
  };

  const captureScope = () => {
    const serverId = getAppliedActiveServerSnapshot().serverId;
    const lifetime = captureActiveServerAccountScopeCurrentness();
    return Object.freeze({
      serverId,
      ...('scope' in lifetime ? { accountId: lifetime.scope.accountId } : {}),
      isCurrent: () => lifetime.isCurrent()
        && areServerProfileIdentifiersEquivalent(serverId, getAppliedActiveServerSnapshot().serverId),
    });
  };

  const dispatch = async (
    scope: ReturnType<typeof captureScope> & Readonly<{ lifetime?: ServerAccountScopeLifetime }>,
    machineId: string,
    method: string,
    payload: unknown,
    signal?: AbortSignal | null,
  ): Promise<unknown> => {
    const accountId = 'accountId' in scope ? scope.accountId : null;
    if (!scope.isCurrent() || typeof accountId !== 'string') throw new VoiceCredentialClientError('cancelled');
    try {
      return await runWithServerAccountScopeRequestGuard({
        scope: { serverId: scope.serverId },
        isCurrent: scope.isCurrent,
        accountLifetime: scope.lifetime,
        signal: signal ?? undefined,
        staleError: () => new VoiceCredentialClientError('cancelled'),
      }, async guard => {
        guard.check();
        const response = await resolved.machineRpc({ machineId, serverId: scope.serverId,
          accountId, method, payload, signal: guard.signal });
        guard.check();
        return response;
      });
    } catch (error) {
      if (!scope.isCurrent()) throw new VoiceCredentialClientError('cancelled');
      throw error;
    }
  };

  const tryBindOperation = (originMachineId?: string | null): BoundVoiceMachineOperation | null => {
    const scope = captureScope();
    const requested = typeof originMachineId === 'string' && originMachineId.trim()
      ? originMachineId.trim()
      : null;
    const machineId = resolved.resolveMachineId(requested ? { machineId: requested } : null);
    if (!machineId) return null;
    return Object.freeze({
      machineId,
      invoke: async (
        method: string,
        payload: unknown,
        signal?: AbortSignal | null,
      ): Promise<unknown> => await dispatch(scope, machineId, method, payload, signal),
    });
  };

  return Object.freeze({
    tryBindOperation,
    bindAccountOperation(machineId: string, lifetime: ServerAccountScopeLifetime): AccountVoiceMachineOperation {
      const scope = { ...lifetime.scope, isCurrent: lifetime.isCurrent, lifetime };
      return { machineId, lifetime, invoke: (method, payload, signal) => dispatch(scope, machineId, method, payload, signal) };
    },
    /**
     * The dispatched machine is the authority for this call.
     *
     * The automatic Voice target is re-derived from mutable ordering (recent
     * machine paths, liveness) on every read, so with more than one online
     * machine two reads seconds apart can disagree with no user action. Reading
     * it a second time after the call discarded an answer the dispatched
     * machine had already produced successfully, which surfaced as
     * `credential_unavailable` — an absent credential — for a purely local
     * ordering change. Attempt currency is enforced by the caller's
     * `isCurrent()`, not by re-resolving the machine target. This carrier also
     * fences the canonical Home/Account lifetime before and after dispatch.
     */
    async invoke(method: string, payload: unknown, signal?: AbortSignal | null): Promise<unknown> {
      const scope = captureScope();
      const machineId = resolved.resolveMachineId();
      if (!machineId) throw new VoiceCredentialClientError('machine_unavailable');
      return await dispatch(scope, machineId, method, payload, signal);
    },

    /**
     * Resolve the target once for a whole multi-phase operation.
     *
     * `originMachineId` replays a target an earlier phase of the same user
     * attempt already captured (a dictation attempt, for example) through the
     * same resolver, so a replaced machine is followed and an offline one fails
     * closed here rather than mid-transfer.
     */
    bindOperation(originMachineId?: string | null): BoundVoiceMachineOperation {
      const operation = tryBindOperation(originMachineId);
      if (!operation) throw new VoiceCredentialClientError('machine_unavailable');
      return operation;
    },
  });
}

export function parseCredentialResponse<T>(
  schema: Readonly<{ safeParse(value: unknown): { success: true; data: T } | { success: false } }>,
  value: unknown,
): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new VoiceCredentialClientError('invalid_response');
  if ((parsed.data as { ok?: boolean }).ok === false) {
    throw new VoiceCredentialClientError(String((parsed.data as { errorCode?: unknown }).errorCode ?? 'provider_error'));
  }
  return parsed.data;
}
