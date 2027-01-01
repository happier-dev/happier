import type { ConnectedAccountServiceKey, QualifiedConnectedAccountGroupV4 } from '@happier-dev/protocol';

import { parseConnectedServiceBindingSelections } from '../../parseConnectedServicesBindings';
import {
  buildConnectedServiceAuthGroupCommittedGenerationFact,
  buildConnectedServiceAuthGroupTargetEpochIdentity,
  type ConnectedServiceGenerationExecutionAuthority,
  type ConnectedServiceProviderAdoptedGenerationTarget,
} from '../../sessionAuthSwitch/connectedServiceAuthSwitchOutcome';
import type {
  ConnectedServiceAuthGroupGenerationConsumer,
  ConnectedServiceAuthGroupGenerationConsumptionOutcome,
} from './ConnectedServiceAuthGroupGenerationConsumer';
import { projectQualifiedConnectedServiceAuthGroup, type ConnectedServiceProjectedCredentialPresence } from './connectedServiceProjectionSnapshot';

export type ConnectedServiceGenerationRuntimeTarget = Readonly<{
  sessionId: string | null;
  isCurrent?: () => boolean;
  agentId?: string | null;
  terminalRunner?: boolean;
  connectedServiceMaterializationIdentityV1?: Readonly<{ id: string }> | null;
  connectedServicesBindingsRaw: unknown;
  activeBindings: ReadonlyArray<Readonly<{
    serviceId: ConnectedAccountServiceKey;
    groupId: string | null;
    profileId: string;
    generation: number | null;
    credentialRevision?: string | null;
  }>>;
}>;

export type ConnectedServiceProjectedAuthGroup = Readonly<{
  serviceId: ConnectedAccountServiceKey;
  groupId: string;
  activeProfileId: string | null;
  activeTeamCredentialMemberKey?: string;
  generation: number;
}>;

export function matchesMaterializedPoolGeneration(
  group: Pick<ConnectedServiceProjectedAuthGroup, 'activeProfileId' | 'generation'> | null,
  materialized: Readonly<{ profileId: string; generation: number | null }> | null,
  scope: 'account' | 'generation' = 'generation',
): boolean {
  return group !== null && group.activeProfileId !== null && materialized !== null
    && group.activeProfileId === materialized.profileId
    && (scope === 'account' || group.generation === materialized.generation);
}

export function readRegisteredMaterializationAdoption(
  runtime: Pick<ConnectedServiceGenerationRuntimeTarget, 'activeBindings' | 'connectedServiceMaterializationIdentityV1'>,
  target: Omit<ConnectedServiceProviderAdoptedGenerationTarget, 'proof'>,
): ConnectedServiceProviderAdoptedGenerationTarget | null {
  const credentialRevision = target.credentialRevision;
  if (!credentialRevision || !readNonEmptyString(runtime.connectedServiceMaterializationIdentityV1?.id)) return null;
  const exactBinding = runtime.activeBindings.some(binding =>
    binding.serviceId === target.serviceId && binding.groupId === target.groupId
    && binding.profileId === target.profileId
    && binding.credentialRevision === credentialRevision);
  return exactBinding ? {
    ...target,
    proof: { status: 'verified', source: 'spawn_materialization', credentialRevision },
  } : null;
}

export class ConnectedServiceGenerationReconciliationNotAcknowledgeableError extends Error {
  constructor(readonly reason:
    | ConnectedServiceAuthGroupGenerationConsumptionOutcome
    | 'group_unavailable_admission_failed'
    | 'adopted_target_settlement_superseded'
    | 'registered_materialization_settlement_superseded',
    /** Why the recipient could not take the change, when its apply said so. */
    readonly errorCode: string | null = null,
  ) {
    super('connected_service_generation_reconciliation_not_acknowledgeable');
    this.name = 'ConnectedServiceGenerationReconciliationNotAcknowledgeableError';
  }
}

export function isConnectedServiceGenerationReconciliationNotAcknowledgeableError(
  error: unknown,
): error is ConnectedServiceGenerationReconciliationNotAcknowledgeableError {
  return error instanceof ConnectedServiceGenerationReconciliationNotAcknowledgeableError;
}

export function throwConnectedServiceProjectionFailures(outcomes: readonly PromiseSettledResult<unknown>[]): void {
  const failures = outcomes.filter((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected');
  // A retryable application failure must not be hidden by a pool waiting for a later event.
  const failure = failures.find(({ reason }) => !isConnectedServiceGenerationReconciliationNotAcknowledgeableError(reason))
    ?? failures[0];
  if (failure) throw failure.reason;
}

function readNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function groupScopeKey(input: Readonly<{ serviceId: ConnectedAccountServiceKey; groupId: string }>): string {
  return `${input.serviceId}\0${input.groupId}`;
}

export async function reconcileConnectedServiceDirectCredentialRevisions(params: Readonly<{
  /** When supplied, omission is authoritative only for services covered by this projection. */
  projectsService?: (serviceId: ConnectedAccountServiceKey) => boolean;
  credentialRevisions: ReadonlyArray<Readonly<{
    serviceId: ConnectedAccountServiceKey;
    profileId: string;
    credentialRevision: string;
  }>>;
  resolveCredentialPresence?: (
    serviceId: ConnectedAccountServiceKey,
    profileId: string,
  ) => ConnectedServiceProjectedCredentialPresence;
  listRuntimeTargets: () => ReadonlyArray<ConnectedServiceGenerationRuntimeTarget & Readonly<{
    executionAuthority?: ConnectedServiceGenerationExecutionAuthority;
  }>>;
  applyLiveCredentialRevision: (input: Readonly<{
    serviceId: ConnectedAccountServiceKey;
    profileId: string;
    credentialPresence: Exclude<ConnectedServiceProjectedCredentialPresence, Readonly<{ status: 'legacy_unfenced' }>>;
    executionAuthority: ConnectedServiceGenerationExecutionAuthority;
  }>) => Promise<void>;
  executionAuthority: ConnectedServiceGenerationExecutionAuthority;
  signal?: AbortSignal;
}>): Promise<Readonly<{ acknowledgeable: true; pendingSessionCount: 0; appliedBindingCount: number }>> {
  params.signal?.throwIfAborted();
  const revisions = new Map(params.credentialRevisions.map((entry) => [
    `${entry.serviceId}\0${entry.profileId}`,
    entry.credentialRevision,
  ] as const));
  const liveBindings = new Map<string, Readonly<{
    serviceId: ConnectedAccountServiceKey;
    profileId: string;
    credentialPresence: Exclude<ConnectedServiceProjectedCredentialPresence, Readonly<{ status: 'legacy_unfenced' }>>;
    executionAuthority: ConnectedServiceGenerationExecutionAuthority;
  }>>();
  for (const target of params.listRuntimeTargets()) {
    for (const selection of parseConnectedServiceBindingSelections(target.connectedServicesBindingsRaw)) {
      if (selection.kind !== 'profile') continue;
      if (params.projectsService?.(selection.serviceId) === false) continue;
      const credentialPresence = params.resolveCredentialPresence?.(selection.serviceId, selection.profileId)
        ?? (
          revisions.has(`${selection.serviceId}\0${selection.profileId}`)
            ? {
                status: 'present' as const,
                credentialRevision: revisions.get(`${selection.serviceId}\0${selection.profileId}`)!,
              }
            : { status: 'legacy_unfenced' as const }
        );
      if (credentialPresence.status === 'legacy_unfenced') continue;
      const key = `${selection.serviceId}\0${selection.profileId}`;
      const previous = liveBindings.get(key);
      if (previous && previous.executionAuthority !== 'passive_projection') continue;
      liveBindings.set(key, {
        serviceId: selection.serviceId,
        profileId: selection.profileId,
        credentialPresence,
        executionAuthority: target.executionAuthority ?? params.executionAuthority,
      });
    }
  }
  const outcomes = await Promise.allSettled([...liveBindings.values()].map(async (binding) => {
    params.signal?.throwIfAborted();
    await params.applyLiveCredentialRevision(binding);
  }));
  params.signal?.throwIfAborted();
  throwConnectedServiceProjectionFailures(outcomes);
  return { acknowledgeable: true, pendingSessionCount: 0, appliedBindingCount: liveBindings.size };
}

function readRuntimeTargetGroupScopes(
  target: ConnectedServiceGenerationRuntimeTarget,
  projectsService: ((serviceId: ConnectedAccountServiceKey) => boolean) | undefined,
) {
  const scopes = new Map<string, Readonly<{
    serviceId: ConnectedAccountServiceKey;
    groupId: string;
    fromProfileId: string | null;
  }>>();
  for (const selection of parseConnectedServiceBindingSelections(target.connectedServicesBindingsRaw)) {
    if (selection.kind !== 'group') continue;
    if (projectsService?.(selection.serviceId) === false) continue;
    scopes.set(groupScopeKey(selection), {
      serviceId: selection.serviceId,
      groupId: selection.groupId,
      fromProfileId: selection.fallbackProfileId ?? null,
    });
  }
  for (const binding of target.activeBindings) {
    const groupId = readNonEmptyString(binding.groupId);
    if (!groupId) continue;
    if (projectsService?.(binding.serviceId) === false) continue;
    scopes.set(groupScopeKey({ serviceId: binding.serviceId, groupId }), {
      serviceId: binding.serviceId,
      groupId,
      fromProfileId: binding.profileId,
    });
  }
  return scopes;
}

export function hasConnectedServiceAuthGroupGenerationScope(
  target: ConnectedServiceGenerationRuntimeTarget,
  projectsService: (serviceId: ConnectedAccountServiceKey) => boolean,
): boolean {
  return readRuntimeTargetGroupScopes(target, projectsService).size > 0;
}

export async function reconcileConnectedServiceAuthGroupGenerationForRuntimeTarget(params: Readonly<{
  target: ConnectedServiceGenerationRuntimeTarget;
  projectsService?: (serviceId: ConnectedAccountServiceKey) => boolean;
  providerAdoptedTargets?: readonly ConnectedServiceProviderAdoptedGenerationTarget[];
  consumer: ConnectedServiceAuthGroupGenerationConsumer;
  holdCommittedGeneration?: (target: Pick<ConnectedServiceProjectedAuthGroup, 'serviceId' | 'groupId' | 'generation'>
    & Readonly<{ profileId: string }>, requiresRestart?: boolean) => Promise<boolean>;
  listCurrentGroups: (serviceId: ConnectedAccountServiceKey) => Promise<readonly ConnectedServiceProjectedAuthGroup[]>;
  readQualifiedGroup?: (serviceId: ConnectedAccountServiceKey, groupId: string) => Promise<QualifiedConnectedAccountGroupV4 | null> | undefined;
  reconcileLaunchAccount?: (group: QualifiedConnectedAccountGroupV4) => Promise<boolean>;
  signal?: AbortSignal;
  resolveCredentialRevision: (serviceId: ConnectedAccountServiceKey, profileId: string) => string | null;
  resolveCredentialPresence: (
    serviceId: ConnectedAccountServiceKey,
    profileId: string,
  ) => ConnectedServiceProjectedCredentialPresence;
  executionAuthority: ConnectedServiceGenerationExecutionAuthority;
  onGroupUnavailable?: (reason: 'group_missing' | 'group_unavailable') => never;
}>) {
  const sessionId = readNonEmptyString(params.target.sessionId);
  if (!sessionId) {
    return { acknowledgeable: true, reconciledGroupCount: 0, sessionDispositionCount: 0 } as const;
  }
  const scopes = readRuntimeTargetGroupScopes(params.target, params.projectsService);
  const adoptedByScope = new Map((params.providerAdoptedTargets ?? []).map((target) => [
    groupScopeKey(target),
    target,
  ] as const));
  const materializationId = readNonEmptyString(params.target.connectedServiceMaterializationIdentityV1?.id);
  const appliedBindingsByScope = new Map(params.target.activeBindings.flatMap((binding) => {
    const groupId = readNonEmptyString(binding.groupId);
    // Foreground launch registers its selected group account without a managed
    // materialization identity. That selection proves account currentness only.
    if (!groupId || (!params.target.terminalRunner && (!materializationId || binding.generation === null))) return [];
    return [[groupScopeKey({ serviceId: binding.serviceId, groupId }), binding] as const];
  }));
  const groupsByService = new Map<ConnectedAccountServiceKey, Promise<Map<string, ConnectedServiceProjectedAuthGroup>>>();
  const loadGroup = async (serviceId: ConnectedAccountServiceKey, groupId: string) => {
    let groups = groupsByService.get(serviceId);
    if (!groups) {
      groups = params.listCurrentGroups(serviceId).then((projectedGroups) => {
        const byId = new Map<string, ConnectedServiceProjectedAuthGroup>();
        for (const group of projectedGroups) {
          if (group.serviceId !== serviceId) throw new Error('connected_service_auth_group_list_scope_mismatch');
          byId.set(group.groupId, group);
        }
        return byId;
      });
      groupsByService.set(serviceId, groups);
    }
    return (await groups).get(groupId);
  };

  const settleAdoptedTarget = async (
    providerAdoptedTarget: ConnectedServiceProviderAdoptedGenerationTarget,
    supersededReason: 'adopted_target_settlement_superseded' | 'registered_materialization_settlement_superseded',
  ) => {
    const settlement = await params.consumer.settleExactRecipientApplication(
      { sessionId, providerAdoptedTarget },
      () => !params.signal?.aborted && params.target.isCurrent?.() !== false,
    );
    if (settlement?.status === 'failed') {
      throw new ConnectedServiceGenerationReconciliationNotAcknowledgeableError('retryable_not_acknowledged', settlement.errorCode);
    }
    if (settlement?.status === 'superseded') {
      throw new ConnectedServiceGenerationReconciliationNotAcknowledgeableError(supersededReason);
    }
  };

  let reconciledGroupCount = 0;
  let sessionDispositionCount = 0;
  const failures: PromiseRejectedResult[] = [];
  for (const [key, scope] of scopes) {
    params.signal?.throwIfAborted();
    if (params.target.isCurrent?.() === false) break;
    try {
      const qualifiedRead = params.readQualifiedGroup?.(scope.serviceId, scope.groupId);
      const qualifiedGroup = await qualifiedRead;
      const group = qualifiedRead
        ? qualifiedGroup && projectQualifiedConnectedServiceAuthGroup(qualifiedGroup)
        : await loadGroup(scope.serviceId, scope.groupId);
      params.signal?.throwIfAborted();
      if (params.target.isCurrent?.() === false) break;
      if (qualifiedGroup && await params.reconcileLaunchAccount?.(qualifiedGroup)) continue;
      // Shared credentials are opened only by the launch owner.
      if (group?.activeTeamCredentialMemberKey) continue;
      const activeProfileId = readNonEmptyString(group?.activeProfileId);
      if (!group || !activeProfileId) {
        const reason = group ? 'group_unavailable' : 'group_missing';
        const result = await params.consumer.consumeUnavailable({
          serviceId: scope.serviceId,
          groupId: scope.groupId,
          reason,
          sessions: [{ sessionId, activity: 'live' }],
          ...(params.signal ? { signal: params.signal } : {}),
        });
        if (!result.acknowledgeable) throw new ConnectedServiceGenerationReconciliationNotAcknowledgeableError('group_unavailable_admission_failed');
        sessionDispositionCount += result.recordedSessionCount;
        params.onGroupUnavailable?.(reason);
        continue;
      }
      const credentialRevision = params.resolveCredentialRevision(group.serviceId, activeProfileId);
      const credentialPresence = params.resolveCredentialPresence(group.serviceId, activeProfileId);
      const adopted = adoptedByScope.get(key) ?? null;
      const appliedBinding = appliedBindingsByScope.get(key) ?? null;
      const exactAdoptedTarget = credentialPresence.status === 'present'
        && credentialRevision !== null
        && adopted
        && adopted.proof.status === 'verified'
        && adopted.profileId === activeProfileId
        && adopted.generation === group.generation
        && adopted.credentialRevision === credentialRevision
        && adopted.proof.credentialRevision === credentialRevision
          ? adopted
          : null;
      if (exactAdoptedTarget) {
        await settleAdoptedTarget(exactAdoptedTarget, 'adopted_target_settlement_superseded');
        continue;
      }
      const decisionCommittedTarget = {
        serviceId: group.serviceId,
        groupId: group.groupId,
        profileId: activeProfileId,
        generation: group.generation,
        credentialRevision,
      } as const;
      const materializedAdoption = credentialPresence.status === 'present'
        ? readRegisteredMaterializationAdoption(params.target, decisionCommittedTarget)
        : null;
      if (materializedAdoption) {
        await settleAdoptedTarget(materializedAdoption, 'registered_materialization_settlement_superseded');
        continue;
      }
      const terminalPoolAccountKnown = params.target.terminalRunner === true && appliedBinding !== null;
      // A terminal runner keeps its account until the user resumes it. A generation
      // or credential revision alone cannot require resuming it or hold its input.
      if ((terminalPoolAccountKnown || params.executionAuthority === 'runtime_recovery')
        && matchesMaterializedPoolGeneration(group, appliedBinding, terminalPoolAccountKnown ? 'account' : 'generation')) {
        if (terminalPoolAccountKnown && credentialPresence.status === 'present' && appliedBinding.generation === group.generation) {
          // A renewal leaves the existing hold tied to the revision this runner adopted.
          const runningAdoption = readRegisteredMaterializationAdoption(params.target, {
            ...decisionCommittedTarget, credentialRevision: appliedBinding.credentialRevision ?? null,
          });
          if (runningAdoption) await settleAdoptedTarget(runningAdoption, 'registered_materialization_settlement_superseded');
        }
        continue;
      }
      if (await params.holdCommittedGeneration?.(decisionCommittedTarget)) continue;
      const committedGeneration = buildConnectedServiceAuthGroupCommittedGenerationFact({
        decisionId: buildConnectedServiceAuthGroupTargetEpochIdentity(decisionCommittedTarget),
        provenance: 'reconciliation',
        requestedTarget: { profileId: activeProfileId },
        decisionCommittedTarget,
      });
      const result = await params.consumer.consume({
        committedGeneration,
        switchReason: 'manual',
        executionAuthority: params.executionAuthority,
        sessions: [{
          sessionId,
          activity: 'live',
          fromProfileId: scope.fromProfileId,
          ...(terminalPoolAccountKnown ? { terminalPoolAccountChanged: true as const } : {}),
          applicationOwnerId: readNonEmptyString(params.target.agentId),
          ...(params.target.isCurrent ? { isCurrent: params.target.isCurrent } : {}),
        }],
        ...(params.signal ? { signal: params.signal } : {}),
      });
      if (!result.acknowledgeable) throw new ConnectedServiceGenerationReconciliationNotAcknowledgeableError(
        result.outcome, result.failures[0]?.errorCode ?? null);
      reconciledGroupCount += 1;
      sessionDispositionCount += 1;
    } catch (reason) {
      params.signal?.throwIfAborted();
      failures.push({ status: 'rejected', reason });
    }
  }
  throwConnectedServiceProjectionFailures(failures);
  return { acknowledgeable: true, reconciledGroupCount, sessionDispositionCount } as const;
}
