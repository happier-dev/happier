import type { ConnectedServiceCredentialRevisionV1, ConnectedServiceId } from '@happier-dev/protocol';
import { resolveConnectedServiceCredentialLifecycleDescriptor } from '@/backends/catalog';
import type { CatalogAgentId } from '@/backends/types';
import { parseConnectedServiceBindingSelections } from '../../parseConnectedServicesBindings';
import type { ConnectedServiceExternalCredentialUpdate } from '../../refresh/ConnectedServiceRefreshCoordinator';
import {
  buildConnectedServiceAuthGroupCommittedGenerationFact,
  buildConnectedServiceAuthGroupTargetEpochIdentity,
  type ConnectedServiceAuthGroupGenerationTarget,
  type ConnectedServiceProviderAdoptedGenerationTarget,
} from '../../sessionAuthSwitch/connectedServiceAuthSwitchOutcome';
import type { ConnectedServiceAuthGroupGenerationConsumer } from './ConnectedServiceAuthGroupGenerationConsumer';
import type { ConnectedServiceRuntimeTargetRegistration } from '../../runtimeRegistry/registry';
import type { ConnectedServiceGenerationExecutionAuthority } from '../../sessionAuthSwitch/connectedServiceAuthSwitchOutcome';
import type {
  ConnectedServiceProjectedAuthGroup,
  ConnectedServiceProjectedCredential,
  ConnectedServiceProjectedCredentialBoundary,
} from './connectedServiceProjectionSnapshot';

export class ConnectedServiceGenerationReconciliationNotAcknowledgeableError extends Error {
  constructor() {
    super('connected_service_generation_reconciliation_not_acknowledgeable');
    this.name = 'ConnectedServiceGenerationReconciliationNotAcknowledgeableError';
  }
}

export function isConnectedServiceGenerationReconciliationNotAcknowledgeableError(
  error: unknown,
): error is ConnectedServiceGenerationReconciliationNotAcknowledgeableError {
  return error instanceof ConnectedServiceGenerationReconciliationNotAcknowledgeableError;
}

export type ConnectedServiceGenerationRuntimeTarget = Readonly<{
  sessionId: string | null;
  agentId?: string | null;
  brokerSelectionIdentity?: string | null;
  connectedServicesBindingsRaw: unknown;
  activeBindings: ReadonlyArray<Readonly<{
    serviceId: ConnectedServiceId;
    groupId: string | null;
    profileId: string;
    generation: number | null;
    credentialRevision?: ConnectedServiceCredentialRevisionV1 | null;
  }>>;
  runtimeIdentityKey?: string;
  revision?: number;
  connectedServiceMaterializationIdentityV1?: Readonly<{ id: string }> | null;
}>;

export function listSessionGenerationRuntimeTargets(
  registrations: readonly ConnectedServiceRuntimeTargetRegistration[],
): ConnectedServiceGenerationRuntimeTarget[] {
  // Runs retain their parent's sessionId, but cannot receive a session auth application.
  return registrations.flatMap((registration) => registration.key.kind === 'session' ? [registration.target] : []);
}

type ConnectedServiceAuthGroupRuntimeScope = Readonly<{
  sessionId: string;
  serviceId: ConnectedServiceId;
  groupId: string;
  fromProfileId: string | null;
  /** The account and generation this runner was materialized with, when the runtime reported it. */
  runtimeProfileId: string | null;
  runtimeGeneration: number | null;
  applicationSettledProfileId: string | null;
  applicationSettledGeneration: number | null;
  applicationSettledCredentialRevision: string | null;
  applicationSettledBySpawnMaterialization: boolean;
  applicationOwnerId: string | null;
  isCurrent: () => boolean;
}>;

function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  return normalized || null;
}

function sessionScopeKey(input: Readonly<{
  sessionId: string;
  serviceId: ConnectedServiceId;
  groupId: string;
}>): string {
  return `${input.sessionId}\0${input.serviceId}\0${input.groupId}`;
}

function groupScopeKey(input: Readonly<{
  serviceId: ConnectedServiceId;
  groupId: string;
}>): string {
  return `${input.serviceId}\0${input.groupId}`;
}

function listRuntimeSessionScopes(
  runtimeTargets: readonly ConnectedServiceGenerationRuntimeTarget[],
  isCurrentRuntimeTarget: (target: ConnectedServiceGenerationRuntimeTarget) => boolean = () => true,
): ConnectedServiceAuthGroupRuntimeScope[] {
  const byKey = new Map<string, ConnectedServiceAuthGroupRuntimeScope>();
  for (const target of runtimeTargets) {
    const isCurrent = () => isCurrentRuntimeTarget(target);
    if (!isCurrent()) continue;
    const sessionId = readNonEmptyString(target.sessionId);
    if (!sessionId) continue;
    const runtimeBindings = target.activeBindings.flatMap((binding) => {
      const groupId = readNonEmptyString(binding.groupId);
      return groupId ? [{
        serviceId: binding.serviceId,
        groupId,
        fromProfileId: binding.profileId,
        runtimeProfileId: binding.profileId,
        runtimeGeneration: binding.generation,
      }] : [];
    });
    const discoveredBindings = parseConnectedServiceBindingSelections(target.connectedServicesBindingsRaw)
      .filter((selection): selection is Extract<typeof selection, { kind: 'group' }> => selection.kind === 'group')
      .map((selection) => ({
        serviceId: selection.serviceId,
        groupId: selection.groupId,
        fromProfileId: selection.fallbackProfileId ?? null,
        runtimeProfileId: null,
        runtimeGeneration: null,
      }));
    for (const binding of [...discoveredBindings, ...runtimeBindings]) {
      const key = sessionScopeKey({ sessionId, serviceId: binding.serviceId, groupId: binding.groupId });
      const scope: ConnectedServiceAuthGroupRuntimeScope = {
        sessionId,
        serviceId: binding.serviceId,
        groupId: binding.groupId,
        // `live` means the runner is reachable in the runtime registry. It is deliberately
        // independent of turn activity: an online-but-idle Codex runner hot-applies immediately.
        fromProfileId: binding.fromProfileId,
        runtimeProfileId: binding.runtimeProfileId,
        runtimeGeneration: binding.runtimeGeneration,
        // Runtime selections are desired materialization, not provider-adoption proof. Registration
        // replay supplies fresh proof separately when it has one.
        applicationSettledProfileId: null,
        applicationSettledGeneration: null,
        applicationSettledCredentialRevision: null,
        applicationSettledBySpawnMaterialization: false,
        applicationOwnerId: readNonEmptyString(target.agentId),
        isCurrent,
      };
      byKey.set(key, scope);
    }
  }
  return [...byKey.values()].sort((left, right) => sessionScopeKey(left).localeCompare(sessionScopeKey(right)));
}

async function listCurrentConnectedServiceAuthGroupSessionScopes(params: Readonly<{
  listRuntimeTargets: () => readonly ConnectedServiceGenerationRuntimeTarget[];
  isCurrentRuntimeTarget?: (target: ConnectedServiceGenerationRuntimeTarget) => boolean;
}>): Promise<readonly ConnectedServiceAuthGroupRuntimeScope[]> {
  return listRuntimeSessionScopes(params.listRuntimeTargets(), params.isCurrentRuntimeTarget);
}

type ResolveCredentialBoundary = (
  serviceId: ConnectedServiceId,
  profileId: string,
) => ConnectedServiceProjectedCredentialBoundary;

type DirectCredentialCatchUp = Readonly<{
  resolveCredentialBoundary: ResolveCredentialBoundary;
  includes: (target: ConnectedServiceGenerationRuntimeTarget) => boolean;
  onReconciled?: (target: ConnectedServiceGenerationRuntimeTarget) => void;
}>;

type DirectCredentialApplication = (
  input: ConnectedServiceExternalCredentialUpdate,
) => Promise<void | 'superseded'>;

function directCredentialKey(input: Readonly<{ serviceId: ConnectedServiceId; profileId: string }>): string {
  return `${input.serviceId}\0${input.profileId}`;
}

export function listRuntimeTargetDirectCredentialBindings(target: ConnectedServiceGenerationRuntimeTarget) {
  return target.activeBindings.filter(binding => binding.groupId === null);
}

export async function reconcileConnectedServiceDirectCredentialRevisions(params: Readonly<{
  credentialBoundaries: readonly ConnectedServiceProjectedCredential[];
  listRuntimeTargets: () => readonly ConnectedServiceGenerationRuntimeTarget[];
  isCurrentRuntimeTarget?: (target: ConnectedServiceGenerationRuntimeTarget) => boolean;
  needsReconciliation?: (target: ConnectedServiceGenerationRuntimeTarget) => boolean;
  catchUp?: DirectCredentialCatchUp;
  applyLiveCredentialBoundary: DirectCredentialApplication;
  executionAuthority: ConnectedServiceGenerationExecutionAuthority;
  signal?: AbortSignal;
}>): Promise<Readonly<{ acknowledgeable: true; appliedBindingCount: number }>> {
  const changed = new Map(params.credentialBoundaries.map(entry => [directCredentialKey(entry), entry]));
  const isCurrent = (target: ConnectedServiceGenerationRuntimeTarget) => params.isCurrentRuntimeTarget?.(target) !== false;
  const collect = () => {
    const bindings = new Map<string, {
      entry: ConnectedServiceProjectedCredential;
      targets: Set<ConnectedServiceGenerationRuntimeTarget>;
    }>();
    const keysByTarget = new Map<ConnectedServiceGenerationRuntimeTarget, Set<string>>();
    for (const target of params.listRuntimeTargets()) {
      if (!isCurrent(target) || params.needsReconciliation?.(target) === false) continue;
      const keys = new Set<string>();
      keysByTarget.set(target, keys);
      const add = (entry: ConnectedServiceProjectedCredential) => {
        if (!isCurrent(target)) return;
        const key = directCredentialKey(entry);
        const work = bindings.get(key) ?? { entry, targets: new Set() };
        work.targets.add(target);
        bindings.set(key, work);
        keys.add(key);
      };
      if (changed.size > 0 && readNonEmptyString(target.sessionId)) {
        for (const selection of parseConnectedServiceBindingSelections(target.connectedServicesBindingsRaw)) {
          if (selection.kind !== 'profile') continue;
          const entry = changed.get(directCredentialKey(selection));
          if (entry) add(entry);
        }
      }
      if (!params.catchUp?.includes(target)) continue;
      for (const binding of listRuntimeTargetDirectCredentialBindings(target)) {
        const { serviceId, profileId } = binding;
        const boundary = params.catchUp.resolveCredentialBoundary(serviceId, profileId);
        // Legacy credentials remain usable but have no revision against which to catch up.
        if (boundary.status === 'present' && (boundary.revisionSemantics === 'legacy_unfenced'
          || boundary.credentialRevision === (binding.credentialRevision ?? null))) continue;
        add(changed.get(directCredentialKey(binding)) ?? { serviceId, profileId, boundary });
      }
    }
    return { bindings, keysByTarget };
  };

  params.signal?.throwIfAborted();
  const planned = collect();
  let current = planned;
  let appliedBindingCount = 0;
  const failures = new Map<string, unknown>();
  const keys = [...planned.bindings.keys()].sort((left, right) => Number(changed.has(right)) - Number(changed.has(left)));
  for (const key of keys) {
    params.signal?.throwIfAborted();
    let work = current.bindings.get(key);
    if (!work) continue;
    // Hot apply can publish a replacement registration before the next account on that Session.
    // Resolve the next binding against current registrations and fence that delivery independently.
    if ([...work.targets].some(target => !isCurrent(target))) {
      current = collect();
      work = current.bindings.get(key);
      if (!work) continue;
    }
    const { entry, targets } = work;
    try {
      const outcome = await params.applyLiveCredentialBoundary({
        serviceId: entry.serviceId,
        profileId: entry.profileId,
        credentialBoundary: entry.boundary,
        executionAuthority: changed.has(key) ? params.executionAuthority : 'passive_projection',
        ...(params.signal ? { signal: params.signal } : {}),
        isCurrent: () => [...targets].some(isCurrent),
      });
      if (outcome === 'superseded') {
        current = collect();
        if (current.bindings.has(key)) {
          // A replacement may not emit another notice. Leave cursor replay responsible for delivery.
          throw new Error('connected_service_direct_credential_target_superseded');
        }
        continue;
      }
      appliedBindingCount += 1;
    } catch (error) {
      params.signal?.throwIfAborted();
      failures.set(key, error);
    }
  }
  params.signal?.throwIfAborted();
  for (const [target, keys] of planned.keysByTarget) {
    if ([...keys].every(key => !failures.has(key))) params.catchUp?.onReconciled?.(target);
  }
  if (failures.size > 0) throw selectReportedReconciliationFailure([...failures.values()]);
  return { acknowledgeable: true, appliedBindingCount };
}

/** A registration uses the same account delivery pass as a projection, with passive authority. */
export async function reconcileConnectedServiceDirectCredentialRevisionForRuntimeTarget(params: Readonly<{
  target: ConnectedServiceGenerationRuntimeTarget;
  resolveCredentialBoundary: ResolveCredentialBoundary;
  applyLiveCredentialBoundary: DirectCredentialApplication;
  isCurrent?: () => boolean;
  signal?: AbortSignal;
}>): Promise<Readonly<{ appliedBindingCount: number }>> {
  const { appliedBindingCount } = await reconcileConnectedServiceDirectCredentialRevisions({
    credentialBoundaries: [],
    listRuntimeTargets: () => [params.target],
    isCurrentRuntimeTarget: () => params.isCurrent?.() !== false,
    catchUp: { resolveCredentialBoundary: params.resolveCredentialBoundary, includes: () => true },
    applyLiveCredentialBoundary: params.applyLiveCredentialBoundary,
    executionAuthority: 'passive_projection',
    signal: params.signal,
  });
  return { appliedBindingCount };
}

/**
 * A credential rotation of the account a runner already uses is not an account switch. Whether the
 * running process needs anything to pick it up is the provider lifecycle's refreshed-credential
 * contract — the same declaration the refresh restart owner reads — so a provider that consumes the
 * rotated credential itself is never re-applied (and therefore never restarted) by projection catch-up.
 */
async function consumesRotatedCredentialWithoutApplication(
  agentId: string | null,
  cache: Map<string, Promise<boolean>>,
): Promise<boolean> {
  if (!agentId) return false;
  let decision = cache.get(agentId);
  if (!decision) {
    decision = resolveConnectedServiceCredentialLifecycleDescriptor(agentId as CatalogAgentId)
      .then((descriptor) => (
        descriptor.generationApplicationScope === 'per_session_runtime'
        && descriptor.refreshedCredentialApplication.mode === 'no_restart_required'
      ))
      .catch(() => false);
    cache.set(agentId, decision);
  }
  return await decision;
}

async function reconcileConnectedServiceAuthGroupScopes(params: Readonly<{
  scopes: readonly ConnectedServiceAuthGroupRuntimeScope[];
  consumer: ConnectedServiceAuthGroupGenerationConsumer;
  listCurrentGroups: (serviceId: ConnectedServiceId) => Promise<readonly ConnectedServiceProjectedAuthGroup[]>;
  resolveCredentialBoundary: (
    serviceId: ConnectedServiceId,
    profileId: string,
  ) => ConnectedServiceProjectedCredentialBoundary;
  executionAuthority: ConnectedServiceGenerationExecutionAuthority;
  signal?: AbortSignal;
  onGroupFailure?: (scope: ConnectedServiceAuthGroupScope, error: unknown) => void;
}>): Promise<Readonly<{
  acknowledgeable: true;
  reconciledGroupCount: number;
  sessionDispositionCount: number;
}>> {
  params.signal?.throwIfAborted();
  const groupsByService = new Map<ConnectedServiceId, Promise<Map<string, ConnectedServiceProjectedAuthGroup>>>();
  const getGroups = (serviceId: ConnectedServiceId) => {
    let groups = groupsByService.get(serviceId);
    if (!groups) {
      groups = params.listCurrentGroups(serviceId).then((projectedGroups) => {
        const byId = new Map<string, ConnectedServiceProjectedAuthGroup>();
        for (const group of projectedGroups) {
          if (group.serviceId !== serviceId) {
            throw new Error('connected_service_auth_group_list_scope_mismatch');
          }
          byId.set(group.groupId, group);
        }
        return byId;
      });
      groupsByService.set(serviceId, groups);
    }
    return groups;
  };

  let reconciledGroupCount = 0;
  let sessionDispositionCount = 0;
  const failures: unknown[] = [];
  const rotationDecisionByAgentId = new Map<string, Promise<boolean>>();
  const scopesByGroup = new Map<string, ConnectedServiceAuthGroupRuntimeScope[]>();
  for (const scope of params.scopes) {
    if (!scope.isCurrent()) continue;
    const key = groupScopeKey(scope);
    const members = scopesByGroup.get(key) ?? [];
    members.push(scope);
    scopesByGroup.set(key, members);
  }
  for (const sessions of scopesByGroup.values()) {
    params.signal?.throwIfAborted();
    const scope = sessions[0]!;
    if (!sessions.some((session) => session.isCurrent())) continue;
    try {
      const groups = await getGroups(scope.serviceId);
      params.signal?.throwIfAborted();
      const currentSessions = sessions.filter((session) => session.isCurrent());
      if (currentSessions.length === 0) continue;
      const group = groups.get(scope.groupId);
      const activeProfileId = group ? readNonEmptyString(group.activeProfileId) : null;
      if (!group || !activeProfileId) {
        const result = await params.consumer.consumeUnavailable({
          serviceId: currentSessions[0]!.serviceId,
          groupId: currentSessions[0]!.groupId,
          unavailableReason: group ? 'active_profile_missing' : 'group_missing',
          executionAuthority: params.executionAuthority,
          sessions: currentSessions.map((session) => ({
            sessionId: session.sessionId,
            activity: 'live',
            fromProfileId: session.fromProfileId,
            applicationOwnerId: session.applicationOwnerId,
            isCurrent: session.isCurrent,
          })),
          ...(params.signal ? { signal: params.signal } : {}),
        });
        if (!result.acknowledgeable) {
          throw new ConnectedServiceGenerationReconciliationNotAcknowledgeableError();
        }
        reconciledGroupCount += 1;
        sessionDispositionCount += currentSessions.length;
        continue;
      }
      const credentialBoundary = params.resolveCredentialBoundary(group.serviceId, activeProfileId);
      const revisionedBoundary = credentialBoundary.status === 'present'
        && credentialBoundary.revisionSemantics === 'revisioned';
      const decisionCommittedTarget = {
        serviceId: group.serviceId,
        groupId: group.groupId,
        profileId: activeProfileId,
        generation: group.generation,
        credentialRevision: revisionedBoundary ? credentialBoundary.credentialRevision : null,
      } as const;
      const committedGeneration = buildConnectedServiceAuthGroupCommittedGenerationFact({
        decisionId: buildConnectedServiceAuthGroupTargetEpochIdentity(decisionCommittedTarget),
        provenance: 'reconciliation',
        requestedTarget: { profileId: activeProfileId },
        decisionCommittedTarget,
      });
      const sessionsNeedingApply: ConnectedServiceAuthGroupRuntimeScope[] = [];
      for (const session of currentSessions) {
        if (
          session.applicationSettledProfileId === activeProfileId
          && session.applicationSettledGeneration === group.generation
          // A revisionless projection is not runner availability. Re-read/apply the selected
          // account through the owner, which obtains the server's current (also legacy-row) revision.
          && revisionedBoundary
          && session.applicationSettledCredentialRevision === credentialBoundary.credentialRevision
        ) continue;
        if (
          revisionedBoundary
          && session.runtimeProfileId === activeProfileId
          && session.runtimeGeneration === group.generation
          && await consumesRotatedCredentialWithoutApplication(session.applicationOwnerId, rotationDecisionByAgentId)
        ) continue;
        sessionsNeedingApply.push(session);
      }
      const sessionsAlreadyApplied = currentSessions.filter((session) => !sessionsNeedingApply.includes(session));
      const sessionsRequiringCurrentTruthNotification = sessionsAlreadyApplied.filter(
        (session) => !session.applicationSettledBySpawnMaterialization,
      );
      const result = await params.consumer.consume({
        committedGeneration,
        switchReason: 'manual',
        executionAuthority: params.executionAuthority,
        sessions: sessionsNeedingApply.map((session) => ({
          sessionId: session.sessionId,
          activity: 'live',
          fromProfileId: session.fromProfileId,
          applicationOwnerId: session.applicationOwnerId,
          isCurrent: session.isCurrent,
        })),
        ...(params.signal ? { signal: params.signal } : {}),
      });
      if (!result.acknowledgeable) {
        throw new ConnectedServiceGenerationReconciliationNotAcknowledgeableError();
      }
      if (sessionsRequiringCurrentTruthNotification.length > 0) {
        if (credentialBoundary.status !== 'present' || credentialBoundary.revisionSemantics !== 'revisioned') {
          throw new ConnectedServiceGenerationReconciliationNotAcknowledgeableError();
        }
        const truthResult = await params.consumer.consumeAvailableCurrentTruth({
          serviceId: committedGeneration.decisionCommittedTarget.serviceId,
          groupId: committedGeneration.decisionCommittedTarget.groupId,
          generation: committedGeneration.decisionCommittedTarget.generation,
          credentialRevision: credentialBoundary.credentialRevision,
          executionAuthority: params.executionAuthority,
          sessions: sessionsRequiringCurrentTruthNotification.map((session) => ({
            sessionId: session.sessionId,
            activity: 'live',
            fromProfileId: session.fromProfileId,
            applicationOwnerId: session.applicationOwnerId,
            isCurrent: session.isCurrent,
          })),
          ...(params.signal ? { signal: params.signal } : {}),
        });
        if (!truthResult.acknowledgeable) {
          throw new ConnectedServiceGenerationReconciliationNotAcknowledgeableError();
        }
      }
      reconciledGroupCount += 1;
      sessionDispositionCount += sessionsNeedingApply.length;
    } catch (error) {
      params.signal?.throwIfAborted();
      failures.push(error);
      params.onGroupFailure?.({ serviceId: scope.serviceId, groupId: scope.groupId }, error);
    }
  }
  if (failures.length > 0) throw selectReportedReconciliationFailure(failures);
  return { acknowledgeable: true, reconciledGroupCount, sessionDispositionCount };
}

/**
 * A not-acknowledgeable outcome only waits for another domain event, so any other failure takes
 * precedence and keeps its retry semantics.
 */
export function selectReportedReconciliationFailure(failures: readonly unknown[]): unknown {
  return failures.find((error) => !isConnectedServiceGenerationReconciliationNotAcknowledgeableError(error)) ?? failures[0];
}

type ConnectedServiceAuthGroupScope = Readonly<{ serviceId: ConnectedServiceId; groupId: string }>;

export function listRuntimeTargetAuthGroupScopes(
  target: ConnectedServiceGenerationRuntimeTarget,
): readonly ConnectedServiceAuthGroupScope[] {
  return listRuntimeSessionScopes([target]);
}

export async function reconcileConnectedServiceAuthGroupGenerationForRuntimeTarget(params: Readonly<{
  target: ConnectedServiceGenerationRuntimeTarget;
  providerAdoptedTargets?: readonly ConnectedServiceProviderAdoptedGenerationTarget[];
  consumer: ConnectedServiceAuthGroupGenerationConsumer;
  listCurrentGroups: (serviceId: ConnectedServiceId) => Promise<readonly ConnectedServiceProjectedAuthGroup[]>;
  resolveCredentialBoundary: (
    serviceId: ConnectedServiceId,
    profileId: string,
  ) => ConnectedServiceProjectedCredentialBoundary;
  executionAuthority: ConnectedServiceGenerationExecutionAuthority;
  omitGroupScopes?: readonly ConnectedServiceAuthGroupScope[];
  signal?: AbortSignal;
  isCurrent?: () => boolean;
}>) {
  params.signal?.throwIfAborted();
  const adoptedByScope = new Map((params.providerAdoptedTargets ?? []).map((target) => [
    groupScopeKey(target),
    target,
  ] as const));
  const materializedByScope = new Map<string, ConnectedServiceAuthGroupGenerationTarget>();
  if (
    readNonEmptyString(params.target.agentId)
    && readNonEmptyString(params.target.connectedServiceMaterializationIdentityV1?.id)
  ) {
    for (const binding of params.target.activeBindings) {
      const groupId = readNonEmptyString(binding.groupId);
      if (!groupId || binding.generation === null) continue;
      materializedByScope.set(groupScopeKey({ serviceId: binding.serviceId, groupId }), {
        serviceId: binding.serviceId,
        groupId,
        profileId: binding.profileId,
        generation: binding.generation,
        credentialRevision: binding.credentialRevision ?? null,
      });
    }
  }
  const omittedScopes = new Set(params.omitGroupScopes?.map(groupScopeKey));
  const scopes = listRuntimeSessionScopes([params.target], () => params.isCurrent?.() !== false)
    .filter((scope) => !omittedScopes.has(groupScopeKey(scope)));
  return await reconcileConnectedServiceAuthGroupScopes({
    scopes: scopes.map((scope) => {
      // Provider-owned verification is stronger evidence, but an exact target that already came
      // through the successful materialization/spawn owner is sufficient application settlement.
      // Provider acceptance remains a separate later fact and is not required to avoid re-applying
      // the same credentials during passive registration reconciliation.
      const providerAdopted = adoptedByScope.get(groupScopeKey(scope));
      const spawnMaterialized = materializedByScope.get(groupScopeKey(scope));
      const settled = providerAdopted ?? spawnMaterialized ?? null;
      return settled ? {
        ...scope,
        applicationSettledProfileId: settled.profileId,
        applicationSettledGeneration: settled.generation,
        applicationSettledCredentialRevision: settled.credentialRevision,
        applicationSettledBySpawnMaterialization: (
          spawnMaterialized !== undefined
          && (providerAdopted === undefined || providerAdopted.credentialRevision === null)
          && !readNonEmptyString(params.target.brokerSelectionIdentity)
        ),
      } : scope;
    }),
    consumer: params.consumer,
    listCurrentGroups: params.listCurrentGroups,
    resolveCredentialBoundary: params.resolveCredentialBoundary,
    executionAuthority: params.executionAuthority,
    ...(params.signal ? { signal: params.signal } : {}),
  });
  params.signal?.throwIfAborted();
}

export async function reconcileConnectedServiceAuthGroupGenerations(params: Readonly<{
  consumer: ConnectedServiceAuthGroupGenerationConsumer;
  listCurrentGroups: (serviceId: ConnectedServiceId) => Promise<readonly ConnectedServiceProjectedAuthGroup[]>;
  listRuntimeTargets: () => readonly ConnectedServiceGenerationRuntimeTarget[];
  isCurrentRuntimeTarget?: (target: ConnectedServiceGenerationRuntimeTarget) => boolean;
  executionAuthority: ConnectedServiceGenerationExecutionAuthority;
  groupScopes?: readonly ConnectedServiceAuthGroupScope[];
  onGroupFailure?: (scope: ConnectedServiceAuthGroupScope, error: unknown) => void;
  resolveCredentialBoundary: (serviceId: ConnectedServiceId, profileId: string) => ConnectedServiceProjectedCredentialBoundary;
  signal?: AbortSignal;
}>) {
  params.signal?.throwIfAborted();
  const allScopes = await listCurrentConnectedServiceAuthGroupSessionScopes({
    listRuntimeTargets: params.listRuntimeTargets,
    ...(params.isCurrentRuntimeTarget ? { isCurrentRuntimeTarget: params.isCurrentRuntimeTarget } : {}),
  });
  const allowedGroupScopes = params.groupScopes
    ? new Set(params.groupScopes.map(groupScopeKey))
    : null;
  const scopes = allowedGroupScopes
    ? allScopes.filter((scope) => allowedGroupScopes.has(groupScopeKey(scope)))
    : allScopes;
  params.signal?.throwIfAborted();
  return await reconcileConnectedServiceAuthGroupScopes({
    scopes,
    consumer: params.consumer,
    listCurrentGroups: params.listCurrentGroups,
    resolveCredentialBoundary: params.resolveCredentialBoundary,
    onGroupFailure: params.onGroupFailure,
    executionAuthority: params.executionAuthority,
    ...(params.signal ? { signal: params.signal } : {}),
  });
}
