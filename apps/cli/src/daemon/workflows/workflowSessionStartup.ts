import { waitForObservation } from '@/api/client/accountEncryptionCurrentnessObservation';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { AutomaticCheckStartRefusalV1Schema } from '@happier-dev/protocol/actions/actionFailurePresentation';
import { AsyncLocalStorage } from 'node:async_hooks';
import { ActionOperationGetV1ResponseSchema, type ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import type { ActionCompletionOperation } from '@happier-dev/protocol/actions/actionCompletion';
import type { ActionExecutorDeps, SessionInitialAccessDraftV1 } from '@happier-dev/protocol';
import type { HostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import type { ActionOperationRpcContext } from '@/daemon/actionOperations/actionOperationRpcHandlers';
import type { createDaemonManagedMachineActionAdapter } from '@/daemon/startup/managedMachineActionAdapter';
import type { DirectSpawnedSessionTransport } from '@/session/services/createSpawnedSession';
import { sameStoredCredentials, type StoredCredentials } from '@/persistence';
import type { WorkflowSessionStartup } from './sessionStepExecutor';
import { WorkflowSessionCompositionError } from './workflowConversation';
export { deriveWorkflowSessionCreationTag } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import type { createCliActionExecutorHarness } from '@/session/actions/createCliActionExecutorHarness';
import type { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { createWithheldRequesterAccountSettings, readRequesterActionChoices } from '@/settings/accountSettings/withheldRequesterAccountSettings';
import type { createActionSettingsProvider, createSnapshotActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import type { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { TeamSummaryV1Schema, type TeamSummaryV1 } from '@happier-dev/protocol/teams/projections';
import type { TeamSessionCreationPolicyV1 } from '@happier-dev/protocol/teams/team';
import { buildBackendTargetKeyV2, type BackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { readRequesterWorkflowRoleSelectionV1 } from '@happier-dev/protocol/prompts/roles/requesterRolesV1';
import { resolveRoleSelectionV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import { readSessionRolesV1, snapshotSessionRolesAtSpawnV1, type SessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import type { ResolvedRoleV1 } from '@happier-dev/protocol/prompts/roles/rolesV1';
import type { RoleEngineV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import type { PermissionMode } from '@/api/types';
import { resolveAgentExecutionTargetFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import type { resolveSessionCreationAgentTarget } from '@/session/creation/resolveSessionCreationAgentTarget';
import { resolveWorkflowAuthorizedSession } from './authorizedSession';
import { isSessionNamedByHeldWorkflowStart } from './heldWorkflowStepSession';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/sessions/creation/spawnSessionErrorCode';
import type { MachineActionDirectTargetTransport } from '@/session/actions/createCliActionDeps';
import type { CliActionDepsParams } from '@/session/actions/cliActionDeps/types';
import type { CurrentMachineInstallation } from '@/daemon/identity/currentMachineInstallation';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createForwardedSavedSecretOperationContext } from '@/settings/secrets/forwardedSavedSecretOperationContext';

type WorkflowSessionStartupInvocationBinding = Readonly<{
  operationId: string;
  operationSignal: AbortSignal;
  birthContext: NonNullable<CliActionDepsParams['sessionSpawnBirthContext']>;
  readMachineMetadataSnapshot: NonNullable<CliActionDepsParams['sessionSpawnDirectTargetTransport']>['readMachineMetadataSnapshot'];
  spawnedSession: DirectSpawnedSessionTransport;
  featuresSnapshot?: CliServerFeaturesSnapshot;
  savedSecretOperationContext?: SavedSecretOperationContextV1;
}>;

type CachedFeaturesEntry = Readonly<{
  serverUrl: string;
  credentials: StoredCredentials;
  promise: Promise<CliServerFeaturesSnapshot>;
}>;

type CachedHarnessEntry = Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  serverId: string;
  serverIdentityId: string | undefined;
  serverHttpBaseUrl: string;
  machineId: string;
  machineActionDirectTargetTransport: WorkflowSessionStartupHost['machineActionDirectTargetTransport'];
  machineAdmissionTransport: Parameters<WorkflowSessionStartup>[0]['request']['machineAdmissionTransport'];
  managedMachineAction: WorkflowSessionStartupHost['managedMachineAction'];
  runActionOperation: WorkflowSessionStartupHost['runActionOperation'];
  sessionCreationInstallationId: string | undefined;
  sessionCreationInstallationPrivateKey: NonNullable<WorkflowSessionStartupHost['sessionCreationInstallation']>['privateKey'] | undefined;
  useScopedAccountSettings: boolean;
  invocationStorage: AsyncLocalStorage<WorkflowSessionStartupInvocationBinding>;
  executor: ReturnType<typeof createCliActionExecutorHarness>['executor'];
}>;

type CachedTeamSummaryEntry = Readonly<{
  serverHttpBaseUrl: string;
  serverId: string;
  credentials: StoredCredentials;
  teamId: string;
  promise: Promise<TeamSummaryV1>;
}>;

type CachedAccountSettingsEntry = Readonly<{
  serverHttpBaseUrl: string;
  credentials: StoredCredentials;
  promise: Promise<Awaited<ReturnType<typeof bootstrapAccountSettingsContext>>>;
}>;

/** Per-child-step-admission Account settings reuse (shared within one child step only, never across steps). */
export type WorkflowStepAccountSettingsScope = Readonly<{
  entries: CachedAccountSettingsEntry[];
}>;

export function createWorkflowStepAccountSettingsScope(): WorkflowStepAccountSettingsScope {
  return { entries: [] };
}

type AuthorizedLeadSession = NonNullable<Awaited<ReturnType<typeof resolveWorkflowAuthorizedSession>>>;

type CachedAuthorizedLeadSessionEntry = Readonly<{
  serverHttpBaseUrl: string;
  credentials: StoredCredentials;
  sessionId: string;
  promise: Promise<AuthorizedLeadSession>;
}>;

type WorkflowRoleResolverInvocationBinding = Readonly<{
  signal?: AbortSignal;
  workflowStepRoleDefaultEngine: RoleEngineV1;
  savedSecretOperationContext?: SavedSecretOperationContextV1;
}>;

type CachedRoleResolverEntry = Readonly<{
  serverHttpBaseUrl: string;
  serverId: string;
  credentials: StoredCredentials;
  sessionId: string;
  lead: AuthorizedLeadSession;
  invocationStorage: AsyncLocalStorage<WorkflowRoleResolverInvocationBinding>;
  resolveAgentStartContext: NonNullable<ReturnType<typeof createCliActionDeps>['resolveAgentStartContext']>;
}>;

type WorkflowSessionStartupDispatch = Readonly<{
  beforeDispatch(): void;
  isBeforeDispatch(): boolean;
}>;

type WorkflowRunSessionStartupScopeState = {
  disposed: boolean;
  readonly signal?: AbortSignal;
  registerStart?: (creationKey: string) => WorkflowSessionStartupDispatch;
  readonly features: CachedFeaturesEntry[];
  readonly harnesses: CachedHarnessEntry[];
  readonly teamSummaries: CachedTeamSummaryEntry[];
  readonly leadSessions: CachedAuthorizedLeadSessionEntry[];
  readonly roleResolvers: CachedRoleResolverEntry[];
};

/** Run-claim-scoped startup reuse boundary; cleared immediately on claim abort or dispose, never TTL-cached. */
export type WorkflowRunSessionStartupScope = Readonly<{
  readonly disposed: boolean;
  dispose(): void;
}>;

const startupScopeStates = new WeakMap<WorkflowRunSessionStartupScope, WorkflowRunSessionStartupScopeState>();

export function createWorkflowRunSessionStartupScope(params: Readonly<{
  signal?: AbortSignal;
  registerStart?: (creationKey: string) => WorkflowSessionStartupDispatch;
}> = {}): WorkflowRunSessionStartupScope {
  const state: WorkflowRunSessionStartupScopeState = {
    disposed: params.signal?.aborted === true,
    ...(params.signal ? { signal: params.signal } : {}),
    registerStart: params.registerStart,
    features: [],
    harnesses: [],
    teamSummaries: [],
    leadSessions: [],
    roleResolvers: [],
  };
  const clearAndDispose = () => {
    state.disposed = true;
    state.features.length = 0;
    state.harnesses.length = 0;
    state.teamSummaries.length = 0;
    state.leadSessions.length = 0;
    state.roleResolvers.length = 0;
    params.signal?.removeEventListener('abort', clearAndDispose);
  };
  if (params.signal && !state.disposed) {
    params.signal.addEventListener('abort', clearAndDispose, { once: true });
  }
  const scope: WorkflowRunSessionStartupScope = {
    get disposed() {
      return state.disposed || state.signal?.aborted === true;
    },
    dispose: clearAndDispose,
  };
  startupScopeStates.set(scope, state);
  return scope;
}

function readActiveStartupScopeState(
  scope: WorkflowRunSessionStartupScope | undefined,
): WorkflowRunSessionStartupScopeState | undefined {
  if (!scope) return undefined;
  const state = startupScopeStates.get(scope);
  if (!state || state.disposed) return undefined;
  if (state.signal?.aborted) {
    scope.dispose();
    return undefined;
  }
  return state;
}

async function readTeamOfOwnRun({ token, serverHttpBaseUrl, input, signal }: Readonly<{
  token: string; serverHttpBaseUrl: string; input: Readonly<{ v: 1; teamId: string }>; signal: AbortSignal | undefined;
}>): Promise<unknown> {
  const [{ signAsThisComputer }, { default: axios }] = await Promise.all([
    import('./heldWorkflowSessionStart'), import('@/api/client/credentialAxios')]);
  const { path, body } = bindHomeDomainActionHttpRequestV1('teams.get', input);
  const headers = await signAsThisComputer(token)(path, body);
  if (!headers) throw new WorkflowSessionCompositionError('credential_scope_denied');
  const response = await axios.post<unknown>(`${serverHttpBaseUrl}${path}`, body, { headers: { ...headers }, maxRedirects: 0,
    validateStatus: status => status < 500, ...(signal ? { signal } : {}) });
  return response.data;
}

/** Run-claim-scoped `teams.get` reuse for fresh Workflow Session steps; never caches failures or archived teams. */
export async function resolveScopedWorkflowTeamSummary(params: Readonly<{
  credentials: StoredCredentials;
  serverId: string;
  teamId: string;
  serverHttpBaseUrl?: string;
  runStartupScope?: WorkflowRunSessionStartupScope;
  signal?: AbortSignal;
}>): Promise<TeamSummaryV1> {
  params.signal?.throwIfAborted();
  const serverHttpBaseUrl = params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
  const scopeState = readActiveStartupScopeState(params.runStartupScope);
  const existing = scopeState?.teamSummaries.find(entry =>
    entry.serverHttpBaseUrl === serverHttpBaseUrl
    && entry.serverId === params.serverId
    && entry.teamId === params.teamId
    && sameStoredCredentials(entry.credentials, params.credentials));
  if (existing) {
    const team = await existing.promise;
    params.signal?.throwIfAborted();
    return team;
  }
  const fetchSignal = scopeState?.signal ?? params.signal;
  const promise = (async () => {
    const { token } = params.credentials;
    const input = { v: 1 as const, teamId: params.teamId };
    const { createAccountServerActionDeps } = await import('@/api/accountServerActionDeps');
    // A computer made for one Run signs for itself: its sign-in reads only the Team that sees this Run.
    const parsed = answerReader(TeamSummaryV1Schema).safeParse(readRestrictedMachineCredentialScope(token)
      ? await readTeamOfOwnRun({ token, serverHttpBaseUrl, input, signal: fetchSignal })
      : await createAccountServerActionDeps({ token, serverId: params.serverId, serverHttpBaseUrl }).homeDomainAction!({
        actionId: 'teams.get',
        input,
        context: {},
        ...(fetchSignal ? { signal: fetchSignal } : {}),
      }));
    if (!parsed.success || parsed.data.id !== params.teamId || parsed.data.archivedAt !== null) {
      throw new WorkflowSessionCompositionError('target_unavailable');
    }
    return parsed.data;
  })();
  if (scopeState && !scopeState.disposed && !scopeState.signal?.aborted) {
    const entry: CachedTeamSummaryEntry = {
      serverHttpBaseUrl,
      serverId: params.serverId,
      credentials: params.credentials,
      teamId: params.teamId,
      promise,
    };
    scopeState.teamSummaries.push(entry);
    void promise.catch(() => {
      const idx = scopeState.teamSummaries.indexOf(entry);
      if (idx >= 0) scopeState.teamSummaries.splice(idx, 1);
    });
  }
  const team = await promise;
  params.signal?.throwIfAborted();
  return team;
}

export function assertWorkflowSessionPrimaryTeam(visibleTeamId?: string | null, primaryTeamId?: string | null): void {
  if (visibleTeamId && primaryTeamId !== undefined && primaryTeamId !== visibleTeamId) {
    throw new WorkflowSessionCompositionError('target_unavailable');
  }
}

export async function resolveWorkflowSessionTeamAccess(params: Readonly<{
  credentials: StoredCredentials;
  serverId: string;
  serverHttpBaseUrl?: string;
  visibleTeamId?: string | null;
  primaryTeamId?: string | null;
  pressedTeamPolicy?: TeamSessionCreationPolicyV1 | null;
  runStartupScope?: WorkflowRunSessionStartupScope;
  signal?: AbortSignal;
}>): Promise<Readonly<{ initialAccess?: SessionInitialAccessDraftV1; primaryTeamId?: string | null }>> {
  const { visibleTeamId, primaryTeamId, pressedTeamPolicy } = params;
  const authoredPrimary = primaryTeamId === undefined ? {} : { primaryTeamId };
  if (!visibleTeamId) return authoredPrimary;

  const policy = pressedTeamPolicy === undefined
    ? (await resolveScopedWorkflowTeamSummary({ ...params, teamId: visibleTeamId })).policy.sessionCreationPolicy
    : pressedTeamPolicy;
  if (policy === null) throw new WorkflowSessionCompositionError('target_unavailable');
  return {
    initialAccess: { grants: [{ subject: { kind: 'team', teamId: visibleTeamId }, accessLevel: 'view', canApprovePermissions: false }] },
    ...(policy === 'team_required' ? { primaryTeamId: visibleTeamId } : {}),
    ...authoredPrimary,
  };
}

function buildWorkflowRoleResolver(params: Readonly<{
  credentials: StoredCredentials;
  serverId: string;
  serverHttpBaseUrl: string;
  originSessionId: string;
  lead: AuthorizedLeadSession;
}>, deps: Readonly<{
  createDeps: typeof createCliActionDeps;
  createSnapshotActionSettingsProvider: typeof createSnapshotActionSettingsProvider;
  resolveSessionCreationAgentTarget: typeof resolveSessionCreationAgentTarget;
}>): Pick<CachedRoleResolverEntry, 'lead' | 'invocationStorage' | 'resolveAgentStartContext'> {
  const invocationStorage = new AsyncLocalStorage<WorkflowRoleResolverInvocationBinding>();
  const scopedSecretOperationContext = createForwardedSavedSecretOperationContext(
    () => invocationStorage.getStore()?.savedSecretOperationContext,
  );
  const leadTarget = resolveAgentExecutionTargetFromSessionMetadata(params.lead.metadata);
  const leadAgent = leadTarget ? deps.resolveSessionCreationAgentTarget(leadTarget) : null;
  const launchFacts = params.credentials.heldWorkflowRun?.birth.launchFacts ?? params.credentials.pressedWorkflowRun?.launchFacts;
  // Pass params directly with a getter for workflowStepRoleDefaultEngine so concurrent/sequential
  // fresh Session steps in the same Run claim share one createCliActionDeps graph while preserving
  // each step's exact agent/model default engine and fresh private Account settings via AsyncLocalStorage.
  const actionDepsParams: CliActionDepsParams = {
    token: params.credentials.token,
    credentials: params.credentials,
    sessionId: params.originSessionId,
    serverId: params.serverId,
    serverHttpBaseUrl: params.serverHttpBaseUrl,
    ...(launchFacts ? {
      readAgentStartPolicy: async () => ({ workDepthLimit: launchFacts.workDepthLimit,
        sessionAgentStartAllowListsV1: launchFacts.allowLists, sessionAgentSpawnPolicyV1: launchFacts.policy }),
    } : {
      savedSecretOperationContext: scopedSecretOperationContext,
      actionsSettingsProvider: deps.createSnapshotActionSettingsProvider(() => {
        const snapshot = invocationStorage.getStore()?.savedSecretOperationContext?.readSnapshot();
        if (!snapshot) throw Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' });
        return snapshot;
      }, scopedSecretOperationContext),
    }),
    rawSession: params.lead.target.rawSession,
    ...(params.lead.target.mode === 'plain'
      ? { mode: 'plain' as const, ctx: null }
      : { mode: 'e2ee' as const, ctx: params.lead.target.ctx }),
    getCurrentSessionMetadata: () => params.lead.metadata,
    getCurrentSessionBackendTarget: () => leadAgent?.backendTarget,
    get workflowStepRoleDefaultEngine() {
      return invocationStorage.getStore()?.workflowStepRoleDefaultEngine;
    },
  };
  const resolveAgentStartContext = deps.createDeps(actionDepsParams).resolveAgentStartContext!;
  return { lead: params.lead, invocationStorage, resolveAgentStartContext };
}

function createAccountSettingsUnavailableError(
  cause?: unknown,
): WorkflowSessionCompositionError & Readonly<{ retryable: true }> {
  return Object.assign(
    new WorkflowSessionCompositionError('account_settings_unavailable'),
    { retryable: true as const, ...(cause !== undefined ? { cause } : {}) },
  );
}

async function resolveScopedWorkflowAccountSettingsSnapshot(params: Readonly<{
  credentials: StoredCredentials;
  serverHttpBaseUrl: string;
  homeConnection?: import('@/api/client/retryHomeOperation').HomeReadConnection;
  stepAccountSettingsScope?: WorkflowStepAccountSettingsScope;
  signal?: AbortSignal;
}>): Promise<Awaited<ReturnType<typeof bootstrapAccountSettingsContext>>> {
  const existing = params.stepAccountSettingsScope?.entries.find(entry =>
    entry.serverHttpBaseUrl === params.serverHttpBaseUrl
    && sameStoredCredentials(entry.credentials, params.credentials));
  if (existing) {
    const snapshot = await existing.promise;
    params.signal?.throwIfAborted();
    return snapshot;
  }
  const promise = (async () => {
    const { bootstrapAccountSettingsContext } = await import('@/settings/accountSettings/bootstrapAccountSettingsContext');
    let snapshot: Awaited<ReturnType<typeof bootstrapAccountSettingsContext>>;
    try {
      snapshot = await bootstrapAccountSettingsContext({
        credentials: params.credentials,
        mode: 'blocking',
        refresh: 'force',
        allowCacheFallback: false,
        honorAccountSettingsModeEnv: false,
        publication: 'invocation',
        homeConnection: params.homeConnection,
        ...(params.signal ? { signal: params.signal } : {}),
      });
    } catch (error) {
      params.signal?.throwIfAborted();
      throw createAccountSettingsUnavailableError(error);
    }
    if (snapshot.source !== 'network') {
      throw createAccountSettingsUnavailableError();
    }
    return snapshot;
  })();
  if (params.stepAccountSettingsScope) {
    const entry: CachedAccountSettingsEntry = {
      serverHttpBaseUrl: params.serverHttpBaseUrl,
      credentials: params.credentials,
      promise,
    };
    params.stepAccountSettingsScope.entries.push(entry);
    void promise.catch(() => {
      const idx = params.stepAccountSettingsScope!.entries.indexOf(entry);
      if (idx >= 0) params.stepAccountSettingsScope!.entries.splice(idx, 1);
    });
  }
  const snapshot = await promise;
  params.signal?.throwIfAborted();
  return snapshot;
}

/**
 * Run-claim-scoped lead Session and role-resolution `createCliActionDeps` reuse for fresh
 * Workflow Session steps, paired with per-child-admission private Account settings freshness.
 * Never shared across distinct requesters, Sessions, or Run claims; cleared immediately on claim abort.
 */
export async function resolveScopedWorkflowOriginSessionRoles(params: Readonly<{
  credentials: StoredCredentials;
  serverId: string;
  originSessionId: string;
  resolvedAgentBackendTarget: BackendTargetRefV2;
  authoredModelId?: string;
  permissionMode: PermissionMode | null;
  frozenRole?: ResolvedRoleV1;
  runStartupScope?: WorkflowRunSessionStartupScope;
  stepAccountSettingsScope?: WorkflowStepAccountSettingsScope;
  signal?: AbortSignal;
}>): Promise<SessionRolesV1 | undefined> {
  params.signal?.throwIfAborted();
  const workflowStepRoleDefaultEngine: RoleEngineV1 = {
    agentTargetKey: buildBackendTargetKeyV2(params.resolvedAgentBackendTarget),
    ...(params.authoredModelId ? { modelId: params.authoredModelId } : {}),
  };
  const held = params.credentials.heldWorkflowRun;
  if (held) {
    const roleIds = held.birth.originSelection?.roleIds;
    if (!roleIds?.length) return undefined;
    const layers = readRequesterWorkflowRoleSelectionV1(held.birth.roles);
    const roles: Record<string, ResolvedRoleV1> = {};
    for (const roleId of roleIds) {
      const role = resolveRoleSelectionV1({ ...layers, roleId, defaultEngine: workflowStepRoleDefaultEngine });
      if (!role.ok) throw new WorkflowSessionCompositionError(role.refusal.code);
      roles[roleId] = role.selection;
    }
    if (params.frozenRole) roles[params.frozenRole.roleId] = params.frozenRole;
    return snapshotSessionRolesAtSpawnV1({ leadSessionId: params.originSessionId, roles });
  }
  const serverHttpBaseUrl = resolveServerHttpBaseUrl();
  const scopeState = readActiveStartupScopeState(params.runStartupScope);
  const fetchSignal = scopeState?.signal ?? params.signal;
  const settingsPromise = params.credentials.pressedWorkflowRun ? undefined : resolveScopedWorkflowAccountSettingsSnapshot({
    credentials: params.credentials,
    serverHttpBaseUrl,
    ...(params.stepAccountSettingsScope ? { stepAccountSettingsScope: params.stepAccountSettingsScope } : {}),
    ...(params.signal ? { signal: params.signal } : {}),
  });

  let resolver = scopeState?.roleResolvers.find(entry =>
    entry.serverHttpBaseUrl === serverHttpBaseUrl
    && entry.serverId === params.serverId
    && entry.sessionId === params.originSessionId
    && sameStoredCredentials(entry.credentials, params.credentials));

  let settingsSnapshot: Awaited<typeof settingsPromise>;
  if (!resolver) {
    let leadEntry = scopeState?.leadSessions.find(entry =>
      entry.serverHttpBaseUrl === serverHttpBaseUrl
      && entry.sessionId === params.originSessionId
      && sameStoredCredentials(entry.credentials, params.credentials));
    if (!leadEntry) {
      const leadPromise = (async () => {
        const resolved = await resolveWorkflowAuthorizedSession({
          credentials: params.credentials,
          sessionId: params.originSessionId,
          ...(fetchSignal ? { signal: fetchSignal } : {}),
        });
        if (!resolved) throw new WorkflowSessionCompositionError('role_target_unavailable');
        return resolved;
      })();
      if (scopeState && !scopeState.disposed && !scopeState.signal?.aborted) {
        leadEntry = {
          serverHttpBaseUrl,
          credentials: params.credentials,
          sessionId: params.originSessionId,
          promise: leadPromise,
        };
        scopeState.leadSessions.push(leadEntry);
        const capturedLeadEntry = leadEntry;
        void leadPromise.catch(() => {
          const idx = scopeState.leadSessions.indexOf(capturedLeadEntry);
          if (idx >= 0) scopeState.leadSessions.splice(idx, 1);
        });
      } else {
        leadEntry = {
          serverHttpBaseUrl,
          credentials: params.credentials,
          sessionId: params.originSessionId,
          promise: leadPromise,
        };
      }
    }

    const [leadResult, settingsResult] = await Promise.allSettled([
      leadEntry.promise,
      settingsPromise,
    ]);
    if (leadResult.status === 'rejected') throw leadResult.reason;
    if (settingsResult.status === 'rejected') throw settingsResult.reason;
    settingsSnapshot = settingsResult.value;
    params.signal?.throwIfAborted();
    const [
      { createCliActionDeps },
      { createSnapshotActionSettingsProvider },
      { resolveSessionCreationAgentTarget },
    ] = await Promise.all([
      import('@/session/actions/createCliActionDeps'),
      import('@/settings/actionsSettingsProvider'),
      import('@/session/creation/resolveSessionCreationAgentTarget'),
    ]);
    params.signal?.throwIfAborted();

    const activeAfterAwait = readActiveStartupScopeState(params.runStartupScope);
    resolver = activeAfterAwait?.roleResolvers.find(entry =>
      entry.serverHttpBaseUrl === serverHttpBaseUrl
      && entry.serverId === params.serverId
      && entry.sessionId === params.originSessionId
      && sameStoredCredentials(entry.credentials, params.credentials));
    if (!resolver) {
      const built = buildWorkflowRoleResolver({
        credentials: params.credentials,
        serverId: params.serverId,
        serverHttpBaseUrl,
        originSessionId: params.originSessionId,
        lead: leadResult.value,
      }, { createDeps: createCliActionDeps, createSnapshotActionSettingsProvider, resolveSessionCreationAgentTarget });
      const entry: CachedRoleResolverEntry = {
        serverHttpBaseUrl,
        serverId: params.serverId,
        credentials: params.credentials,
        sessionId: params.originSessionId,
        ...built,
      };
      if (activeAfterAwait && !activeAfterAwait.disposed && !activeAfterAwait.signal?.aborted) {
        activeAfterAwait.roleResolvers.push(entry);
      }
      resolver = entry;
    }
  } else {
    settingsSnapshot = await settingsPromise;
    params.signal?.throwIfAborted();
  }

  const activeScopeState = readActiveStartupScopeState(params.runStartupScope);
  const roleOperationContext = settingsSnapshot
    ? (await import('@/settings/secrets/savedSecretOperationContext')).createInvocationSavedSecretOperationContextV1({
        credentials: params.credentials,
        snapshot: settingsSnapshot,
        serverHttpBaseUrl,
        isCurrent: async () => !(params.signal?.aborted ?? activeScopeState?.signal?.aborted ?? false),
      })
    : undefined;
  const startContext = await resolver.invocationStorage.run(
    {
      ...(params.signal ? { signal: params.signal } : {}),
      workflowStepRoleDefaultEngine,
      ...(roleOperationContext ? { savedSecretOperationContext: roleOperationContext } : {}),
    },
    () => resolver!.resolveAgentStartContext({
      surface: 'agent',
      defaultSessionId: params.originSessionId,
      callerPermissionMode: params.permissionMode ?? 'default',
      ...(params.signal ? { signal: params.signal } : {}),
    }),
  );
  if (startContext && 'ok' in startContext) {
    throw new WorkflowSessionCompositionError(startContext.errorCode, startContext.details.reason);
  }
  if (!startContext) throw new WorkflowSessionCompositionError('role_target_unavailable');
  return snapshotSessionRolesAtSpawnV1({
    leadSessionId: params.originSessionId,
    roles: { ...startContext.roles, ...(params.frozenRole ? { [params.frozenRole.roleId]: params.frozenRole } : {}) },
    notes: readSessionRolesV1(resolver.lead.metadata)?.notes,
  });
}

function buildWorkflowStartupHarness(params: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  serverId: string;
  serverIdentityId: string | undefined;
  serverHttpBaseUrl: string;
  host: WorkflowSessionStartupHost;
  machineAdmissionTransport: Parameters<WorkflowSessionStartup>[0]['request']['machineAdmissionTransport'];
  resolveFeatures: (signal?: AbortSignal) => Promise<CliServerFeaturesSnapshot>;
  useScopedAccountSettings?: boolean;
  homeReadConnection?: CliActionDepsParams['workflowHomeReadConnection'];
}>, deps: Readonly<{
  createHarness: typeof createCliActionExecutorHarness;
  createActionSettingsProvider: typeof createActionSettingsProvider;
  createSnapshotActionSettingsProvider: typeof createSnapshotActionSettingsProvider;
}>): Readonly<{
  invocationStorage: AsyncLocalStorage<WorkflowSessionStartupInvocationBinding>;
  executor: ReturnType<typeof createCliActionExecutorHarness>['executor'];
}> {
  const invocationStorage = new AsyncLocalStorage<WorkflowSessionStartupInvocationBinding>();
  const sessionSpawnBirthContext: NonNullable<CliActionDepsParams['sessionSpawnBirthContext']> = {
    get sessionCreationTag() { return invocationStorage.getStore()?.birthContext.sessionCreationTag; },
    get spawnNonce() { return invocationStorage.getStore()?.birthContext.spawnNonce; },
    get resumeOnly() { return invocationStorage.getStore()?.birthContext.resumeOnly; },
    get initialSessionRolesV1() { return invocationStorage.getStore()?.birthContext.initialSessionRolesV1; },
    get runtimeDescriptorV1() { return invocationStorage.getStore()?.birthContext.runtimeDescriptorV1; },
    get connectedServices() { return invocationStorage.getStore()?.birthContext.connectedServices; },
    get sessionPlacement() { return invocationStorage.getStore()?.birthContext.sessionPlacement; },
    get projectFiles() { return invocationStorage.getStore()?.birthContext.projectFiles; },
    get quietReport() { return invocationStorage.getStore()?.birthContext.quietReport; },
    get sessionMessageCollect() { return invocationStorage.getStore()?.birthContext.sessionMessageCollect; },
    get startSettingsApplied() { return invocationStorage.getStore()?.birthContext.startSettingsApplied; },
    get workflowRequesterCustody() { return invocationStorage.getStore()?.birthContext.workflowRequesterCustody; },
    projectCreationFailure: error => {
      const handler = invocationStorage.getStore()?.birthContext.projectCreationFailure;
      if (handler) return handler(error);
      throw error;
    },
  };
  const sessionSpawnDirectTargetTransport: NonNullable<CliActionDepsParams['sessionSpawnDirectTargetTransport']> = {
    machineId: params.host.machineId,
    get readMachineMetadataSnapshot() {
      return invocationStorage.getStore()?.readMachineMetadataSnapshot;
    },
    spawnedSession: {
      spawn: (request, options) => invocationStorage.getStore()!.spawnedSession.spawn(request, options),
      resolveSpawnSessionByNonce: (spawnNonce, options) =>
        invocationStorage.getStore()!.spawnedSession.resolveSpawnSessionByNonce(spawnNonce, options),
    },
    prepare: async (request, options) => {
      const { prepareSessionCreationTarget } = await import('@/session/creation/prepareSessionCreationTarget');
      return await prepareSessionCreationTarget({
        request,
        readMachineMetadataSnapshot: invocationStorage.getStore()?.readMachineMetadataSnapshot,
        signal: options?.signal ?? invocationStorage.getStore()!.operationSignal,
      });
    },
  };
  const hostActionApprovalLifetime: ActionExecutorDeps['hostActionApprovalLifetime'] = {
    get operationId() { return invocationStorage.getStore()!.operationId; },
    get signal() { return invocationStorage.getStore()!.operationSignal; },
  };
  const scopedSecretOperationContext = params.useScopedAccountSettings
    ? createForwardedSavedSecretOperationContext(() => invocationStorage.getStore()?.savedSecretOperationContext)
    : undefined;
  // Switched off for a saved start applies to that start, on every computer that runs it.
  const armedActionChoices = (params.credentials.heldWorkflowRun?.birth.launchFacts ?? params.credentials.pressedWorkflowRun?.launchFacts)?.actionChoices;
  const { executor } = deps.createHarness({
    credentials: params.credentials,
    token: params.credentials.token,
    sessionId: params.sessionId,
    serverId: params.serverId,
    ...(params.serverIdentityId ? { serverIdentityId: params.serverIdentityId } : {}),
    serverHttpBaseUrl: params.serverHttpBaseUrl,
    mode: 'plain',
    ctx: null,
    workflowHomeReadConnection: params.homeReadConnection,
    ...(scopedSecretOperationContext ? { savedSecretOperationContext: scopedSecretOperationContext } : {}),
    resolveServerFeaturesSnapshot: async () => {
      const current = invocationStorage.getStore();
      return current?.featuresSnapshot ?? await params.resolveFeatures(current?.operationSignal);
    },
    ...(params.host.machineActionDirectTargetTransport
      ? { machineActionDirectTargetTransport: params.host.machineActionDirectTargetTransport } : {}),
    ...(params.host.sessionCreationInstallation ? {
      externalActionMachineInstallationId: params.host.sessionCreationInstallation.installationId,
      externalActionMachineRequestPrivateKey: params.host.sessionCreationInstallation.privateKey,
    } : {}),
    actionsSettingsProvider: armedActionChoices ? { getActionsSettings: () => armedActionChoices } : scopedSecretOperationContext
      ? deps.createSnapshotActionSettingsProvider(() => {
          const snapshot = scopedSecretOperationContext.readSnapshot();
          if (!snapshot) throw Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' });
          return snapshot;
        }, scopedSecretOperationContext)
      : deps.createActionSettingsProvider({
          scopeKey: resolveAccountSettingsScopeKey(params.credentials),
          // An encrypted guest's own Off and Ask, as their App last sent them.
          ...(params.credentials.heldWorkflowRun && readRequesterActionChoices(readAccountIdFromToken(params.credentials.token) ?? '')
            ? { getAccountSettings: () => createWithheldRequesterAccountSettings(params.credentials, 0).settings } : {}),
        }),
    machineAdmissionTransport: params.machineAdmissionTransport,
    acquireSessionIsolationSandbox: params.host.managedMachineAction?.acquireSessionIsolationSandbox,
    sessionSpawnBirthContext,
    sessionSpawnDirectTargetTransport,
  }, {
    hostActionApprovalLifetime,
    ...(params.host.runActionOperation ? { runActionOperation: params.host.runActionOperation } : {}),
    ...(params.host.managedMachineAction ? { managedMachineAction: params.host.managedMachineAction } : {}),
  });
  return { invocationStorage, executor };
}

/** The original startup operation, rather than its Workflow observer, owns launch custody. */
export async function prepareWorkflowSessionRequester(
  input: Omit<Parameters<typeof import('@/daemon/sessionEncryption/requesterSessionCredentials').prepareRequesterSessionBootstrap>[0], 'homeServerIdentityId' | 'boundary' | 'ownRequestEvidence'> & Readonly<{
    savedSecretOperationContext?: Pick<SavedSecretOperationContextV1, 'machineAdmission'>;
    homeReadConnection?: import('@/api/client/retryHomeOperation').HomeReadConnection;
    boundary: Parameters<typeof import('@/daemon/sessionEncryption/requesterSessionCredentials').prepareRequesterSessionBootstrap>[0]['boundary'] & Readonly<{
      getObservedServerIdentityId(): string | null | Promise<string | null>;
    }>;
  }>,
): ReturnType<typeof import('@/daemon/sessionEncryption/requesterSessionCredentials').prepareRequesterSessionBootstrap> {
  const { signal, savedSecretOperationContext, ...requester } = input;
  signal?.throwIfAborted();
  // This signal observes the Workflow claim. Once startup is accepted, its
  // existing Action operation supplies cancellation to the launch transport.
  // Keep the bootstrap's own disposal/currentness lifetime for that handoff.
  const { prepareRequesterSessionBootstrap } = await import('@/daemon/sessionEncryption/requesterSessionCredentials');
  const prepared = await prepareRequesterSessionBootstrap({ ownRequestEvidence: { kind: 'admitted' }, ...requester,
    machineAdmission: savedSecretOperationContext?.machineAdmission ?? requester.machineAdmission });
  if (signal?.aborted) {
    await prepared?.cleanupOnFailure();
    signal.throwIfAborted();
  }
  return prepared;
}

/** The installed Workflow caller supplies its actual admitted host, not Account defaults. */
export type WorkflowSessionStartupHost = Readonly<{
  serverId: string;
  machineId: string;
  observeExecution: HostActionOperationRuntime['observeExecution'];
  shutdownSignal?: AbortSignal;
  runActionOperation?: ActionExecutorDeps['runActionOperation'];
  rpcContext: ActionOperationRpcContext;
  machineActionDirectTargetTransport?: MachineActionDirectTargetTransport;
  readMachineMetadataSnapshot?: NonNullable<CliActionDepsParams['sessionSpawnDirectTargetTransport']>['readMachineMetadataSnapshot'];
  managedMachineAction?: ReturnType<typeof createDaemonManagedMachineActionAdapter>;
  sessionCreationInstallation?: Pick<CurrentMachineInstallation['identity'], 'installationId' | 'privateKey'>;
  transport(operation: Parameters<Parameters<HostActionOperationRuntime['observeExecution']>[0]['execute']>[0]): DirectSpawnedSessionTransport;
  observeOperation(operation: ActionCompletionOperation, options: Readonly<{
    waitForTerminal: boolean; includeSetupReview: boolean; signal?: AbortSignal; sinceRevision?: number;
  }>): Promise<unknown>;
  cancelOperation(operation: ActionCompletionOperation): Promise<unknown>;
  cleanupOnFailure(): Promise<void>;
}>;

/** The original spawn operation's completion admits the Session for Workflow input. */
export async function runObservedWorkflowSessionStartup(
  input: Parameters<WorkflowSessionStartup>[0],
  host: WorkflowSessionStartupHost,
): ReturnType<WorkflowSessionStartup> {
  const signal = input.request.signal;
  const dispatch = !input.retainedOperation && input.runStartupScope
    ? startupScopeStates.get(input.runStartupScope)?.registerStart?.(input.creationKey)
    : undefined;
  const [
    { classifyWorkflowAbort, WorkflowRuntimeInterruption },
    {
      readRetainedWorkflowSessionStartupFailure,
      readWorkflowSessionStartupError,
      readWorkflowSessionStartupRefusal,
      rethrowWorkflowSessionStartupFailure,
    },
  ] = await Promise.all([
    import('./coordinator'),
    import('./workflowSessionStartupFailure'),
  ]);
  const observation = new AbortController();
  const serverHttpBaseUrl = resolveServerHttpBaseUrl();
  let address = input.retainedOperation;
  let cancelAcceptedStartup: (() => void) | undefined;
  const cancelStartup = async () => {
    // The local owner admitted this exact start before the Workflow claim ended.
    // Sending Stop through that claim would require its now-expired requester context.
    if (cancelAcceptedStartup) cancelAcceptedStartup();
    else if (address) await host.cancelOperation(address);
  };
  const read = async (waitForTerminal: boolean, includeSetupReview: boolean, readSignal = observation.signal, sinceRevision?: number) => {
    if (!address || address.serverId !== host.serverId || address.machineId !== host.machineId) {
      throw new Error('workflow_invocation_fact_conflict');
    }
    const parsed = ActionOperationGetV1ResponseSchema.parse(await host.observeOperation(address, {
      waitForTerminal, includeSetupReview, ...(readSignal ? { signal: readSignal } : {}),
      ...(sinceRevision !== undefined ? { sinceRevision } : {}),
    }));
    const operation = parsed.kind === 'found' ? parsed.operation
      : readRetainedWorkflowSessionStartupFailure(input.retainedOperationSnapshot, address, input.creationKey);
    // The address is durable, but a replacement daemon has no in-memory Action to observe.
    if (!operation && input.retainedOperation) throw new WorkflowSessionCompositionError('workflow_startup_owner_absent');
    if (!operation || operation.operationId !== address.operationId || operation.requestId !== input.creationKey
      || operation.actionId !== 'session.spawn_new' || operation.scope.machineId !== host.machineId) {
      throw new Error('workflow_invocation_fact_conflict');
    }
    return operation;
  };
  const rejectFromOriginalOperation = async (error: unknown): Promise<never> => {
    if (observation.signal.reason instanceof WorkflowRuntimeInterruption) observation.signal.throwIfAborted();
    if (!address || signal?.aborted) throw error;
    const operation = await read(false, false);
    if (operation.state !== 'failed') throw error;
    // The original operation proves failure even when creation rejects before
    // returning an acceptance reply. Preserve its terminal fact for recovery.
    await input.onObservation?.(operation);
    if ((error instanceof WorkflowSessionCompositionError && error.launchFailure)
      || (error instanceof Error && 'code' in error && error.code === SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED)) throw error;
    throw readWorkflowSessionStartupError(operation);
  };
  const abort = () => {
    if (address && (classifyWorkflowAbort(signal) !== 'interrupted' || dispatch?.isBeforeDispatch())) {
      void cancelStartup().catch(() => undefined);
    }
    observation.abort();
  };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    if (signal?.aborted) {
      if (classifyWorkflowAbort(signal) === 'interrupted') throw new WorkflowRuntimeInterruption();
      await cancelStartup();
      signal.throwIfAborted();
    }
    let initialOperation: ActionOperationSnapshotV1 | undefined;
    if (address) {
      initialOperation = await read(false, false);
      await input.onObservation?.(initialOperation);
    }
    let launch: ReturnType<WorkflowSessionStartupHost['observeExecution']> | undefined;
    if (!initialOperation) {
      let retained!: () => void;
      let refused!: (error: unknown) => void;
      const admission = new Promise<void>((resolve, reject) => { retained = resolve; refused = reject; });
      let rejoinedRetention: Promise<void> | undefined;
      launch = host.observeExecution({ actionId: 'session.spawn_new',
        input: { creationKey: input.creationKey,
          directory: input.actionAdmission?.input.directory ?? { kind: 'path', path: input.request.directory },
          executionTarget: { serverId: host.serverId, machineId: host.machineId },
          agentTarget: input.request.agentTarget, observeSessionCommit: true },
        actionRequestId: input.creationKey, rpcContext: { ...host.rpcContext, signal: observation.signal },
        onOperation: (operation, cancel) => {
          address = { key: 'startup', serverId: host.serverId, machineId: host.machineId, operationId: operation.operationId };
          cancelAcceptedStartup = cancel;
          if (signal?.aborted) abort();
          if (operation.state === 'running') {
            // An active same-key launch skips this caller's execute callback.
            // Retain its exact correspondence before observing it independently.
            rejoinedRetention = read(false, false).then(async snapshot => {
              await input.onObservation?.(snapshot);
              initialOperation ??= snapshot;
            });
            void rejoinedRetention.then(retained, refused);
          }
        },
        execute: async operation => {
          const operationId = operation.operationAcceptance?.operationId;
          if (!operationId) return { ok: false, errorCode: 'workflow_session_startup_observation_unavailable', error: 'workflow_session_startup_observation_unavailable' };
          address = { key: 'startup', serverId: host.serverId, machineId: host.machineId, operationId };
          if (signal?.aborted && classifyWorkflowAbort(signal) !== 'interrupted') {
            await cancelStartup();
            return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
          }
          try {
            // Retain the original operation before launch. A direct refusal
            // can settle observeExecution without returning an accepted reply.
            // Recovery still needs this exact owner, including after Cancel.
            if (rejoinedRetention) {
              await rejoinedRetention;
            } else {
              const retainedSnapshot = await read(false, false, operation.signal);
              await input.onObservation?.(retainedSnapshot);
              initialOperation ??= retainedSnapshot;
            }
            // Retaining correspondence can outlast a claim. Only explicit
            // Workflow stop authority, or the operation's own cancellation,
            // may stop the admitted launch after that durable handoff.
            if (signal?.aborted && classifyWorkflowAbort(signal) !== 'interrupted') {
              await cancelStartup();
              signal.throwIfAborted();
            }
            operation.signal.throwIfAborted();
            retained();
            // The original operation controls execution. A lost Workflow claim
            // ends observation but cannot cancel or replace admitted startup.
            if (!input.actionAdmission) throw new WorkflowSessionCompositionError('approval_context_unavailable');
            const { input: actionInput } = input.actionAdmission;
            let observedFeaturesSnapshot: CliServerFeaturesSnapshot | undefined;
            const resolveScopedFeatures = async (readSignal?: AbortSignal): Promise<CliServerFeaturesSnapshot> => {
              const callerSignal = readSignal ?? operation.signal;
              callerSignal.throwIfAborted();
              const scopeState = readActiveStartupScopeState(input.runStartupScope);
              const cached = scopeState?.features.find(entry => entry.serverUrl === serverHttpBaseUrl
                && sameStoredCredentials(entry.credentials, input.request.credentials));
              if (cached) {
                const snapshot = await waitForObservation(cached.promise, callerSignal);
                callerSignal.throwIfAborted();
                observedFeaturesSnapshot = snapshot;
                return snapshot;
              }
              const fetchSignal = scopeState?.signal ?? callerSignal;
              const promise = import('@/features/serverFeaturesClient').then(({ fetchServerFeaturesSnapshot, readServerFeaturesAfterHomeReconnect }) =>
                readServerFeaturesAfterHomeReconnect(input.homeReadConnection, fetchSignal, () => fetchServerFeaturesSnapshot({
                  serverUrl: serverHttpBaseUrl, token: input.request.credentials.token, signal: fetchSignal,
                })),
              );
              let entry: CachedFeaturesEntry | undefined;
              if (scopeState && !scopeState.disposed && !scopeState.signal?.aborted) {
                entry = {
                  serverUrl: serverHttpBaseUrl,
                  credentials: input.request.credentials,
                  promise,
                };
                scopeState.features.push(entry);
                const evict = () => {
                  const idx = scopeState.features.indexOf(entry!);
                  if (idx >= 0) scopeState.features.splice(idx, 1);
                };
                void promise.then(
                  snapshot => { if (snapshot.status !== 'ready') evict(); },
                  evict,
                );
              }
              const snapshot = await waitForObservation(promise, callerSignal);
              callerSignal.throwIfAborted();
              observedFeaturesSnapshot = snapshot;
              return snapshot;
            };
            const preparationSignal = host.shutdownSignal
              ? AbortSignal.any([operation.signal, host.shutdownSignal]) : operation.signal;
            const { resolveTokenStartContext } = await import('@/session/actions/tokenStartContext');
            const started = await resolveTokenStartContext(input.actionAdmission.context, { machineId: host.machineId, credentials: input.request.credentials,
              installation: host.sessionCreationInstallation, serverHttpBaseUrl, workflowStep: true, signal: preparationSignal,
              homeReadConnection: input.homeReadConnection });
            if (!started.ok) {
              try { await host.cleanupOnFailure(); } catch { /* Preserve the original startup refusal. */ }
              return started;
            }
            const { enrichCliActionApprovalContext } = await import('@/session/actions/enrichCliActionApprovalContext');
            const context = await enrichCliActionApprovalContext({ context: started.context,
              fixedServerId: host.serverId, machineId: host.machineId,
              resolveServerFeaturesSnapshot: () => resolveScopedFeatures(operation.signal),
            });
            let spawnFailure: unknown;
            // Keep the reporting address in the spawn context. Bind the executor only to a Session named at start.
            const { credentials } = input.request;
            const defaultSessionId = context.defaultSessionId ?? undefined;
            const isHeldRun = context.actionCaller?.kind === 'workflowRun'
              && credentials.heldWorkflowRun?.runId === context.actionCaller.runId;
            const sessionId = isHeldRun && !isSessionNamedByHeldWorkflowStart(credentials, defaultSessionId)
              ? 'cli' : defaultSessionId ?? 'cli';
            const [
              { createCliActionExecutorHarness },
              { createActionSettingsProvider, createSnapshotActionSettingsProvider },
              { canReadPrivateSessionDefaults },
            ] = await Promise.all([
              import('@/session/actions/createCliActionExecutorHarness'),
              import('@/settings/actionsSettingsProvider'),
              import('@/session/creation/cliManagedSessionDefaultsContext'),
            ]);
            operation.signal.throwIfAborted();
            const activeScopeState = readActiveStartupScopeState(input.runStartupScope);
            // Installed Workflow startup already holds the original operation's requester custody.
            // Its sealed policy is separate from the locally signed-in Account.
            const requesterBootstrap = host.rpcContext.requesterSessionBootstrap;
            const requesterSettings = requesterBootstrap?.settingsWithheld ? undefined : requesterBootstrap?.savedSecretOperationContext;
            const readLocalSettings = !requesterBootstrap && Boolean(
              (activeScopeState || input.stepAccountSettingsScope)
              && canReadPrivateSessionDefaults(input.request.credentials, context),
            );
            const useScopedAccountSettings = !!requesterSettings || readLocalSettings;
            const cachedHarness = activeScopeState?.harnesses.find(entry =>
              sameStoredCredentials(entry.credentials, input.request.credentials)
              && entry.sessionId === sessionId
              && entry.serverId === host.serverId
              && entry.serverIdentityId === context.serverIdentityId
              && entry.serverHttpBaseUrl === serverHttpBaseUrl
              && entry.machineId === host.machineId
              && entry.machineActionDirectTargetTransport === host.machineActionDirectTargetTransport
              && entry.machineAdmissionTransport === input.request.machineAdmissionTransport
              && entry.managedMachineAction === host.managedMachineAction
              && entry.runActionOperation === host.runActionOperation
              && entry.sessionCreationInstallationId === host.sessionCreationInstallation?.installationId
              && entry.sessionCreationInstallationPrivateKey === host.sessionCreationInstallation?.privateKey
              && entry.useScopedAccountSettings === useScopedAccountSettings);
            const harness = cachedHarness ?? buildWorkflowStartupHarness({
              credentials: input.request.credentials,
              sessionId,
              serverId: host.serverId,
              serverIdentityId: context.serverIdentityId,
              serverHttpBaseUrl,
              host,
              machineAdmissionTransport: input.request.machineAdmissionTransport,
              resolveFeatures: resolveScopedFeatures,
              useScopedAccountSettings,
              homeReadConnection: input.homeReadConnection,
            }, { createHarness: createCliActionExecutorHarness, createActionSettingsProvider, createSnapshotActionSettingsProvider });
            if (!cachedHarness && activeScopeState && !activeScopeState.disposed && !activeScopeState.signal?.aborted) {
              activeScopeState.harnesses.push({
                credentials: input.request.credentials,
                sessionId,
                serverId: host.serverId,
                serverIdentityId: context.serverIdentityId,
                serverHttpBaseUrl,
                machineId: host.machineId,
                machineActionDirectTargetTransport: host.machineActionDirectTargetTransport,
                machineAdmissionTransport: input.request.machineAdmissionTransport,
                managedMachineAction: host.managedMachineAction,
                runActionOperation: host.runActionOperation,
                sessionCreationInstallationId: host.sessionCreationInstallation?.installationId,
                sessionCreationInstallationPrivateKey: host.sessionCreationInstallation?.privateKey,
                useScopedAccountSettings,
                invocationStorage: harness.invocationStorage,
                executor: harness.executor,
              });
            }
            const { requesterSessionBootstrap: requester, machineAdmission, verifyMachineAdmissionCurrent } = host.rpcContext;
            const workflowRequesterCustody = requester && actionInput.initialTriggers?.length
              ? (await import('./requesterCustody')).createWorkflowSessionRequesterCustody(configuration.happyHomeDir, requester)
              : undefined;
            const spawnedSession = host.transport(operation);
            const binding: WorkflowSessionStartupInvocationBinding = {
              operationId,
              operationSignal: operation.signal,
              birthContext: {
                sessionCreationTag: input.request.sessionCreationTag,
                spawnNonce: input.request.spawnNonce,
                resumeOnly: input.request.resumeOnly,
                initialSessionRolesV1: input.request.initialSessionRolesV1,
                runtimeDescriptorV1: input.request.runtimeDescriptorV1,
                ...(workflowRequesterCustody ? { workflowRequesterCustody } : {}),
                ...(input.actionAdmission.connectedServices === null ? { connectedServices: null } : {}),
                ...(input.actionAdmission.sessionPlacement ? { sessionPlacement: input.actionAdmission.sessionPlacement } : {}),
                ...(input.actionAdmission.projectFiles ? { projectFiles: input.actionAdmission.projectFiles } : {}),
                ...(input.actionAdmission.quietReport ? { quietReport: input.actionAdmission.quietReport } : {}),
                sessionMessageCollect: input.actionAdmission.sessionMessageCollect,
                startSettingsApplied: input.actionAdmission.startSettingsApplied,
                projectCreationFailure: error => {
                  spawnFailure = error;
                  const refusal = readWorkflowSessionStartupRefusal(error);
                  if (refusal) return refusal;
                  throw error;
                },
              },
              readMachineMetadataSnapshot: host.readMachineMetadataSnapshot,
              spawnedSession: dispatch ? {
                ...spawnedSession,
                spawn: (request, options) => {
                  dispatch.beforeDispatch();
                  return spawnedSession.spawn(request, options);
                },
              } : spawnedSession,
              ...(observedFeaturesSnapshot?.status === 'ready' ? { featuresSnapshot: observedFeaturesSnapshot } : {}),
            };
            const scopedSettingsSnapshot = readLocalSettings
              ? await resolveScopedWorkflowAccountSettingsSnapshot({
                  credentials: input.request.credentials,
                  serverHttpBaseUrl,
                  homeConnection: input.homeReadConnection,
                  ...(input.stepAccountSettingsScope ? { stepAccountSettingsScope: input.stepAccountSettingsScope } : {}),
                  signal: preparationSignal,
                })
              : undefined;
            const savedSecretOperationContext = requesterSettings ?? (scopedSettingsSnapshot
              ? (await import('@/settings/secrets/savedSecretOperationContext')).createInvocationSavedSecretOperationContextV1({
                  credentials: input.request.credentials,
                  snapshot: scopedSettingsSnapshot,
                  serverHttpBaseUrl,
                  isCurrent: async () => !operation.signal.aborted && !(activeScopeState?.signal?.aborted ?? false),
                })
              : undefined);
            const bindingWithSettings: WorkflowSessionStartupInvocationBinding = savedSecretOperationContext
              ? { ...binding, savedSecretOperationContext }
              : binding;
            const result = await harness.invocationStorage.run(bindingWithSettings, async () => {
              const prepared = await harness.executor.prepare('session.spawn_new', actionInput, {
                ...context,
                // The start's own computer and person. Without them, that computer's own questions would leave through the Home,
                // as if to another one, and its own look at the Agent would be refused.
                ...(machineAdmission && !context.machineAdmission
                  ? { machineAdmission, verifyMachineAdmissionCurrent, runtimeAccountId: machineAdmission.actorAccountId } : {}),
                ...operation,
                actionRequestId: input.creationKey,
                agentStartWorkDepth: input.request.workDepth,
                // This private admission reviews the immutable native birth recipe.
                // Interception cannot replace it; ordinary approval policy still applies.
                bypassActionInterception: true,
                admittedWorkflowStepStart: 'session.spawn_new',
              });
              return prepared.kind === 'ready' ? await prepared.invocation.run() : prepared.result;
            });
            const created = SessionSpawnNewActionResultV1Schema.safeParse(result.ok ? result.result : result.details);
            if (!result.ok && !(created.success && created.data.type === 'error')) {
              if (spawnFailure) throw spawnFailure;
              if (result.failureCause || AutomaticCheckStartRefusalV1Schema.safeParse(result.details).success) {
                try { await host.cleanupOnFailure(); } catch { /* Preserve the original startup refusal. */ }
                return result;
              }
              throw new WorkflowSessionCompositionError(result.errorCode);
            }
            if (result.ok && created.success && created.data.type === 'pending') return result;
            if (created.success && created.data.type === 'error') {
              try { await host.cleanupOnFailure(); } catch { /* Preserve the original startup refusal. */ }
              // A stopped start answers with whatever its stop interrupted; the stop is the outcome.
              if (operation.signal.aborted) return { ok: true, result: { type: 'error', code: 'cancelled', retryable: true,
                ...('sessionId' in created.data && created.data.sessionId ? { sessionId: created.data.sessionId } : {}) } };
              return { ok: true, result: created.data };
            }
            if (!created.success || created.data.type !== 'success') {
              throw new WorkflowSessionCompositionError('workflow_session_startup_unavailable');
            }
            return { ok: true, result: created.data };
          } catch (error) {
            const shuttingDown = host.shutdownSignal?.aborted && error === host.shutdownSignal.reason;
            if (shuttingDown) observation.abort(new WorkflowRuntimeInterruption());
            try { await host.cleanupOnFailure(); } catch { /* Preserve the original startup refusal. */ }
            if (shuttingDown) observation.signal.throwIfAborted();
            if (operation.signal.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
            if (error instanceof WorkflowSessionCompositionError && error.code === 'account_settings_unavailable') {
              return { ok: false, errorCode: 'account_settings_unavailable', error: 'account_settings_unavailable' };
            }
            const refusal = readWorkflowSessionStartupRefusal(error);
            if (refusal) return { ok: true, result: refusal };
            throw rethrowWorkflowSessionStartupFailure(error, input.request.spawnNonce);
          }
        } });
      // Start observing as soon as correspondence is retained, even when the
      // keyed launch caller waits for native completion. The race also handles
      // a later launch rejection after this observer has left its claim.
      const response = await Promise.race([admission, launch]).catch(rejectFromOriginalOperation);
      if (response && !response.ok) await rejectFromOriginalOperation(Object.assign(new Error(response.error), { code: response.errorCode }));
    }
    if (!address || address.serverId !== host.serverId || address.machineId !== host.machineId) {
      throw new Error('workflow_invocation_fact_conflict');
    }
    const completion = (async () => {
      let operation = initialOperation ?? await read(false, false);
      if (!initialOperation) await input.onObservation?.(operation);
      while ((operation.state === 'running' || operation.state === 'accepted') && !operation.observation) {
        const held = operation.setupReview
          || operation.progress?.kind === 'phase' && operation.progress.phase === 'waiting_for_approval';
        // Let the operation's revision stream carry the release before Session birth.
        const next = await read(true, !held, observation.signal, held ? operation.revision : undefined);
        if (next.revision === operation.revision) break;
        operation = next;
        if (operation.state !== 'succeeded') await input.onObservation?.(operation);
      }
      if (operation.state === 'cancelled') throw Object.assign(new Error('cancelled'), { code: 'cancelled' });
      if (operation.state === 'failed') {
        const error = readWorkflowSessionStartupError(operation);
        // The operation's generic failure projection can settle before its
        // original launch returns the creator's retirement evidence.
        if (!(error instanceof WorkflowSessionCompositionError) && launch) await launch.catch(rejectFromOriginalOperation);
        throw error;
      }
      if (operation.state !== 'succeeded') {
        const code = operation.error?.errorCode ?? operation.observation?.code ?? 'workflow_session_startup_unavailable';
        throw Object.assign(new Error(operation.error?.error ?? code), { code });
      }
      const result = operation.result;
      if (!result || typeof result !== 'object' || Array.isArray(result) || !('sessionId' in result)
        || typeof result.sessionId !== 'string' || !result.sessionId) throw new Error('workflow_invocation_fact_conflict');
      const started = SessionSpawnNewActionResultV1Schema.safeParse(result);
      return { sessionId: result.sessionId, ...(started.success && started.data.type === 'success' ? { started: started.data } : {}) };
    })();
    if (!launch) return await completion;
    const settled = await Promise.race([
      completion.then(created => ({ kind: 'completed' as const, created })),
      launch.then(response => ({ kind: 'launch' as const, response })).catch(rejectFromOriginalOperation),
    ]);
    if (settled.kind === 'completed') return settled.created;
    if (!settled.response.ok) await rejectFromOriginalOperation(Object.assign(new Error(settled.response.error), {
      code: settled.response.errorCode,
    }));
    // Acceptance can name the Session before the spawn owner finishes its birth
    // and startup work. Only that same operation's terminal result admits input.
    return await completion;
  } catch (error) {
    if (!address) {
      try { await host.cleanupOnFailure(); } catch { /* Preserve the original startup refusal. */ }
    }
    if (observation.signal.reason instanceof WorkflowRuntimeInterruption) observation.signal.throwIfAborted();
    if (signal?.aborted && classifyWorkflowAbort(signal) === 'interrupted') throw new WorkflowRuntimeInterruption();
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
    observation.abort();
  }
}
