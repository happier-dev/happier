import type {
  ConnectedServiceExecutionAuthorityV1,
  ConnectedAccountServiceKey,
} from '@happier-dev/protocol';

import type { StopSessionResult } from '@/daemon/sessions/stopSessionContract';
import type { ConnectedServiceRuntimeRefreshTarget } from '../runtimeRegistry/registry';
import type { ConnectedServiceProjectedCredentialPresence } from '../accountGroups/generation/connectedServiceProjectionSnapshot';
import { settleConnectedServiceCredentialDeletion, type ConnectedServiceBindingRef } from './settleConnectedServiceCredentialDeletion';

type PresentCredentialProjection = Extract<
  ConnectedServiceProjectedCredentialPresence,
  Readonly<{ status: 'present' }>
>;

type CredentialProjectionRuntimeTarget = Pick<
  ConnectedServiceRuntimeRefreshTarget,
  'pid' | 'agentId' | 'sessionId' | 'materializationKey' | 'bindings'
>;

function targetContainsBinding(
  target: CredentialProjectionRuntimeTarget,
  binding: ConnectedServiceBindingRef,
): boolean {
  return target.bindings.some((candidate) =>
    candidate.serviceId === binding.serviceId
    && candidate.profileId === binding.profileId,
  );
}

function isSameLifecycleTarget(
  expected: Readonly<{
    pid: number;
    sessionId?: string | null;
    materializationKey?: string | null;
  }>,
  candidate: CredentialProjectionRuntimeTarget,
): boolean {
  return expected.sessionId
    ? candidate.sessionId === expected.sessionId
    : candidate.pid === expected.pid
      && candidate.materializationKey === expected.materializationKey;
}

export async function applyConnectedServiceProjectionCredentialUpdate(params: Readonly<{
  signal?: AbortSignal;
  input: Readonly<{
    serviceId: ConnectedAccountServiceKey;
    profileId: string;
    credentialPresence: ConnectedServiceProjectedCredentialPresence;
    executionAuthority: ConnectedServiceExecutionAuthorityV1;
  }>;
  listSessionRuntimeTargets: () => ReadonlyArray<CredentialProjectionRuntimeTarget>;
  readCurrentCredentialPresence: (binding: ConnectedServiceBindingRef, signal?: AbortSignal) => Promise<'present' | 'absent'>;
  stopSession: (sessionId: string) => Promise<StopSessionResult>;
  getRefreshCoordinator: () => Readonly<{
    handleExternalCredentialUpdate(input: Readonly<{
      signal?: AbortSignal;
      serviceId: ConnectedAccountServiceKey;
      profileId: string;
      credentialPresence: PresentCredentialProjection;
      executionAuthority: ConnectedServiceExecutionAuthorityV1;
    }>): Promise<void>;
  }> | null;
}>): Promise<void> {
  params.signal?.throwIfAborted();
  if (params.input.credentialPresence.status === 'legacy_unfenced') return;

  const binding = {
    serviceId: params.input.serviceId,
    profileId: params.input.profileId,
  } as const;
  if (params.input.credentialPresence.status === 'absent') {
    const listAffectedTargets = () => params.listSessionRuntimeTargets().filter((target) =>
      targetContainsBinding(target, binding),
    );
    const affectedTargets = listAffectedTargets();
    if (affectedTargets.length === 0) return;
    const presence = await params.readCurrentCredentialPresence(binding, params.signal);
    params.signal?.throwIfAborted();
    if (presence === 'present') return;
    const currentTargetsByPid = new Map(listAffectedTargets().map((target) => [target.pid, target]));
    await settleConnectedServiceCredentialDeletion({
      binding,
      affectedTargets: affectedTargets.filter((target) => {
        const current = currentTargetsByPid.get(target.pid);
        return current && current.sessionId === target.sessionId && current.materializationKey === target.materializationKey;
      }),
      stopSession: params.stopSession,
      isCredentialTargetPresent: ({ target }) =>
        params.listSessionRuntimeTargets().some((candidate) =>
          isSameLifecycleTarget(target, candidate)
          && targetContainsBinding(candidate, binding),
        ),
    });
    return;
  }

  const coordinator = params.getRefreshCoordinator();
  if (!coordinator) {
    throw new Error('connected_service_credential_projection_materialization_owner_unavailable');
  }
  await coordinator.handleExternalCredentialUpdate({
    ...(params.signal ? { signal: params.signal } : {}),
    ...params.input,
    credentialPresence: params.input.credentialPresence,
  });
}
