import { raceWithAbort } from '@happier-dev/cli-common/plugins/http';
import { formatMcpToolWireNameV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
import { areSameAgentRoutingIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { RequestMeta } from "@/mcp/sdk/server";
import { isPluginError, readPluginErrorRequestIdV1 } from '@happier-dev/cli-common/plugins/errors';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { createExecutionRunCodedError } from '@/agent/runtime/bridges/executionRun/errors';
import { selectRequesterMcpEnvironment } from './requesterMcpEnvironment';
import { fetchServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { buildScopedProcessEnv, stripUnsetEnvironmentVariables } from '@/utils/processEnv/buildScopedProcessEnv';
import { isSessionAccountWithheld } from '@/agent/runtime/lifecycle/withheldSessionAccount';
import type { McpServerConfig } from '@/agent';
import type { AgentLaunchSelectedMaterial } from '@/daemon/agentIsolation/agentLaunchFrame';
import { sessionMcpAgentLaunchContextFile } from '@/daemon/agentIsolation/agentLaunchMaterials';
import type { AdmittedMcpStdioRuntime, PrepareMcpStdioTransport } from './supervisedStdioTransport';
import { SESSION_MCP_CONTEXT_FILE_ENV } from './sessionMcpLocalTransport';
import { resolveSessionAgentMcpContextFile } from '@/subprocess/supervision/sessionTargetRelay';
import type { createSessionMcpCustomToolsBridge, ManagedSessionMcpToolsBridge, SessionMcpCustomToolsBridge, SessionCustomMcpServer } from './sessionMcpToolsBridge';
import { isExposedCustomMcpTool } from '@/agent/tools/happierTools/customMcp/listResolvedCustomHappierTools';
import { createSessionCustomMcpClientPool } from '@/agent/tools/happierTools/customMcp/sessionCustomMcpClientPool';
import { readServerEnabledBit } from '@happier-dev/protocol/features/serverEnabledBit';
import { SESSION_MCP_ADMITTED_TURN_META_KEY, SESSION_MCP_APPROVAL_SETTINGS_META_KEY, supportsSessionMcpLocalTransport } from './sessionMcpLocalContext';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { isOwnMcpToolCall, McpToolApprovalSettingsSchema, readCatalogApprovalSettings } from './resolveMcpToolIdentity';
import { createMcpPermissionChoices } from './mcpPermissionChoices';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { MCP_APP_ORIGIN_UNAVAILABLE_CODE_V1, McpAppResourceReadInputV1Schema, McpAppToolCallInputV1Schema } from '@happier-dev/protocol/mcp/apps/mcpAppSessionV1';
import type { SessionMcpLocalContext, SessionMcpLocalTransportOptions } from './sessionMcpLocalTransport';
import type { ProcessEnvInput } from '@/utils/processEnv/buildScopedProcessEnv';
import { createHappierMcpBridge, resolveHappierMcpServerConfig } from '@/agent/runtime/createHappierMcpBridge';
import type { ExecutionRunOccurrenceWitnessV1 } from '@/agent/runtime/bridges/executionRun/runOccurrenceWitness';
import type { AgentInvocationTurnAdmissionWitness } from '@/plugins/runtime/invocation/services/types';
import type { StoredCredentials } from '@/persistence';
import { logger } from '@/ui/logger';
import { isSessionHappierToolsEnabled, readSessionCapabilitySelectionFromMetadataV1 } from '@happier-dev/protocol/reach/sessionCapabilityMetadataV1';
import { SESSION_RUN_PROMPT_READ_ACTION_IDS_V1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import { SessionCapabilityNoticeV1Schema, SESSION_CAPABILITY_NOTICE_LOCAL_ID_PREFIX, SESSION_CAPABILITY_NOTICE_SIDECAR_KEY, type SessionCapabilityNoticeV1 } from '@happier-dev/protocol/sessions/messages/sessionCapabilityNoticeV1';
import type { AccountSettings, ActionExecutorDeps, SessionCapabilitySelectionV1, SessionRunPromptReadActionIdV1 } from '@happier-dev/protocol';
import { readLoadedMcpNativeServerNames, type McpServerIdentity } from './assignMcpWireNames';
import { detectProviderMcpServers } from '../providerDetection/detectProviderMcpServers';
import type { ResolvedSessionMcpServer } from '../runtimeTypes';
import { applyAttachedPluginMcpTransport } from './applyAttachedPluginMcpTransport';
import { projectResolvedMcpServers } from './projectResolvedMcpServers';
import { isMcpPluginItemIdV1, resolveMcpToolLoadingV1, type McpPluginItemV1, type McpServersSettingsV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import type { ReachContextV1 } from '@happier-dev/protocol/reach/resolveReachV1';
import type { DetectedMcpServerV1 } from '@happier-dev/protocol';
import { projectMcpToolLaunchPolicies } from './projectMcpToolLaunchPolicy';
import type { PluginAgentToolsCapabilityV2 } from '@happier-dev/protocol';
import { parseAgentPermissionIntentV1Alias } from '@happier-dev/protocol/runtime/permissionIntentV1';
import type { AgentSessionMcpService, AgentSessionOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';

import { McpServerCatalogUnavailableError, readMcpServersSettingsFromAccountSettings, readMcpServersSettingsForStartup } from '../servers/readMcpServersSettingsFromAccountSettings';
import {
  hasExplicitlyEmptyManagedMcpSelection,
  reprojectSessionCapabilitiesWithNativeServerNames,
  resolveSessionCapabilitiesForDirectory,
} from '../servers/resolveSessionCapabilitiesForDirectory';
import { RemoteMcpAuthenticationRequiredError } from '../bridges/remoteMcpAuthenticationFailure';
import { readAccountSettingsSecretReadCustody } from '@/settings/secrets/settingsSecretsKey';
import { listSelectedMcpSharedSecretReferences, materializeMcpServerConfigRecord } from '../servers/materializeMcpServerConfigRecord';
import { mergeWithBuiltInHappierMcpServer } from '../servers/mergeWithBuiltInHappierMcpServer';
import {
  createSavedSecretMaterializerV1,
  SavedSecretResolutionError,
  type SavedSecretCatalogResourceInputV1,
} from '@/settings/secrets/savedSecretCatalog';
import { refreshSavedSecretCatalogAdmissionForOperation, savedSecretOperationAdmissionStatus } from "@/settings/secrets/hydrateSavedSecretCatalog";
import { acquireSavedSecretMaterializerForOperation, SavedSecretOperationAdmissionError } from "@/settings/secrets/savedSecretCatalogRead";
import { createInvocationSavedSecretOperationContextV1, type SavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
import { normalizeServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken,
  type AccountSettingsSnapshotResolver, type ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

import type { HappyMcpSessionClient } from '../startHappyServer';
import { SessionAttestedContextV1Schema } from '@happier-dev/protocol/sessions/creation/sessionAttestedContextV1';
import type { RuntimeActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import type { AccountExecutionRuntimeRegistryLease as PluginRuntimeRegistryLease } from '@/plugins/runtime/accountExecutionRuntime';
import { randomUUID } from 'node:crypto';
import { createHappierMcpToolNamingResolver } from './projectMcpToolNames';
import type { SavedSecretValueReader } from '@/settings/valueRefs/resolveValueRefPlaintext';
import { readMcpRequestAuthFailureCode, readMcpRequestAuthDiagnosticCode, readMcpRequestAuthFailureDiagnostic, type McpRequestAuthCapability, type McpRequestAuthFailureCode, type OpenDetachedMcpRequestAuth } from './mcpRequestAuth';
import { canonicalMcpOAuthResourceUrlV1 } from '@happier-dev/protocol/mcp/oauth/mcpOAuthResourceV1';
import { readPendingActiveMcpServerCatalogPublication } from '@/settings/mcp/hydrateMcpServerCatalog';
import { assertMcpStdioExecutionSupported, readMcpExecutionSource, refuseMcpExecutionSource, type McpExecutionSource } from './mcpExecutionSource';
import type { RunnerAdmittedFacts } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { projectAgentRuntimeDaemonServiceTurnWitnessV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceTurnWitness';
import type { ProjectSessionDefaultsContextSelectionV1 } from '@happier-dev/protocol/projects/projectSessionDefaultsSelectionV1';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import type { SavedSecretSourceReaderV1 } from '@/plugins/runtime/lifecycle/contributions/targetSecretSources';
import type { HostCurrentSessionUiServices } from '@/agent/runtime/state/currentSessionUiTypes';

/**
 * The exact Session-owned Run whose authority this MCP profile serves.
 *
 * `readCurrentRunOccurrence` projects the bridge's canonical controller entry,
 * deliberately read per request: the built-in Happier server is rebuilt for each
 * MCP call, so a resumed or replaced controller occurrence must stop supplying
 * authority without rebuilding the server.
 */
type AttachedRunManagedMcpScope =
  | Readonly<{ kind: 'withheld' }>
  | Readonly<{ kind: 'prepared'; facts: Extract<RunnerAdmittedFacts, { kind: 'selected_mcp' }> }>
  | Readonly<{ kind: 'requester'; operationContext: SavedSecretOperationContextV1 }>;

export type ExecutionRunMcpBinding = Readonly<{
  retainStartedSession?: HappyMcpSessionClient['retainStartedSession'];
  managedMcp: AttachedRunManagedMcpScope;
  actionInvocation?: import('@happier-dev/protocol/sessions/creation/externalActionRequesterInvocationBaseV1').ExternalActionRequesterInvocationBaseV1;
  runId: string;
  /** Trusted absolute depth from this Run's canonical host manager. */
  workDepth: number;
  /** The Run's working location; the parent Session remains the resource scope. */
  cwd: string;
  /** The Run runtime's own lifetime, not the parent Session's. */
  signal: AbortSignal;
  isCurrent: () => boolean;
  getPermissionMode?: NonNullable<HappyMcpSessionClient['getPermissionMode']>;
  /** This Run's own admitted turn; `null` between turns and once superseded. */
  readActiveTurnAdmissionWitness: () => AgentInvocationTurnAdmissionWitness | null;
  readCurrentRunOccurrence: (runId: string) => ExecutionRunOccurrenceWitnessV1 | null;
}>;

/** Exact attached Run occurrence for OAuth issuance without changing Session tool scope. */
type McpRequestAuthExecutionRunBinding = Readonly<{
  operationContext: SavedSecretOperationContextV1;
  runId: string;
  occurrenceId: string;
  signal: AbortSignal;
  isCurrent: () => boolean;
}>;

function createRunScopedMcpSessionView(
  session: HappyMcpSessionClient,
  run: ExecutionRunMcpBinding,
): HappyMcpSessionClient {
  const readWitness = (): AgentInvocationTurnAdmissionWitness | null => {
    // Currentness is the occurrence owner's answer, never the caller's guess.
    if (!run.readCurrentRunOccurrence(run.runId)) return null;
    const witness = run.readActiveTurnAdmissionWitness();
    return witness ? { ...witness, agentStartCaller: { kind: 'session', sessionId: session.sessionId,
      starterDepth: run.workDepth, turnDepth: run.workDepth } } : null;
  };
  return {
    ...session,
    getRunActionInvocation: () => run.actionInvocation,
    ...(run.retainStartedSession ? { retainStartedSession: run.retainStartedSession } : {}),
    // Class prototype methods are not preserved by object spread. Forward the
    // admitted Session transport's immutable Home binding explicitly so a
    // Run-scoped MCP view cannot fall back to ambient Home configuration.
    getServerBinding: () => session.getServerBinding(),
    ...(session.getCurrentSessionSkillItems
      ? { getCurrentSessionSkillItems: () => session.getCurrentSessionSkillItems!() } : {}),
    ...(session.getSessionRoleContext
      ? { getSessionRoleContext: () => session.getSessionRoleContext!() } : {}),
    ...(session.readRoleSources
      ? { readRoleSources: (...args: Parameters<NonNullable<HappyMcpSessionClient['readRoleSources']>>) => session.readRoleSources!(...args) } : {}),
    getMcpRequestAuthPort: () => session.getMcpRequestAuthPort?.(),
    getPluginMcpPort: () => session.getPluginMcpPort?.() ?? null,
    getSecretSources: () => session.getSecretSources?.() ?? null,
    ...(session.getEphemeralStreamConnectionEpoch
      ? { getEphemeralStreamConnectionEpoch: () => session.getEphemeralStreamConnectionEpoch!() } : {}),
    ...(session.isDaemonPluginCatalogSignalReady
      ? { isDaemonPluginCatalogSignalReady: () => session.isDaemonPluginCatalogSignalReady!() } : {}),
    ...(session.subscribeDaemonPluginCatalogChanges
      ? { subscribeDaemonPluginCatalogChanges: (listener: Parameters<NonNullable<HappyMcpSessionClient['subscribeDaemonPluginCatalogChanges']>>[0]) => session.subscribeDaemonPluginCatalogChanges!(listener) } : {}),
    ...(session.getBackendTarget ? { getBackendTarget: () => session.getBackendTarget!() } : {}),
    ...(session.getMetadataSnapshot ? { getMetadataSnapshot: () => session.getMetadataSnapshot!() } : {}),
    ...(session.getMachineAdmissionTransport
      ? { getMachineAdmissionTransport: () => session.getMachineAdmissionTransport!() }
      : {}),
    ...(session.getServerFeaturesSnapshot
      ? { getServerFeaturesSnapshot: () => session.getServerFeaturesSnapshot!() }
      : {}),
    ...(session.getStoredContentEncryptionContext
      ? { getStoredContentEncryptionContext: () => session.getStoredContentEncryptionContext!() }
      : {}),
    getPermissionMode: () => run.getPermissionMode ? run.getPermissionMode() : session.getPermissionMode?.(),
    getWorkDepth: () => run.workDepth,
    getAgentStartRunCaller: () => {
      const occurrence = run.isCurrent() && !run.signal.aborted ? run.readCurrentRunOccurrence(run.runId) : null;
      return occurrence ? { hostSessionId: session.sessionId, callingRunId: run.runId, callingRunDepth: run.workDepth,
        ...(occurrence.readAppliedChildSelection ? { readAppliedChildSelection: occurrence.readAppliedChildSelection } : {}),
        ...(occurrence.readStartLimits ? { limits: occurrence.readStartLimits() } : {}) } : null;
    },
    getActiveTurnPermissionWitness: () => {
      const witness = readWitness();
      return witness
        ? {
          turnId: witness.turnId,
          workDepth: run.workDepth,
          ...(witness.causalPermissionAuthority
            ? { causalPermissionAuthority: witness.causalPermissionAuthority }
            : {}),
        }
        : null;
    },
    getActiveTurnAdmissionWitness: readWitness,
    // This profile belongs to the Run, not its concurrently active parent turn.
    // Run cancellation already comes from its own lifetime below.
    getHostTurnAbortSignal: () => null,
    getRuntimeLifetimeSignal: () => run.signal,
    getSessionActionConfirmationBinding: () => {
      const occurrence = run.readCurrentRunOccurrence(run.runId);
      const witness = occurrence ? run.readActiveTurnAdmissionWitness() : null;
      if (!occurrence || !witness) return null;
      const { occurrenceId, sidechainId } = occurrence;
      return {
        turnId: witness.turnId,
        lifetimeSignal: run.signal,
        // A superseded occurrence, a retired turn, or a cancelled controller all
        // retire an already issued confirmation without a second decision owner.
        isCurrent: () => {
          const current = run.readCurrentRunOccurrence(run.runId);
          return current?.occurrenceId === occurrenceId
            && run.isCurrent()
            && run.readActiveTurnAdmissionWitness()?.turnId === witness.turnId;
        },
        run: { runId: run.runId, occurrenceId, sidechainId },
      };
    },
    getCurrentSessionLocation: () => ({
      ...(session.getCurrentSessionLocation?.() ?? {}),
      path: run.cwd,
    }),
  };
}

type RunnerMcpServersParams = Readonly<{
  /** Stop the hosted startup while its daemon-owned plugin preparation is pending. */
  startupSignal?: AbortSignal;
  session: HappyMcpSessionClient & Required<Pick<HappyMcpSessionClient, 'enqueueSessionEventCommitted'>>;
  credentials: StoredCredentials;
  /** Account-wide Action authority; explicit null keeps the runtime Session-scoped. */
  accountCredentials?: StoredCredentials | null;
  sessionList?: ActionExecutorDeps['sessionList'];
  sessionRead?: ActionExecutorDeps['sessionRead'];
  accountSettings: AccountSettings | null;
  accountSettingsSnapshot?: ActiveAccountSettingsSnapshot | null;
  /** The existing invocation's Home/Account custody; never borrowed by Session authority. */
  operationContext?: SavedSecretOperationContextV1;
  /** Whether this runtime can retain the private marker for a published Session notice. */
  persistCapabilityNoticeInOwnerMetadata?: boolean;
  /** Exact runtime policy when ambient Account settings are intentionally unavailable. */
  actionsSettingsProvider?: RuntimeActionSettingsProvider;
  /** Exact caller-owned registry lease for daemonless scoped runtimes. */
  pluginRuntimeRegistryLease?: PluginRuntimeRegistryLease;
  pluginMcpRuntimeRegistry?: PluginRuntimeRegistryLease['registry'];
  detectedMcpServers?: readonly DetectedMcpServerV1[];
  mcpPermissionHandler?: Pick<import('@/agent/permissions/providerEnforced/handler').ProviderEnforcedPermissionHandler, 'handleToolCall'>;
  machineId: string;
  directory: string;
  agentId?: string | null;
  agentAcceptsUserMcp?: boolean;
  mcpToolControl?: PluginAgentToolsCapabilityV2['mcpToolControl'];
  scriptRunnerEnabled?: boolean;
  unlistedTools?: import('@happier-dev/protocol/runtime/agentSessionV1').AgentSessionConfigurationSnapshotV1['unlistedTools'];
  mcpToolCallIdMetaKey?: PluginAgentToolsCapabilityV2['mcpToolCallIdMetaKey'];
  sessionMetadata?: Readonly<Record<string, unknown>> | null;
  readPendingBirthProjectPlacement?: import('@/workspaces/resolveSessionProjectKey').SessionProjectPromptStackInput['readPendingBirthProjectPlacement'];
  /** Exact Run selection when a Session-owned Run overrides its parent. */
  capabilitySelection?: SessionCapabilitySelectionV1;
  /** Exact admitted Project association; never infer a replacement from cwd. */
  projectContext?: ProjectSessionDefaultsContextSelectionV1;
  env?: ProcessEnvInput;
  /** What a selected definition's `${NAME}` may read when it isn't `env`. */
  expansionEnv?: ProcessEnvInput;
  tmpDir?: string | null;
  commandMode?: NonNullable<Parameters<typeof createHappierMcpBridge>[1]>['commandMode'];
  resolvedMcpServers?: Record<string, McpServerConfig>;
  reviewedMcpEnvironment?: Readonly<Record<string, string>>;
  /** Private relay upstreams prepared under the daemon's exact Session/Run custody. */
  admittedManagedMcp?: Extract<RunnerAdmittedFacts, { kind: 'selected_mcp' }>;
  /** Prepares them again. They end with the daemon that held them, and the Session goes on under the next one. */
  readAdmittedManagedMcp?: (signal: AbortSignal) => Promise<Extract<RunnerAdmittedFacts, { kind: 'selected_mcp' }>>;
  publishAdmittedCapabilityNotice?: (notice: SessionCapabilityNoticeV1) => Promise<void>;
  /** Private daemon endpoint. The runner's relay already owns the approval. */
  authorizePreparedRelay?: Parameters<typeof createSessionMcpCustomToolsBridge>[0]['authorize'];
  readPreparedApprovalSettings?: Parameters<typeof createSessionMcpCustomToolsBridge>[0]['readPreparedApprovalSettings'];
  /** Extension-delivered Happier tools already have their own bridge. */
  includeHappierMcpServer?: boolean;
  /** Admitted Agent identity/socket root supplied by the Machine launch owner. */
  localTransport?: SessionMcpLocalTransportOptions;
  /** Installed payload selected by the isolated Agent's launch owner. */
  managedHappierBinaryPath?: string;
  /** Actual held Machine policy, never a caller-selected execution identity. */
  isolationEnabled?: boolean;
  /** Explicit private composition fact; never derived from Session metadata. */
  localWorkflow?: boolean;
  /** Existing Session-open authority, held privately by its composition owner. */
  readExecutionSource?: (signal?: AbortSignal) => Promise<McpExecutionSource>;
  /** Same admitted Session native/material owner, bound before catalog reads. */
  admittedStdio?: AdmittedMcpStdioRuntime;
  /**
   * Binds this resolution to one Session-owned Execution Run occurrence.
   *
   * The parent Session stays the resource scope and keeps its own configured
   * server profile; only permission mode, working location, runtime lifetime and
   * turn authority come from the Run. The Run's concurrently active parent turn
   * is never substituted for it.
   */
  executionRun?: ExecutionRunMcpBinding;
  /** Exact attached Run occurrence carried by the protected selected-MCP relay. */
  requestAuthExecutionRun?: McpRequestAuthExecutionRunBinding;
  savedSecretResources?: readonly SavedSecretCatalogResourceInputV1[];
  savedSecretCatalogState?: import('@/settings/secrets/savedSecretCatalog').SavedSecretCatalogState;
  /** Opens the secrets of servers that didn't come from an Account's list. Nothing is then read from the Account. */
  savedSecretMaterializer?: SavedSecretValueReader;
}>;

export type RunnerMcpRuleObservation = Readonly<{
  context: ReachContextV1;
  settings: McpServersSettingsV1;
  mcpPluginItems: readonly McpPluginItemV1[];
  catalog?: Readonly<{ revision: number | 'absent'; authority: 'active' | 'inactive' }>;
}>;

type ReadRecoveredMcpReach = (
  snapshot: ActiveAccountSettingsSnapshot,
  signal: AbortSignal,
) => Promise<RunnerMcpRuleObservation | null>;

type RunnerMcpServersResult<Bridge extends { stop: () => void | Promise<void> }> = Readonly<{
  happierMcpServer: Bridge;
  /** Host-private current carrier; never persisted or exposed in command arguments. */
  sessionMcpContext?: SessionMcpLocalContext;
  /** Same-UID launch reference only; isolated launches publish through their frame. */
  agentEnvironment?: Readonly<Record<string, string>>;
  mcpServers: Record<string, McpServerConfig>;
  /** The daemon publishes this disposition with its private relays. */
  admittedOnDemandServers?: Extract<RunnerAdmittedFacts, { kind: 'selected_mcp' }>['onDemandServers'];
  /** Published only by the existing Agent-launch frame owner. */
  selectedMaterials?: readonly AgentLaunchSelectedMaterial[];
  prepareTransport?: PrepareMcpStdioTransport;
  mcpServersStrictMode?: boolean;
  codeMode?: NonNullable<SessionMcpCustomToolsBridge['codeMode']>;
  mcpServerIdentities?: Readonly<Record<string, McpServerIdentity>>;
  mcpToolPolicy?: AgentSessionOpenRequest['mcpToolPolicy'];
  resolveMcpToolNaming?: AgentSessionMcpService['resolveToolNaming'];
  resolvedServers?: readonly ResolvedSessionMcpServer[];
  /** Captured launch resolution; later Account hydration cannot replace its baseline. */
  reach?: (RunnerMcpRuleObservation & Readonly<{ selectedServerIds: readonly string[] }>) | ReadRecoveredMcpReach;
}>;
type HappierMcpServerHandle = {
  supportedSessionReadActions: readonly SessionRunPromptReadActionIdV1[];
  stop: () => Promise<void>;
};
type HappierMcpBridgeHandle = HappierMcpServerHandle & {
  url: string;
  localContext?: SessionMcpLocalContext;
  contextFilePath?: string;
  readToolNames: (signal?: AbortSignal) => Promise<readonly string[]>;
};
/** The result when the built-in Happier MCP bridge is included (the default). */
export type RunnerMcpServersBridgeResult = RunnerMcpServersResult<HappierMcpBridgeHandle>;

type ManagedMcpSelection = Awaited<ReturnType<typeof resolveSessionCapabilitiesForDirectory>>;
type ManagedMcpMaterialization = Awaited<ReturnType<typeof materializeMcpServerConfigRecord>>;
type ManagedMcpSavedSecretMaterializer = SavedSecretValueReader;

/**
 * The one managed-MCP selection sequence: select the admitted profile, demand
 * only its shared secrets, then reselect the exact refreshed catalog. Session
 * and detached Run adapters differ only in their Project and bridge inputs.
 */
async function resolveManagedMcpSelection<Snapshot>(input: Readonly<{
  initialSnapshot: Snapshot;
  select(snapshot: Snapshot, projectKey?: string | null): Promise<ManagedMcpSelection>;
  refreshForSecretReferences?: ((references: ReturnType<typeof listSelectedMcpSharedSecretReferences>) => Promise<Snapshot>) | undefined;
}>): Promise<Readonly<{
  snapshot: Snapshot;
  initialSelection: ManagedMcpSelection;
  selection: ManagedMcpSelection;
  sharedSecretReferences: ReturnType<typeof listSelectedMcpSharedSecretReferences>;
  refreshed: boolean;
}>> {
  const initialSelection = await input.select(input.initialSnapshot);
  const sharedSecretReferences = listSelectedMcpSharedSecretReferences(initialSelection.selectedServersByName);
  if (sharedSecretReferences.length === 0 || !input.refreshForSecretReferences) {
    return { snapshot: input.initialSnapshot, initialSelection, selection: initialSelection,
      sharedSecretReferences, refreshed: false };
  }
  const snapshot = await input.refreshForSecretReferences(sharedSecretReferences);
  return { snapshot, initialSelection,
    selection: await input.select(snapshot, initialSelection.projectKey),
    sharedSecretReferences, refreshed: true };
}

/** Shared selected-secret materialization owner for Session and detached Run. */
async function materializeManagedMcpConfigs(input: Readonly<{
  snapshot?: ActiveAccountSettingsSnapshot;
  selection: ManagedMcpSelection;
  operationContext?: SavedSecretOperationContextV1;
  secretSources?: SavedSecretSourceReaderV1;
  signal?: AbortSignal;
  savedSecretMaterializer?: ManagedMcpSavedSecretMaterializer;
  materialize(savedSecretMaterializer: ManagedMcpSavedSecretMaterializer): Promise<ManagedMcpMaterialization>;
}>): Promise<ManagedMcpMaterialization> {
  if (!input.savedSecretMaterializer && !input.snapshot) {
    throw new McpServerCatalogUnavailableError('catalog-unobserved');
  }
  const savedSecretMaterializer = input.savedSecretMaterializer
    ?? await acquireSavedSecretMaterializerForOperation({
      snapshot: input.snapshot!,
      references: listSelectedMcpSharedSecretReferences(input.selection.selectedServersByName),
      ...(input.operationContext ? { operationContext: input.operationContext } : {}),
      secretSources: input.secretSources,
      signal: input.signal,
    });
  return await input.materialize(savedSecretMaterializer);
}

async function assertManagedMcpCatalogCurrent(
  operation: SavedSecretOperationContextV1 | undefined,
  admitted: ActiveAccountSettingsSnapshot['mcpServerCatalog'],
  signal?: AbortSignal,
): Promise<void> {
  if (!operation || admitted?.status !== 'ready') return;
  let snapshot = operation.readSnapshot();
  const refresh = snapshot && readPendingActiveMcpServerCatalogPublication(snapshot);
  if (refresh) {
    // A Home change notification withdraws the catalog while its row is read.
    // Wait for that publication before treating the withdrawal as a change.
    await raceWithAbort(refresh, signal);
    snapshot = operation.readSnapshot();
  }
  if (!snapshot) throw new McpServerCatalogUnavailableError('scope-retired');
  const current = snapshot.mcpServerCatalog;
  if (current?.status !== 'ready' || current.revision !== admitted.revision || current.authority !== admitted.authority) {
    throw new McpServerCatalogUnavailableError('configuration-changed');
  }
}

function resolveManagedMcpToolPolicy(input: Readonly<{
  settings: McpServersSettingsV1;
  mcpServerIdentities: Readonly<Record<string, McpServerIdentity>>;
  control?: PluginAgentToolsCapabilityV2['mcpToolControl'];
  permissionMode: string;
}>): AgentSessionOpenRequest['mcpToolPolicy'] | undefined {
  return projectMcpToolLaunchPolicies({
    catalog: { v: 1, servers: input.settings.servers, bindings: input.settings.bindings,
      ...(input.settings.pluginServers ? { pluginServers: input.settings.pluginServers } : {}) },
    mcpServerIdentities: input.mcpServerIdentities,
    control: input.control,
    permissionMode: parseAgentPermissionIntentV1Alias(input.permissionMode) ?? 'default',
  });
}

/**
 * Resolve exactly one detached Run's managed MCP resources under its admitted
 * Account and Project. The returned lease owns the selected secret material and
 * plugin attachments; a native factory only owns its local relay and pool.
 */
export type PreparedExecutionRunManagedMcp = Readonly<{
  bridge?: ManagedSessionMcpToolsBridge;
  nativeServerNames: ReadonlySet<string>;
  mcpServerIdentities: Readonly<Record<string, McpServerIdentity>>;
  mcpServersStrictMode: boolean;
  mcpToolPolicy?: AgentSessionOpenRequest['mcpToolPolicy'];
  readCatalog(): ActiveAccountSettingsSnapshot['mcpServerCatalog'];
  dispose(): Promise<void>;
}>;

/**
 * Detached native Runs have no Session facade. They still consume the same
 * capability selection, secret materialization and plugin resource owners as
 * Session-native MCP, with their admitted Project rather than a cwd-derived
 * identity.
 */
type DetachedRunMcpInput = Readonly<{
  kind: 'detached';
  scope: Readonly<{ kind: 'sealed' }> | Readonly<{
    kind: 'requester';
    operationContext: SavedSecretOperationContextV1;
    resolveAccountSettingsSnapshot: AccountSettingsSnapshotResolver;
    openRequestAuth?: OpenDetachedMcpRequestAuth;
    savedSecretMaterializer?: ManagedMcpSavedSecretMaterializer;
  }>;
  capabilitySelection?: SessionCapabilitySelectionV1;
  projectContext?: ProjectSessionDefaultsContextSelectionV1;
  runtimeRegistry: ResolvedExecutablePluginRuntimeRegistry | null;
  currentSession: HostCurrentSessionUiServices;
  executionRunId: string;
  directory: string;
  machineId: string;
  agentId: string;
  agentAcceptsUserMcp: boolean;
  mcpToolControl?: PluginAgentToolsCapabilityV2['mcpToolControl'];
  permissionMode: string;
  sourceEnvironment?: Readonly<Record<string, string>>;
  unsetEnvironmentKeys?: readonly string[];
  codeModeDelivery: boolean;
  unlistedTools?: RunnerMcpServersParams['unlistedTools'];
  signal: AbortSignal;
  authorizeTool: Parameters<typeof createSessionMcpCustomToolsBridge>[0]['authorize'];
  /** The native placement owner supplies this once selection actually needs stdio. */
  assertStdioExecution(): Promise<void>;
}>;

function readOnDemandServers(settings: McpServersSettingsV1, selection: ManagedMcpSelection): Map<string, string> {
  const deferred = new Map<string, string>();
  for (const [name, server] of Object.entries(selection.selectedServersByName)) {
    const policy = settings.pluginServers?.[server.serverId]?.tools ?? server.config.tools;
    if (server.enabled && resolveMcpToolLoadingV1(policy) === 'on_demand') {
      deferred.set(name, selection.itemsByName[name]?.name ?? name);
    }
  }
  return deferred;
}

async function resolveDetachedRunMcp(input: DetachedRunMcpInput): Promise<PreparedExecutionRunManagedMcp | null> {
  if (!input.agentAcceptsUserMcp || (input.capabilitySelection?.mcp
    && hasExplicitlyEmptyManagedMcpSelection({ mcpSelectionV1: input.capabilitySelection.mcp }))) return null;
  if (input.scope.kind === 'sealed') {
    if (input.capabilitySelection?.mcp || input.projectContext?.projectRef) {
      return refuseMcpExecutionSource('requester_authority_unavailable');
    }
    return null;
  }
  const { operationContext, resolveAccountSettingsSnapshot: resolver, openRequestAuth, savedSecretMaterializer } = input.scope;
  // The person's servers stay sealed for this Machine: their Run works without them, unless it was asked for with one.
  if (operationContext.settingsWithheld && !savedSecretMaterializer) {
    if (input.capabilitySelection?.mcp?.forceIncludeServerIds.length) return refuseMcpExecutionSource('requester_authority_unavailable');
    return null;
  }
  type Attachment = Readonly<{ dispose(): void | Promise<void> }>;
  const attachments: Attachment[] = [];
  let materialized: ManagedMcpMaterialization | undefined;
  let pool: ReturnType<typeof createSessionCustomMcpClientPool> | undefined;
  const disposeAttachments = async (held: Attachment[]) => {
    await Promise.all(held.splice(0).map(async attachment => {
      try { await attachment.dispose(); }
      catch { logger.debug('[mcp] Detached Run MCP attachment cleanup failed'); }
    }));
  };
  const dispose = async () => {
    try { await pool?.dispose(); }
    finally {
      try { materialized?.cleanup(); }
      finally { await disposeAttachments(attachments); }
    }
  };
  try {
    const initialSnapshot = await resolver({ mcpServerCatalog: true, signal: input.signal });
    input.signal.throwIfAborted();
    if (!initialSnapshot) throw new McpServerCatalogUnavailableError('catalog-unobserved');
    let snapshotForCurrentness: ActiveAccountSettingsSnapshot | null = null;
    const assertCurrent = async () => {
      if (!await operationContext.isCurrent()) throw new McpServerCatalogUnavailableError('scope-retired');
      await assertManagedMcpCatalogCurrent(operationContext, snapshotForCurrentness?.mcpServerCatalog, input.signal);
    };
    const admittedProjectKey = input.projectContext?.projectRef?.projectKey;
    const select = async (admitted: ActiveAccountSettingsSnapshot, projectKey?: string | null) => {
      const settings = readMcpServersSettingsFromAccountSettings(admitted);
      const pluginItems = await input.runtimeRegistry?.projectMcpServerItems?.(settings) ?? [];
      const selectedProjectKey = projectKey ?? admittedProjectKey;
      return await resolveSessionCapabilitiesForDirectory({
        settings,
        machineId: input.machineId,
        directory: input.directory,
        ...(input.capabilitySelection ? { selection: input.capabilitySelection } : {}),
        ...(selectedProjectKey !== undefined ? { projectKey: selectedProjectKey } : {}),
        agentId: input.agentId,
        agentAcceptsUserMcp: input.agentAcceptsUserMcp,
        mcpPluginItems: pluginItems,
      });
    };
    const selection = await resolveManagedMcpSelection({
      initialSnapshot,
      select,
      refreshForSecretReferences: async references => {
        const snapshot = await resolver({ mcpServerCatalog: true, savedSecretReferences: references, signal: input.signal });
        input.signal.throwIfAborted();
        if (!snapshot) throw new McpServerCatalogUnavailableError('catalog-unobserved');
        return snapshot;
      },
    });
    const snapshot = selection.snapshot;
    snapshotForCurrentness = snapshot;
    const selected = selection.selection;
    await assertCurrent();
    if (!Object.values(selected.selectedServersByName).some(server => server.enabled)) {
      const catalog = snapshot.mcpServerCatalog;
      return {
        nativeServerNames: new Set(),
        mcpServerIdentities: {},
        mcpServersStrictMode: selected.strictMode,
        readCatalog: () => operationContext.readSnapshot()?.mcpServerCatalog ?? catalog,
        dispose,
      };
    }
    const settings = readMcpServersSettingsFromAccountSettings(snapshot);
    const candidates = input.codeModeDelivery
      && input.unlistedTools !== 'deny' && input.permissionMode !== 'no_tools'
      ? readOnDemandServers(settings, selected) : new Map<string, string>();
    const featureSnapshot = candidates.size > 0 ? await fetchServerFeaturesSnapshot({
      serverUrl: operationContext.serverHttpBaseUrl, token: operationContext.credentials.token, signal: input.signal,
    }) : undefined;
    const onDemand = featureSnapshot?.status === 'ready'
      && readServerEnabledBit(featureSnapshot.features, 'sessions.codeMode') === true ? candidates : new Map<string, string>();

    await input.assertStdioExecution();
    type SelectedServers = ManagedMcpSelection['selectedServersByName'];
    const attachServers = async (servers: SelectedServers, held: Attachment[], signal: AbortSignal): Promise<SelectedServers> => {
      if (!input.runtimeRegistry?.materializePluginMcpServers || Object.keys(servers).length === 0) return servers;
      const attached = await input.runtimeRegistry.materializePluginMcpServers({
        scope: { kind: 'execution_run', executionRunId: input.executionRunId },
        directory: input.directory,
        requesterAccountId: readAccountIdFromToken(operationContext.credentials.token) ?? undefined,
        signal,
        currentSession: input.currentSession,
        servers: Object.values(servers).map(server => ({
          id: server.serverId,
          name: server.name,
          transport: server.config.remote
            ? { kind: 'http' as const, url: server.config.remote.url }
            : { kind: 'stdio' as const },
          scope: { executionRunId: input.executionRunId, directory: input.directory },
        })),
        addDisposable: attachment => held.push(attachment),
      });
      return Object.fromEntries(attached.map(server => [server.name,
        applyAttachedPluginMcpTransport(servers[server.name]!, server.transport)]));
    };
    const deferredPluginServers = Object.entries(selected.selectedServersByName)
      .filter(([name, server]) => server.enabled && onDemand.has(name) && isMcpPluginItemIdV1(server.serverId));
    const deferredPluginNames = new Set(deferredPluginServers.map(([name]) => name));
    const eagerAttachments = await attachServers(Object.fromEntries(
      Object.entries(selected.selectedServersByName).filter(([name, server]) => server.enabled && !deferredPluginNames.has(name))),
    attachments, input.signal);
    const { env: processEnv, expansionEnv, machineCustodian } = await selectRequesterMcpEnvironment({
      scope: { kind: 'execution_run' },
      requester: { machineAdmission: operationContext.machineAdmission },
      machineEnvironment: stripUnsetEnvironmentVariables(sessionProcessEnvironment(), input.unsetEnvironmentKeys),
      requesterEnvironment: input.sourceEnvironment,
    });
    const checkMaterialization = (result: ManagedMcpMaterialization) => {
      const unresolved = machineCustodian ? undefined : result.warnings.find(warning => warning.code === 'missing_value_ref');
      if (unresolved) throw createExecutionRunCodedError('mcp_server_value_unavailable',
        `MCP server ${unresolved.serverName} needs a value this Run cannot read (${unresolved.detail}).`);
    };
    const materialize = async (servers: SelectedServers, savedSecretMaterializer: ManagedMcpSavedSecretMaterializer,
      held: Attachment[], signal: AbortSignal, lazyNames?: ReadonlySet<string>) => await materializeMcpServerConfigRecord({
      resolved: { directory: input.directory, strictMode: selected.strictMode, serversByName: servers },
      savedSecretMaterializer,
      processEnv,
      expansionEnv,
      tmpDir: null,
      signal,
      sessionConnections: { hostOnlyNames: new Set(Object.keys(servers)), lazyNames,
        runRequestAuth: {
          retain: opened => { held.push(opened); },
          async open({ serverId, serverName, resolvedUrl, signal }) {
            if (!openRequestAuth) {
              throw Object.assign(new Error('mcp_request_auth_unavailable'), { code: 'mcp_request_auth_unavailable' });
            }
            const remote = selected.selectedServersByName[serverName]?.config.remote;
            try {
              return await openRequestAuth({
                serverId, resource: canonicalMcpOAuthResourceUrlV1(resolvedUrl), materializationId: randomUUID(),
              }, input.signal, signal,
              isMcpPluginItemIdV1(serverId) && remote?.auth?.kind === 'oauth' ? { url: remote.url, auth: remote.auth } : undefined);
            } catch (error) {
              signal.throwIfAborted();
              const failureCode = readMcpRequestAuthFailureCode(error);
              if (failureCode === 'mcp_sign_in_required') throw new RemoteMcpAuthenticationRequiredError();
              if (failureCode === 'mcp_request_auth_not_active') throw new RemoteMcpAuthenticationRequiredError('request_auth_not_active');
              throw Object.assign(new Error(failureCode), { code: failureCode });
            }
          },
        },
      },
    });
    const deferredConnections = new Map<string, SessionCustomMcpServer['connection']>();
    materialized = await materializeManagedMcpConfigs({
      snapshot,
      selection: selected,
      operationContext,
      ...(savedSecretMaterializer ? { savedSecretMaterializer } : {}),
      secretSources: input.runtimeRegistry?.secretSources,
      signal: input.signal,
      async materialize(savedSecretMaterializer) {
        for (const [name, server] of deferredPluginServers) {
          deferredConnections.set(name, { kind: 'lazy', async resolve(signal) {
            await assertCurrent();
            signal.throwIfAborted();
            const held: Attachment[] = [];
            let result: ManagedMcpMaterialization | undefined;
            const dispose = async () => {
              try { result?.cleanup(); }
              finally { await disposeAttachments(held); }
            };
            try {
              const attached = await attachServers({ [name]: server }, held, signal);
              result = await materialize(attached, savedSecretMaterializer, held, signal);
              checkMaterialization(result);
              const admitted = result.sessionConnections?.[name];
              if (!admitted) throw new Error('MCP plugin transport is unavailable');
              const connection = admitted.kind === 'lazy' ? await admitted.resolve(signal) : admitted;
              return { ...connection, async dispose() {
                try { await connection.dispose?.(); }
                finally { await dispose(); }
              } };
            } catch (error) {
              await dispose().catch(() => logger.debug('[mcp] Detached Run MCP cleanup failed'));
              throw error;
            }
          } });
        }
        return await materialize(eagerAttachments, savedSecretMaterializer, attachments, input.signal,
          selected.strictMode ? undefined : new Set(onDemand.keys()));
      },
    });
    checkMaterialization(materialized);
    await assertCurrent();
    const customServers = new Map<string, SessionCustomMcpServer>();
    for (const [source, connection] of [...Object.entries(materialized.sessionConnections ?? {}), ...deferredConnections]) {
      const server = selected.selectedServersByName[source]!;
      customServers.set(source, { id: server.serverId, source, connection,
        settings: settings.pluginServers?.[server.serverId] ?? server.config });
    }
    const mcpServerIdentities = Object.fromEntries(Object.entries(selected.mcpServerIdentities)
      .filter(([name]) => customServers.has(name)));
    const catalog = snapshot.mcpServerCatalog;
    const mcpToolPolicy = resolveManagedMcpToolPolicy({ settings, mcpServerIdentities,
      control: input.mcpToolControl, permissionMode: input.permissionMode });
    const nativeServerNames = new Set([...customServers.keys()].filter(name => !onDemand.has(name)));
    const deferredNames = [...onDemand].flatMap(([name, displayName]) => customServers.has(name) ? [displayName] : [])
      .sort((a, b) => a.localeCompare(b));
    const { createSessionMcpCustomToolsBridge } = await import('./sessionMcpToolsBridge');
    pool = createSessionCustomMcpClientPool({ processEnv, signal: input.signal, isCurrent: operationContext.isCurrent });
    const tools = createSessionMcpCustomToolsBridge({
      pool,
      readServers: () => customServers,
      isConfined: () => input.unlistedTools === 'deny' || input.permissionMode === 'no_tools',
      hasNoTools: () => input.permissionMode === 'no_tools',
      authorize: input.authorizeTool,
    });
    const bridge = deferredNames.length > 0
      ? { ...tools, codeMode: { bootstrap: true, scriptRunner: false, onDemandServers: deferredNames } }
      : tools;
    return { bridge, nativeServerNames, mcpServerIdentities, mcpServersStrictMode: selected.strictMode,
      ...(mcpToolPolicy ? { mcpToolPolicy } : {}),
      readCatalog: () => operationContext.readSnapshot()?.mcpServerCatalog ?? catalog,
      dispose };
  } catch (error) {
    await dispose().catch(() => logger.debug('[mcp] Detached Run MCP cleanup failed'));
    throw error;
  }
}

export function resolveRunnerMcpServers(params: DetachedRunMcpInput): Promise<PreparedExecutionRunManagedMcp | null>;
export function resolveRunnerMcpServers(params: RunnerMcpServersParams & { includeHappierMcpServer?: true }): Promise<RunnerMcpServersResult<HappierMcpBridgeHandle>>;
export function resolveRunnerMcpServers(params: RunnerMcpServersParams & { includeHappierMcpServer: false }): Promise<RunnerMcpServersResult<HappierMcpServerHandle>>;
export function resolveRunnerMcpServers(params: RunnerMcpServersParams): Promise<RunnerMcpServersResult<HappierMcpServerHandle>>;
export async function resolveRunnerMcpServers(params: RunnerMcpServersParams | DetachedRunMcpInput):
  Promise<RunnerMcpServersResult<HappierMcpServerHandle> | PreparedExecutionRunManagedMcp | null> {
  if ('kind' in params) return await resolveDetachedRunMcp(params);
  const pluginAttachments: Readonly<{ dispose(): void | Promise<void> }>[] = [];
  const disposePluginAttachments = async () => {
    await Promise.all(pluginAttachments.splice(0).map(async attachment => {
      try { await attachment.dispose(); }
      catch (error) { logger.debug('[mcp] Plugin attachment cleanup failed', { error }); }
    }));
  };
  // A daemon preparation may already hold a registry before selection or native
  // bridge construction. Every failed preparation phase retires that lease.
  try {
  const startedAt = performance.now();
  let phaseStartedAt = startedAt;
  const logStartupPhase = (phase: string, details: Readonly<{
    selectedServers?: readonly Readonly<{ serverId: string; wireName: string }>[];
    materializedServers?: readonly Readonly<{ serverId?: string; wireName: string }>[];
    refusalCode?: string;
    requestId?: string;
  }> | undefined, operationStartedAt: number) => {
    const now = performance.now();
    logger.infoFile('[mcp] Startup phase', { sessionId: params.session.sessionId, phase,
      durationMs: Math.round(now - operationStartedAt), elapsedMs: Math.round(now - startedAt), ...details });
    return now;
  };
  const recordStartupPhase = (phase: string, details?: Parameters<typeof logStartupPhase>[1],
    operationStartedAt = phaseStartedAt) => {
    phaseStartedAt = logStartupPhase(phase, details, operationStartedAt);
  };
  recordStartupPhase('entered');
  const env = params.env ?? sessionProcessEnvironment();
  const runScope = params.executionRun?.managedMcp;
  if (params.executionRun && !runScope) return refuseMcpExecutionSource('requester_authority_unavailable');
  const runOperationContext = runScope?.kind === 'requester' ? runScope.operationContext : params.requestAuthExecutionRun?.operationContext;
  if ((runScope?.kind === 'requester' || params.requestAuthExecutionRun) && !runOperationContext) {
    return refuseMcpExecutionSource('requester_authority_unavailable');
  }
  const accountCredentials = runScope
    ? runOperationContext?.credentials ?? null
    : Object.hasOwn(params, 'accountCredentials') ? params.accountCredentials ?? null : params.credentials;
  const admittedManagedMcp = runScope ? runScope.kind === 'prepared' ? runScope.facts : undefined : params.admittedManagedMcp;
  const resolvedMcpServers = runScope?.kind === 'withheld' ? undefined : params.resolvedMcpServers;
  const hasResolvedExtras = Object.keys(resolvedMcpServers ?? {}).length > 0;
  const managedMcpExplicitlyEmpty = runScope?.kind === 'withheld' || (!hasResolvedExtras && (params.capabilitySelection?.mcp
    ? hasExplicitlyEmptyManagedMcpSelection({ mcpSelectionV1: params.capabilitySelection.mcp })
    : hasExplicitlyEmptyManagedMcpSelection(params.sessionMetadata)));
  // Restricted Session authority omits Account catalog credentials, not its
  // already-bound requester identity. The reviewed standalone endpoint has no
  // daemon requester custody and supplies only its own sealed host config.
  const needsRequesterSource = !managedMcpExplicitlyEmpty && (accountCredentials !== null
    || hasResolvedExtras && params.credentials.requesterSessionCredentialScope !== undefined);
  const sourceSignal = params.executionRun?.signal ?? params.session.getRuntimeLifetimeSignal?.() ?? undefined;
  let executionSource = needsRequesterSource ? params.readExecutionSource
    ? await params.readExecutionSource(sourceSignal) : await readMcpExecutionSource({ credentials: params.credentials,
    localWorkflow: params.localWorkflow,
    ...(accountCredentials ? { catalogCredentials: accountCredentials } : {}), sessionId: params.session.sessionId, machineId: params.machineId,
    serverHttpBaseUrl: params.session.getServerBinding().serverUrl,
    signal: sourceSignal }) : null;
  // One stdio admission per resolution; later selections reuse its qualified source.
  let stdioAdmitted = false;
  const admitStdio = async (signal: AbortSignal | undefined) => {
    if (stdioAdmitted) return;
    executionSource = await assertMcpStdioExecutionSupported(executionSource!, params.isolationEnabled, signal);
    stdioAdmitted = true;
  };
  if (executionSource && hasResolvedExtras && !params.admittedStdio) {
    await admitStdio(params.executionRun?.signal ?? params.session.getRuntimeLifetimeSignal?.() ?? undefined);
  }
  let operationContext = runScope || params.requestAuthExecutionRun
    ? runOperationContext : accountCredentials ? params.operationContext : undefined;
  const initialAccountSnapshot = managedMcpExplicitlyEmpty ? null : params.accountSettingsSnapshot;
  if (!runScope && !params.requestAuthExecutionRun && accountCredentials && !operationContext && initialAccountSnapshot
    && initialAccountSnapshot === getActiveAccountSettingsSnapshot()) {
    // Ordinary Home callers use this same admitted Account owner. Capture its
    // existing lifetime before bridge startup, never after an awaited boundary.
    // Foreign invocation snapshots still require their explicit context.
    const lifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
    const scopeKey = initialAccountSnapshot.scopeKey;
    const serverHttpBaseUrl = params.session.getServerBinding().serverUrl;
    const boundScopeKey = runWithServerHttpBaseUrl(serverHttpBaseUrl, () => resolveAccountSettingsScopeKey(accountCredentials));
    if (!scopeKey || scopeKey !== boundScopeKey) throw new McpServerCatalogUnavailableError('scope-retired');
    const isCurrent = () => getActiveAccountSettingsSnapshot()?.scopeKey === scopeKey
      && getActiveAccountSettingsSnapshotLifetimeToken() === lifetimeToken;
    operationContext = runWithServerHttpBaseUrl(serverHttpBaseUrl, () => createInvocationSavedSecretOperationContextV1({
      credentials: accountCredentials, snapshot: initialAccountSnapshot, serverHttpBaseUrl,
      readSourceSnapshot: () => isCurrent() ? getActiveAccountSettingsSnapshot() : null,
      isCurrent: async () => isCurrent(),
    }));
  }
  if (operationContext && (operationContext.credentials.token !== accountCredentials?.token
    || normalizeServerHttpBaseUrl(operationContext.serverHttpBaseUrl) !== normalizeServerHttpBaseUrl(params.session.getServerBinding().serverUrl)
    || !await operationContext.isCurrent())) {
    throw new McpServerCatalogUnavailableError('scope-retired');
  }
  recordStartupPhase('account_authority');
  const accountSnapshot = managedMcpExplicitlyEmpty ? null
    : operationContext ? operationContext.readSnapshot() : initialAccountSnapshot ?? null;
  if (operationContext && !managedMcpExplicitlyEmpty && !accountSnapshot) {
    throw new McpServerCatalogUnavailableError('scope-retired');
  }
  let accountSettings = accountCredentials ? accountSnapshot?.settings ?? params.accountSettings ?? null : null;
  let savedSecretResources = params.savedSecretResources;
  let savedSecretCatalogState = params.savedSecretCatalogState;

  const run = params.executionRun;
  const readRequestAuthExecutionRun = (): Readonly<{ runId: string; occurrenceId: string }> | null => {
    const attachedRun = params.requestAuthExecutionRun;
    if (attachedRun) {
      return attachedRun.isCurrent() && !attachedRun.signal.aborted
        ? { runId: attachedRun.runId, occurrenceId: attachedRun.occurrenceId }
        : null;
    }
    const occurrence = run?.readCurrentRunOccurrence(run.runId);
    return run && occurrence && run.isCurrent() && !run.signal.aborted
      ? { runId: run.runId, occurrenceId: occurrence.occurrenceId }
      : null;
  };
  const requiresRequestAuthExecutionRun = params.requestAuthExecutionRun !== undefined || run !== undefined;
  const scopedSession: HappyMcpSessionClient = run
    ? createRunScopedMcpSessionView(params.session, run)
    : params.session;
  const featureSnapshot = admittedManagedMcp ? undefined : scopedSession.getServerFeaturesSnapshot?.();
  const codeModeEnabled = admittedManagedMcp
    ? admittedManagedMcp.onDemandServers !== undefined
    : featureSnapshot?.status === 'ready' && readServerEnabledBit(featureSnapshot.features, 'sessions.codeMode') === true;
  const hasNoTools = () => String(scopedSession.getPermissionMode?.()) === 'no_tools';
  const readConfinement = () => params.unlistedTools === 'deny'
    || (scopedSession.getMetadataSnapshot?.() ?? params.sessionMetadata)?.unlistedTools === 'deny'
    || hasNoTools();
  const preparesAdmittedRelays = params.authorizePreparedRelay !== undefined;
  const hasSessionToolsBridge = !preparesAdmittedRelays
    && (params.includeHappierMcpServer !== false || params.localTransport !== undefined);
  const hasCodeModeDelivery = hasSessionToolsBridge
    && isSessionHappierToolsEnabled(params.sessionMetadata ?? scopedSession.getMetadataSnapshot?.());
  const disabledCodeMode = { bootstrap: false, scriptRunner: false };
  const resolveCodeMode = (hasDeferredServers: boolean): NonNullable<SessionMcpCustomToolsBridge['codeMode']> => {
    if (!codeModeEnabled || !hasCodeModeDelivery
      || (!hasDeferredServers && params.scriptRunnerEnabled !== true) || readConfinement()) {
      return disabledCodeMode;
    }
    const scriptRunner = supportsSessionMcpLocalTransport();
    return { bootstrap: hasDeferredServers || scriptRunner, scriptRunner };
  };
  const nativeMcpEligible = params.agentAcceptsUserMcp ?? params.agentId == null;
  const selectForSessionTools = codeModeEnabled || params.localTransport !== undefined;
  const accountScopeKey = accountCredentials ? operationContext
    ? runWithServerHttpBaseUrl(operationContext.serverHttpBaseUrl, () => resolveAccountSettingsScopeKey(accountCredentials))
    : resolveAccountSettingsScopeKey(accountCredentials) : null;
  if (accountCredentials && accountSnapshot?.scopeKey
    && accountSnapshot.scopeKey !== accountScopeKey) {
    throw new McpServerCatalogUnavailableError('scope-retired');
  }
  const nativeDiscoveryNotices: SessionCapabilityNoticeV1['items'] = [];
  const persistNoticeTransitions = params.persistCapabilityNoticeInOwnerMetadata !== false;
  let lastSessionNotice: SessionCapabilityNoticeV1 | undefined;
  const publishCapabilityNotice = async (items: SessionCapabilityNoticeV1['items']) => {
    const notice = SessionCapabilityNoticeV1Schema.parse({ v: 1, items: [...nativeDiscoveryNotices, ...items] });
    items = notice.items;
    const previous = SessionCapabilityNoticeV1Schema.safeParse(
      lastSessionNotice ?? (persistNoticeTransitions
        ? (params.session.getMetadataSnapshot?.() ?? params.sessionMetadata)?.mcpCapabilityNoticeV1
        : undefined),
    );
    const facts = (value: SessionCapabilityNoticeV1) => JSON.stringify(value.items.map(item =>
      JSON.stringify([item.kind, item.itemId ?? null, item.name, item.code, item.detail ?? null])).sort());
    if (previous.success ? facts(previous.data) === facts(notice) : items.length === 0) return;
    if (items.length > 0) {
      // When the owner can record transitions, a return to an old failure is
      // a fresh entry. Session custody uses the transcript's stable local id.
      if (params.publishAdmittedCapabilityNotice) await params.publishAdmittedCapabilityNotice(notice);
      else {
        const admitted = await params.session.enqueueSessionEventCommitted({
          type: 'message',
          message: notice.items.map(item => `${item.name} couldn't start · ${item.detail ?? item.code}`).join('\n'),
          [SESSION_CAPABILITY_NOTICE_SIDECAR_KEY]: notice,
        }, persistNoticeTransitions ? `${SESSION_CAPABILITY_NOTICE_LOCAL_ID_PREFIX}${randomUUID()}` : undefined, { awaitDelivery: false });
        if (!admitted.persisted) return;
      }
    }
    if (operationContext && !await operationContext.isCurrent()) {
      throw new McpServerCatalogUnavailableError('scope-retired');
    }
    lastSessionNotice = notice;
    if (!persistNoticeTransitions) return;
    // The local journal already admitted the notice. This projection deduplicates future preparations,
    // including after silent recovery, and can wait for Home without holding up local startup.
    void Promise.resolve()
      .then(() => params.session.updateMetadata(metadata => ({ ...metadata, mcpCapabilityNoticeV1: notice })))
      .catch(() => logger.debug('[mcp] Could not persist capability notice metadata'));
  };
  let mcpSettings: ReturnType<typeof readMcpServersSettingsFromAccountSettings> | null = null;
  if (accountCredentials && !managedMcpExplicitlyEmpty) {
    const startup = readMcpServersSettingsForStartup({ snapshot: accountSnapshot, settings: accountSettings });
    if (startup.status === 'ready') mcpSettings = startup.settings;
    else await publishCapabilityNotice([{ kind: 'mcp_server', name: 'Saved MCP servers', code: startup.error.code, detail: startup.error.reason }]);
  }
  recordStartupPhase('catalog_admission');
  const mcpCatalog = accountSnapshot?.mcpServerCatalog;
  const assertCatalogCurrent = () => assertManagedMcpCatalogCurrent(operationContext, mcpCatalog, sourceSignal);
  const pluginRegistry = params.pluginMcpRuntimeRegistry ?? params.pluginRuntimeRegistryLease?.registry ?? params.session.getPluginMcpRuntimeRegistry?.();
  const pluginPort = params.session.getPluginMcpPort?.();
  let daemonPluginPreparation: import('./pluginMcpPort').PluginMcpPreparation | null = null;
  let mcpPluginItems: readonly McpPluginItemV1[] = [];
  if (mcpSettings && mcpCatalog?.status === 'ready') {
    if (pluginPort) {
      daemonPluginPreparation = await pluginPort.prepare({ catalog: mcpCatalog.catalog, directory: params.directory,
        signal: run?.signal ?? params.startupSignal ?? params.session.getRuntimeLifetimeSignal?.() ?? undefined });
      pluginAttachments.push(daemonPluginPreparation);
      mcpPluginItems = daemonPluginPreparation.items;
    } else if (pluginRegistry?.projectMcpServerItems) {
      // Daemonless runtimes retain their explicitly supplied executable owner.
      mcpPluginItems = await pluginRegistry.projectMcpServerItems(mcpCatalog.catalog);
    }
  }
  recordStartupPhase('plugin_projection');
  const detected = params.detectedMcpServers ?? [];
  const nativeServerNames = readLoadedMcpNativeServerNames({ servers: detected, agentId: params.agentId });
  const discoverNativeServers = async (): Promise<readonly DetectedMcpServerV1[]> => {
    const discoverySignal = run?.signal ?? params.session.getRuntimeLifetimeSignal?.() ?? undefined;
    const nativeServers = params.detectedMcpServers ?? (daemonPluginPreparation
      ? await daemonPluginPreparation.discoverNativeServers().catch(error => {
        if (!isPluginError(error) || error.code !== 'requester_native_discovery_unavailable') throw error;
        const requestId = readPluginErrorRequestIdV1(error);
        nativeDiscoveryNotices.push({ kind: 'mcp_server', name: 'Native MCP discovery', code: error.code,
          detail: 'Native MCP configuration cannot be discovered as this member. Selected MCP servers remain available.',
          ...(requestId === undefined ? {} : { requestId }) });
        return [];
      })
      : pluginRegistry?.discoverMcpServersForDetection && params.agentId
        ? (await detectProviderMcpServers({ directory: params.directory, providers: [params.agentId], env,
          sessionId: params.session.sessionId, signal: discoverySignal, runtimeRegistry: pluginRegistry })).servers : []);
    discoverySignal?.throwIfAborted();
    return nativeServers;
  };
  let nativeDiscoveryDone = false;
  let resolvedSelection: Awaited<ReturnType<typeof resolveSessionCapabilitiesForDirectory>> | null = null;
  const selectedServerFacts = (selection: NonNullable<typeof resolvedSelection>) =>
    Object.values(selection.selectedServersByName).map(({ serverId, name }) => ({ serverId, wireName: name }));
  const selection = params.capabilitySelection?.mcp
    ?? readSessionCapabilitySelectionFromMetadataV1(params.sessionMetadata ?? null).mcp;
  const selectManagedMcp = (credentials: StoredCredentials, settings: McpServersSettingsV1,
    items: readonly McpPluginItemV1[], nativeNames: readonly string[], signal: AbortSignal | undefined,
    projectKey?: string | null) => {
    const selectedProjectKey = projectKey ?? params.projectContext?.projectRef?.projectKey;
    const { serverId, serverUrl } = params.session.getServerBinding();
    return runWithServerHttpBaseUrl(serverUrl, () => resolveSessionCapabilitiesForDirectory({
      settings, machineId: params.machineId, directory: params.directory, selection: selection ? { mcp: selection } : {},
      agentId: params.agentId, agentAcceptsUserMcp: nativeMcpEligible || selectForSessionTools,
      ...(selectedProjectKey !== undefined ? { projectKey: selectedProjectKey } : {
        sessionProject: { credentials, metadata: params.sessionMetadata ?? null, serverId, signal,
          readPendingBirthProjectPlacement: params.readPendingBirthProjectPlacement,
          ...(operationContext ? { operationContext } : {}) },
      }),
      mcpPluginItems: items, nativeServerNames: nativeNames,
    }));
  };
  if (mcpSettings && accountCredentials) {
    const initialSettings = mcpSettings;
    let selectionNativeNames = nativeServerNames;
    const selectionResult = await resolveManagedMcpSelection({
      initialSnapshot: { settings: initialSettings },
      select: async ({ settings }, projectKey) => {
        const selected = await selectManagedMcp(accountCredentials, settings, mcpPluginItems, selectionNativeNames,
          run?.signal ?? params.session.getRuntimeLifetimeSignal?.() ?? undefined, projectKey);
        // Refuse an unsupported placement before opening any selected secret.
        if (!params.admittedStdio && Object.values(selected.selectedServersByName).some(server => server.enabled)) {
          await admitStdio(run?.signal ?? params.session.getRuntimeLifetimeSignal?.() ?? undefined);
        }
        return selected;
      },
      refreshForSecretReferences: params.savedSecretMaterializer ? undefined : async references => {
        const refreshSecrets = async () => {
          try {
            const refresh = () => refreshSavedSecretCatalogAdmissionForOperation({
              expectedScopeKey: resolveAccountSettingsScopeKey(accountCredentials),
              references,
              ...(operationContext ? { operationContext } : {}),
              ...(run?.signal ? { signal: run.signal } : {}),
            });
            return await (operationContext ? runWithServerHttpBaseUrl(operationContext.serverHttpBaseUrl, refresh) : refresh());
          } catch (error) {
            if (error instanceof SavedSecretOperationAdmissionError) {
              throw new SavedSecretResolutionError({
                status: savedSecretOperationAdmissionStatus(error.reason),
                reference: error.reference,
                consumer: 'mcp',
                field: 'operation',
              });
            }
            throw error;
          }
        };
        const [{ snapshot: admitted, material }, nativeServers] = await Promise.all([refreshSecrets(), discoverNativeServers()]);
        nativeDiscoveryDone = true;
        const discoveredNativeNames = readLoadedMcpNativeServerNames({ servers: nativeServers, agentId: params.agentId });
        selectionNativeNames = discoveredNativeNames.length > 0 ? discoveredNativeNames : nativeServerNames;
        accountSettings = admitted.settings;
        recordStartupPhase('saved_secret_admission');
        ({ savedSecretResources, savedSecretCatalogState } = material);
        // This operation opened only the selected bindings' secret references.
        // A newer catalog needs a fresh selection before opening its references.
        await assertCatalogCurrent();
        const settings = readMcpServersSettingsFromAccountSettings({ ...admitted, mcpServerCatalog: mcpCatalog });
        mcpSettings = settings;
        return { settings };
      },
    });
    resolvedSelection = selectionResult.selection;
    recordStartupPhase('capability_selection', { selectedServers: selectedServerFacts(selectionResult.initialSelection) });
    if (selectionResult.refreshed) {
      recordStartupPhase('capability_reselection', { selectedServers: selectedServerFacts(resolvedSelection) });
      recordStartupPhase('native_discovery', {
        ...(selectionNativeNames.length > 0 ? { selectedServers: selectedServerFacts(resolvedSelection) } : {}),
        refusalCode: nativeDiscoveryNotices[0]?.code,
        requestId: nativeDiscoveryNotices[0]?.requestId,
      });
    }
  }
  if (!nativeDiscoveryDone && resolvedSelection && Object.values(resolvedSelection.selectedServersByName).some(server => server.enabled)) {
    if (!params.admittedStdio) await admitStdio(run?.signal ?? params.session.getRuntimeLifetimeSignal?.() ?? undefined);
    // Native config reads happen in the plugin host's filesystem, not under an
    // Agent UID. Only an admitted selected profile can request name collision
    // discovery; an empty profile needs no native host configuration.
    const nativeServers = await discoverNativeServers();
    const nativeNames = readLoadedMcpNativeServerNames({ servers: nativeServers, agentId: params.agentId });
    if (params.detectedMcpServers === undefined && nativeNames.length > 0) {
      resolvedSelection = reprojectSessionCapabilitiesWithNativeServerNames({
        resolved: resolvedSelection,
        settings: mcpSettings!,
        nativeServerNames: nativeNames,
      });
    }
    recordStartupPhase('native_discovery', {
      ...(nativeNames.length > 0 ? { selectedServers: selectedServerFacts(resolvedSelection) } : {}),
      refusalCode: nativeDiscoveryNotices[0]?.code,
      requestId: nativeDiscoveryNotices[0]?.requestId,
    });
  }
  if (operationContext && !await operationContext.isCurrent()) throw new McpServerCatalogUnavailableError('scope-retired');
  await assertCatalogCurrent();
  recordStartupPhase('account_currentness');
  const emptyMcpServers: Record<string, McpServerConfig> = {};
  const customServers = new Map<string, SessionCustomMcpServer>();
  const onDemandServers = !admittedManagedMcp && codeModeEnabled && mcpSettings && resolvedSelection
    ? readOnDemandServers(mcpSettings, resolvedSelection) : new Map(Object.entries(admittedManagedMcp?.onDemandServers ?? {}));
  let codeMode = resolveCodeMode(onDemandServers.size > 0);
  const updateCodeMode = () => {
    const deferredServers = readConfinement() ? [] : [...onDemandServers]
      .filter(([name]) => customServers.has(name))
      .map(([, displayName]) => displayName)
      .sort((a, b) => a.localeCompare(b));
    const mode = resolveCodeMode(deferredServers.length > 0);
    codeMode = mode.bootstrap && deferredServers.length > 0 ? { ...mode, onDemandServers: deferredServers } : mode;
  };
  // Preserve native delivery when the runner cannot expose Code Mode.
  // The daemon still keeps a private relay for the admitted runner to use.
  const keepRelaysDeferred = hasCodeModeDelivery || readConfinement();
  const shouldRegisterManagedRelay = (name: string) =>
    preparesAdmittedRelays || !keepRelaysDeferred || !onDemandServers.has(name);
  let customIdentities: Readonly<Record<string, McpServerIdentity>> = {};
  let selectedMaterials: readonly AgentLaunchSelectedMaterial[] = [];
  const reviewedMcpEnvironment = accountCredentials === null && nativeMcpEligible && params.mcpPermissionHandler
    && Object.keys(resolvedMcpServers ?? {}).some(name => name !== 'happier') ? params.reviewedMcpEnvironment : undefined;
  const relayReviewedExtras = reviewedMcpEnvironment !== undefined;
  const managedNativeMcp = relayReviewedExtras || (nativeMcpEligible && !resolvedMcpServers && (admittedManagedMcp
    ? Object.keys(admittedManagedMcp.mcpServers).some(shouldRegisterManagedRelay)
    : Object.entries(resolvedSelection?.selectedServersByName ?? {})
      .some(([name, server]) => server.enabled && shouldRegisterManagedRelay(name))));
  const hasSessionMcpEndpoint = hasSessionToolsBridge || managedNativeMcp;
  const appsEnabled = !run && hasSessionMcpEndpoint && resolvedSelection !== null && !resolvedMcpServers;
  const { createSessionMcpCustomToolsBridge } = await import('./sessionMcpToolsBridge');
  const prepareTransport: PrepareMcpStdioTransport | undefined = params.admittedStdio && !admittedManagedMcp
    ? (config, signal) => params.admittedStdio!.prepareTransport({ config, selectedMaterials, signal })
    : reviewedMcpEnvironment ? async (config, signal) => {
      const { prepareHostMcpStdioTransport } = await import('./supervisedStdioTransport');
      return prepareHostMcpStdioTransport({
        command: config.command, args: config.args, cwd: params.directory, inheritDefaultEnvironment: false,
        environment: buildScopedProcessEnv({ baseEnv: reviewedMcpEnvironment, explicitEnv: config.env }), signal,
      });
    } : undefined;
  const pool = createSessionCustomMcpClientPool({
    processEnv: params.admittedStdio?.environment ?? env,
    signal: sourceSignal,
    isCurrent: operationContext?.isCurrent,
    appsEnabled,
    prepareTransport,
  });
  const readCurrentToolCatalog = () => (operationContext ? operationContext.readSnapshot() : accountSnapshot)?.mcpServerCatalog ?? null;
  const customBridge = createSessionMcpCustomToolsBridge({
    pool,
    readServers: () => customServers,
    isConfined: readConfinement,
    hasNoTools,
    appsEnabled,
    nativeAppResultAsText: appsEnabled && params.agentId != null && areSameAgentRoutingIdentityV1(params.agentId, 'opencode'),
    readPreparedApprovalSettings: params.readPreparedApprovalSettings,
    authorize: params.authorizePreparedRelay ?? (async (input, signal, client) => {
      if (!params.mcpPermissionHandler) return { ok: false, errorCode: 'approval_required', error: 'Tool approval is required.' };
      const witness = input.requesterAccountId === undefined ? scopedSession.getActiveTurnAdmissionWitness?.() : undefined;
      const preparedTurn = admittedManagedMcp && witness ? projectAgentRuntimeDaemonServiceTurnWitnessV1(witness) : undefined;
      let admittedApprovalSettings: ReturnType<typeof McpToolApprovalSettingsSchema.parse> | undefined;
      if (admittedManagedMcp) {
        if (!preparedTurn) return { ok: false, errorCode: 'permission_denied', error: 'No admitted tool turn.' };
        const approval = await client.listTools({ _meta: { [SESSION_MCP_APPROVAL_SETTINGS_META_KEY]: {
          toolName: input.toolName, turn: preparedTurn } } }, { signal });
        const parsed = McpToolApprovalSettingsSchema.safeParse(approval._meta?.[SESSION_MCP_APPROVAL_SETTINGS_META_KEY]);
        if (!parsed.success || !Object.hasOwn(parsed.data, input.source)) {
          return { ok: false, errorCode: 'permission_denied', error: 'The prepared MCP tool has no current Account approval settings.' };
        }
        admittedApprovalSettings = parsed.data;
      }
      const mode = String(scopedSession.getPermissionMode?.() ?? 'default');
      const wireName = formatMcpToolWireNameV1(input.source, input.toolName);
      const requestId = input.toolCallId ? `${input.toolCallId}:${wireName}:${randomUUID()}` : randomUUID();
      const decision = await params.mcpPermissionHandler.handleToolCall(requestId,
        wireName, input.args, {
          buildNativeChoices: facts => createMcpPermissionChoices('mcp.tool', facts.mcpTool),
          signal,
          ...(input.nativeToolCallId ? { toolCallId: input.nativeToolCallId } : {}),
          ...(input.requesterAccountId ? { requesterAccountId: input.requesterAccountId, lifetime: 'occurrence' } : {}),
          ...(witness ? { turnId: witness.turnId, causalPermissionAuthority: witness.causalPermissionAuthority ?? null } : {}),
          callerPermissionMode: mode,
          mcpToolPolicy: { permissionMode: mode, selectedTool: input.selectedTool,
            ownWork: isOwnMcpToolCall({ requesterAccountId: input.requesterAccountId, turn: witness,
              accountId: (operationContext && readAccountIdFromToken(operationContext.credentials.token)) ?? params.session.ownAccountId }),
            readContext: () => ({
            mcpServerIdentities: customIdentities,
            ...(admittedApprovalSettings ? { admittedApprovalSettings } : {}),
            catalog: readCurrentToolCatalog(),
          }) },
        });
      if (decision.decision === 'denied' || decision.decision === 'abort') {
        if (decision.reasonCode === MCP_APP_ORIGIN_UNAVAILABLE_CODE_V1) {
          return { ok: false, errorCode: decision.reasonCode, error: 'The originating app connection is unavailable.' };
        }
        const errorCode = decision.decision === 'abort' ? 'cancelled' : decision.reasonCode ?? 'permission_denied';
        const error = decision.decision === 'denied' && decision.reasonCode && errorCode !== 'permission_denied'
          ? `Tool execution was not approved (${errorCode}).`
          : 'Tool execution was not approved.';
        return { ok: false, errorCode, error };
      }
      witness?.signal?.throwIfAborted();
      const approval = { ok: true as const,
        ...(preparedTurn ? { projectRequestMetadata: (metadata: RequestMeta | undefined): RequestMeta => ({ ...metadata,
          [SESSION_MCP_ADMITTED_TURN_META_KEY]: preparedTurn,
        }) } : {}),
      };
      const binding = customIdentities[input.source]?.usage;
      if (!witness || !binding) return approval;
      const deferred = onDemandServers.has(input.source);
      return { ...approval, recordUsage(startMs, observedAtMs) {
        observedAtMs = Math.max(startMs, observedAtMs);
        const evidenceId = randomUUID();
        void params.session.enqueueSessionEventCommitted({
          type: 'mcp-binding-usage',
          usage: { v: 2, evidenceId, sessionId: scopedSession.sessionId, turnId: witness.turnId,
            observedAtMs, window: { startMs, endMs: observedAtMs }, coverage: 'partial',
            bindings: [{ ...binding, toolCallCount: 1, schemaBytes: deferred ? 0 : null,
              ...(deferred ? { definitionsLoading: 'deferred', schemaTokens: 0 } : {}) }],
          },
        }, evidenceId, { awaitDelivery: false }).catch(() => logger.debug('[mcp] Tool usage publication failed'));
      } };
    }),
  });
  const sessionToolsBridge: SessionMcpCustomToolsBridge = { ...customBridge, get codeMode() { return codeMode; } };
  const setCustomServers = (connections: NonNullable<Awaited<ReturnType<typeof materializeMcpServerConfigRecord>>['sessionConnections']>) => {
    for (const [source, connection] of Object.entries(connections)) {
      if (source === 'happier') continue;
      const selected = resolvedSelection?.selectedServersByName[source];
      const id = selected?.serverId ?? source;
      const settings = mcpSettings?.pluginServers?.[id] ?? selected?.config;
      customServers.set(source, { id, source, connection, get settings() {
        const identity = customIdentities[source];
        const current = operationContext && identity && readCatalogApprovalSettings(readCurrentToolCatalog(), identity);
        return current ? { ...settings, tools: current.policy } : settings;
      } });
    }
  };
  const resolvedExtras = resolvedMcpServers ? Object.fromEntries(Object.entries(resolvedMcpServers)
    .map(([name, config]) => [name, { kind: 'stdio' as const, config }])) : undefined;
  if (resolvedExtras) setCustomServers(resolvedExtras);
  // Selected plugin servers whose own code refused to list their tools for this Session's person.
  let refusedPluginServerNames: readonly string[] = [];
  const preparePluginSelection = async (selection: typeof resolvedSelection) => {
    if (!accountSettings || !accountCredentials || !mcpSettings || !selection
      || (!daemonPluginPreparation && !pluginRegistry?.materializePluginMcpServers)) return selection;
    const materializationStartedAt = performance.now();
    const selected = Object.values(selection.selectedServersByName).map(server => ({
      id: server.serverId, name: server.name, title: server.config.title,
      transport: server.config.remote ? { kind: server.config.transport === 'sse' ? 'sse' as const : 'http' as const, url: server.config.remote.url }
        : { kind: 'stdio' as const }, scope: { sessionId: params.session.sessionId, directory: params.directory },
    }));
    const attached = daemonPluginPreparation ? await daemonPluginPreparation.materialize(selected)
      : await pluginRegistry!.materializePluginMcpServers!({ scope: { kind: 'session', sessionId: params.session.sessionId }, directory: params.directory,
      requesterAccountId: readAccountIdFromToken(accountCredentials.token) ?? undefined,
      permissionHandler: params.mcpPermissionHandler,
      servers: selected, signal: run?.signal ?? params.session.getRuntimeLifetimeSignal?.() ?? undefined,
      addDisposable: attachment => pluginAttachments.push(attachment) });
    recordStartupPhase('plugin_materialization', undefined, materializationStartedAt);
    refusedPluginServerNames = selected.map(server => server.name).filter(name => !attached.some(server => server.name === name));
    if (selection.strictMode && refusedPluginServerNames.length > 0) {
      throw new Error(`Failed to materialize MCP server ${refusedPluginServerNames.join(', ')}: mcp_list_failed`);
    }
    return { ...selection, selectedServersByName: Object.fromEntries(attached.map(server => [server.name,
      applyAttachedPluginMcpTransport(selection.selectedServersByName[server.name]!, server.transport)])) };
  };
  const bridgeStartedAt = performance.now();
  const bridgePreparation = !hasSessionMcpEndpoint
    ? Promise.resolve({ happierMcpServer: { supportedSessionReadActions: [], stop: async () => undefined,
      localContext: undefined, contextFilePath: undefined, registerManagedRelay: undefined }, mcpServers: emptyMcpServers })
    : createHappierMcpBridge(scopedSession, {
    sessionToolsBridge,
    managedNativeMcp,
    managedNativeOnly: !hasSessionToolsBridge,
    sessionMetadata: params.sessionMetadata ?? params.session.getMetadataSnapshot?.(),
    ...(params.localTransport ? { localTransport: params.localTransport } : {}),
    managedHappierBinaryPath: params.managedHappierBinaryPath,
    mcpToolCallIdMetaKey: params.mcpToolCallIdMetaKey,
    commandMode: params.commandMode,
    sessionCredentials: isSessionAccountWithheld() ? null : params.credentials,
    credentials: accountCredentials,
    ...(operationContext ? { isCredentialCurrent: operationContext.isCurrent, savedSecretOperationContext: operationContext } : {}),
    authorityScope: accountCredentials ? 'account' : 'session',
    ...(params.sessionList ? { sessionList: params.sessionList } : {}),
    ...(params.sessionRead ? { sessionRead: params.sessionRead } : {}),
    accountSettings,
    ...(params.actionsSettingsProvider
      ? { actionsSettingsProvider: params.actionsSettingsProvider }
      : {}),
    ...(params.pluginRuntimeRegistryLease
      ? { pluginRuntimeRegistryLease: params.pluginRuntimeRegistryLease }
      : {}),
    requiredDirectActionIds: run ? SESSION_RUN_PROMPT_READ_ACTION_IDS_V1 : undefined,
    onStartupPhase: (phase, startedAt) => { logStartupPhase(`builtin_bridge_${phase}`, undefined, startedAt); },
  });
  // The bridge reads the Action tool inventory. The plugin port attaches the
  // already-selected MCP servers. Join both before auth, publication or cleanup.
  const [bridgeResult, selectionResult] = await Promise.allSettled([
    bridgePreparation.then(bridge => {
      recordStartupPhase('builtin_bridge', undefined, bridgeStartedAt);
      return bridge;
    }),
    preparePluginSelection(resolvedSelection),
  ]);
  if (bridgeResult.status === 'rejected') {
    await pool.dispose();
    throw bridgeResult.reason;
  }
  const builtIn = bridgeResult.value;
  const ownedBridge = {
    ...builtIn.happierMcpServer,
    get localContext() { return builtIn.happierMcpServer.localContext; },
    stop: async () => {
      try { await builtIn.happierMcpServer.stop(); }
      finally { await pool.dispose(); }
    },
  };
  const retireUnpublishedBridge = () => ownedBridge.stop().catch(() => {
    logger.debug('[mcp] Session MCP relay retirement failed');
  });
  if (selectionResult.status === 'rejected') {
    await retireUnpublishedBridge();
    throw selectionResult.reason;
  }
  resolvedSelection = selectionResult.value;
  // The one mapping of an Agent's context file (a placed Session's Agents are named none: `sessionTargetRelay.ts`).
  const nativeContextFile = params.admittedStdio && (builtIn.happierMcpServer.localContext || managedNativeMcp)
    ? resolveSessionAgentMcpContextFile(sessionMcpAgentLaunchContextFile(params.admittedStdio.target.runtimeHome)) : undefined;
  const withNativeContext = (config: McpServerConfig): McpServerConfig => nativeContextFile
    ? { ...config, env: { ...config.env, [SESSION_MCP_CONTEXT_FILE_ENV]: nativeContextFile } } : config;
  const nativeBuiltInServers = nativeContextFile && builtIn.mcpServers.happier
    ? { ...builtIn.mcpServers, happier: withNativeContext(builtIn.mcpServers.happier) } : builtIn.mcpServers;
  const advertisedBuiltInMcpServers = params.includeHappierMcpServer === false ? emptyMcpServers : nativeBuiltInServers;
  const contextFile = nativeContextFile ?? builtIn.happierMcpServer.contextFilePath;
  const agentEnvironment = contextFile ? Object.freeze({ [SESSION_MCP_CONTEXT_FILE_ENV]: contextFile }) : undefined;
  const readAgentEnvironment = () => builtIn.happierMcpServer.localContext ? agentEnvironment : undefined;

  const naming = 'readToolNames' in builtIn.happierMcpServer && nativeBuiltInServers.happier
    ? { resolveMcpToolNaming: createHappierMcpToolNamingResolver(nativeBuiltInServers.happier, builtIn.happierMcpServer.readToolNames) }
    : {};
  const registerManagedNativeConfigs = async (): Promise<Record<string, McpServerConfig>> => {
    if (!managedNativeMcp) return {};
    const register = builtIn.happierMcpServer.registerManagedRelay;
    if (!register) throw new Error('Managed native MCP requires the Session MCP relay');
    const names = [...customServers.keys()].filter(shouldRegisterManagedRelay);
    const registrations = await Promise.all(names.map(async name => [name, await register(name, customBridge)] as const));
    return Object.fromEntries(registrations.map(([name, registration]) =>
      [name, withNativeContext(resolveHappierMcpServerConfig(registration, params.managedHappierBinaryPath))]));
  };
  const resolveManagedToolNaming = (configs: Record<string, McpServerConfig>) => {
    const managedToolNaming = new Map(Object.entries(configs).map(([name, config]) => [name,
      createHappierMcpToolNamingResolver(config, async signal => (await customBridge.listNative(name, signal)).tools.map(tool => tool.name), name)]));
    return managedToolNaming.size === 0 ? naming : { resolveMcpToolNaming: (async (request, options) => {
      const resolve = managedToolNaming.get(request.serverName) ?? naming.resolveMcpToolNaming;
      return await resolve?.(request, options) ?? null;
    }) satisfies NonNullable<AgentSessionMcpService['resolveToolNaming']> };
  };
  if (operationContext && !await operationContext.isCurrent()) {
    await retireUnpublishedBridge();
    throw new McpServerCatalogUnavailableError('scope-retired');
  }
  recordStartupPhase('account_currentness');

  if (admittedManagedMcp) {
    customIdentities = admittedManagedMcp.mcpServerIdentities;
    const { readAdmittedManagedMcp } = params;
    let current = Promise.resolve(admittedManagedMcp);
    const readConfig = async (source: string) => {
      const config = (await current).mcpServers[source];
      if (!config) throw new Error(`"${source}" didn't start again after Happier restarted on this computer. Stop this Session and send a message to start it again.`);
      return config;
    };
    const renew = readAdmittedManagedMcp && (async (source: string, ended: McpServerConfig, signal: AbortSignal) => {
      // One new preparation serves every server of the Session, also one that notices later.
      const held = current;
      if ((await held).mcpServers[source] === ended && current === held) {
        const next = readAdmittedManagedMcp(signal);
        current = next;
        next.catch(() => { if (current === next) current = held; });
      }
      return await readConfig(source);
    });
    for (const [source, config] of Object.entries(admittedManagedMcp.mcpServers)) {
      const identity = customIdentities[source];
      const known = admittedManagedMcp.mcpToolApprovalSettings[source];
      // Only for a search. Whether a tool may run stays with the daemon, which reads the current policy.
      if (identity) customServers.set(source, { id: identity.serverId, source, connection: renew
        ? { kind: 'lazy', resolve: async () => ({ kind: 'stdio', config: await readConfig(source), renew: (ended, signal) => renew(source, ended, signal) }) }
        : { kind: 'stdio', config },
        settings: { title: identity.serverTitle, ...(known?.tools.length ? { toolsSnapshot: {
          tools: known.tools.filter(tool => isExposedCustomMcpTool(known.policy, tool.name)) } } : {}) } });
    }
    updateCodeMode();
    try {
      const configs = await registerManagedNativeConfigs();
      const mcpServers = mergeWithBuiltInHappierMcpServer({ builtIn: advertisedBuiltInMcpServers, extra: configs });
      const mcpServerIdentities = Object.fromEntries(Object.keys(configs).map(name =>
        [name, { ...customIdentities[name]!, managedDispatch: true as const }]));
      recordStartupPhase('completed');
      return { ...resolveManagedToolNaming(configs), happierMcpServer: ownedBridge,
        get sessionMcpContext() { return builtIn.happierMcpServer.localContext; },
        get agentEnvironment() { return readAgentEnvironment(); }, codeMode, mcpServers, mcpServerIdentities,
        mcpServersStrictMode: admittedManagedMcp.mcpServersStrictMode, mcpToolPolicy: admittedManagedMcp.mcpToolPolicy,
        resolvedServers: projectResolvedMcpServers({ mcpServers, identities: mcpServerIdentities,
          scope: { sessionId: params.session.sessionId, directory: params.directory } }),
      };
    } catch (error) {
      await retireUnpublishedBridge();
      throw error;
    }
  }

  if (!accountSettings || !accountCredentials) {
    await disposePluginAttachments();
    try {
      const relayConfigs = relayReviewedExtras ? await registerManagedNativeConfigs() : undefined;
      const extra = relayConfigs ?? resolvedMcpServers;
      const mcpServers = extra
        ? mergeWithBuiltInHappierMcpServer({ builtIn: advertisedBuiltInMcpServers, extra })
        : advertisedBuiltInMcpServers;
      const mcpServerIdentities = relayConfigs && Object.fromEntries(Object.keys(relayConfigs).map(name =>
        [name, { serverId: name, serverTitle: name, managedDispatch: true as const }]));
      recordStartupPhase('completed');
      return { ...(relayConfigs ? resolveManagedToolNaming(relayConfigs) : naming), happierMcpServer: ownedBridge,
        get sessionMcpContext() { return builtIn.happierMcpServer.localContext; },
        get agentEnvironment() { return readAgentEnvironment(); }, codeMode, mcpServers,
        ...(mcpServerIdentities ? { mcpServerIdentities } : {}),
      };
    } catch (error) {
      await retireUnpublishedBridge();
      throw error;
    }
  }

  if (!mcpSettings || !resolvedSelection) {
    await disposePluginAttachments();
    const reach: ReadRecoveredMcpReach | undefined = accountCredentials && !managedMcpExplicitlyEmpty
      && (nativeMcpEligible || selectForSessionTools) ? async (snapshot, signal) => {
        const catalog = snapshot.mcpServerCatalog;
        if (catalog?.status !== 'ready' || catalog.authority !== 'active') return null;
        const settings = readMcpServersSettingsFromAccountSettings(snapshot);
        const preparation = await pluginPort?.prepare({ catalog: catalog.catalog, directory: params.directory, signal });
        try {
          const items = preparation?.items ?? await pluginRegistry?.projectMcpServerItems?.(catalog.catalog) ?? [];
          const { context } = await selectManagedMcp(accountCredentials, settings, items, nativeServerNames, signal);
          return { context, settings, mcpPluginItems: items, catalog: { revision: catalog.revision, authority: catalog.authority } };
        } finally {
          await preparation?.dispose().catch(() => logger.debug('[mcp] Could not release catalog observation'));
        }
      } : undefined;
    recordStartupPhase('completed');
    return { ...naming, happierMcpServer: ownedBridge,
      get sessionMcpContext() { return builtIn.happierMcpServer.localContext; },
      get agentEnvironment() { return readAgentEnvironment(); }, codeMode,
      mcpServers: advertisedBuiltInMcpServers, ...(reach ? { reach } : {}) };
  }

  const invocationSnapshot = await (async () => {
    try {
      await assertCatalogCurrent();
      const snapshot = operationContext ? operationContext.readSnapshot() : accountSnapshot;
      if (operationContext && !snapshot) throw new McpServerCatalogUnavailableError('scope-retired');
      return snapshot;
    } catch (error) {
      await retireUnpublishedBridge();
      throw error;
    }
  })();
  const savedSecretMaterializer = params.savedSecretMaterializer ?? (invocationSnapshot ? undefined : createSavedSecretMaterializerV1({
    accountSettings,
    ...readAccountSettingsSecretReadCustody(accountCredentials),
    resources: savedSecretResources,
    resourceCatalogState: savedSecretCatalogState,
  }));

  const attestation = SessionAttestedContextV1Schema.safeParse(params.session.getMetadataSnapshot?.()?.attestedContext);
  const requestAuthByServerId: Record<string, McpRequestAuthCapability> = {};
  const requestAuthFailuresByServerId: Record<string, McpRequestAuthFailureCode> = {};
  const requestAuthDiagnosticsByServerId: Record<string, Readonly<{
    failureCode: ReturnType<typeof readMcpRequestAuthDiagnosticCode>;
    failureCheckpoint: 'request_auth_port' | 'request_auth_open' | 'daemon_service_dispatch';
  }>> = {};
  const requestAuthPort = scopedSession.getMcpRequestAuthPort?.();
  const materializationIds = new Set<string>();
  const retireRequestAuth = async () => {
    const retiring: Promise<unknown>[] = [];
    for (const materializationId of materializationIds) {
      materializationIds.delete(materializationId);
      const retirement = requestAuthPort?.close({ materializationId }).catch(() => {
        logger.debug('[mcp] Request-auth capability retirement failed');
      });
      if (retirement) retiring.push(retirement);
    }
    await Promise.all(retiring);
  };
  let materialized: Awaited<ReturnType<typeof materializeMcpServerConfigRecord>>;
  const lazyOnDemandNames = onDemandServers.size > 0
    ? new Set(onDemandServers.keys()) : undefined;
  const openLazyRequestAuth = lazyOnDemandNames
    ? async (input: Readonly<{ serverId: string; serverName: string; resolvedUrl: string; signal: AbortSignal }>) => {
      input.signal.throwIfAborted();
      if (!requestAuthPort) {
        throw Object.assign(new Error('mcp_request_auth_unavailable'), { code: 'mcp_request_auth_unavailable' });
      }
      const executionRun = readRequestAuthExecutionRun();
      if (requiresRequestAuthExecutionRun && !executionRun) {
        throw Object.assign(new Error('mcp_request_auth_not_active'), { code: 'mcp_request_auth_not_active' });
      }
      const materializationId = randomUUID();
      let capability: McpRequestAuthCapability;
      try {
        capability = await requestAuthPort.open({
          serverId: input.serverId,
          resource: canonicalMcpOAuthResourceUrlV1(input.resolvedUrl),
          materializationId,
          ...(daemonPluginPreparation && isMcpPluginItemIdV1(input.serverId)
            ? { pluginPreparationId: daemonPluginPreparation.preparationId } : {}),
          ...(executionRun ? { executionRun } : {}),
        });
      } catch (error) {
        const failureCode = readMcpRequestAuthFailureCode(error);
        if (failureCode === 'mcp_sign_in_required') throw new RemoteMcpAuthenticationRequiredError();
        throw Object.assign(new Error(failureCode), { code: failureCode });
      }
      materializationIds.add(materializationId);
      return {
        capability,
        dispose: async () => {
          if (!materializationIds.delete(materializationId)) return;
          await requestAuthPort.close({ materializationId }).catch(() => {
            logger.debug('[mcp] Request-auth capability retirement failed');
          });
        },
      };
    }
    : undefined;
  try {
    const authIssuances = await Promise.allSettled(Object.entries(resolvedSelection.selectedServersByName).map(async ([serverName, { config: server }]) => {
      const remote = server.remote;
      if (server.transport === 'stdio' || remote?.auth?.kind !== 'oauth') return;
      if (lazyOnDemandNames?.has(serverName)) return;
      if (!requestAuthPort) {
        requestAuthFailuresByServerId[server.id] = 'mcp_request_auth_unavailable';
        requestAuthDiagnosticsByServerId[server.id] = { failureCode: 'mcp_request_auth_unavailable', failureCheckpoint: 'request_auth_port' };
        return;
      }
      const materializationId = randomUUID();
      const executionRun = readRequestAuthExecutionRun();
      if (requiresRequestAuthExecutionRun && !executionRun) throw new Error('mcp_request_auth_not_active');
      try {
        const capability = await requestAuthPort.open({
          serverId: server.id,
          resource: canonicalMcpOAuthResourceUrlV1(remote.url),
          materializationId,
          ...(daemonPluginPreparation && isMcpPluginItemIdV1(server.id)
            ? { pluginPreparationId: daemonPluginPreparation.preparationId } : {}),
          ...(executionRun ? { executionRun } : {}),
        });
        materializationIds.add(materializationId);
        requestAuthByServerId[server.id] = capability;
      } catch (error) {
        requestAuthFailuresByServerId[server.id] = readMcpRequestAuthFailureCode(error);
        requestAuthDiagnosticsByServerId[server.id] = readMcpRequestAuthFailureDiagnostic(error);
        // The materializer owns strict refusal versus optional omission, using
        // the safe failure code rather than the port's private exception text.
      }
    }));
    // Every open owns a distinct capability. Join before materialization or
    // cleanup so a late successful sibling cannot escape the profile lifetime.
    for (const issuance of authIssuances) if (issuance.status === 'rejected') throw issuance.reason;
    recordStartupPhase('request_auth');
    materialized = await materializeManagedMcpConfigs({
      ...(invocationSnapshot ? { snapshot: invocationSnapshot } : {}),
      selection: resolvedSelection,
      ...(operationContext ? { operationContext } : {}),
      secretSources: params.session.getSecretSources?.() ?? pluginRegistry?.secretSources,
      signal: sourceSignal,
      ...(savedSecretMaterializer ? { savedSecretMaterializer } : {}),
      materialize: async materializer => await materializeMcpServerConfigRecord({
        resolved: {
          directory: params.directory,
          strictMode: resolvedSelection.strictMode,
          serversByName: resolvedSelection.selectedServersByName,
        },
        savedSecretMaterializer: materializer,
        session: { sessionId: params.session.sessionId,
          ...(attestation.success ? { attestedContext: attestation.data } : {}) },
        processEnv: params.admittedStdio?.environment ?? env,
        ...(params.expansionEnv ? { expansionEnv: params.expansionEnv } : {}),
        tmpDir: params.tmpDir ?? null,
        signal: sourceSignal,
        agentLaunchTarget: params.admittedStdio?.target,
        strictMode: resolvedSelection.strictMode,
        requestAuthByServerId,
        requestAuthFailuresByServerId,
        sessionConnections: {
          hostOnlyNames: new Set(Object.keys(resolvedSelection.selectedServersByName)),
          ...(lazyOnDemandNames ? { lazyNames: lazyOnDemandNames, openLazyRequestAuth } : {}),
        },
      }),
    });
    recordStartupPhase('config_materialization', {
      materializedServers: Object.keys(materialized.sessionConnections ?? {}).map(wireName => ({
        serverId: resolvedSelection?.itemsByName[wireName]?.serverId, wireName,
      })),
    });
  } catch (error) {
    await retireUnpublishedBridge();
    await retireRequestAuth();
    throw error;
  }
  const retireUnpublishedMaterial = () => {
    try { materialized.cleanup(); }
    catch { logger.debug('[mcp] Unpublished MCP material cleanup failed'); }
  };
  try {
    if (operationContext && !await operationContext.isCurrent()) throw new McpServerCatalogUnavailableError('scope-retired');
    await assertCatalogCurrent();
  } catch (error) {
    await retireUnpublishedBridge();
    retireUnpublishedMaterial();
    await retireRequestAuth();
    throw error;
  }
  recordStartupPhase('account_currentness');

  if (materialized.warnings.length > 0) {
    logger.debug('[mcp] Materialization warnings', {
      warningCount: materialized.warnings.length,
      warnings: materialized.warnings.map((w) => ({ serverName: w.serverName, code: w.code,
        serverId: resolvedSelection.itemsByName[w.serverName]?.serverId,
        ...requestAuthDiagnosticsByServerId[resolvedSelection.itemsByName[w.serverName]?.serverId ?? ''] })),
    });
  }
  selectedMaterials = materialized.selectedMaterials ?? [];
  if (!resolvedExtras) setCustomServers(materialized.sessionConnections ?? {});
  updateCodeMode();
  const serversById = resolvedMcpServers ? null : new Map(mcpSettings.servers.map(server => [server.id, server] as const));
  const bindingsById = resolvedMcpServers ? null : new Map(mcpSettings.bindings.map(binding => [binding.id, binding] as const));
  customIdentities = Object.fromEntries(resolvedMcpServers ? [] : [...customServers.keys()].flatMap(name => {
    const item = resolvedSelection.itemsByName[name];
    const server = item?.serverId ? serversById?.get(item.serverId) : undefined;
    const identity = resolvedSelection.mcpServerIdentities[name];
    if (!identity) return [];
    if (!server) return [[name, identity]];
    const candidateBinding = item?.bindingId ? bindingsById?.get(item.bindingId) : undefined;
    const binding = candidateBinding && candidateBinding.serverId === server.id ? candidateBinding : undefined;
    const usage = binding?.enabled && mcpCatalog?.status === 'ready' && mcpCatalog.authority === 'active' && typeof mcpCatalog.revision === 'number'
      ? { serverId: server.id, bindingId: binding.id, serverRevision: server.updatedAt, bindingRevision: binding.updatedAt, catalogRevision: mcpCatalog.revision } : undefined;
    return [[name, { ...identity, ...(usage ? { usage } : {}) }]];
  })) as Record<string, McpServerIdentity>;
  const managedNativeConfigs = await registerManagedNativeConfigs().catch(async error => {
      await retireUnpublishedBridge();
      retireUnpublishedMaterial();
      await retireRequestAuth();
      throw error;
  });
  const admittedOnDemandServers = preparesAdmittedRelays && codeModeEnabled
    ? Object.fromEntries([...onDemandServers].filter(([name]) => Object.hasOwn(managedNativeConfigs, name)))
    : undefined;
  const extra = resolvedMcpServers ?? managedNativeConfigs;
  const merged = mergeWithBuiltInHappierMcpServer({ builtIn: advertisedBuiltInMcpServers, extra });
  const warningsByName = new Map([...materialized.warnings,
    ...refusedPluginServerNames.map(serverName => ({ serverName, code: 'invalid_server' as const, detail: 'mcp_list_failed' }))]
    .filter(warning => !Object.hasOwn(merged, warning.serverName))
    .map(warning => [warning.serverName, warning]));
  try {
    const unchecked = daemonPluginPreparation?.uncheckedPluginNames ?? [];
    const uncheckedPlugins = unchecked === 'all'
      ? [{ kind: 'mcp_server' as const, name: 'Plugins', code: 'plugin_account_list_failed',
        detail: "they couldn't be checked, so their tools are missing; tried again at the next start" }]
      : unchecked.map(name => ({ kind: 'mcp_server' as const, name, code: 'plugin_account_census_failed',
        detail: "it couldn't be checked and is tried again at the next start" }));
    await publishCapabilityNotice([...uncheckedPlugins, ...[...warningsByName.values()].map(warning => ({
      kind: 'mcp_server' as const, name: warning.serverName,
      itemId: resolvedSelection.itemsByName[warning.serverName]?.serverId,
      code: warning.code, detail: warning.detail,
    }))]);
  } catch (error) {
    await retireUnpublishedBridge();
    retireUnpublishedMaterial();
    await retireRequestAuth();
    throw error;
  }
  recordStartupPhase('capability_notice');

  const mcpServerIdentities = Object.fromEntries(Object.keys(managedNativeConfigs).flatMap(name =>
    customIdentities[name] ? [[name, { ...customIdentities[name], managedDispatch: true as const }]] : []));
  const mcpToolPolicy = resolveManagedMcpToolPolicy({ settings: mcpSettings, mcpServerIdentities,
    control: params.mcpToolControl, permissionMode: String(scopedSession.getPermissionMode?.() ?? 'default') });
  if (customBridge.apps) {
    const apps = customBridge.apps;
    const refused = { ok: false, errorCode: 'permission_denied', error: 'The Session did not admit this app request.' } as const;
    const invalid = { ok: false, errorCode: 'invalid_action_input', error: 'Invalid MCP App request.' } as const;
    scopedSession.rpcHandlerManager.registerHandler<unknown>(SESSION_RPC_METHODS.SESSION_MCP_APP_RESOURCE_READ_V1, async (raw, context) => {
      const parsed = McpAppResourceReadInputV1Schema.safeParse(raw);
      if (!parsed.success) return invalid;
      if (context?.authorization?.kind !== 'session.mcpApp' || parsed.data.sessionId !== context.authorization.sessionId) return refused;
      return await apps.read(parsed.data.appRef, context.signal);
    });
    scopedSession.rpcHandlerManager.registerHandler<unknown>(SESSION_RPC_METHODS.SESSION_MCP_APP_TOOL_CALL_V1, async (raw, context) => {
      const parsed = McpAppToolCallInputV1Schema.safeParse(raw);
      if (!parsed.success) return invalid;
      if (context?.authorization?.kind !== 'session.mcpApp' || parsed.data.sessionId !== context.authorization.sessionId) return refused;
      return await apps.call(parsed.data, context.authorization.accountId, context.signal);
    });
  }
  recordStartupPhase('completed');
  return {
    ...resolveManagedToolNaming(managedNativeConfigs),
    happierMcpServer: {
      ...ownedBridge,
      get localContext() { return builtIn.happierMcpServer.localContext; },
      stop: async () => {
        try { await ownedBridge.stop(); }
        finally {
          try { await materialized.cleanup(); }
          finally { await retireRequestAuth(); await disposePluginAttachments(); }
        }
      },
    },
    get sessionMcpContext() { return builtIn.happierMcpServer.localContext; },
    get agentEnvironment() { return readAgentEnvironment(); },
    codeMode,
    mcpServers: merged,
    ...(admittedOnDemandServers ? { admittedOnDemandServers } : {}),
    ...(materialized.selectedMaterials ? { selectedMaterials: materialized.selectedMaterials } : {}),
    ...(params.admittedStdio ? { prepareTransport: ((config, signal) => params.admittedStdio!.prepareTransport({
      config, selectedMaterials: materialized.selectedMaterials ?? [], signal,
    })) satisfies PrepareMcpStdioTransport } : {}),
    mcpServersStrictMode: mcpSettings.strictMode,
    mcpServerIdentities,
    ...(!resolvedMcpServers ? { reach: { context: resolvedSelection.context, settings: mcpSettings, mcpPluginItems,
      ...(mcpCatalog?.status === 'ready' ? { catalog: { revision: mcpCatalog.revision, authority: mcpCatalog.authority } } : {}),
      selectedServerIds: resolvedSelection.mcp.items.filter(item => item.selected).map(item => item.id) } } : {}),
    resolvedServers: projectResolvedMcpServers({ mcpServers: merged, identities: mcpServerIdentities,
      scope: { sessionId: params.session.sessionId, directory: params.directory } }),
    ...(mcpToolPolicy ? { mcpToolPolicy } : {}),
  };
  } catch (error) {
    await disposePluginAttachments();
    throw error;
  }
}
