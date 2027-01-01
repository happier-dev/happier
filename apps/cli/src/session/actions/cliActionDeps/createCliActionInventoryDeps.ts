import { randomUUID } from 'node:crypto';
import { SignedHomeAuthorizationHttpError } from '@/api/client/homeAuthorizationHttpFailure';
import { HttpStatusError, readHomeRefusalCode } from '@/api/client/httpStatusError';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { sessionWorkingDirectory } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { readWorkspacePathSpellingV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { buildBackendTargetKeyV2, convertBackendTargetRefV2ToV1, parseBackendTargetKeyV2, readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { isLegacyConfiguredAcpFlavorCarrier } from '@happier-dev/protocol/backends/targets/compat/customAcp';
import { isMachineReachableV1 } from '@happier-dev/protocol/machines/machineReachabilityV1';
import type { AccountProfile, ActionExecutorContext, ActionExecutorDeps, BackendTargetRefV2 } from '@happier-dev/protocol';
import { configuration } from '@/configuration';
import { DaemonProviderModelProjectionResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { AgentModelsProbeObservationSchema, AgentSessionModesProbeObservationSchema,
  AgentConfigOptionsProbeObservationSchema, projectProbedConfigOptionDefinitions } from '@happier-dev/protocol/capabilities';
import type { ActionExecuteFailure, ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isFromAnotherPersonV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { projectAgentModelInventoryLimit } from '@happier-dev/protocol/actions/actionSpecs';
import { ACTION_OPTIONS_RESOLVE_ACTION_ID_V1, MACHINE_DETAIL_ACTION_ID_V1, MACHINE_LIST_ACTION_ID_V1, REVIEW_ENGINES_LIST_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, SESSION_SPAWN_CONNECTED_SERVICES_LIST_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ReviewEngineInventorySchema } from '@happier-dev/protocol/reviews/reviewEngines';
import { readAcceptedWorkflowRunId } from '@/daemon/sessionEncryption/acceptedWorkflowRunAuthorization';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { DaemonProviderModelProjectionResponseV1 } from '@happier-dev/protocol/rpc/providers';
import type { legacyCustomAcpCompat } from '@happier-dev/agents';
import { readAgentTargetReadinessV1 } from '@happier-dev/protocol/actions/executor/agents/agentBackendReadiness';
import { AgentModelSearchRankSchema } from '@happier-dev/protocol/models/descriptor';
import { areSameAgentRoutingIdentity } from '@happier-dev/agents/runtime/identity/routing';
import { readSessionModelCatalogV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { resolveSessionSpawnMultiProviderPool } from '@happier-dev/protocol/connect/multiProviderPoolV1';
import { projectManagedSessionDefaultsLayers } from '@happier-dev/protocol/teams/managedDefaults';

import type { resolveAccountSettingsHttpBaseUrl } from '@/settings/accountSettings/resolveAccountSettingsHttpBaseUrl';
import { readSettings, type StoredCredentials } from '@/persistence';
import type { ProbedAgentModelsResult } from '@/capabilities/probes/agentModelsProbe';
import { resolveModelProbeRuntimeTarget } from '@/capabilities/probes/resolveModelProbeRuntimeTarget';
import type { ProbedAgentModesResult } from '@/capabilities/probes/agentModesProbe';
import type { ProbedAgentConfigOptionsResult } from '@/capabilities/probes/agentConfigOptionsProbe';
import type { resolveAvailableAccountSettings } from '@/settings/accountSettings/resolveAvailableAccountSettings';
import type { AcpCatalogSnapshotV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { isScopedReviewStartBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { isScopedReviewEngineDiscoveryBindingV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { readForeignOwnSessionReviewEngineDiscoveryTargetV1 } from '@happier-dev/protocol/actions/externalActionBindingAuthority';
import type { AcpCatalogUnavailableError, requireReadyAcpCatalog } from '@/agent/acp/catalog/configured/resolveBackend';
import type { refreshActiveAcpCatalog } from '@/agent/acp/catalog/hydrateAcpCatalog';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import { readDefaultSessionAgentTarget, type SessionCreationAgentConnectedAccounts } from '@/session/creation/resolveSessionCreationAgentTarget';
import { readCliActionBoundSessionId } from '../cliActionBoundSession';
import type { createCliBoundSessionMetadataReader } from '../resolveCliActionCallerSession';
import type { listCurrentAccountMachines } from '@/api/machine/resolveCurrentAccountMachineTarget';
import type { listServerProfiles } from '@/server/serverProfiles';
import type { projectProfilesListForActions } from '@/settings/profiles/profileListProjection';
import type { readAccountLaunchProfiles, readProfilesFromAccountSettings } from '@/settings/profiles/readProfilesFromAccountSettings';
import type { ConnectedServicesDefaultUnavailableError, resolveSpawnConnectedServicesDefaults } from '@/session/services/spawnConnectedServicesDefaults';
import type { readActiveConnectedAccountCatalog } from '@/settings/connectedAccounts/hydrateConnectedAccountCatalog';
import type { createCliConnectedAccountCatalogStore } from '@/settings/connectedAccounts/connectedAccountCatalogStore';
import { isOwnedQualifiedConnectedAccountGroupMemberV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { connectedEntitySubjectKeyV1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import { loadConnectedAccountLabels, nameConnectedAccounts, readConversationConnectedAccountLabel } from '@/settings/connected/connectedAccountNames';
import type { resolveCatalogAgentConnectedAccountServiceIds } from '@/agent/catalog/registry';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import type { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import type { projectSpawnMcpServersPreviewInventory } from '@happier-dev/session-core/state';
import type { createCliSettingsCatalogServices } from '../settingsCatalogServices';
import { encodeScmDiffSummaryModelOverride, readScmDiffSummaryRunnerCatalogId, readScmDiffSummaryRunnerChoice, ScmDiffSummaryModelCatalogObservationV1Schema } from '@happier-dev/protocol/actions/settings/scmDiffSummarySettings';
import {
  type SessionMetadataCryptoContext,
} from '@/session/transport/encryption/sessionEncryptionContext';

import { createMachineInventoryProbe } from './probeMachineInventory';
import type { CliOriginalAccountMachineActionDispatch } from './machineTransport';
import { loadCurrentBundledPluginLocatorResult } from '@/plugins/projection/registry/builtIn/locators';
import { readRequesterAccountActionContext, resolvePluginInvocationSecretCustody, resolveRequesterSavedSecretActionCustody } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { apiTokenEncryptionAccessRequired } from '@/auth/apiTokenDeploymentCustody';
import { isEmbedStatementV2 } from '@happier-dev/protocol/embed/embedSessionRecipientBindingV2';
import { isProvenLimitedTokenReview, readProvenLimitedApiToken } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { buildConfiguredAcpAgentSelectionV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { createActionExecuteFailureError, parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { listValueRefSecretIdsV1 } from '@happier-dev/protocol/valueRefs/valueRefV1';

type ModelInventoryItem = Readonly<{
  id: string;
  label: string;
  description?: string;
  searchRank?: number;
}>;

type ModeInventoryItem = Readonly<{
  id: string;
  label: string;
  description?: string;
}>;

function normalizeStringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeStringValueOrNull(value: unknown): string | null {
  const normalized = normalizeStringValue(value);
  return normalized.length > 0 ? normalized : null;
}

function modelInventoryItemFromModel(entry: Readonly<{
  id?: unknown;
  name?: unknown;
  description?: unknown;
  searchRank?: unknown;
}>): ModelInventoryItem | null {
  const modelId = normalizeStringValue(entry.id);
  if (!modelId) return null;
  const label = normalizeStringValue(entry.name) || modelId;
  const description = normalizeStringValue(entry.description);
  const searchRank = entry.searchRank === undefined ? undefined : AgentModelSearchRankSchema.safeParse(entry.searchRank).data;
  return {
    id: modelId,
    label,
    ...(description ? { description } : {}),
    ...(searchRank !== undefined ? { searchRank } : {}),
  };
}

function modelInventoryItemsFromProbeResult(result: ProbedAgentModelsResult): readonly ModelInventoryItem[] {
  return result.availableModels
    .map((entry) => modelInventoryItemFromModel(entry))
    .filter((entry): entry is ModelInventoryItem => entry !== null);
}

function modelInventoryItemsFromSessionModels(models: readonly Parameters<typeof modelInventoryItemFromModel>[0][]): readonly ModelInventoryItem[] {
  return [
    { id: 'default', label: 'Default' },
    ...models
      .map((entry) => modelInventoryItemFromModel(entry))
      .filter((entry): entry is ModelInventoryItem => entry !== null),
  ];
}

function modeInventoryItemFromMode(entry: Readonly<{
  id?: unknown;
  name?: unknown;
  description?: unknown;
}>): ModeInventoryItem | null {
  const modeId = normalizeStringValue(entry.id);
  if (!modeId) return null;
  const label = normalizeStringValue(entry.name) || modeId;
  const description = normalizeStringValue(entry.description);
  return {
    id: modeId,
    label,
    ...(description ? { description } : {}),
  };
}

function modeInventoryItemsFromProbeResult(result: Pick<ProbedAgentModesResult, 'availableModes'>): readonly ModeInventoryItem[] {
  return result.availableModes
    .map((entry) => modeInventoryItemFromMode(entry))
    .filter((entry): entry is ModeInventoryItem => entry !== null);
}

function dedupeById<T extends Readonly<{ id: string }>>(items: readonly T[]): readonly T[] {
  return items.filter((entry, index, all) => all.findIndex((candidate) => candidate.id === entry.id) === index);
}

function limitItems<T>(items: readonly T[], limit?: number): readonly T[] {
  return items.slice(0, limit);
}

function readBackendTargetKey(args: Readonly<{ backendTargetKey?: unknown }>): string {
  return typeof args.backendTargetKey === 'string' ? args.backendTargetKey.trim() : '';
}

function readBackendTargetFromKey(backendTargetKey: string): BackendTargetRefV2 | null {
  if (!backendTargetKey) return null;
  try {
    return readBackendTargetRefV2(backendTargetKey);
  } catch {
    return null;
  }
}

async function resolveProbeAgentId(params: Readonly<{
  agentId: string;
  backendTarget: BackendTargetRefV2 | null;
}>): Promise<string> {
  if (params.backendTarget && (params.backendTarget.sourceKind === 'configured' || Boolean(params.backendTarget.configuredBackendId))) {
    const target = parseBackendTargetKeyV2(buildBackendTargetKeyV2(params.backendTarget));
    if (target.kind !== 'agent') return '';
    const { resolveSessionCreationAgentTarget } = await import('@/session/creation/resolveSessionCreationAgentTarget');
    return resolveSessionCreationAgentTarget(target)?.agentId ?? '';
  }
  return params.agentId || normalizeStringValue(params.backendTarget?.backendId);
}

function machineTargetCanUseLocalProbe(params: Readonly<{
  requestedMachineId: unknown;
  rawSession?: Readonly<{
    host?: unknown;
    machineId?: unknown;
  }> | null;
}>): boolean {
  const requestedMachineId = normalizeStringValue(params.requestedMachineId);
  if (!requestedMachineId) return true;

  const sessionMachineId = normalizeStringValue(params.rawSession?.machineId);
  const sessionHost = normalizeStringValue(params.rawSession?.host);
  if (!sessionMachineId && !sessionHost) return true;

  return requestedMachineId === sessionMachineId || requestedMachineId === sessionHost;
}

type LocalInventoryProbeAccount = Pick<Parameters<typeof import('./resolveAgentProbeInventoryDeps').probeAgentModelsBestEffort>[0],
  'accountSettings' | 'credentials' | 'acpCatalogSnapshot' | 'savedSecretOperationContext' | 'machineAdmission' | 'withholdAccount'>;

async function probeActionModelsBestEffort(params: Readonly<{
  args: Parameters<NonNullable<ActionExecutorDeps['agentsModelsList']>>[0];
  agentId: string;
  backendTarget: BackendTargetRefV2 | null;
  rawSession?: Readonly<{
    path?: unknown;
    host?: unknown;
    machineId?: unknown;
  }> | null;
  account: LocalInventoryProbeAccount;
}>): Promise<ProbedAgentModelsResult | ActionExecuteFailure | null> {
  const probeAgentId = await resolveProbeAgentId({
    agentId: params.agentId,
    backendTarget: params.backendTarget,
  });
  if (!probeAgentId) return null;
  const modelTarget = resolveModelProbeRuntimeTarget(probeAgentId, params.args.probe);
  if (modelTarget.kind === 'invalid') return { ok: false, errorCode: 'invalid_params', error: modelTarget.message };
  if (modelTarget.kind === 'cloud') return { ok: false, errorCode: 'machine_not_selected', error: 'Select a Machine for the Cloud model catalog.' };
  if (!machineTargetCanUseLocalProbe({
    requestedMachineId: (params.args as { machineId?: unknown }).machineId,
    rawSession: params.rawSession,
  })) {
    return null;
  }

  const probe = params.args.probe;
  const cwd = normalizeStringValue(probe?.cwd) || normalizeStringValue(params.rawSession?.path) || sessionWorkingDirectory();
  try {
    const { probeAgentModelsBestEffort } = await import('./resolveAgentProbeInventoryDeps');
    return await probeAgentModelsBestEffort({
      agentId: probeAgentId,
      ...(params.backendTarget ? { backendTarget: convertBackendTargetRefV2ToV1(params.backendTarget) } : {}),
      cwd,
      ...(probe?.timeoutMs !== undefined ? { timeoutMs: probe.timeoutMs } : {}),
      ...(probe?.runtimeDescriptorV1 ? { runtimeDescriptorV1: probe.runtimeDescriptorV1 } : {}),
      ...(probe?.configOptionOverrides ? { configOptionOverrides: probe.configOptionOverrides } : {}),
      ...(probe?.bypassCache !== undefined ? { bypassCache: probe.bypassCache } : {}),
      ...params.account,
    });
  } catch (error) {
    const { AcpCatalogUnavailableError } = await import("@/agent/acp/catalog/configured/resolveBackend");
    if (error instanceof AcpCatalogUnavailableError) throw error;
    return null;
  }
}

async function probeActionModesBestEffort(params: Readonly<{
  args: Parameters<NonNullable<ActionExecutorDeps['agentsSessionModesList']>>[0];
  probeAgentId: string;
  backendTarget: BackendTargetRefV2 | null;
  rawSession?: Readonly<{
    path?: unknown;
  }> | null;
  account: LocalInventoryProbeAccount;
}>): Promise<ProbedAgentModesResult | null> {
  const probe = params.args.probe;
  const cwd = normalizeStringValue(probe?.cwd) || normalizeStringValue(params.rawSession?.path) || sessionWorkingDirectory();
  try {
    const { probeAgentModesBestEffort } = await import('./resolveAgentProbeInventoryDeps');
    return await probeAgentModesBestEffort({
      agentId: params.probeAgentId,
      ...(params.backendTarget ? { backendTarget: convertBackendTargetRefV2ToV1(params.backendTarget) } : {}),
      cwd,
      ...(probe?.timeoutMs !== undefined ? { timeoutMs: probe.timeoutMs } : {}),
      ...(probe?.runtimeDescriptorV1 ? { runtimeDescriptorV1: probe.runtimeDescriptorV1 } : {}),
      ...params.account,
    });
  } catch (error) {
    const { AcpCatalogUnavailableError } = await import("@/agent/acp/catalog/configured/resolveBackend");
    if (error instanceof AcpCatalogUnavailableError) throw error;
    return null;
  }
}

async function probeActionConfigOptionsBestEffort(params: Readonly<{
  args: Parameters<NonNullable<ActionExecutorDeps['agentsConfigOptionsList']>>[0];
  agentId: string;
  backendTarget: BackendTargetRefV2 | null;
  rawSession?: Readonly<{
    path?: unknown;
    host?: unknown;
    machineId?: unknown;
  }> | null;
  account: LocalInventoryProbeAccount;
}>): Promise<ProbedAgentConfigOptionsResult | null> {
  const probeAgentId = await resolveProbeAgentId({
    agentId: params.agentId,
    backendTarget: params.backendTarget,
  });
  if (!probeAgentId) return null;
  if (!machineTargetCanUseLocalProbe({
    requestedMachineId: (params.args as { machineId?: unknown }).machineId,
    rawSession: params.rawSession,
  })) {
    return null;
  }

  const probe = params.args.probe;
  const cwd = normalizeStringValue(probe?.cwd) || normalizeStringValue(params.rawSession?.path) || sessionWorkingDirectory();
  try {
    const { probeAgentConfigOptionsBestEffort } = await import('./resolveAgentProbeInventoryDeps');
    return await probeAgentConfigOptionsBestEffort({
      agentId: probeAgentId,
      ...(params.backendTarget ? { backendTarget: convertBackendTargetRefV2ToV1(params.backendTarget) } : {}),
      cwd,
      ...(probe?.timeoutMs !== undefined ? { timeoutMs: probe.timeoutMs } : {}),
      ...(probe?.runtimeDescriptorV1 ? { runtimeDescriptorV1: probe.runtimeDescriptorV1 } : {}),
      ...(probe?.configOptionOverrides ? { configOptionOverrides: probe.configOptionOverrides } : {}),
      ...params.account,
    });
  } catch (error) {
    const { AcpCatalogUnavailableError } = await import("@/agent/acp/catalog/configured/resolveBackend");
    if (error instanceof AcpCatalogUnavailableError) throw error;
    return null;
  }
}

export function createCliActionInventoryDeps(params: Readonly<{
  machineRecipesRead?: ActionExecutorDeps['machineRecipesRead'];
  localMachineId?: string;
  /** Only the computer's own daemon has it; a person's device that names a computer doesn't become it. */
  machineActionDirectTargetTransport?: import('./types').CliActionDepsParams['machineActionDirectTargetTransport'];
  readHomeDomainAction?: () => ActionExecutorDeps['homeDomainAction'];
  /** Lazy because the Machine inventory owner is composed after the Account catalog owner. */
  getReviewReadinessDeps?: (catalog: AcpCatalogSnapshotV1) => Pick<ActionExecutorDeps, 'machinesAgentsList' | 'agentsConnectedDefaultRoutesRead'>;
  token: string;
  serverId?: string;
  /** Portable Home identity: the server id published to Action outputs that other Machines consume. */
  serverIdentityId?: string;
  serverHttpBaseUrl?: string;
  credentials?: StoredCredentials;
  installedCredentials?: StoredCredentials;
  readOwnedMachine?: import('./types').CliActionDepsParams['readOwnedMachine'];
  savedSecretOperationContext?: SavedSecretOperationContextV1;
  getSessionRoleContext?: () => import('@/session/roles/sessionRoleContext').SessionRoleContext;
  authorizeConnectedAccountRequest?: (context: ActionExecutorContext | undefined,
    request: Readonly<{ method: string; path: string; body?: unknown }>) => Readonly<Record<string, string>> | null;
  sessionId: string;
  rawSession?: Readonly<{
    metadata?: unknown;
    metadataLayoutVersion?: unknown;
    path?: unknown;
    host?: unknown;
    machineId?: unknown;
  }> | null;
  readCurrentSessionMetadata?: () => Promise<Record<string, unknown> | null>;
  resolveTransportForSession?: Parameters<typeof createCliBoundSessionMetadataReader>[0]['resolveTransportForSession'];
  /** Existing exact-Machine transport, backed by the daemon's retained Provider services. */
  callMachineAction?: (input: Readonly<{
    machineId: string;
    serverId?: string;
    method: string;
    request: unknown;
    signal?: AbortSignal;
    context?: ActionExecutorContext;
    effectActionId?: string;
    exactMachine?: true;
    timeoutMs?: number | null;
  }>) => Promise<unknown>;
  dispatchOriginalAccountMachineAction?: CliOriginalAccountMachineActionDispatch;
}> & SessionMetadataCryptoContext) {
  const metadataReaders = new Map<string, (signal?: AbortSignal) => Promise<Record<string, unknown> | null>>();
  if (params.readCurrentSessionMetadata) metadataReaders.set(params.sessionId, params.readCurrentSessionMetadata);

  const readSessionMetadataForId = async (
    sessionId: string, signal?: AbortSignal, retain = true,
  ): Promise<Record<string, unknown> | null> => {
    const normalizedSessionId = String(sessionId ?? '').trim();
    if (!normalizedSessionId) return null;

    let read = retain ? metadataReaders.get(normalizedSessionId) : undefined;
    if (!read) {
      const { createCliBoundSessionMetadataReader } = await import("../resolveCliActionCallerSession");
      read = createCliBoundSessionMetadataReader({
        ...(normalizedSessionId === params.sessionId ? params : {
          token: params.token, credentials: params.credentials, mode: 'plain' as const, ctx: null,
        }),
        sessionId: normalizedSessionId,
        resolveTransportForSession: params.resolveTransportForSession ?? (async (id) => {
          const { resolveSessionTransportContext } = await import("@/session/services/resolveSessionTransportContext");
          return params.credentials
          ? resolveSessionTransportContext({ reason: 'session-action', credentials: params.credentials, idOrPrefix: id }) : { ok: false };
        }),
      });
      if (retain) metadataReaders.set(normalizedSessionId, read);
    }
    return await read(signal);
  };

  const acpSnapshotUnavailable = async (
    reason: 'not-authenticated' | 'scope-retired' | 'source-stale' | 'account-settings-unavailable',
  ) => {
    const { AcpCatalogUnavailableError } = await import("@/agent/acp/catalog/configured/resolveBackend");
    const error = new AcpCatalogUnavailableError(reason);
    return Object.assign(error, {
      ok: false, errorCode: error.code, error: error.code,
      failureCause: {
        phase: `acp_catalog.snapshot.${reason.replaceAll('-', '_')}`,
        errorClass: 'Error', errorCode: error.code, httpStatus: null, nativeErrorReason: reason,
      } satisfies ActionFailureCauseV1,
    } satisfies ActionExecuteFailure);
  };

  const readAccountSettings = async (operation: SavedSecretOperationContextV1 | null | undefined = params.savedSecretOperationContext,
    first?: Pick<Parameters<typeof import("@/settings/accountSettings/resolveAvailableAccountSettings").resolveAvailableAccountSettings>[0], 'waitForFirstRead' | 'signal'>,
    credentials = params.credentials ?? null): Promise<import('@happier-dev/protocol').AccountSettings | null> => {
    if (operation) {
      if (!await operation.isCurrent()) {
        throw await acpSnapshotUnavailable('scope-retired');
      }
      const snapshot = operation.readSnapshot();
      return snapshot && snapshot.source !== 'none' ? snapshot.settings : null;
    }
    const { resolveAvailableAccountSettings } = await import("@/settings/accountSettings/resolveAvailableAccountSettings");
    return await resolveAvailableAccountSettings({
      credentials, ...first,
    });
  };

  const probeMachineInventory = createMachineInventoryProbe(params);

  const acpServerHttpBaseUrl = params.savedSecretOperationContext?.serverHttpBaseUrl
    ?? params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
  const installedInventoryAccount = {
    operation: params.savedSecretOperationContext,
    credentials: params.credentials ?? params.savedSecretOperationContext?.credentials ?? null,
  };
  const installedCredentials = params.installedCredentials ?? installedInventoryAccount.credentials;
  const installedAccountId = installedCredentials && readAccountIdFromToken(installedCredentials.token);
  const readAcpCatalogSnapshot = async (signal?: AbortSignal,
    { operation, credentials }: { operation?: SavedSecretOperationContextV1 | null; credentials: StoredCredentials | null } = installedInventoryAccount) => runWithServerHttpBaseUrl(operation?.serverHttpBaseUrl ?? acpServerHttpBaseUrl, async () => {
    if (!credentials) throw await acpSnapshotUnavailable('not-authenticated');
    if (operation?.settingsWithheld) {
      // This computer can't open the person's Settings or their own Agent definitions. Its built-in Agents still answer.
      const { createWithheldRequesterAccountSettings } = await import("@/settings/accountSettings/withheldRequesterAccountSettings");
      const assertCurrent = async () => {
        if (!await operation.isCurrent(signal)) throw await acpSnapshotUnavailable('scope-retired');
      };
      await assertCurrent();
      return { account: createWithheldRequesterAccountSettings(credentials, 0), assertCurrent,
        catalog: { status: 'unavailable', reason: 'encryption-material-unavailable' } satisfies AcpCatalogSnapshotV1 };
    }
    // The catalog below refuses without settings, so a process that has just begun waits for its first read.
    await readAccountSettings(operation, { waitForFirstRead: true, ...(signal ? { signal } : {}) },
      operation === null ? credentials : undefined);
    const [{ refreshActiveAcpCatalog }, { getActiveAccountSettingsSnapshotLifetimeToken, getActiveAccountSettingsSnapshot }, { resolveAccountSettingsScopeKey }] = await Promise.all([import("@/agent/acp/catalog/hydrateAcpCatalog"), import("@/settings/accountSettings/activeAccountSettingsSnapshot"), import("@/settings/accountSettings/accountSettingsScopeKey")]);
    const scopeKey = resolveAccountSettingsScopeKey(credentials);
    const lifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
    const snapshot = () => operation ? operation.readSnapshot() : getActiveAccountSettingsSnapshot();
    let observedCatalog: AcpCatalogSnapshotV1 | undefined;
    const assertCurrent = async () => {
      signal?.throwIfAborted();
      const { getActiveAccountSettingsSnapshotLifetimeToken } = await import("@/settings/accountSettings/activeAccountSettingsSnapshot");
      if (operation && !await operation.isCurrent() || snapshot()?.scopeKey !== scopeKey
        || !operation && getActiveAccountSettingsSnapshotLifetimeToken() !== lifetimeToken) {
        throw await acpSnapshotUnavailable('scope-retired');
      }
      if (observedCatalog && snapshot()?.acpCatalog !== observedCatalog) {
        throw await acpSnapshotUnavailable('source-stale');
      }
    };
    await assertCurrent();
    const catalog = await refreshActiveAcpCatalog({ credentials, signal, operationContext: operation ?? undefined });
    observedCatalog = catalog;
    await assertCurrent();
    const account = snapshot();
    if (!account || account.source === 'none') throw await acpSnapshotUnavailable('account-settings-unavailable');
    return { account, catalog, assertCurrent };
  });
  /** Inventory and its launch readiness answer for the same admitted Account. */
  const resolveInventoryAccount = (context?: ActionExecutorContext) => {
    const { requesterAccount, requesterSavedSecretCustodyWithheld: withheld } = resolvePluginInvocationSecretCustody(context);
    const operation = requesterAccount ?? (withheld ? undefined : installedInventoryAccount.operation);
    const credentials = operation?.credentials ?? (withheld ? null : installedInventoryAccount.credentials);
    return { requesterAccount, withheld, operation, credentials };
  };
  const readLocalInventoryAccount = async (context: ActionExecutorContext | undefined, usesConfiguredBackend: boolean, signal?: AbortSignal) => {
    const { requesterAccount, withheld, operation, credentials } = resolveInventoryAccount(context);
    const captured = usesConfiguredBackend
      ? await readAcpCatalogSnapshot(signal, requesterAccount || withheld ? { operation, credentials } : undefined) : null;
    const { requireReadyAcpCatalog } = await import("@/agent/acp/catalog/configured/resolveBackend");
    return {
      assertCurrent: captured?.assertCurrent,
      probe: {
        // An encrypted person's settings can't be read here. Built-in Agents still answer.
        accountSettings: withheld || operation?.settingsWithheld ? null : captured?.account.settings ?? await readAccountSettings(operation),
        credentials,
        acpCatalogSnapshot: captured ? requireReadyAcpCatalog(captured.catalog) : undefined,
        savedSecretOperationContext: operation,
        ...(context?.machineAdmission ? { machineAdmission: context.machineAdmission } : {}),
        ...(withheld ? { withholdAccount: true as const } : {}),
      },
    };
  };

  const readCurrentSessionValue = async (key: 'path' | 'host' | 'machineId'): Promise<string | null> => {
    const readValue = key === 'path' ? readWorkspacePathSpellingV1 : normalizeStringValue;
    const rawValue = params.rawSession?.metadataLayoutVersion === undefined || params.rawSession?.metadataLayoutVersion === 0
      ? params.rawSession?.[key] : undefined;
    const currentValue = readValue(rawValue);
    if (currentValue) return currentValue;
    const metadata = await readSessionMetadataForId(params.sessionId);
    return readValue(metadata?.[key]) || null;
  };

  const readCurrentSessionWorkspace = async () => ({
    path: await readCurrentSessionValue('path'),
    host: await readCurrentSessionValue('host'),
    machineId: await readCurrentSessionValue('machineId'),
  });

  return {
    machineRecipesRead: params.machineRecipesRead ?? (async (args, context) => {
      const unavailable = { ok: false as const, errorCode: 'unavailable', error: 'unavailable' };
      if (args.offerings) {
        context.signal?.throwIfAborted();
        return { entries: loadCurrentBundledPluginLocatorResult().loadedPlugins.flatMap(plugin =>
          (plugin.manifest.contributes.machineRecipes ?? []).map(definition => ({
            id: buildQualifiedPluginContributionKey({ pluginId: plugin.pluginId, localId: definition.id }),
            pluginId: plugin.pluginId, pluginVersion: plugin.manifest.version, definition,
          }))) };
      }
      if (!params.callMachineAction) return unavailable;
      try {
        const raw = await params.callMachineAction({ machineId: args.machineId, serverId: args.homeId,
          method: RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
          request: { machineId: args.machineId, selection: 'machineRecipes',
            ...(args.recipeRefs === undefined ? {} : { recipeRefs: args.recipeRefs }) }, context,
          ...(context.signal ? { signal: context.signal } : {}),
        });
        context.signal?.throwIfAborted();
        const response = DaemonContributionRegistryProjectionDescribeResponseSchema.safeParse(raw);
        const family = response.success ? response.data.projection.familiesById.machineRecipes : undefined;
        return family?.family === 'machineRecipes' && response.success
          ? { entries: Object.values(family.entriesById),
            ...(response.data.machineRecipeTarget === undefined ? {} : { target: response.data.machineRecipeTarget }) }
          : unavailable;
      } catch {
        context.signal?.throwIfAborted();
        return unavailable;
      }
    }),
    pathsListRecent: async (args) => {
      const currentPath = await readCurrentSessionValue('path');
      const currentMachineId = await readCurrentSessionValue('machineId');
      const requestedMachineId = normalizeStringValue((args as { machineId?: unknown }).machineId);
      const canUseCurrentPath = Boolean(
        currentPath
        && (!requestedMachineId || !currentMachineId || requestedMachineId === currentMachineId),
      );
      const items = canUseCurrentPath && currentPath
        ? [{
            id: currentPath,
            value: currentPath,
            path: currentPath,
            label: currentPath,
            ...(currentMachineId ? { machineId: currentMachineId } : {}),
            current: true,
          }]
        : [];
      return {
        items: limitItems(items, args.limit),
      };
    },
    machineDetail: async ({ machineId }, context) => {
      return runWithServerHttpBaseUrl(params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(), async () => {
        const { ApiClient } = await import('@/api/api');
        const { MachineContentKeyUnavailableError } = await import('@/api/machine/machineDataEncryptionKey');
        const { MachineDetailResultSchema, projectMachineDetail } = await import('@happier-dev/protocol/actions/specs/machine/discovery');
        const authorization = context.externalActionExecutionAuthorization;
        const credentials = params.credentials;
        if (!authorization && !params.readOwnedMachine && !credentials) return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
        const options = { signal: context.signal };
        const tokenWorkflow = authorization && !('authentication' in authorization.binding) && readAcceptedWorkflowRunId(authorization)
          ? { binding: authorization.binding, http: authorization.requesterHttpProjection } : undefined;
        try {
          if (tokenWorkflow) {
            const { binding, http } = tokenWorkflow;
            if (binding.accountEncryptionMode !== 'plain' || !http) throw new MachineContentKeyUnavailableError(machineId);
            const path = `/v1/machines/${encodeURIComponent(machineId)}`;
            const headers = await http.createRequestHeaders({ effectActionId: MACHINE_DETAIL_ACTION_ID_V1, method: 'GET', path,
              ...(context.signal ? { signal: context.signal } : {}) });
            if (!headers) throw new MachineContentKeyUnavailableError(machineId);
            const [{ default: axios }, { buildCurrentAccountStoredContentCompatibilityHttpHeaders }] = await Promise.all([
              import('@/api/client/credentialAxios'), import('@/api/clientCompatibility/cliClientCompatibility'),
            ]);
            const response = await axios.get(`${http.serverHttpBaseUrl}${path}`, {
              ...options, headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), ...headers },
              validateStatus: status => status === 200 || status === 404 || status === 409,
            });
            context.signal?.throwIfAborted();
            if (response.status === 409) throw new MachineContentKeyUnavailableError(machineId);
            if (response.status === 404) return { ok: false, errorCode: 'machine_not_found', error: 'machine_not_found' };
            return MachineDetailResultSchema.parse(response.data.result);
          }
          const machine = authorization
            ? await ApiClient.getRequesterMachine(machineId, { ...options, authorization })
            : params.readOwnedMachine
              ? await params.readOwnedMachine(machineId, options)
              : credentials ? await (await ApiClient.create(credentials)).getMachine(machineId, options) : null;
          context.signal?.throwIfAborted();
          if (!machine) return { ok: false, errorCode: 'machine_not_found', error: 'machine_not_found' };
          return projectMachineDetail(machine);
        } catch (error) {
          if (tokenWorkflow && error instanceof SignedHomeAuthorizationHttpError) return error.failure;
          if (!(error instanceof MachineContentKeyUnavailableError)) throw error;
          return { ok: false, errorCode: error.code, error: error.code };
        }
      });
    },
    machinesList: async (args, context) => {
      const [{ configuration }, { listCurrentAccountMachines }] = await Promise.all([import("@/configuration"), import("@/api/machine/resolveCurrentAccountMachineTarget")]);
      // The listed Machines belong to this credential's Home. Publish its portable identity, not this
      // CLI home's profile id, which another Machine on the same Home spells differently.
      const serverId = params.serverIdentityId ?? args.serverId ?? params.serverId ?? configuration.activeServerId;
      const authorization = context?.externalActionExecutionAuthorization;
      const apiWorkflow = authorization && !('authentication' in authorization.binding) && readAcceptedWorkflowRunId(authorization);
      if (apiWorkflow && !authorization?.requesterHttpProjection) {
        return { ok: false, errorCode: 'requester_account_context_unavailable',
          error: 'requester_account_context_unavailable', effectAttempted: false } satisfies ActionExecuteFailure;
      }
      const credentials = authorization ? readRequesterAccountActionContext(authorization)?.credentials : params.credentials;
      const items = (await listCurrentAccountMachines({ token: params.token, credentials, authorization,
        effectActionId: apiWorkflow ? MACHINE_LIST_ACTION_ID_V1 : authorization?.binding.actionId ?? MACHINE_LIST_ACTION_ID_V1,
        signal: context?.signal,
        serverHttpBaseUrl: params.serverHttpBaseUrl,
        ...(args.sharedWithTeamId ? { sharedWithTeamId: args.sharedWithTeamId } : {}) })).map((machine) => ({
        serverId, id: machine.id, value: machine.id, label: machine.label, machineId: machine.id,
        installationId: machine.installationId,
        kind: machine.kind, active: machine.active,
        presence: isMachineReachableV1({ machine }) ? 'online' : 'offline',
        ...(machine.activeAt === undefined ? {} : { activeAt: machine.activeAt }),
        revokedAt: machine.revokedAt, replacedByMachineId: machine.replacedByMachineId,
        ...(machine.platform === undefined ? {} : { platform: machine.platform }),
        ...(machine.arch === undefined ? {} : { arch: machine.arch }),
        ...(machine.homeDir === undefined ? {} : { homeDir: machine.homeDir }),
        ...(machine.access ? { access: machine.access } : {}),
        ...(machine.deploymentApp === undefined ? {} : { deploymentApp: machine.deploymentApp }),
        ...(machine.sharedWithTeamScope ? { sharedWithTeamScope: machine.sharedWithTeamScope } : {}),
      }));
      return {
        items: limitItems(items, args.limit),
      };
    },
    deploymentSuggestionTargets: async () => {
      const [{ listDeploymentTargetsV1, projectDeploymentSuggestionTargetsV1 }, { readCurrentContributionRegistry }] = await Promise.all([
        import('@happier-dev/deployments'), import('@/agent/catalog/snapshot'),
      ]);
      const registry = readCurrentContributionRegistry();
      return projectDeploymentSuggestionTargetsV1(listDeploymentTargetsV1(registry.deploymentTargets), registry.activationTargets);
    },
    deploymentSuggestionForges: async (context) => {
      const [{ acquireAuthoritativePluginRuntimeRegistryLease }, { listPublishCapableForgesV1 }] = await Promise.all([
        import('@/plugins/runtime/reload/runtimeLease'), import('@/scm/hostingProviders/hostRegistry'),
      ]);
      context.signal?.throwIfAborted();
      const lease = await acquireAuthoritativePluginRuntimeRegistryLease({});
      try {
        await lease.registry.activateContributionsOnDemand((lease.registry.contributes.scmHostingProviders ?? []).flatMap(entry =>
          entry.pluginId ? [{ pluginId: entry.pluginId, family: 'scmHostingProviders' as const, localId: entry.definition.id }] : []));
        context.signal?.throwIfAborted();
        return listPublishCapableForgesV1(lease.registry);
      } finally { await lease.release(); }
    },
    serversList: async (args) => {
      const { listServerProfiles } = await import("@/server/serverProfiles");
      const profiles = await listServerProfiles();
      const items = profiles
        .map((profile) => ({
          id: profile.id,
          // The option value lands in cross-Machine inputs (`executionTarget.serverId`): use the Home
          // identity an exact descriptor proved; the local profile id stays as `id`.
          value: (profile.homeConnectionDescriptorAuthority === 'exact'
            ? profile.homeConnectionDescriptor?.homeServerIdentityId : undefined) ?? profile.id,
          label: profile.name,
          serverUrl: profile.serverUrl,
          ...(profile.localServerUrl ? { localServerUrl: profile.localServerUrl } : {}),
          webappUrl: profile.webappUrl,
        }))
        .sort((a, b) => a.label.localeCompare(b.label));
      return {
        items: limitItems(items, args.limit),
      };
    },
    readAccountAcpCatalog: async ({ signal, context, definitionId }: Readonly<{
      signal?: AbortSignal; context?: ActionExecutorContext; definitionId?: string;
    }>) => {
      // The owner's signed grant names this one Agent, so the computer reads it with its own sign-in. Saved Secrets stay with the owner.
      const authorization = context?.externalActionExecutionAuthorization;
      const binding = authorization?.binding;
      const namesThisAgent = definitionId !== undefined && binding?.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && 'grant' in binding
        && binding.grant.create?.agentTargetKey === buildBackendTargetKeyV2(buildConfiguredAcpAgentSelectionV1(definitionId).agentTarget);
      const grantedAgent = !namesThisAgent ? undefined
        // An Account without encryption opens its own Agents for this call already. Its ordinary tokens keep their Saved Secrets.
        : binding.accountEncryptionMode === 'plain'
          ? !isEmbedStatementV2(binding) ? undefined : { source: undefined, refusal: apiTokenEncryptionAccessRequired('This API token can’t start this Agent. Start it in the signed-in Happier app.') }
          : params.credentials?.encryptionUnavailable && params.installedCredentials && readProvenLimitedApiToken(authorization)
            ? { source: { operation: null, credentials: params.installedCredentials }, refusal: params.credentials.encryptionUnavailable }
            : undefined;
      try {
        const captured = await readAcpCatalogSnapshot(signal, grantedAgent?.source);
        await captured.assertCurrent();
        const catalog: AcpCatalogSnapshotV1 = captured.catalog;
        if (!grantedAgent || !('record' in catalog)) return catalog;
        const definitions = catalog.record.definitions.filter(definition => definition.id === definitionId);
        if (definitions.some(({ env }) => Object.values(env).some(value => listValueRefSecretIdsV1(value).length > 0))) {
          throw createActionExecuteFailureError(grantedAgent.refusal);
        }
        return { ...catalog, record: { ...catalog.record, definitions } };
      } catch (error) {
        const { AcpCatalogUnavailableError } = await import("@/agent/acp/catalog/configured/resolveBackend");
        if (error instanceof AcpCatalogUnavailableError) return { status: 'unavailable', reason: error.reason };
        throw error;
      }
    },
    reviewEnginesList: async (query, context = {}) => {
      const { sessionId, machineId, includeDisabled, engineIds, includeNarrationCapabilities,
        scope, profileSelections, includeExecutionRunProfiles, requireNativeStartReadiness } = query;
      // A person's own device asks the computer that runs the Session: only that one knows its engines.
      const sessionMachineId = sessionId && !context.externalActionExecutionAuthorization
        ? normalizeStringValue((await readSessionMetadataForId(sessionId, context.signal))?.machineId) : '';
      if (sessionId && sessionMachineId && sessionMachineId !== params.machineActionDirectTargetTransport?.machineId) {
        const answer = await params.dispatchOriginalAccountMachineAction?.({ actionId: REVIEW_ENGINES_LIST_ACTION_ID_V1,
          machineId: sessionMachineId, context: { ...context, actionRequestId: randomUUID() },
          reviewEngineDiscoverySessionId: sessionId,
          input: { ...query, sessionId: null, machineId: sessionMachineId },
          ...(context.signal ? { signal: context.signal } : {}) });
        if (answer) {
          if (!answer.ok) throw Object.assign(new Error(answer.error), answer);
          return ReviewEngineInventorySchema.parse(answer.result);
        }
      }
      const binding = context.externalActionExecutionAuthorization?.binding;
      const scoped = binding && (isScopedReviewStartBindingV1(binding) || isScopedReviewEngineDiscoveryBindingV1(binding) || readForeignOwnSessionReviewEngineDiscoveryTargetV1(binding));
      // Scoped discovery can use the installed engine declarations without opening the custodian's Account.
      const ownReviewCredentials = isProvenLimitedTokenReview(context.externalActionExecutionAuthorization, REVIEW_START_ACTION_ID_V1)
        ? params.installedCredentials : undefined;
      const captured = scoped ? undefined : await readAcpCatalogSnapshot(context.signal,
        ownReviewCredentials ? { operation: null, credentials: ownReviewCredentials } : undefined);
      const selectedMachineId = machineId ?? params.localMachineId;
      const { resolveCliEngineRegistry } = await import('@/agent/runtime/registry/engineRegistry');
      const registry = await resolveCliEngineRegistry();
      const profileCatalog = await registry.resolveExecutionRunProfileCatalog();
      const inventory = await (await import('./buildReviewEngineInventoryItemsLazy')).buildReviewEngineInventoryItemsLazy({
        includeDisabled,
        engineIds,
        includeNarrationCapabilities,
        requireNativeStartReadiness,
        scope,
        profileSelections,
        accountSettings: captured?.account.settings,
        acpCatalogSnapshot: captured?.catalog,
        registrySnapshot: registry.contributions,
        profileCatalog,
        ...(captured && selectedMachineId && params.getReviewReadinessDeps ? {
          readReadiness: targets => readAgentTargetReadinessV1(params.getReviewReadinessDeps!(captured.catalog), selectedMachineId,
            targets.map(target => parseBackendTargetKeyV2(target)), context),
        } : {}),
      });
      const executionRunProfiles = includeExecutionRunProfiles
        ? (await import('@/agent/executionRuns/profiles/projectExecutionRunProfileDescriptors'))
          .projectExecutionRunProfileDescriptors(profileCatalog, sessionId)
        : undefined;
      await captured?.assertCurrent();
      return { sessionId, ...inventory, ...(executionRunProfiles ? { executionRunProfiles } : {}) };
    },
    agentsBackendsList: async (args, context, onAcpCatalog) => {
      const account = resolveInventoryAccount(context);
      const { credentials, withheld } = account;
      const heldCatalog = credentials?.heldWorkflowRun
        ? (await import('../workflowMaterializationHost')).readAdmittedWorkflowAcpCatalog(credentials) : undefined;
      const captured = heldCatalog || withheld ? undefined : await readAcpCatalogSnapshot(context?.signal, account);
      const agentCatalogSnapshot = params.getSessionRoleContext?.().readAgentCatalogSnapshot?.()
        ?? await (await import('@/agent/catalog/snapshot')).readAdmittedAgentCatalogSnapshotForRequest();
      const items = await (await import('./buildAgentBackendInventoryItemsLazy')).buildAgentBackendInventoryItemsLazy({
        limit: args.limit,
        includeDisabled: (args as { includeDisabled?: boolean }).includeDisabled === true,
        sessionCreateOnly: args.sessionCreateOnly,
        accountSettings: captured?.account.settings,
        acpCatalogSnapshot: heldCatalog ?? captured?.catalog,
        agentCatalogSnapshot,
      });
      const accountSettings = captured?.account.settings;
      const admittedPool = context?.sessionCreationDefaults?.multiProviderPool;
      const usesDefaultPool = admittedPool !== undefined ? admittedPool !== null
        : accountSettings !== undefined && resolveSessionSpawnMultiProviderPool({
          settings: accountSettings, authoredProviderBinding: false,
        }).kind === 'pool';
      const installedDefault = usesDefaultPool ? undefined : readDefaultSessionAgentTarget(agentCatalogSnapshot);
      const admittedDefaults = context?.sessionCreationDefaults?.context;
      // A Project can name its own default Agent.
      const projectDefault = !usesDefaultPool && admittedDefaults ? projectManagedSessionDefaultsLayers({
        ...admittedDefaults, agentTargetKey: installedDefault ? buildBackendTargetKeyV2(installedDefault) : '',
      }).agentTarget.value : undefined;
      const defaultAgentTarget = projectDefault ?? installedDefault;
      const defaultTargetKey = defaultAgentTarget ? buildBackendTargetKeyV2(defaultAgentTarget) : undefined;
      const listedEnabledDefaultTargetKey = defaultTargetKey && items.some(item => item.targetKey === defaultTargetKey && item.enabled)
        ? defaultTargetKey : undefined;
      await captured?.assertCurrent();
      onAcpCatalog?.(heldCatalog ?? captured?.catalog ?? null);
      return { items, ...(listedEnabledDefaultTargetKey ? { defaultTargetKey: listedEnabledDefaultTargetKey } : {}) };
    },
    agentsConnectedDefaultRoutesRead: async ({ machineId, agentIds, signal }, context) => {
      const { operation, credentials, requesterAccount, withheld } = resolveInventoryAccount(machineId ? context : undefined);
      if (withheld || operation?.accountMaterialWithheld) {
        return Object.fromEntries(agentIds.map(agentId => [agentId, 'unavailable'] as const));
      }
      if (!credentials || !requesterAccount && !await readAccountSettings(operation)) return {};
      const { readAgentConnectedDefaultRoutes } = await import('@/session/services/agentConnectedDefaultRoutes');
      const { createSpawnConnectedServicesTeamResourceCatalogResolver } = await import('@/session/services/spawnConnectedServicesDefaults');
      const serverId = context.serverId ?? params.serverId ?? configuration.activeServerId;
      const serverHttpBaseUrl = operation?.serverHttpBaseUrl ?? acpServerHttpBaseUrl;
      const accountId = machineId ? readAccountIdFromToken(credentials.token) : null;
      const homeDomainAction = accountId ? (await import('@/session/creation/readSessionStartConnectedServiceFacts')).bindSessionConnectedCredentialHome({
        credentials, serverId, serverHttpBaseUrl, serverIdentityId: params.serverIdentityId, context,
        openedRequester: Boolean(requesterAccount),
        ...(operation ? { isCredentialCurrent: () => operation.isCurrent(signal) } : {}),
      }) : undefined;
      const resolveTeamCredentialResourceCatalog = homeDomainAction && accountId ? createSpawnConnectedServicesTeamResourceCatalogResolver({
        serverId, accountId, executionMachineId: machineId, homeDomainAction,
      }) : undefined;
      const authorizeRequest = !requesterAccount && params.authorizeConnectedAccountRequest
        ? (request: Parameters<NonNullable<typeof params.authorizeConnectedAccountRequest>>[1]) =>
          params.authorizeConnectedAccountRequest!(context, request)
        : undefined;
      const { dispositions } = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => readAgentConnectedDefaultRoutes({
        agentIds, credentials, operationContext: operation, authorizeRequest, resolveTeamCredentialResourceCatalog, signal,
      }));
      return Object.fromEntries([...dispositions].map(([agentId, disposition]) => [agentId, disposition.kind]));
    },
    agentsModelsList: async (args, context) => {
      // Admitted requester custody reads the requester's own launch credential
      // metadata, as Session launch does. Without it, reads stay signed under
      // this root, which Home limits to the default-auth purposes row.
      const requester = readRequesterAccountActionContext(context?.externalActionExecutionAuthorization)?.savedSecretOperationContext;
      const readCatalogSettings = () => readAccountSettings(requester);
      const catalogInput = () => {
        const callMachineAction = params.callMachineAction;
        const callCatalogMachineAction: Parameters<typeof createCliSettingsCatalogServices>[0]['callMachineAction'] =
          callMachineAction ? request => callMachineAction({ ...request, context }) : undefined;
        if (requester) {
          return { credentials: requester.credentials, savedSecretOperationContext: requester,
            serverHttpBaseUrl: requester.serverHttpBaseUrl, machineId: args.machineId,
            serverId: args.serverId ?? params.serverId, signal: args.signal, callMachineAction: callCatalogMachineAction };
        }
        const homeDomainAction = params.readHomeDomainAction?.();
        return {
          credentials: params.savedSecretOperationContext?.credentials ?? params.credentials,
          savedSecretOperationContext: params.savedSecretOperationContext,
          serverHttpBaseUrl: acpServerHttpBaseUrl,
          authorizeConnectedAccountRequest: params.authorizeConnectedAccountRequest
            ? (request: Parameters<NonNullable<typeof params.authorizeConnectedAccountRequest>>[1]) =>
                params.authorizeConnectedAccountRequest!(context, request) : undefined,
          machineId: args.machineId,
          callMachineAction: callCatalogMachineAction,
          ...(homeDomainAction ? { homeDomainAction: ((request) => homeDomainAction({ ...request, context: {
            ...request.context, ...context,
          } })) satisfies NonNullable<ActionExecutorDeps['homeDomainAction']> } : {}),
          serverId: args.serverId ?? params.serverId,
          signal: args.signal,
        };
      };
      if (args.purpose === 'llm_task_runner') {
        if (!args.task || !args.machineId || args.machineId !== params.localMachineId) return { items: [], source: 'unavailable' };
        const { resolveLlmTaskRunnerOnThisMachine, readLlmTaskRunnerCandidatesOnThisMachine } = await import('@/agent/executionRuns/tasks/llmTaskRunner');
        const { projectLlmTaskRunnerResolutionWireV1 } = await import('@happier-dev/protocol/llm/tasks/llmTaskRunnerSelection');
        // Exactly the read a task run makes on this machine, so "Auto — currently X" is what runs.
        const resolution = await resolveLlmTaskRunnerOnThisMachine({ task: args.task, choice: args.choice,
          ...(args.sessionAgentTargetKey ? { sessionAgentTargetKey: args.sessionAgentTargetKey } : {}),
          readCandidates: async () => {
            const settings = await readCatalogSettings();
            return settings ? readLlmTaskRunnerCandidatesOnThisMachine(catalogInput(), settings) : { candidates: [], unavailableAgents: [] };
          }, ...(args.signal ? { signal: args.signal } : {}) });
        return { items: [], llmTaskRunner: projectLlmTaskRunnerResolutionWireV1(resolution) };
      }
      if (args.purpose === 'scm_diff_summary') {
        if (!args.machineId || args.machineId !== params.localMachineId) return { items: [], source: 'unavailable' };
        const settings = await readCatalogSettings();
        if (!settings) return { items: [], source: 'unavailable' };
        const { createCliSettingsCatalogServices } = await import("../settingsCatalogServices");
        const services = createCliSettingsCatalogServices(catalogInput());
        const catalog = await services.readScmDiffSummaryCatalog!(settings,
          args.modelSelector ? encodeScmDiffSummaryModelOverride(args.modelSelector) : readScmDiffSummaryRunnerCatalogId(readScmDiffSummaryRunnerChoice(settings)),
          { includeConfigured: true, discoveryTargetKey: args.discoveryTargetKey });
        const current = await readCatalogSettings();
        if (!catalog || !current || !catalog.isCurrent(current) || !await services.isCurrent()) return { items: [], source: 'unavailable' };
        return { items: [], scmDiffSummaryCatalog: ScmDiffSummaryModelCatalogObservationV1Schema.parse({ profiles: catalog.profiles,
          automaticProfiles: catalog.automaticProfiles, discoveryTargetKeys: catalog.discoveryTargetKeys,
          ...(catalog.unavailableReason ? { unavailableReason: catalog.unavailableReason } : {}),
          ...(catalog.unavailableTargets?.length ? { unavailableTargets: catalog.unavailableTargets } : {}),
          ...(catalog.probeFailures?.length ? { probeFailures: catalog.probeFailures } : {}) }) };
      }
      const agentId = args.agentId;
      const backendTargetKey = typeof (args as { backendTargetKey?: unknown }).backendTargetKey === 'string'
        ? (args as { backendTargetKey?: string }).backendTargetKey?.trim() ?? ''
        : '';
      const normalizedAgentId = String(agentId ?? '').trim();
      const backendTarget = backendTargetKey
        ? (() => {
            try {
              return readBackendTargetRefV2(backendTargetKey);
            } catch {
              return null;
            }
          })()
        : null;
      const usesConfiguredCompatBackend = backendTarget?.sourceKind === 'configured' || Boolean(backendTarget?.configuredBackendId);
      const usesMachineProbe = Boolean(args.machineId);
      const local = usesMachineProbe ? null : await readLocalInventoryAccount(context, usesConfiguredCompatBackend, args.signal);
      const sessionId = readCliActionBoundSessionId(params.sessionId)
        ?? readCliActionBoundSessionId(context?.defaultSessionId ?? '');
      const sessionMetadata = !usesMachineProbe && sessionId
        ? await readSessionMetadataForId(sessionId, context?.signal, sessionId === params.sessionId) : null;
      const modelState = readSessionModelCatalogV1(sessionMetadata);
      const sessionModels = modelState && (
          (normalizedAgentId && areSameAgentRoutingIdentity(modelState.agentId, normalizedAgentId))
          || (usesConfiguredCompatBackend && (
            areSameAgentRoutingIdentity(modelState.agentId, 'customAcp')
            || isLegacyConfiguredAcpFlavorCarrier(modelState.agentId)
          ))
      ) ? modelState.availableModels : null;
      const metadataItems = sessionModels
        ? modelInventoryItemsFromSessionModels(sessionModels)
        : [{ id: 'default', label: 'Default' }];

      const probeResult = !local ? await (async (): Promise<ProbedAgentModelsResult | ActionExecuteFailure | null> => {
        // Configured targets have no public runtime id. Match the native
        // observation using the same probe identity as the local catalog path.
        const probeAgentId = await resolveProbeAgentId({ agentId: normalizedAgentId, backendTarget });
        if (!probeAgentId) return null;
        const unavailable: ProbedAgentModelsResult = {
          agentId: probeAgentId, availableModels: [], supportsFreeform: false, source: 'unavailable',
        };
        const observation = await probeMachineInventory({ args, context, agentId: probeAgentId, backendTarget,
          method: 'probeModels', schema: AgentModelsProbeObservationSchema });
        if (!observation) return unavailable;
        if ('ok' in observation) return observation;
        return { ...observation, agentId: probeAgentId, source: observation.source ?? 'dynamic' };
      })() : await probeActionModelsBestEffort({
        args,
        agentId: normalizedAgentId,
        backendTarget,
        rawSession: sessionId === params.sessionId ? await readCurrentSessionWorkspace() : sessionMetadata ?? null,
        account: local.probe,
      });
      if (probeResult && 'ok' in probeResult) return probeResult;
      await local?.assertCurrent?.();
      const probedItems = probeResult
        ? modelInventoryItemsFromProbeResult(probeResult)
        : null;
      const shouldUseProbeResult = Boolean(
        probeResult && probedItems && (usesMachineProbe || usesConfiguredCompatBackend || probeResult.source === 'dynamic' || !sessionModels),
      );
      const resolvedItems = shouldUseProbeResult && probedItems
        ? probedItems
        : usesConfiguredCompatBackend ? [] : metadataItems;
      const dedupedItems = resolvedItems.filter((entry): entry is NonNullable<typeof entry> => Boolean(entry))
        .filter((entry, index, all) => all.findIndex((candidate) => candidate.id === entry.id) === index);
      let providerProjection: Extract<DaemonProviderModelProjectionResponseV1, { status: 'success' }> | null = null;
      if (args.includeProviderProjection && args.machineId && backendTargetKey && params.callMachineAction) {
        try {
          const projection = DaemonProviderModelProjectionResponseV1Schema.safeParse(await params.callMachineAction({
            machineId: args.machineId,
            ...(args.serverId ? { serverId: args.serverId } : {}),
            method: RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION,
            request: { machineId: args.machineId, agentTargetKey: backendTargetKey, mode: 'picker' },
            ...(args.signal ? { signal: args.signal } : {}),
          }));
          if (projection.success && projection.data.status === 'success'
            && projection.data.agentTargetKey === backendTargetKey) providerProjection = projection.data;
        } catch {
          // Native choices remain usable when the exact Provider producer is unavailable.
        }
      }
      await local?.assertCurrent?.();
      return projectAgentModelInventoryLimit({
        ...(normalizedAgentId ? { agentId: normalizedAgentId } : {}),
        items: dedupedItems,
        supportsFreeform: shouldUseProbeResult && probeResult ? probeResult.supportsFreeform : false,
        source: shouldUseProbeResult && probeResult
          ? probeResult.source
          : usesConfiguredCompatBackend ? 'unavailable' : sessionModels ? 'session_metadata' : 'static',
        ...(args.includeProviderProjection ? { providerProjection } : {}),
        ...(args.probe && probeResult ? { probeObservation: AgentModelsProbeObservationSchema.parse(probeResult) } : {}),
      }, args.limit);
    },
    agentsSessionModesList: async (args, context?: ActionExecutorContext) => {
      const normalizedAgentId = normalizeStringValue((args as { agentId?: unknown }).agentId);
      const backendTargetKey = readBackendTargetKey(args as { backendTargetKey?: unknown });
      const backendTarget = readBackendTargetFromKey(backendTargetKey);
      const usesMachineProbe = Boolean(args.machineId);
      const local = usesMachineProbe ? null : await readLocalInventoryAccount(context,
        backendTarget?.sourceKind === 'configured' || Boolean(backendTarget?.configuredBackendId));
      const probeAgentId = await resolveProbeAgentId({ agentId: normalizedAgentId, backendTarget });
      if (!probeAgentId) return { items: [], source: 'unavailable' };
      const probeResult = !local
        ? await probeMachineInventory({ args, context, agentId: probeAgentId, backendTarget,
          method: 'probeModes', schema: AgentSessionModesProbeObservationSchema })
        : await probeActionModesBestEffort({
          args,
          probeAgentId,
          backendTarget,
          rawSession: await readCurrentSessionWorkspace(),
          account: local.probe,
        });
      if (probeResult && 'ok' in probeResult) return probeResult;
      await local?.assertCurrent?.();
      const probedItems = probeResult ? modeInventoryItemsFromProbeResult(probeResult) : [];
      return {
        ...(normalizedAgentId ? { agentId: normalizedAgentId } : {}),
        items: limitItems(dedupeById(probedItems), args.limit),
        source: probeResult?.source ?? 'unavailable',
        ...(args.probe && probeResult ? { probeObservation: AgentSessionModesProbeObservationSchema.parse(probeResult) } : {}),
      };
    },
    agentsConfigOptionsList: async (args, context) => {
      const normalizedAgentId = normalizeStringValue((args as { agentId?: unknown }).agentId);
      const backendTargetKey = readBackendTargetKey(args as { backendTargetKey?: unknown });
      const backendTarget = readBackendTargetFromKey(backendTargetKey);
      const usesMachineProbe = Boolean(args.machineId);
      const local = usesMachineProbe ? null : await readLocalInventoryAccount(context,
        backendTarget?.sourceKind === 'configured' || Boolean(backendTarget?.configuredBackendId), args.signal);
      const probeAgentId = await resolveProbeAgentId({ agentId: normalizedAgentId, backendTarget });
      if (usesMachineProbe && !probeAgentId) return { items: [], source: 'unavailable' };
      const localProbe = local && {
        agentId: normalizedAgentId,
        backendTarget,
        rawSession: await readCurrentSessionWorkspace(),
        account: local.probe,
      };
      const probeResult = !localProbe
        ? await probeMachineInventory({ args, context, agentId: probeAgentId, backendTarget,
          method: 'probeConfigOptions', schema: AgentConfigOptionsProbeObservationSchema })
        : await probeActionConfigOptionsBestEffort({ ...localProbe, args });
      if (probeResult && 'ok' in probeResult) return probeResult;
      // Model-scoped controls belong to the selected model's existing native
      // catalog, not the session-wide config probe. Do not combine choices
      // across models or expose their current selections in this public read.
      const modelResult = !args.modelId ? null : !localProbe
        ? await probeMachineInventory({ args, context, agentId: probeAgentId, backendTarget,
          method: 'probeModels', schema: AgentModelsProbeObservationSchema })
        : await probeActionModelsBestEffort({ ...localProbe, args });
      if (modelResult && 'ok' in modelResult) return modelResult;
      await local?.assertCurrent?.();
      const { items, source } = projectProbedConfigOptionDefinitions({
        configOptions: probeResult?.configOptions ?? [],
        source: probeResult?.source ?? 'unavailable',
        modelId: args.modelId,
        models: modelResult,
      });
      return {
        ...(normalizedAgentId ? { agentId: normalizedAgentId } : {}),
        items: limitItems(items, args.limit),
        source,
        ...(args.probe && probeResult ? { probeObservation: AgentConfigOptionsProbeObservationSchema.parse(probeResult) } : {}),
      };
    },
    spawnProfilesList: async (args) => {
      const accountSettings = await readAccountSettings();
      const credentials = params.savedSecretOperationContext?.credentials ?? params.credentials;
      const [{ projectProfilesListForActions }, { readAccountLaunchProfiles, readProfilesFromAccountSettings }] = await Promise.all([import("@/settings/profiles/profileListProjection"), import("@/settings/profiles/readProfilesFromAccountSettings")]);
      const profileSnapshot = accountSettings && credentials
        ? await readAccountLaunchProfiles(accountSettings, credentials, undefined, undefined, params.savedSecretOperationContext)
        : accountSettings ? readProfilesFromAccountSettings(accountSettings)
        : readProfilesFromAccountSettings({});
      // Filter, order, bound and completeness all come from the Protocol-owned
      // projection, so which host answered cannot change what a caller reads —
      // and a bounded answer says so rather than looking like a complete one.
      return projectProfilesListForActions(profileSnapshot.visibleProfiles, {
        agentId: normalizeStringValue((args as { agentId?: unknown }).agentId),
        ...(args.backendTargetKey === undefined ? {} : { backendTargetKey: args.backendTargetKey }),
        limit: (args as { limit?: unknown }).limit,
        unreadableCount: profileSnapshot.opaqueProfiles.length,
        available: accountSettings !== null,
      });
    },
    spawnConnectedServicesList: async (args, context, selectedAgent?: SessionCreationAgentConnectedAccounts) => {
      const normalizedAgentId = normalizeStringValue((args as { agentId?: unknown }).agentId);
      const [{ applyProjectedCredentialKindRestrictions }, { resolveSpawnConnectedServicesDefaults }, { readActiveConnectedAccountCatalog }, { fetchAccountProfile }, { resolveCatalogAgentConnectedAccountServiceIds }] = await Promise.all([import("@happier-dev/agents"), import("@/session/services/spawnConnectedServicesDefaults"), import("@/settings/connectedAccounts/hydrateConnectedAccountCatalog"), import("@/api/accountProfile"), import("@/agent/catalog/registry")]);
      const supportedServiceIds = selectedAgent?.connectedAccountServiceIds ?? resolveCatalogAgentConnectedAccountServiceIds(normalizedAgentId);
      if (supportedServiceIds.length === 0) {
        return { ...(normalizedAgentId ? { agentId: normalizedAgentId } : {}), supportedServiceIds: [], items: [] };
      }
      const agentId = normalizedAgentId;
      const authorization = context?.externalActionExecutionAuthorization;
      const requester = readRequesterAccountActionContext(authorization);
      const authorize = params.authorizeConnectedAccountRequest;
      const authorizeRequest = authorize ? (request: Readonly<{ method: string; path: string; body?: unknown }>) =>
        authorize(context, request) : undefined;
      const sessionAgent = context?.surface === 'agent' && context.actionCaller?.kind === 'session';
      if (sessionAgent && authorization?.binding.actionId === ACTION_OPTIONS_RESOLVE_ACTION_ID_V1) {
        throw createActionExecuteFailureError({ ok: false, errorCode: 'client_required',
          error: `Use ${SESSION_SPAWN_CONNECTED_SERVICES_LIST_ACTION_ID_V1} with includeDefaults: false to list the requester's accounts and pools.` });
      }
      if (authorization ? !authorizeRequest : isFromAnotherPersonV1(context?.actionRequestAttributionV1, installedAccountId)) {
        throw createActionExecuteFailureError({ ok: false, errorCode: 'client_required',
          error: 'This computer cannot sign the account list for the requester. Open Connected Accounts in the App.' });
      }
      const includeDefaults = args.includeDefaults !== false;
      const availableCredentials = params.savedSecretOperationContext?.credentials ?? params.credentials;
      const custody = availableCredentials && (!authorization || requester?.savedSecretOperationContext && requester.accountSettingsContext)
        ? resolveRequesterSavedSecretActionCustody({ credentials: availableCredentials, authorization,
          operationContext: params.savedSecretOperationContext })
        : undefined;
      if (!custody && includeDefaults) {
        throw createActionExecuteFailureError({ ok: false, errorCode: 'connected_services_default_unavailable',
          error: 'Account defaults cannot be read here. Ask for the accounts and pools with includeDefaults: false.' });
      }
      if (!authorization && !custody) {
        throw createActionExecuteFailureError({ ok: false, errorCode: 'client_required',
          error: 'The account list needs a signed-in requester. Open Connected Accounts in the App.' });
      }
      const operationContext = custody?.operation;
      const storeInput = custody ? { credentials: custody.credentials, operationContext, signal: context?.signal, authorizeRequest } : undefined;
      const serverHttpBaseUrl = authorization ? params.serverHttpBaseUrl ?? acpServerHttpBaseUrl : acpServerHttpBaseUrl;
      const store = storeInput ? await runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
        const { createCliConnectedAccountCatalogStore } = await import("@/settings/connectedAccounts/connectedAccountCatalogStore");
        return createCliConnectedAccountCatalogStore(storeInput);
      }) : undefined;
      const assertCurrent = async () => {
        store?.assertCurrent();
        if (operationContext && !await operationContext.isCurrent()) {
          const { ConnectedServicesDefaultUnavailableError } = await import("@/session/services/spawnConnectedServicesDefaults");
          throw new ConnectedServicesDefaultUnavailableError('connected_account_purpose_catalog_unavailable');
        }
        store?.assertCurrent();
      };
      await assertCurrent();
      const inventoryHome = store?.serverHttpBaseUrl ?? serverHttpBaseUrl;
      const purposeCatalog = includeDefaults && storeInput ? await runWithServerHttpBaseUrl(inventoryHome, () => readActiveConnectedAccountCatalog({
        ...storeInput, key: 'purposes',
      })) : null;
      await assertCurrent();
      if (purposeCatalog && (purposeCatalog.status !== 'ready' || purposeCatalog.record.key !== 'purposes')) {
        const { ConnectedServicesDefaultUnavailableError } = await import("@/session/services/spawnConnectedServicesDefaults");
        throw new ConnectedServicesDefaultUnavailableError('connected_account_purpose_catalog_unavailable', 'purpose_binding',
          purposeCatalog.status === 'unavailable' ? purposeCatalog.reason : undefined);
      }
      const accountProfile = await runWithServerHttpBaseUrl(inventoryHome, () => fetchAccountProfile({
        projection: 'connected-accounts', token: authorization ? '' : custody?.credentials.token ?? '',
        signal: context?.signal, authorizeRequest,
      })).catch((error: unknown) => {
        context?.signal?.throwIfAborted();
        const remedy = 'Open Connected Accounts in the App or retry when Home is reachable.';
        if (error instanceof SignedHomeAuthorizationHttpError) {
          throw createActionExecuteFailureError({ ...error.failure, error: `${error.failure.error} ${remedy}` });
        }
        const failure = parseActionExecuteFailure(error);
        if (failure) throw createActionExecuteFailureError({ ...failure, error: `${failure.error} ${remedy}` });
        const homeRefusal = readHomeRefusalCode(error);
        if (homeRefusal) {
          throw createActionExecuteFailureError({ ok: false, errorCode: homeRefusal,
            error: `Home refused the connected accounts list (${homeRefusal}). ${remedy}` });
        }
        if (error instanceof HttpStatusError && (error.response.status === 401 || error.response.status === 403)) {
          throw createActionExecuteFailureError({ ok: false, errorCode: 'not_authenticated',
            error: 'Home could not sign in the requester. Open Connected Accounts in the App.' });
        }
        throw createActionExecuteFailureError({ ok: false, errorCode: 'action_failed',
          error: `Home did not return the connected accounts list. ${remedy}` });
      });
      await assertCurrent();
      const accountSettings = includeDefaults
        ? operationContext ? operationContext.readSnapshot()?.settings ?? null : await readAccountSettings()
        : null;
      await assertCurrent();
      // Names are optional. A signed profile read does not need custody of the requester's private records.
      const labelsByKey = storeInput ? await loadConnectedAccountLabels({ ...storeInput, serverHttpBaseUrl: inventoryHome }) : null;
      await assertCurrent();
      const supported = new Set<string>(supportedServiceIds);
      const profileOptionsByServiceId = (accountProfile?.connectedAccountsV4 ?? []).reduce<
        Record<string, AccountProfile['connectedAccountsV4']>
      >((byServiceId, account) => {
        const serviceId = buildQualifiedPluginContributionKey(account.ref.service);
        if (!supported.has(serviceId)) return byServiceId;
        (byServiceId[serviceId] ??= []).push(account);
        return byServiceId;
      }, {});
      const { readCurrentContributionRegistry } = await import('@/agent/catalog/snapshot');
      const registry = readCurrentContributionRegistry();
      const names = nameConnectedAccounts({ accounts: Object.values(profileOptionsByServiceId).flat(), labelsByKey, audience: 'conversation',
        resolveServiceTitle: (service) => {
          const title = registry.connectedAccountDescriptorsById?.get(buildQualifiedPluginContributionKey(service))?.definition.title;
          return typeof title === 'string' ? title : title?.fallback;
        } });
      const declaration = selectedAgent?.projectedConnectedAccounts === undefined ? registry.agentDefinitionsById.get(agentId) : undefined;
      const connectedAccounts = selectedAgent?.projectedConnectedAccounts ?? (declaration
        ? (await import('@/plugins/projection/registry/projection/v2')).projectAgentConnectedAccounts(declaration) : []);
      const normalizedProfileOptionsByServiceId = applyProjectedCredentialKindRestrictions({ connectedAccounts, optionsByServiceId: Object.fromEntries(
        Object.entries(profileOptionsByServiceId).map(([serviceId, accounts]) => [
          serviceId,
          (accounts ?? []).map((account) => {
            const name = names.get(connectedEntitySubjectKeyV1({ kind: 'account', account: account.ref }));
            return {
              profileId: account.ref.accountId,
              status: account.status,
              kind: account.kind ?? null,
              label: name?.inlineLabel ?? name?.primaryLabel ?? null,
            };
          }),
        ]),
      ) });
      const groupOptionsByServiceId = Object.fromEntries(
        supportedServiceIds.map((serviceId) => [
          serviceId,
          (accountProfile?.connectedAccountGroupsV4 ?? [])
            .filter((group) => buildQualifiedPluginContributionKey(group.ref.service) === serviceId)
            .map((group) => ({
              groupId: group.ref.groupId,
              label: readConversationConnectedAccountLabel(labelsByKey?.[connectedEntitySubjectKeyV1({ kind: 'group', ...group.ref })])
                ?? readConversationConnectedAccountLabel(group.displayName) ?? group.ref.groupId,
              value: `${serviceId}:group:${group.ref.groupId}`,
              activeProfileId: group.activeConnectedAccountId,
              memberProfileIds: group.members
                .flatMap((member) => member.enabled && isOwnedQualifiedConnectedAccountGroupMemberV4(member) ? [member.connectedAccountId] : []),
              generation: group.generation,
              enabledMemberCount: group.members.filter((member) => member.enabled).length,
              autoSwitch: group.policy.autoSwitch,
              status: group.members.some((member) => member.enabled) ? 'ready' : 'needs_members',
            })),
        ]),
      );
      const defaultBindings = purposeCatalog ? resolveSpawnConnectedServicesDefaults({
        accountSettings,
        agentId,
        purposeCatalog,
      }) : null;
      const includeUnavailable = (args as { includeUnavailable?: unknown }).includeUnavailable === true;
      const profileItems = Object.entries(normalizedProfileOptionsByServiceId).flatMap(([serviceId, options]) => (
        options
          .filter((option) => includeUnavailable || option.status === 'connected')
          .map((option) => ({
            value: `${serviceId}:profile:${option.profileId}`,
            label: option.label,
          }))
      ));
      return {
        agentId,
        supportedServiceIds,
        profileOptionsByServiceId: normalizedProfileOptionsByServiceId,
        groupOptionsByServiceId,
        ...(defaultBindings ? { defaultBindings } : {}),
        items: profileItems,
      };
    },
    spawnMcpServersPreview: async (args, context) => {
      context?.signal?.throwIfAborted();
      const agentId = normalizeStringValue((args as { agentId?: unknown }).agentId);
      const machineId = normalizeStringValue((args as { machineId?: unknown }).machineId)
        || await readCurrentSessionValue('machineId')
        || '';
      const directory = readWorkspacePathSpellingV1(args.directory)
        || await readCurrentSessionValue('path')
        || sessionWorkingDirectory();
      if (!params.callMachineAction) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:sessions.spawn.mcp_servers.preview', items: [], preview: null };
      const { projectSpawnMcpServersPreviewInventory, refuseSpawnMcpServersPreview } = await import("@happier-dev/session-core/state");
      if (!machineId || !agentId) return refuseSpawnMcpServersPreview(machineId ? 'agent' : 'machine');
      return projectSpawnMcpServersPreviewInventory(await params.callMachineAction({ machineId, serverId: context?.serverId ?? params.serverId,
        method: RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW, request: { machineId, directory, agentId,
          ...((args as { selection?: unknown }).selection !== undefined ? { selection: args.selection } : {}) },
        context, effectActionId: 'sessions.spawn.mcp_servers.preview', timeoutMs: null, signal: context?.signal }), args.limit);
    },
    sessionModesList: async ({ sessionId }) => {
      const { readSessionModeActionInventory } = await import('./sessionControlStateReaders');
      return readSessionModeActionInventory(sessionId, await readSessionMetadataForId(sessionId));
    },
  } satisfies Pick<
  ActionExecutorDeps,
  | 'pathsListRecent'
  | 'machinesList'
  | 'machineDetail'
  | 'deploymentSuggestionTargets'
  | 'deploymentSuggestionForges'
  | 'machineRecipesRead'
  | 'serversList'
  | 'reviewEnginesList'
  | 'agentsBackendsList'
  | 'agentsConnectedDefaultRoutesRead'
  | 'readAccountAcpCatalog'
  | 'agentsModelsList'
  | 'sessionModesList'
  | 'agentsConfigOptionsList'
  | 'agentsSessionModesList'
  | 'spawnProfilesList'
  | 'spawnConnectedServicesList'
  | 'spawnMcpServersPreview'
> & Required<Pick<ActionExecutorDeps, 'readAccountAcpCatalog' | 'agentsModelsList' | 'machinesList' | 'spawnConnectedServicesList'>>;
}
