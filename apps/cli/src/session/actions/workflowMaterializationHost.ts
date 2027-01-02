import { BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { projectWorkflowRunOriginSelectionV1 } from '@happier-dev/protocol/workflows/workflowRunLaunchProfilesV1';
import { readRequesterWorkflowRoleSelectionV1 } from '@happier-dev/protocol/prompts/roles/requesterRolesV1';
import { createWorkflowMaterializationHostV1 as createPortableWorkflowMaterializationHostV1, type WorkflowMaterializationHostDepsV1, type WorkflowMaterializationMachineTargetV1 } from '@happier-dev/protocol/actions/executor/workflowMaterializationHost';
import { projectWorkflowMaterializationLaunchFacts, type WorkflowMaterializationLaunchFacts } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import type { AcpCatalogSnapshotV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { readWorkflowRunLaunchProfileV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { roleEngineModelFieldsV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import type { refreshActiveAcpCatalog } from '@/agent/acp/catalog/hydrateAcpCatalog';
import type { readAccountLaunchProfiles } from '@/settings/profiles/readProfilesFromAccountSettings';
import type { ActionExecutorContext, AiLaunchProfile, AccountSettings, AgentStartContextV1 } from '@happier-dev/protocol';
import { readMissingProfileUpgradeRefusalV1 } from '@happier-dev/protocol/profiles/read';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readMachineActionRpcResult } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';
import type { AccountServerActionFixedHome } from '@/api/accountServerActionDeps';
import type { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import type { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { prepareActiveAccountRoleOverrides } from '@/settings/prompts/hydratePromptLibraryCatalog';
import type { createRoleSourceReader, RoleSourceReader } from '@/session/roles/roleSources';
import type { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import type { WorkflowSessionConversation } from '@/daemon/workflows/sessionStepExecutor';
import { projectStoredAccountLeveledSettingsV1, USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID } from '@happier-dev/protocol/teams/leveledSettingsV1';
import type { KeptWorkflowSavedSettingsV1, KeptWorkflowWorkSettingsV1 } from '@happier-dev/protocol/workflows/armedWorkflowCopyV1';
import type { ManagedSessionDefaultsContext } from '@happier-dev/protocol/teams/managedDefaults';
import type { WorkflowAuthorizedSession, WorkflowSessionAuthorizationHeaders } from '@/daemon/workflows/authorizedSession';
import { readRequesterAccountActionContext, readRequesterAccountActionTransportContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { readAdmittedActionRequesterAccountId } from '@/daemon/lifecycle/requesterWorkAttribution';
import { createExternalActionAuthorizedRequestHeaders } from '@/api/externalActionRequestHeaders';
import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';

/** Combine the settings readable at this occurrence with the private choices from the saved copy. */
export function bindKeptWorkflowPrivateSettings(
  shared: ManagedSessionDefaultsContext, saved: KeptWorkflowWorkSettingsV1 | null | undefined,
): ManagedSessionDefaultsContext {
  const { member, project } = saved ?? {};
  // A start kept without its choices, or with ones that can't be opened, asks at the account limit. Opened without a choice follows Happier's.
  const memberSettings = saved === null || saved === undefined ? { [USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID]: null } : member;
  return { ...shared,
    memberDefaults: memberSettings ? { settings: memberSettings } : null,
    personalProjectDefaults: project ? { settings: project } : null };
}

export async function readRetainedWorkflowWorkSettings(input: Readonly<{
  credentials: StoredCredentials;
  homeId: string;
  serverId: string;
  serverHttpBaseUrl: string;
  saved: KeptWorkflowSavedSettingsV1;
  signal?: AbortSignal;
}>): Promise<ManagedSessionDefaultsContext> {
  const { homeId, serverId, serverHttpBaseUrl, credentials, saved, signal } = input;
  const [{ loadManagedSessionDefaultsContextV1 }, { createCliManagedSessionDefaultsContextLoader }] = await Promise.all([
    import('@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1'),
    import('@/session/creation/cliManagedSessionDefaultsContext'),
  ]);
  const sourceId = saved.sharedProjectId ?? saved.accountProjectSourceId;
  const { context } = await loadManagedSessionDefaultsContextV1({
    ...(sourceId ? { sourceRef: { serverId: homeId, sourceId } } : {}),
  }, createCliManagedSessionDefaultsContextLoader({
    credentials, serverId, serverIdentityId: homeId, serverHttpBaseUrl, signal, retainedWorkflowRequester: true,
  }));
  signal?.throwIfAborted();
  return bindKeptWorkflowPrivateSettings(context, saved.privateSettings);
}

/** What the shared owner answers, so a fact it adds reaches the callers of this adapter. */
type Materialization = Awaited<ReturnType<ReturnType<typeof createPortableWorkflowMaterializationHostV1>>>;
type RoleSelection = NonNullable<Materialization['roleSelection']>;
/** What an origin Session hands on; its Provider still has to be one the step's own computer may use. */
type OriginRoleSelection = RoleSelection & Readonly<{ engineFromOtherMachine?: true }>;
type MachineTarget = Omit<WorkflowMaterializationMachineTargetV1, 'roleSelection'> & Readonly<{
  roleSelection?: OriginRoleSelection | (() => Promise<OriginRoleSelection>);
  caller?: ActionExecutorContext;
  originSession?: Readonly<{ caller: ActionExecutorContext; observation?: WorkflowAuthorizedSession }>;
  requireAccountAuthorship?: true;
  minSettingsVersion?: number | null;
  forceSettingsRefresh?: boolean;
}>;

function workflowMaterializationSourceUnavailable() {
  return createActionExecuteFailureError({ ok: false, errorCode: 'source_unavailable', error: 'source_unavailable' });
}

/** Origin selection is a contextual fallback; Role and explicit engine overrides remain Protocol-owned. */
export function projectWorkflowOriginRoleSelection(origin: Readonly<{
  machineId?: string;
  agentTarget?: Parameters<typeof buildBackendTargetKeyV2>[0];
  sessionRoles?: RoleSelection['sessionRoles'];
  botSettings?: RoleSelection['botSettings'];
  profileId?: string | null;
  connectedServices?: RoleSelection['defaultConnectedServices'];
  model?: Parameters<typeof roleEngineModelFieldsV1>[0];
  teamModelSelection?: AgentStartContextV1['baseline']['appliedTeamModelSelection'] | null;
}>, machineId: string): OriginRoleSelection {
  const sameMachine = origin.machineId === machineId;
  // The model goes with the account it belongs to. A Team credential stays on the Session's computer.
  const teamModelSelection = sameMachine ? origin.teamModelSelection : undefined;
  const model = origin.teamModelSelection ? teamModelSelection?.ref : origin.model;
  const agentTargetKey = origin.agentTarget && buildBackendTargetKeyV2(origin.agentTarget);
  const engine = agentTargetKey ? { agentTargetKey, ...roleEngineModelFieldsV1(model) } : undefined;
  return {
    // A Session writes its own Agent and model into its copy of a Role that names none; such a copy names none here either.
    sessionRoles: origin.sessionRoles && { ...origin.sessionRoles, sessionRoles: Object.fromEntries(
      Object.entries(origin.sessionRoles.sessionRoles).map(([roleId, { engine: own, ...role }]) => [roleId,
        !own || own.agentTargetKey === agentTargetKey && own.modelId === origin.model?.modelId
          && own.providerConnectionId === undefined && own.effort === undefined ? role : { ...role, engine: own }])) },
    ...(sameMachine && typeof origin.profileId === 'string' ? { defaultProfileId: origin.profileId } : {}),
    defaultConnectedServices: sameMachine ? origin.connectedServices : undefined,
    ...(origin.botSettings ? { botSettings: origin.botSettings } : {}),
    ...(teamModelSelection ? { defaultModelSelection: teamModelSelection } : {}),
    ...(engine ? { defaultEngine: engine, ...(!sameMachine && engine.providerConnectionId ? { engineFromOtherMachine: true as const } : {}) } : {}),
  };
}

export function projectWorkflowConversationRoleSelection(origin: WorkflowSessionConversation, machineId: string): OriginRoleSelection {
  return projectWorkflowOriginRoleSelection({
    machineId: origin.machineId, agentTarget: origin.agentTarget ?? undefined, sessionRoles: origin.sessionRoles,
    profileId: origin.runtimeSelection?.profileId, connectedServices: origin.runtimeSelection?.connectedServices,
    model: origin.runtimeSnapshot?.modelSelection?.value,
    teamModelSelection: origin.runtimeSnapshot?.teamModelSelection,
  }, machineId);
}

export type WorkflowMaterializationHostDeps = Omit<WorkflowMaterializationHostDepsV1, 'readAuthorizedSession' | 'isHomeEquivalent' | 'requesterFixedRead'> & Readonly<{
  credentials: StoredCredentials;
  serverHttpBaseUrl?: string;
  externalActionMachineInstallationId?: string;
  externalActionMachineRequestPrivateKey?: Parameters<typeof import('@/session/creation/cliManagedSessionDefaultsContext').createCliManagedSessionDefaultsContextLoader>[0]['externalActionMachineRequestPrivateKey'];
}>;

/** Reads a Session as these credentials may read it, or null. */
async function readWorkflowSession(deps: Pick<WorkflowMaterializationHostDeps, 'credentials' | 'serverHttpBaseUrl'> & Readonly<{
  resolveAuthorizationHeaders?: WorkflowSessionAuthorizationHeaders;
}>, sessionId: string, signal?: AbortSignal) {
  const { resolveWorkflowAuthorizedSession } = await import('@/daemon/workflows/authorizedSession');
  const read = () => resolveWorkflowAuthorizedSession({ credentials: deps.credentials, sessionId,
    ...(deps.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: deps.resolveAuthorizationHeaders } : {}),
    ...(signal ? { signal } : {}) });
  const { runWithServerHttpBaseUrl } = await import('@/api/client/serverHttpBaseUrl');
  return deps.serverHttpBaseUrl ? runWithServerHttpBaseUrl(deps.serverHttpBaseUrl, read) : read();
}

/** CLI boundary adapter for the shared exact-Machine materialization owner. */
export function createWorkflowMaterializationHostV1(deps: WorkflowMaterializationHostDeps) {
  return (target: MachineTarget) => createPortableWorkflowMaterializationHostV1({ ...deps,
    requesterFixedRead: {
      readSource: async () => {
        const { PLUGIN_MANIFEST, SENTRY_ACTION_IDS } = await import('@happier-dev/plugins-sentry/manifest');
        return { pluginId: PLUGIN_MANIFEST.id, localId: SENTRY_ACTION_IDS.scan, actions: PLUGIN_MANIFEST.contributes.actions };
      },
      readConnectedAccount: async (account, signal) => {
        const caller = target.caller;
        const requester = readRequesterAccountActionTransportContext(caller?.externalActionExecutionAuthorization);
        const accountId = caller ? readAdmittedActionRequesterAccountId(caller) : undefined;
        if (!accountId) return null;
        const { readFixedReadConnectedAccount } = await import('@/daemon/connectedServices/sessionGrants/lendConnectedAccounts');
        const reviewed = await readFixedReadConnectedAccount(requester ?? deps, account, accountId, signal);
        return reviewed && (!requester || await requester.isCurrent()) ? reviewed : null;
      },
    },
    readAuthorizedSession: async (sessionId, signal) => {
      const origin = target.originSession;
      if (origin?.observation?.target.sessionId === sessionId) return origin.observation;
      const caller = origin?.caller;
      const authorization = caller?.externalActionExecutionAuthorization;
      if (caller?.defaultSessionId !== sessionId || !authorization && !caller.externalActionCredential) {
        return readWorkflowSession(deps, sessionId, signal);
      }
      const requester = readRequesterAccountActionTransportContext(authorization);
      if (requester) {
        const authorized = await readWorkflowSession(requester, sessionId, signal);
        return authorized && await requester.isCurrent() ? authorized : null;
      }
      // The launch's existing target observation does not grant custody of its Goal content.
      const authorized = await readWorkflowSession(deps, sessionId, signal);
      return authorized && { target: authorized.target, machineId: authorized.machineId };
    },
    isHomeEquivalent: async serverId => {
      const { isServerProfileHomeIdentity } = await import('@/server/serverProfiles');
      return deps.serverId ? isServerProfileHomeIdentity(deps.serverId, serverId) : false;
    },
  })(target);
}

/** The first Restricted Run can derive host facts locally and use the controller's sealed policy. */
export function createRestrictedWorkflowMaterializationHostV1(input: Readonly<{
  credentials: StoredCredentials;
  serverHttpBaseUrl?: string;
  serverId: string;
  serverIdentityId?: string;
  externalActionMachineInstallationId?: string;
  externalActionMachineRequestPrivateKey?: WorkflowMaterializationHostDeps['externalActionMachineRequestPrivateKey'];
  originSession?: Readonly<{ caller: ActionExecutorContext; observation?: WorkflowAuthorizedSession }>;
  machineTransport: import('./cliActionDeps/types').MachineActionDirectTargetTransport;
  readHostActionContract?: WorkflowMaterializationHostDeps['readHostActionContract'];
  readWorkflowDefinition?: WorkflowMaterializationHostDeps['readWorkflowDefinition'];
}>) {
  const { machineTransport } = input;
  return createLocalFactsMaterializationHost({ credentials: input.credentials, serverHttpBaseUrl: input.serverHttpBaseUrl,
    serverId: input.serverId, serverIdentityId: input.serverIdentityId,
    ...(input.externalActionMachineInstallationId ? { externalActionMachineInstallationId: input.externalActionMachineInstallationId } : {}),
    ...(input.externalActionMachineRequestPrivateKey ? { externalActionMachineRequestPrivateKey: input.externalActionMachineRequestPrivateKey } : {}),
    ...(input.originSession ? { originSession: input.originSession } : {}),
    readWorkflowDefinition: input.readWorkflowDefinition ?? (async () => null),
    ...(input.readHostActionContract ? { readHostActionContract: input.readHostActionContract } : {}),
    callMachineAction: callThisMachine(machineTransport) });
}

/**
 * Asks this computer in its own process. The transport adds the admission Home gave the requester. A call
 * through Home would need the computer's content key, which another person's sign-in never opens.
 */
function callThisMachine(
  machineTransport: import('./cliActionDeps/types').MachineActionDirectTargetTransport | undefined,
): WorkflowMaterializationHostDepsV1['callMachineAction'] {
  return async ({ machineId, method, request, signal }) => {
    if (machineId !== machineTransport?.machineId) throw workflowMaterializationSourceUnavailable();
    try {
      return readMachineActionRpcResult(await machineTransport.invoke(method, request, signal ? { signal } : undefined));
    } catch (error) {
      signal?.throwIfAborted();
      throw machineCheckFailed(error);
    }
  };
}

/** The Workflow is fine: what this Run asked its computer got no answer. The cause stays for the log. */
function machineCheckFailed(cause: unknown) {
  return Object.assign(createActionExecuteFailureError({ ok: false, errorCode: 'target_unavailable', error: 'target_unavailable',
    details: { reason: 'machine_check_failed' } }), { cause });
}

/**
 * Asks the computer a Run uses what it has. This computer answers in its own process, with no socket
 * connection through Home; another computer is asked through Home and again after a lost connection.
 */
export function createRunMachineCheck(
  machineTransport: import('./cliActionDeps/types').MachineActionDirectTargetTransport,
  askThroughHome: WorkflowMaterializationHostDepsV1['callMachineAction'],
): WorkflowMaterializationHostDepsV1['callMachineAction'] {
  const askThisMachine = callThisMachine(machineTransport);
  return async (request) => {
    if (request.machineId === machineTransport.machineId) return await askThisMachine(request);
    try {
      return await askThroughHome(request);
    } catch (error) {
      request.signal?.throwIfAborted();
      throw machineCheckFailed(error);
    }
  };
}

/** The requester's own Agents available to a held Workflow are the definitions admitted at its start. */
export function readAdmittedWorkflowAcpCatalog(credentials: StoredCredentials): AcpCatalogSnapshotV1 {
  const ownAgents = (credentials.heldWorkflowRun?.birth ?? credentials.pressedWorkflowRun)?.signIns?.ownAgents ?? [];
  return { status: 'ready', revision: 1, record: { v: 1, definitions: ownAgents.map(({ definition }) => definition) } };
}

function readHeldOriginSelection(birth: NonNullable<StoredCredentials['heldWorkflowRun']>['birth']): RoleSelection | undefined {
  const origin = birth.originSelection;
  if (!origin) return undefined;
  if (origin.profileId && !readWorkflowRunLaunchProfileV1(birth, origin.profileId)) {
    throw createActionExecuteFailureError({ ok: false, errorCode: 'target_unavailable', error: 'target_unavailable',
      details: { reason: 'profile_unavailable' } });
  }
  const roles = readRequesterWorkflowRoleSelectionV1(birth.roles);
  for (const roleId of origin.roleIds) {
    if (!roles || roles.roleSourceInventory.leftOut?.some(entry => entry.roleId === roleId)
      || !(Object.hasOwn(BUILT_IN_ROLES_V1, roleId) ? roles.settingsOverrides[roleId]?.roleId === roleId
        : roles.roleSourceInventory.entries.some(entry => entry.roleId === roleId))) {
      throw createActionExecuteFailureError({ ok: false, errorCode: 'role_target_unavailable', error: 'role_target_unavailable',
        details: { roleId } });
    }
  }
  return projectWorkflowRunOriginSelectionV1(origin);
}

/** Host facts and the requester's selected launch data, as admitted in the scoped start. */
function createLocalFactsMaterializationHost(input: Pick<WorkflowMaterializationHostDepsV1,
  'serverId' | 'serverIdentityId' | 'callMachineAction' | 'readHostActionContract' | 'readWorkflowDefinition'>
  & Pick<WorkflowMaterializationHostDeps, 'credentials' | 'serverHttpBaseUrl' | 'externalActionMachineInstallationId' | 'externalActionMachineRequestPrivateKey'>
  & Readonly<{ originSession?: Readonly<{ caller: ActionExecutorContext; observation?: WorkflowAuthorizedSession }> }>) {
  const { pressedWorkflowRun, token } = input.credentials;
  const birth = input.credentials.heldWorkflowRun?.birth ?? pressedWorkflowRun;
  const installedAccountId = pressedWorkflowRun ? readAccountIdFromToken(token) : null;
  const materialize = createPortableWorkflowMaterializationHostV1({ ...input,
    acpCatalogSnapshot: readAdmittedWorkflowAcpCatalog(input.credentials),
    deferSessionAgentCatalogToStep: pressedWorkflowRun !== undefined && installedAccountId !== null
      && pressedWorkflowRun.requesterAccountId !== installedAccountId,
    sessionActionPermissionDefaults: birth?.signIns?.managedDefaults?.memberDefaults?.permissionModeByAgentTargetKey,
    isHomeEquivalent: id => id === input.serverId || id === input.serverIdentityId,
    readAuthorizedSession: async (sessionId, signal) => {
      const origin = input.originSession;
      if (origin?.observation?.target.sessionId === sessionId) return origin.observation;
      const caller = origin?.caller;
      if (caller?.defaultSessionId === sessionId) {
        const authorization = caller.externalActionExecutionAuthorization;
        const requester = readRequesterAccountActionTransportContext(authorization) ?? readRequesterAccountActionContext(authorization);
        const resolveAuthorizationHeaders = authorization
          ? (request: Parameters<WorkflowSessionAuthorizationHeaders>[0]) => {
            const installed = input.externalActionMachineRequestPrivateKey ? null : readInstallationIdentityIfExistsSync();
            const installationId = input.externalActionMachineInstallationId ?? installed?.installationId;
            const privateKey = input.externalActionMachineRequestPrivateKey ?? installed?.privateKey;
            if (!installationId || !privateKey
              || installationId !== authorization.binding.installationId
              || authorization.binding.serverIdentityId !== (input.serverIdentityId ?? input.serverId)) return null;
            return createExternalActionAuthorizedRequestHeaders({
              authorization,
              effectActionId: authorization.binding.actionId,
              target: authorization.binding.target,
              installationId,
              method: request.method,
              path: request.path,
              ...(request.body === undefined ? {} : { body: request.body }),
              privateKey,
            });
          } : undefined;
        if (requester) {
          const authorized = await readWorkflowSession(requester, sessionId, signal);
          return authorized && await requester.isCurrent() ? authorized : null;
        }
        const authorized = await readWorkflowSession({ ...input,
          ...(resolveAuthorizationHeaders ? { resolveAuthorizationHeaders } : {}),
        }, sessionId, signal);
        return authorized && { target: authorized.target, machineId: authorized.machineId };
      }
      const { isSessionNamedByHeldWorkflowStart } = await import('@/daemon/workflows/heldWorkflowStepSession');
      return isSessionNamedByHeldWorkflowStart(input.credentials, sessionId) ? await readWorkflowSession(input, sessionId, signal) : null;
    },
    readRoleSelection: async () => {
      const selection = readRequesterWorkflowRoleSelectionV1(birth?.roles);
      if (!selection) throw Object.assign(new Error('account_role_overrides_unavailable'), { code: 'account_role_overrides_unavailable' });
      return selection;
    },
    readLaunchProfile: async profileId => readWorkflowRunLaunchProfileV1(birth, profileId),
    jobPresetWorkSettings: birth?.jobPresetWorkSettings ?? pressedWorkflowRun?.signIns?.jobPresetWorkSettings,
    ...(birth ? { readSetupConnectedServiceFacts: async (choices, agentTarget, overrides, target) => {
      const { resolveSessionCreationAgentTarget } = await import('@/session/creation/resolveSessionCreationAgentTarget');
      const { readSessionStartConnectedServiceFacts } = await import('@/session/creation/readSessionStartConnectedServiceFacts');
      const selected = resolveSessionCreationAgentTarget(agentTarget);
      if (!selected) throw workflowMaterializationSourceUnavailable();
      const home = input.serverId && input.serverHttpBaseUrl ? { serverId: input.serverId, serverHttpBaseUrl: input.serverHttpBaseUrl } : {};
      return readSessionStartConnectedServiceFacts({ choices, overrides, agentId: selected.agentId, heldAgentTarget: agentTarget,
        credentials: input.credentials, context: { surface: 'cli', signal: target.signal }, executionMachineId: target.machineId,
        serverIdentityId: input.serverIdentityId, ...home });
    } } : {}),
  });
  // Both the initial invocation and later claims can supply a lazy Session reader. Only plain Runs use it.
  const held = input.credentials.heldWorkflowRun;
  return (target: WorkflowMaterializationMachineTargetV1) => materialize(held
    ? { ...target, roleSelection: readHeldOriginSelection(held.birth) } : target);
}

export async function readWorkflowMaterializationAccountSettings(input: Readonly<{
  credentials: StoredCredentials;
  operation?: SavedSecretOperationContextV1;
  signal?: AbortSignal;
  minSettingsVersion?: number | null;
  forceSettingsRefresh?: boolean;
}>) {
  const { credentials, operation, signal } = input;
  signal?.throwIfAborted();
  const [
    { isDeepStrictEqual },
    { normalizeAccountSettingsVersionHint },
    { refreshAccountSettingsForMinimumVersion },
    { resolveAccountSettingsScopeKey },
    { getActiveAccountSettingsSnapshot },
    { deriveSettingsSecretsReadKeysForCredentials },
  ] = await Promise.all([
    import('node:util'),
    import('@/settings/accountSettings/accountSettingsVersion'),
    import('@/settings/accountSettings/refreshAccountSettingsForMinimumVersion'),
    import('@/settings/accountSettings/accountSettingsScopeKey'),
    import('@/settings/accountSettings/activeAccountSettingsSnapshot'),
    import('@/settings/secrets/settingsSecretsKey'),
  ]);
  const scopeKey = resolveAccountSettingsScopeKey(credentials);
  if (operation && (operation.credentials.token !== credentials.token || !await operation.isCurrent())) {
    throw workflowMaterializationSourceUnavailable();
  }
  const current = await (async () => {
    if (operation) return operation.readSnapshot();
    const active = getActiveAccountSettingsSnapshot();
    const settingsSecretsReadKeys = deriveSettingsSecretsReadKeysForCredentials(credentials);
    const minSettingsVersion = normalizeAccountSettingsVersionHint(input.minSettingsVersion);
    const forceRefresh = input.forceSettingsRefresh === true
      || !active
      || active.source === 'none'
      || active.scopeKey !== scopeKey
      || !isDeepStrictEqual(active.settingsSecretsReadKeys, settingsSecretsReadKeys);
    try {
      return await refreshAccountSettingsForMinimumVersion({
        credentials, mode: 'blocking', honorAccountSettingsModeEnv: false,
        ...(minSettingsVersion !== null ? { minSettingsVersion } : {}),
        ...(forceRefresh ? { forceRefresh: true } : {}),
      });
    } catch {
      signal?.throwIfAborted();
      throw workflowMaterializationSourceUnavailable();
    }
  })();
  signal?.throwIfAborted();
  if (!current || current.source === 'none' || current.scopeKey !== scopeKey) throw workflowMaterializationSourceUnavailable();
  return { scopeKey, current };
}

/** Shared opened Account sources for direct, trigger and definition admissions. */
export function createCredentialedWorkflowMaterializationHostV1(params: Omit<WorkflowMaterializationHostDeps,
  'readRoleSelection' | 'readLaunchProfile' | 'readWorkflowDefinition'> & Readonly<{
  readWorkflowDefinition: (...args: [...Parameters<WorkflowMaterializationHostDeps['readWorkflowDefinition']>,
    requireAccountAuthorship?: true]) => ReturnType<WorkflowMaterializationHostDeps['readWorkflowDefinition']>;
  credentials: StoredCredentials;
  accountId?: string;
  serverHttpBaseUrl?: string;
  readRoleSources?: RoleSourceReader;
  savedSecretOperationContext?: SavedSecretOperationContextV1;
  /** Only a Run held for an encrypted guest reads through it. */
  heldRunMachineTransport?: import('./cliActionDeps/types').MachineActionDirectTargetTransport;
}>) {
  const artifactStore = createCredentialedAccountArtifactStore(params.credentials);
  const heldRun = params.credentials.heldWorkflowRun;
  const resolveHeldRun = heldRun && createLocalFactsMaterializationHost({ ...params,
    callMachineAction: callThisMachine(params.heldRunMachineTransport) });
  return async (target: MachineTarget): Promise<Materialization & Readonly<{
    agentStartPolicySnapshot: WorkflowMaterializationLaunchFacts;
  }>> => {
    const resolve = async () => {
      target.signal?.throwIfAborted();
      if (heldRun && resolveHeldRun) return { ...await resolveHeldRun(target), agentStartPolicySnapshot: heldRun.birth.launchFacts };
      const operation = params.savedSecretOperationContext;
      const [
        { getActiveAccountSettingsSnapshotLifetimeToken, getActiveAccountSettingsSnapshot },
        { createRoleSourceReader },
        { runWithServerHttpBaseUrl },
      ] = await Promise.all([
        import('@/settings/accountSettings/activeAccountSettingsSnapshot'),
        import('@/session/roles/roleSources'),
        import('@/api/client/serverHttpBaseUrl'),
      ]);
      const { scopeKey, current } = await readWorkflowMaterializationAccountSettings({
        credentials: params.credentials, operation, signal: target.signal,
        minSettingsVersion: target.minSettingsVersion, forceSettingsRefresh: target.forceSettingsRefresh,
      });
      const roleAccount = { credentials: params.credentials,
        scopeKey, operationContext: operation,
        lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(), ...(target.signal ? { signal: target.signal } : {}) };
      const readSnapshot = () => operation ? operation.readSnapshot() : getActiveAccountSettingsSnapshot();
      const assertCurrent = async (signal?: AbortSignal) => {
        signal?.throwIfAborted();
        const { getActiveAccountSettingsSnapshotLifetimeToken } = await import("@/settings/accountSettings/activeAccountSettingsSnapshot");
        if (operation && !await operation.isCurrent() || readSnapshot()?.scopeKey !== scopeKey
          || !operation && getActiveAccountSettingsSnapshotLifetimeToken() !== roleAccount.lifetimeToken) {
          throw workflowMaterializationSourceUnavailable();
        }
      };
      const sourceReader = params.readRoleSources ?? createRoleSourceReader({ artifactStore,
        accountId: params.accountId ?? readAccountIdFromToken(params.credentials.token) ?? undefined,
        readRawAccountSettings: async () => {
          if (!current.rawSettings) throw Object.assign(new Error('account_settings_content_unavailable'), { code: 'content_unavailable' });
          return current.rawSettings;
        },
      });
      let launchProfiles: ReturnType<typeof readAccountLaunchProfiles> | undefined;
      const readLaunchProfile = async (profileId: string) => {
        const { readAccountLaunchProfiles } = await import("@/settings/profiles/readProfilesFromAccountSettings");
        launchProfiles ??= readAccountLaunchProfiles(current.settings, params.credentials, target.signal, undefined, operation);
        const profiles = await launchProfiles;
        const matching = profiles.visibleProfiles.filter((candidate) => candidate.id === profileId);
        if (matching.length === 0) {
          const upgrade = readMissingProfileUpgradeRefusalV1(profileId, profiles.profileCatalog, readSnapshot()?.rawSettings);
          if (upgrade) throw createActionExecuteFailureError(upgrade);
        }
        return matching.length === 1 && matching[0]!.enabled !== false ? matching[0]! : null;
      };
      const originRoleSelection = target.roleSelection;
      /** The Account enables a Provider everywhere or on single computers. Where it isn't enabled, the step keeps the Agent's own sign-in. */
      const settleRoleSelection = async ({ engineFromOtherMachine, ...selected }: OriginRoleSelection): Promise<RoleSelection> => {
        if (!engineFromOtherMachine || !selected.defaultEngine) return selected;
        const { providerConnectionId, ...agentOnly } = selected.defaultEngine;
        const { prepareProviderSettingsForCli } = await import('@/providers/settings/hydrate');
        const providers = await prepareProviderSettingsForCli({ readSnapshot, credentials: params.credentials,
          ...(operation ? { operationContext: operation } : {}), ...(target.signal ? { signal: target.signal } : {}) });
        await assertCurrent(target.signal);
        const enabled = providers?.accountGrants.some(grant => grant.connectionId === providerConnectionId)
          || providers?.machineGrants.some(grant => grant.connectionId === providerConnectionId && grant.machineId === target.machineId);
        return enabled ? selected : { ...selected, defaultEngine: agentOnly };
      };
      const materialization = await createWorkflowMaterializationHostV1({ ...params,
        acpCatalogSnapshot: readSnapshot()?.acpCatalog,
        readAcpCatalog: async (signal) => {
          await assertCurrent(signal);
          const catalog = readSnapshot()?.acpCatalog;
          const { refreshActiveAcpCatalog } = await import("@/agent/acp/catalog/hydrateAcpCatalog");
          const prepared = catalog?.status === 'ready' ? catalog : await refreshActiveAcpCatalog({ credentials: params.credentials, signal, operationContext: operation });
          await assertCurrent(signal);
          return prepared;
        },
        callMachineAction: (input) => params.serverHttpBaseUrl
          ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, () => params.callMachineAction(input)) : params.callMachineAction(input),
        ...(params.readHostActionContract ? { readHostActionContract: (actionId: string, machine: MachineTarget) => params.serverHttpBaseUrl
          ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, () => params.readHostActionContract!(actionId, machine))
          : params.readHostActionContract!(actionId, machine) } : {}),
        readWorkflowDefinition: (ref, signal) => params.serverHttpBaseUrl
          ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, () => params.readWorkflowDefinition(ref, signal, target.requireAccountAuthorship))
          : params.readWorkflowDefinition(ref, signal, target.requireAccountAuthorship),
        readRoleSelection: (roleId, signal) => {
          const read = async () => {
            await assertCurrent(signal);
            const roleSources = await sourceReader(signal, { roleIds: [roleId] });
            await assertCurrent(signal);
            // Open current Account overrides only when a Role is consumed.
            const { prepareActiveAccountRoleOverrides } = await import("@/settings/prompts/hydratePromptLibraryCatalog");
            const roleOverrides = await prepareActiveAccountRoleOverrides(roleAccount);
            await assertCurrent(signal);
            if (roleOverrides.status !== 'ready') throw Object.assign(new Error('account_role_overrides_unavailable'), { code: 'account_role_overrides_unavailable' });
            return { roleSourceInventory: roleSources, settingsOverrides: roleOverrides.overrides };
          };
          return params.serverHttpBaseUrl ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, read) : read();
        },
        readSetupConnectedServiceFacts: async (choices, agentTarget, overrides, target) => {
          const { resolveSessionCreationAgentTarget } = await import('@/session/creation/resolveSessionCreationAgentTarget');
          const { readSessionStartConnectedServiceFacts } = await import('@/session/creation/readSessionStartConnectedServiceFacts');
          const selected = resolveSessionCreationAgentTarget(agentTarget);
          if (!selected) throw workflowMaterializationSourceUnavailable();
          const fixedHome: AccountServerActionFixedHome = params.serverId && params.serverHttpBaseUrl
            ? { serverId: params.serverId, serverHttpBaseUrl: params.serverHttpBaseUrl } : {};
          return readSessionStartConnectedServiceFacts({ choices, overrides, agentId: selected.agentId, credentials: params.credentials,
            operationContext: operation, purposeCatalog: readSnapshot()?.connectedPurposeCatalog,
            context: { surface: 'cli', signal: target.signal }, executionMachineId: target.machineId,
            ...fixedHome });
        },
        readLaunchProfile: (profileId) => params.serverHttpBaseUrl
          ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, () => readLaunchProfile(profileId)) : readLaunchProfile(profileId),
        ...(params.serverId ? { readScheduledRoleManagedDefaults: async (project, machine) => {
          await assertCurrent(machine.signal);
          const [
            { loadWorkspaceManagedSessionDefaultsContextV1 },
            { createCliManagedSessionDefaultsContextLoader },
            { readRequesterAccountActionContext },
            { resolveServerHttpBaseUrl },
            { getOrganizationPolicySessionDefaults },
            { configuration },
          ] = await Promise.all([
            import('@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1'),
            import('@/session/creation/cliManagedSessionDefaultsContext'),
            import('@/daemon/sessionEncryption/requesterAccountActionContext'),
            import('@/api/client/serverHttpBaseUrl'),
            import('@happier-dev/protocol/organizationPolicy/organizationPolicyV1'),
            import('@/configuration'),
          ]);
          const requester = readRequesterAccountActionContext(target.caller?.externalActionExecutionAuthorization);
          const defaults = await loadWorkspaceManagedSessionDefaultsContextV1({ ...project,
            serverId: params.serverIdentityId ?? params.serverId!,
            policyDefaults: getOrganizationPolicySessionDefaults(configuration.organizationPolicy),
          }, createCliManagedSessionDefaultsContextLoader({
            credentials: requester?.credentials ?? operation?.credentials ?? params.credentials,
            serverId: params.serverId!, serverIdentityId: params.serverIdentityId,
            serverHttpBaseUrl: requester?.serverHttpBaseUrl ?? params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(),
            signal: machine.signal, context: target.caller,
            externalActionMachineInstallationId: params.externalActionMachineInstallationId,
            externalActionMachineRequestPrivateKey: params.externalActionMachineRequestPrivateKey,
          }));
          await assertCurrent(machine.signal);
          const memberSettings = operation?.settingsWithheld ? undefined : projectStoredAccountLeveledSettingsV1(current.rawSettings);
          return memberSettings ? { ...defaults, memberDefaults: {
            ...defaults.memberDefaults, settings: { ...defaults.memberDefaults?.settings, ...memberSettings },
          } } : defaults;
        } } : {}),
        readDefaultSessionAgentTarget: async machine => {
          const { readDefaultSessionAgentTarget } = await import('@/session/creation/resolveSessionCreationAgentTarget');
          await assertCurrent(machine.signal);
          return readDefaultSessionAgentTarget();
        },
      })({ ...target, roleSelection: typeof originRoleSelection === 'function'
        ? async () => await settleRoleSelection(await originRoleSelection()) : originRoleSelection && await settleRoleSelection(originRoleSelection) });
      return { ...materialization, agentStartPolicySnapshot: projectWorkflowMaterializationLaunchFacts(current.settings) };
    };
    const { runWithServerHttpBaseUrl } = await import("@/api/client/serverHttpBaseUrl");
    return await (params.serverHttpBaseUrl ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, resolve) : resolve());
  };
}
