import type { SessionSpawnLaunchErrorV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnLaunchErrorV1';
import { readAgentStartupFailureCode } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { resolveRetainedTeamProviderBindingRevisionV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { isPluginError } from '@happier-dev/plugin-sdk';
import { projectPluginFailureMessage } from '@happier-dev/protocol/plugins/failureProjection';
import { REQUESTER_AGENT_HOME_UNAVAILABLE_MESSAGE, SPAWN_SESSION_ERROR_CODES, projectSpawnValidationFailure } from '@/session/shared/spawnSessionContract';
import { describeUnknownToolListActions } from '@/agent/permissions/toolListActions';
import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import type { SpawnSessionErrorCode } from '@/session/shared/spawnSessionContract';
import { ConnectedServiceBindingsV2IngressSchema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { SessionEnvOverlayV1Schema } from '@happier-dev/protocol/spawn/envOverlay';
import { SessionIdentityAdditionsV1Schema } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import type { ProviderErrorV1, SessionEnvOverlayV1 } from '@happier-dev/protocol';
import { resolveMachineAgentExecutionPlacementV1 } from '@happier-dev/protocol/machines/agentIsolationV1';
import type { HostAgentIsolationLaunchContext } from '../agentIsolation/agentIsolationLaunchPolicy';
import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';
import type { ProviderBindingLaunchHandoffV1 } from '@/plugins/runtime/providerBindings/handoff';
import { AgentProviderRequirementsV1Schema } from '@happier-dev/protocol/providers/compatibility/v1';
import { readCanonicalSpawnRuntimeSelection } from '@/rpc/handlers/spawnRuntimeSelection';
import { expandEnvironmentVariables } from '@/utils/expandEnvVars';
import { sanitizeEnvVarRecord } from '@/terminal/runtime/envVarSanitization';
import { buildScopedProcessEnv, mergeProcessEnv } from '@/utils/processEnv/buildScopedProcessEnv';
import {
  createDaemonSpawnToolResolutionContext,
  type DaemonSpawnHooks,
} from '../spawnHooks';
import { buildAuthEnvUnexpandedErrorMessage, findUnexpandedAuthEnvironmentReferences } from './authEnvValidation';
import {
  SESSION_DIRECTORY_KIND_ENV,
  SESSION_MACHINE_WORKSPACE_PATH_ENV,
  SESSION_REQUESTED_DIRECTORY_ENV,
} from '@/agent/runtime/resolveRequestedSessionDirectory';
import {
  HAPPIER_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY,
  HAPPIER_SESSION_CONNECTED_SERVICES_UPDATED_AT_ENV_KEY,
  serializeSessionConnectedServicesBindingsForEnv,
} from '@/agent/runtime/sessionConnectedServicesBindingsEnv';
import {
  HAPPIER_SESSION_CONNECTED_SERVICE_MATERIALIZATION_IDENTITY_ENV_KEY,
  serializeSessionConnectedServiceMaterializationIdentityForEnv,
} from '@/agent/runtime/sessionConnectedServiceMaterializationIdentityEnv';
import { resolveConcreteBackendTargetRefV2 } from '@/session/backendTargets/resolveConcreteBackendTargetRefs';
import { dispatchDaemonSpawnHookEvent } from '@/plugins/runtime/hooks/execution/dispatchDaemonSpawnHookEvent';
import { HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR } from './spawnExplicitEnvKeysMarker';
import { stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { absolutePathFromWorkingDirectory } from '@happier-dev/cli-common/path';
import { readAgentCliOverrideForRuntime, resolveAgentCliOverrideEnvKey } from '@happier-dev/cli-common/agents/resolution';
import { refuseSpawnLaunchProfile, type AdmittedPresetEnvironment } from './resolveSpawnLaunchProfileDefaults';
import { hasAgentConnectedAccount, leavesOwnSignInOut, picksAgentSignIn, prepareAgentLaunchEnvironment, withoutReplacedPresetKeys } from '@/agent/runtime/launchEnvironment';
import { readAccountSettingsEnvironmentOverrideKeys } from '@/settings/applyAccountSettingsToProcessEnv';
import type { ConnectedServicesMaterializationDiagnostic } from '@/daemon/connectedServices/materialization/materializer';
import {
  HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY,
  readConnectedServiceMaterializedEnvKeysFromEnv,
  serializeConnectedServiceMaterializedEnvKeys,
} from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import {
  type AgentSpawnQualifiedPurposeBindingSnapshot,
} from '@/daemon/connectedServices/requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import { buildMissingAgentCliCommandErrorMessage, readMissingChosenAgentProgramMessage } from '@/packagedRuntime/managedTools/requireAgentCliCommand';
import { readHeldNativeAgentCliAuthStatus } from '@/capabilities/cliAuth/heldNativeAgentCliAuthStatus';
import {
  resolveAgentCliLaunchSpecForSession,
  type AgentCliLaunchSpec,
} from '@/packagedRuntime/managedTools/requireAgentCliLaunchSpec';
import {
  isSessionControlEnvKey,
  SESSION_START_LEFT_SIGN_IN_OUT_ENV_KEY,
  stripSessionControlEnvOverrides,
} from '@/session/runtime/control/sessionControlEnvironment';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { resolveSpawnHookInstallablesRegistry } from './spawnHookInstallablesRegistry';
import { resolveExistingSessionHandoffState } from '@/session/handoff/agentBundle/import';
import { requiresAgentSessionCli } from '@/agent/catalog/runtimeEntry';
import { isPrimaryAgentContributionDefinition } from '@/plugins/projection/registry/agentContributionDefinition';
import { resolveAgentCliRuntimeSpecForLookupId } from '@/packagedRuntime/managedTools/requireAgentCliCommand';
import { resolveMemberRunnableAgentCliLaunch, type MemberAgentCliLaunchContext } from '@/plugins/runtime/exec/system/tools/agentCliBinding';
import { readSessionModelSelectionV2FromMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { omitNativeSignInStandIns, resolveAgentNativeHomeLaunchEnvironment, resolveOrdinaryNativeHome } from '@/agent/runtime/resolveAgentNativeHomeLaunchEnvironment';

export type AdmittedProviderToolPrerequisites = (basis: Readonly<{
  agentId: string | null;
  registry?: ResolvedExecutablePluginRuntimeRegistry;
  processEnv: NodeJS.ProcessEnv;
}>) => boolean;

type ResolveSpawnChildEnvironmentSuccess = {
  ok: true;
  expandedEnvironmentVariables: Record<string, string>;
  extraEnvForChild: Record<string, string>;
  unsetEnvKeys?: readonly string[];
  providerEnvKeys?: readonly string[];
  providerBindingLaunchHandoff?: ProviderBindingLaunchHandoffV1;
  /** Exact non-secret built-in Agent CLI launch admitted for this spawn. */
  agentCliLaunchSpec?: AgentCliLaunchSpec;
  admittedAgentCliLaunch?: AdmittedSpawnAgentCliLaunch;
  providerToolPrerequisitesAdmitted?: AdmittedProviderToolPrerequisites;
  cleanupOnFailure: (() => void | Promise<void>) | null;
  cleanupOnExit: (() => void | Promise<void>) | null;
  materializationDiagnostics?: readonly ConnectedServicesMaterializationDiagnostic[];
};

type ResolveSpawnChildEnvironmentFailure = {
  ok: false;
  errorCode: SpawnSessionErrorCode;
  errorMessage: string;
  agentId?: string;
  errorDetail?: SessionSpawnLaunchErrorV1;
  providerError?: ProviderErrorV1;
  cleanupOnFailure: (() => void | Promise<void>) | null;
  cleanupOnExit: (() => void | Promise<void>) | null;
  materializationDiagnostics?: readonly ConnectedServicesMaterializationDiagnostic[];
};

export type ResolveSpawnChildEnvironmentResult =
  | ResolveSpawnChildEnvironmentSuccess
  | ResolveSpawnChildEnvironmentFailure;

/** Every variable the Agent declares as its own sign-in or Provider credential. */
export function readAgentCredentialEnvironmentNames(
  agent: ReturnType<ResolvedExecutablePluginRuntimeRegistry['contributes']['agentDefinitionsById']['get']>,
): ReadonlySet<string> {
  const requirements = AgentProviderRequirementsV1Schema.safeParse(agent?.definition.providerRequirements);
  return new Set([
    ...(agent?.cliMetadata?.auth.environmentVariables ?? []),
    ...(requirements.success ? requirements.data.authIsolation.ownedEnvKeys : []),
  ]);
}

export function expandSpawnProfileEnvironment(
  profileEnv: Readonly<Record<string, string>>,
  profileId: string | undefined,
  processEnv: NodeJS.ProcessEnv,
  allowNativeAccountCredentials = true,
  literalNames?: ReadonlySet<string>,
  onUnresolvedReferences?: (key: string, names: readonly string[]) => void,
): Record<string, string> {
  const sessionProfileEnv: Record<string, string> = profileId === undefined ? {} : { HAPPIER_SESSION_PROFILE_ID: profileId };
  return expandEnvironmentVariables(
    { ...profileEnv, ...sessionProfileEnv },
    allowNativeAccountCredentials ? processEnv : {},
    { literalNames, onUnresolvedReferences },
  );
}

/** An admitted Agent can have no external CLI when its current Session factory owns execution. */
export type AdmittedSpawnAgentCliLaunch = Readonly<{ ok: true; launchSpec?: AgentCliLaunchSpec }>;

/** Select the executable in the admitted launch scope. */
export async function validateSpawnAgentCliLaunch(input: Readonly<{
  memberAgentCliLaunch?: MemberAgentCliLaunchContext;
  signal?: AbortSignal;
  agentId: string;
  options: SpawnSessionOptions;
  processEnv: NodeJS.ProcessEnv;
  happyHomeDir?: string;
  profileEnvironmentVariables?: Readonly<Record<string, string>>;
  admittedPresetEnvironment?: AdmittedPresetEnvironment;
  /** Raw launch values when processEnv already includes the expanded Preset environment. */
  presetLaunchValues?: Readonly<Record<string, string>>;
  /** Baseline for a caller that has already expanded and merged the Preset environment. */
  hostProcessEnv?: NodeJS.ProcessEnv;
  savedSecretEnvironmentNames?: readonly string[];
  allowNativeAccountCredentials?: boolean;
  pluginRuntimeRegistry?: ResolvedExecutablePluginRuntimeRegistry;
  savedSecretOperationContext?: Parameters<typeof resolveAgentCliLaunchSpecForSession>[1]['savedSecretOperationContext'];
  /** The custom Agent a person sent with their start. The installed Account doesn't have it. */
  suppliedDefinition?: Parameters<typeof resolveAgentCliLaunchSpecForSession>[1]['suppliedDefinition'];
}>): Promise<Readonly<
  | AdmittedSpawnAgentCliLaunch
  | { ok: false; errorMessage: string; errorCode?: SpawnSessionErrorCode; errorDetail?: SessionSpawnLaunchErrorV1 }
>> {
  const definition = input.pluginRuntimeRegistry?.contributes.agentDefinitionsById.get(input.agentId)
    ?.richDefinition?.definition;
  if (definition && isPrimaryAgentContributionDefinition(definition) && definition.primary === 'executionRuns') {
    const { errorCode, errorMessage, errorDetail } = projectSpawnValidationFailure(
      'session_creation_unavailable', 'This Agent does not support starting Sessions.',
    );
    return { ok: false, errorCode, errorMessage, errorDetail };
  }
  const profileEnv = input.profileEnvironmentVariables
    ? expandSpawnProfileEnvironment(
      stripSessionControlEnvOverrides(sanitizeEnvVarRecord(input.profileEnvironmentVariables)),
      input.options.profileId, input.processEnv, input.allowNativeAccountCredentials,
      input.savedSecretEnvironmentNames ? new Set(input.savedSecretEnvironmentNames) : undefined,
    ) : {};
  const resolutionOptions = {
    processEnv: mergeProcessEnv({ baseEnv: input.processEnv, explicitEnv: {
      ...profileEnv,
      ...(input.happyHomeDir ? { HAPPIER_HOME_DIR: input.happyHomeDir } : {}),
    } }),
    ...(input.pluginRuntimeRegistry ? { catalogSnapshot: input.pluginRuntimeRegistry.contributes } : {}),
  };
  const memberUsesSuppliedDefinition = Boolean(input.memberAgentCliLaunch && input.suppliedDefinition);
  if (input.memberAgentCliLaunch && !memberUsesSuppliedDefinition && input.pluginRuntimeRegistry
    && !requiresAgentSessionCli(input.agentId, input.pluginRuntimeRegistry)) return { ok: true };
  let launchSpec: AgentCliLaunchSpec | null;
  try {
    launchSpec = input.memberAgentCliLaunch && !memberUsesSuppliedDefinition ? await resolveMemberRunnableAgentCliLaunch({
      agentId: input.agentId, runtimeSpec: resolveAgentCliRuntimeSpecForLookupId(input.agentId, resolutionOptions),
      processEnv: resolutionOptions.processEnv, memberLaunch: input.memberAgentCliLaunch,
    }) : await resolveAgentCliLaunchSpecForSession(input.agentId, {
      ...resolutionOptions, options: input.options, savedSecretOperationContext: input.savedSecretOperationContext,
      suppliedDefinition: input.suppliedDefinition, memberLaunch: input.memberAgentCliLaunch, signal: input.signal,
      hostProcessEnv: input.hostProcessEnv ?? (input.profileEnvironmentVariables ? input.processEnv : undefined),
    });
  } catch (error) {
    if (!isPluginError(error)) throw error;
    const { code } = error;
    if (code !== 'agent_cli_not_runnable' && code !== 'plugin_exec_system_tool_legacy'
      && code !== 'plugin_exec_system_tool_unidentified' && code !== 'plugin_exec_system_tool_unavailable') throw error;
    const { errorCode, errorMessage, errorDetail } = projectSpawnValidationFailure(
      code, code === 'agent_cli_not_runnable' ? undefined : projectPluginFailureMessage(error.message),
    );
    return { ok: false, errorCode, errorMessage, errorDetail };
  }
  if (launchSpec !== null) return { ok: true, launchSpec };
  // Only an admitted, current native Session factory proves that no CLI is required.
  if (input.pluginRuntimeRegistry && !requiresAgentSessionCli(input.agentId, input.pluginRuntimeRegistry)) {
    return { ok: true };
  }
  try {
    // Installing the Agent can't repair a program the person chose, so this is not a missing Agent.
    const runtimeSpec = resolveAgentCliRuntimeSpecForLookupId(input.agentId, resolutionOptions);
    const chosen = input.memberAgentCliLaunch ? null : readMissingChosenAgentProgramMessage(runtimeSpec, resolutionOptions.processEnv);
    if (chosen) {
      const { errorCode, errorMessage, errorDetail } = projectSpawnValidationFailure('agent_program_unavailable', chosen);
      return { ok: false, errorCode, errorMessage, errorDetail };
    }
    const preset = input.admittedPresetEnvironment;
    if (preset && !input.memberAgentCliLaunch) {
      const key = resolveAgentCliOverrideEnvKey(runtimeSpec.id);
      const value = (input.presetLaunchValues ?? input.profileEnvironmentVariables)?.[key];
      const program = readAgentCliOverrideForRuntime(runtimeSpec, resolutionOptions.processEnv);
      if (value !== undefined && preset.extraEnvironmentVariables.some(entry => entry.name === key && entry.value === value)
        && program && (isAbsolute(program) || program.includes('/') || (process.platform === 'win32' && program.includes('\\')))) {
        const path = absolutePathFromWorkingDirectory(program, input.options.directory);
        const missing = await stat(path).then(() => false, (error: unknown) =>
          error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR'));
        if (missing) {
          const { errorCode, errorMessage, errorDetail } = refuseSpawnLaunchProfile(
            { profileId: preset.presetId, reason: 'profile_program_path_missing' },
            `The program path in Preset ${preset.presetName} doesn't exist`,
          );
          return { ok: false, errorCode, errorMessage, errorDetail };
        }
      }
    }
    return { ok: false, errorMessage: buildMissingAgentCliCommandErrorMessage(input.agentId, resolutionOptions) };
  } catch {
    return { ok: false, errorMessage: `Agent '${input.agentId}' has no CLI runtime metadata in the current Agent catalog.` };
  }
}

type LateProviderBindingMaterialization =
  | Readonly<{
      ok: true;
      providerEnvironmentOverlay: SessionEnvOverlayV1;
      providerBindingLaunchHandoff: ProviderBindingLaunchHandoffV1;
      isolatedNativeHome?: import('@/providers/spawn/compose').ComposedProviderBindingMaterialization['isolatedNativeHome'];
      cleanupOnFailure?: (() => void | Promise<void>) | null;
      cleanupOnExit?: (() => void | Promise<void>) | null;
    }>
  | Readonly<{
      ok: false;
      errorCode: SpawnSessionErrorCode;
      errorMessage: string;
      providerError?: ProviderErrorV1;
    }>;

type ProviderBindingPrerequisiteContext = Readonly<{
  v: 1;
  agentTargetKey: string;
  connectionId?: string;
  modelId: string;
}>;

type DaemonSpawnConnectedServicesProjection = NonNullable<
  Parameters<NonNullable<DaemonSpawnHooks['resolveRuntimePrerequisites']>>[0]['connectedServices']
>;

function projectDaemonSpawnConnectedServices(
  value: unknown,
): DaemonSpawnConnectedServicesProjection | undefined {
  try {
    const parsed = ConnectedServiceBindingsV2IngressSchema.safeParse(value);
    if (!parsed.success) return undefined;
    const bindingsByServiceId: Record<
      string,
      DaemonSpawnConnectedServicesProjection['bindingsByServiceId'][string]
    > = {};
    for (const [serviceId, binding] of Object.entries(parsed.data.bindingsByServiceId)) {
      // The legacy Agent daemon-spawn hook cannot represent revision-bound team
      // resource authority. Never down-project it into native/connected V1.
      if (binding.source === 'team_resource') return undefined;
      if (binding.source === 'native') {
        bindingsByServiceId[serviceId] = Object.freeze({ source: 'native' as const });
        continue;
      }
      if (binding.selection === 'profile') {
        bindingsByServiceId[serviceId] = Object.freeze({
          source: 'connected' as const,
          selection: 'profile' as const,
          profileId: binding.profileId,
        });
        continue;
      }
      bindingsByServiceId[serviceId] = Object.freeze({
        source: 'connected' as const,
        selection: 'group' as const,
        groupId: binding.groupId,
        ...(binding.profileId ? { profileId: binding.profileId } : {}),
      });
    }
    return Object.freeze({
      v: 1,
      bindingsByServiceId: Object.freeze(bindingsByServiceId),
    });
  } catch {
    return undefined;
  }
}

function chainCleanupCallbacks(
  first: (() => void | Promise<void>) | null,
  second: (() => void | Promise<void>) | null,
): (() => void | Promise<void>) | null {
  if (!first) return second;
  if (!second) return first;
  return async () => {
    try { await first(); } finally { await second(); }
  };
}

export async function resolveSpawnChildEnvironment(params: {
  agentIsolation?: HostAgentIsolationLaunchContext;
  memberAgentCliLaunch?: MemberAgentCliLaunchContext;
  signal?: AbortSignal;
  admittedAgentCliLaunch?: AdmittedSpawnAgentCliLaunch;
  suppliedDefinition?: Parameters<typeof resolveAgentCliLaunchSpecForSession>[1]['suppliedDefinition'];
  savedSecretOperationContext?: import('@/settings/secrets/hydrateSavedSecretCatalog').SavedSecretOperationContextV1;
  happyHomeDir?: string;
  pluginRuntimeRegistry?: ResolvedExecutablePluginRuntimeRegistry;
  options: SpawnSessionOptions;
  retainedConnectedServices?: SpawnSessionOptions['connectedServices'];
  existingSessionMetadata?: Readonly<Record<string, unknown>> | null;
  /** Home-written inference witness from this Session's protected attach, never Spawn options. */
  acceptedTeamCredentialBinding?: import('@happier-dev/protocol/teams/credentials/sessionBindingIntentV1').SessionTeamCredentialBindingIntentV1 | null;
  /** Registry-resolved routing id for a canonical `agentTarget`. */
  resolvedAgentId?: string | null;
  profileEnvironmentVariables: Record<string, string>;
  admittedPresetEnvironment?: AdmittedPresetEnvironment;
  /** The names above whose value a Saved Secret filled. */
  savedSecretEnvironmentNames?: readonly string[];
  /** Literal environment names supplied by a Session grant. */
  grantedLiteralEnvironmentNames?: readonly string[];
  /** Whether the Agent finds a sign-in outside these values, when this process's own exports don't tell. */
  readsSignInAtStart?: boolean;
  daemonSpawnHooks: DaemonSpawnHooks | null;
  processEnv: NodeJS.ProcessEnv;
  logDebug: (message: string) => void;
  logInfo: (message: string) => void;
  logWarn: (message: string) => void;
  connectedServiceAuth?: {
    env: Record<string, string>;
    unsetEnvKeys?: readonly string[];
    cleanupOnFailure: (() => void | Promise<void>) | null;
    cleanupOnExit: (() => void | Promise<void>) | null;
    diagnostics?: readonly ConnectedServicesMaterializationDiagnostic[];
    targetMaterializedRoot?: string | null;
    qualifiedPurposeBindingSnapshot?: AgentSpawnQualifiedPurposeBindingSnapshot | null;
  } | null;
  providerEnvironmentOverlay?: SessionEnvOverlayV1;
  materializeProviderBindingAfterHooks?: (isolatedNativeHomeSourceRoot: string | undefined) => Promise<LateProviderBindingMaterialization>;
  providerBindingContext?: ProviderBindingPrerequisiteContext;
  providerBindingPrerequisitesOnly?: boolean;
  providerToolPrerequisitesAdmitted?: AdmittedProviderToolPrerequisites;
  runtimePrerequisitesAlreadyResolved?: boolean;
  allowNativeAccountCredentials?: boolean;
  nativeAccountSettings?: Readonly<Record<string, unknown>>;
  separateNativeHome?: boolean;
}): Promise<ResolveSpawnChildEnvironmentResult> {
  try {
    return await resolveSpawnChildEnvironmentImpl(params);
  } catch (error) {
    try {
      await params.connectedServiceAuth?.cleanupOnFailure?.();
    } catch (cleanupError) {
      params.logWarn(
        '[DAEMON RUN] Failed to clean connected-service materialization after environment resolution error',
      );
    }
    throw error;
  }
}

async function resolveSpawnChildEnvironmentImpl(params: {
  agentIsolation?: HostAgentIsolationLaunchContext;
  memberAgentCliLaunch?: MemberAgentCliLaunchContext;
  signal?: AbortSignal;
  admittedAgentCliLaunch?: AdmittedSpawnAgentCliLaunch;
  suppliedDefinition?: Parameters<typeof resolveAgentCliLaunchSpecForSession>[1]['suppliedDefinition'];
  savedSecretOperationContext?: import('@/settings/secrets/hydrateSavedSecretCatalog').SavedSecretOperationContextV1;
  happyHomeDir?: string;
  pluginRuntimeRegistry?: ResolvedExecutablePluginRuntimeRegistry;
  options: SpawnSessionOptions;
  retainedConnectedServices?: SpawnSessionOptions['connectedServices'];
  existingSessionMetadata?: Readonly<Record<string, unknown>> | null;
  acceptedTeamCredentialBinding?: import('@happier-dev/protocol/teams/credentials/sessionBindingIntentV1').SessionTeamCredentialBindingIntentV1 | null;
  resolvedAgentId?: string | null;
  profileEnvironmentVariables: Record<string, string>;
  admittedPresetEnvironment?: AdmittedPresetEnvironment;
  /** The names above whose value a Saved Secret filled. */
  savedSecretEnvironmentNames?: readonly string[];
  /** Literal environment names supplied by a Session grant. */
  grantedLiteralEnvironmentNames?: readonly string[];
  /** Whether the Agent finds a sign-in outside these values, when this process's own exports don't tell. */
  readsSignInAtStart?: boolean;
  daemonSpawnHooks: DaemonSpawnHooks | null;
  processEnv: NodeJS.ProcessEnv;
  logDebug: (message: string) => void;
  logInfo: (message: string) => void;
  logWarn: (message: string) => void;
  connectedServiceAuth?: {
    env: Record<string, string>;
    unsetEnvKeys?: readonly string[];
    cleanupOnFailure: (() => void | Promise<void>) | null;
    cleanupOnExit: (() => void | Promise<void>) | null;
    diagnostics?: readonly ConnectedServicesMaterializationDiagnostic[];
    targetMaterializedRoot?: string | null;
    qualifiedPurposeBindingSnapshot?: AgentSpawnQualifiedPurposeBindingSnapshot | null;
  } | null;
  providerEnvironmentOverlay?: SessionEnvOverlayV1;
  materializeProviderBindingAfterHooks?: (isolatedNativeHomeSourceRoot: string | undefined) => Promise<LateProviderBindingMaterialization>;
  providerBindingContext?: ProviderBindingPrerequisiteContext;
  providerBindingPrerequisitesOnly?: boolean;
  providerToolPrerequisitesAdmitted?: AdmittedProviderToolPrerequisites;
  runtimePrerequisitesAlreadyResolved?: boolean;
  allowNativeAccountCredentials?: boolean;
  nativeAccountSettings?: Readonly<Record<string, unknown>>;
  separateNativeHome?: boolean;
}): Promise<ResolveSpawnChildEnvironmentResult> {
  const startedAt = performance.now();
  let phaseStartedAt = startedAt;
  const recordEnvironmentPhase = (phase: string): void => {
    const now = performance.now();
    params.logInfo(`[DAEMON RUN] Child environment phase ${phase}: durationMs=${Math.round(now - phaseStartedAt)} elapsedMs=${Math.round(now - startedAt)}`);
    phaseStartedAt = now;
  };
  const connectedCleanupOnFailure = params.connectedServiceAuth?.cleanupOnFailure ?? null;
  const connectedCleanupOnExit = params.connectedServiceAuth?.cleanupOnExit ?? null;
  const materializationDiagnostics = params.connectedServiceAuth?.diagnostics;

  const backendTarget = resolveConcreteBackendTargetRefV2(params.options.backendTarget);
  const normalizedResolvedAgentId = typeof params.resolvedAgentId === 'string'
    && params.resolvedAgentId.trim().length > 0
    ? params.resolvedAgentId.trim()
    : null;
  const resolvedAgentId = normalizedResolvedAgentId
    ?? (backendTarget?.sourceKind === 'built_in' ? backendTarget.backendId : null);
  const selectedAgent = resolvedAgentId
    ? params.pluginRuntimeRegistry?.contributes.agentDefinitionsById.get(resolvedAgentId)
    : undefined;
  const registry = params.pluginRuntimeRegistry;
  const acquireCatalogEntry = async () => {
    if (!registry || !resolvedAgentId) return undefined;
    return registry.acquireAgentCatalogEntry
      ? await registry.acquireAgentCatalogEntry(resolvedAgentId)
      : registry.contributes.catalogEntriesById[resolvedAgentId];
  };
  let catalogEntry: ReturnType<typeof acquireCatalogEntry> | undefined;
  const readCatalogEntry = () => catalogEntry ??= acquireCatalogEntry();
  const selectedAgentCredentialEnvironmentVariables = selectedAgent?.cliMetadata?.auth.environmentVariables ?? [];
  const explicitResumeId = readNonBlankOpaqueIdentifier(params.options.resume);
  const runtimeDescriptorV1 = readCanonicalSpawnRuntimeSelection(params.options).runtimeDescriptorV1;
  const connectedServices = projectDaemonSpawnConnectedServices(
    params.options.connectedServices,
  );
  const spawnHookTimestampMs = () => Date.now();
  const spawnHookBackendId = resolvedAgentId ?? backendTarget?.backendId;
  const createToolResolutionContext = (signal?: AbortSignal) =>
    createDaemonSpawnToolResolutionContext({
      // A prerequisite runs the program this start selects, also when its Preset names it.
      get processEnv() { return { ...params.processEnv, ...runtimeSelectionEnv }; },
      ...(params.pluginRuntimeRegistry ? { catalogSnapshot: params.pluginRuntimeRegistry.contributes } : {}),
      ...(signal ? { signal } : {}),
      readAdmittedAgentCli: () => resolvedAgentId && agentCliLaunchSpec
        ? { agentId: resolvedAgentId, launch: agentCliLaunchSpec, member: params.memberAgentCliLaunch } : undefined,
      installablesRegistry: () => resolveSpawnHookInstallablesRegistry(
        params.happyHomeDir,
        params.pluginRuntimeRegistry
          ? { contributions: params.pluginRuntimeRegistry.contributes }
          : {},
      ),
      logInfo: params.logInfo,
      logWarn: params.logWarn,
    });
  const toolResolutionContext = createToolResolutionContext();

  let cleanupOnFailure: (() => void | Promise<void>) | null = null;
  let cleanupOnExit: (() => void | Promise<void>) | null = null;

  let runtimeSelectionEnv: Record<string, string> = {};
  let readsSignInAtStart = false;

  function buildRuntimeSelectionPayload() {
    const admission = params.providerToolPrerequisitesAdmitted;
    const providerToolPrerequisitesAdmitted = params.providerBindingContext
      && !params.memberAgentCliLaunch
      && admission?.({ agentId: resolvedAgentId, registry: params.pluginRuntimeRegistry, processEnv: params.processEnv });
    return {
      ...(runtimeDescriptorV1 ? { runtimeDescriptorV1 } : {}),
      ...(params.providerBindingContext ? { hasExternalModelBinding: true as const } : {}),
      ...(readsSignInAtStart ? { readsSignInAtStart: true as const } : {}),
      ...(providerToolPrerequisitesAdmitted ? { providerToolPrerequisitesAdmitted: true as const } : {}),
      ...(params.options.directory ? { cwd: params.options.directory, directory: params.options.directory } : {}),
      ...(Object.keys(runtimeSelectionEnv).length > 0 ? { env: runtimeSelectionEnv } : {}),
      ...(connectedServices ? { connectedServices } : {}),
    };
  }

  function buildRuntimeSelection() {
    return {
      ...buildRuntimeSelectionPayload(),
      tools: toolResolutionContext,
    };
  }

  async function readPluginSpawnDecision(): Promise<Readonly<{
    allowed: boolean;
    errorMessage: string | null;
    reasonCode?: string;
    agentPluginAllowed?: boolean;
  }>> {
    if (!params.happyHomeDir) {
      return { allowed: true, errorMessage: null };
    }

    const result = await dispatchDaemonSpawnHookEvent({
      happyHomeDir: params.happyHomeDir,
      ...(params.pluginRuntimeRegistry
        ? { runtimeRegistry: params.pluginRuntimeRegistry }
        : {}),
      event: {
        eventId: 'agent.resolvePrerequisites',
        agentId: resolvedAgentId ?? undefined,
        backendId: spawnHookBackendId,
        backendTarget: backendTarget ?? undefined,
        machineId: params.options.machineId,
        cwd: params.options.directory,
        payload: {
          ...(spawnHookBackendId ? { backendId: spawnHookBackendId } : {}),
          ...(backendTarget ? { targetRef: backendTarget } : {}),
          timestampMs: spawnHookTimestampMs(),
          cwd: params.options.directory,
          directory: params.options.directory,
          runtimeSelection: buildRuntimeSelectionPayload(),
          ...(explicitResumeId ? { resumeId: explicitResumeId } : {}),
        },
        contextFactory: ({ signal }) => ({
          signal,
          tools: createToolResolutionContext(signal),
        }),
      },
    });

    const aggregate = result.aggregate;
    const denied = aggregate?.executionKind === 'decide'
      && aggregate.result !== null
      && typeof aggregate.result === 'object'
      && !Array.isArray(aggregate.result)
      && (aggregate.result as { decision?: unknown }).decision === 'deny';

    if (!denied) {
      return {
        allowed: true,
        errorMessage: null,
        agentPluginAllowed: params.providerBindingPrerequisitesOnly === true
          && !!selectedAgent?.pluginId && result.outcomes.some(outcome =>
          outcome.pluginId === selectedAgent.pluginId && outcome.status === 'fulfilled'
          && outcome.result !== null && typeof outcome.result === 'object'
          && Reflect.get(outcome.result, 'decision') === 'allow'),
      };
    }

    for (const outcome of result.outcomes) {
      if (outcome.status === 'rejected' && typeof outcome.error === 'string' && outcome.error.trim().length > 0) {
        return {
          allowed: false,
          errorMessage: outcome.error.trim(),
        };
      }
      if (outcome.status === 'fulfilled' && outcome.result && typeof outcome.result === 'object' && !Array.isArray(outcome.result)) {
        const decision = outcome.result as Record<string, unknown>;
        if (decision.decision !== 'deny') continue;
        const reason = decision.errorMessage ?? decision.message ?? decision.reason;
        const errorMessage = typeof reason === 'string' ? reason.trim() : '';
        const reasonCode = readAgentStartupFailureCode(decision.reasonCode);
        if (errorMessage || reasonCode) {
          return { allowed: false, errorMessage: errorMessage || null, reasonCode: reasonCode ?? undefined };
        }
      }
    }

    return {
      allowed: false,
      errorMessage: 'Plugin spawn prerequisite hook denied daemon spawn.',
    };
  }

  async function readPluginSpawnEnvAugmentation(): Promise<Record<string, string>> {
    if (!params.happyHomeDir) {
      return {};
    }

    const result = await dispatchDaemonSpawnHookEvent({
      happyHomeDir: params.happyHomeDir,
      ...(params.pluginRuntimeRegistry
        ? { runtimeRegistry: params.pluginRuntimeRegistry }
        : {}),
      event: {
        eventId: 'agent.spawnEnv.augment',
        agentId: resolvedAgentId ?? undefined,
        backendId: spawnHookBackendId,
        backendTarget: backendTarget ?? undefined,
        machineId: params.options.machineId,
        cwd: params.options.directory,
        payload: {
          ...(spawnHookBackendId ? { backendId: spawnHookBackendId } : {}),
          timestampMs: spawnHookTimestampMs(),
          cwd: params.options.directory,
          directory: params.options.directory,
          runtimeSelection: buildRuntimeSelectionPayload(),
          ...(explicitResumeId ? { resumeId: explicitResumeId } : {}),
        },
        contextFactory: ({ signal }) => ({
          signal,
          tools: createToolResolutionContext(signal),
        }),
      },
    });

    const aggregate = result.aggregate;
    if (
      aggregate?.executionKind !== 'augment'
      || !aggregate.result
      || typeof aggregate.result !== 'object'
      || Array.isArray(aggregate.result)
    ) {
      return {};
    }

    return sanitizeEnvVarRecord(aggregate.result as Record<string, string>);
  }

  const authEnv: Record<string, string> = {};
  if (params.connectedServiceAuth?.env) {
    Object.assign(authEnv, params.connectedServiceAuth.env);
    cleanupOnFailure = connectedCleanupOnFailure;
    cleanupOnExit = connectedCleanupOnExit;
  }
  const sanitizedAuthEnv = stripSessionControlEnvOverrides(sanitizeEnvVarRecord(authEnv), {
    allowConnectedServiceMaterializerKeys: true,
  });

  let profileEnv: Record<string, string> = {};
  if (Object.keys(params.profileEnvironmentVariables).length > 0) {
    profileEnv = stripSessionControlEnvOverrides(sanitizeEnvVarRecord(params.profileEnvironmentVariables));
    params.logInfo(`[DAEMON RUN] Using GUI-provided profile environment variables (${Object.keys(profileEnv).length} vars)`);
  } else {
    params.logDebug('[DAEMON RUN] No profile environment variables provided by caller; skipping profile env injection');
  }
  const acceptedTeamBinding = params.acceptedTeamCredentialBinding;
  const hasAcceptedTeamPinnedInference = Boolean(params.options.existingSessionId
    && acceptedTeamBinding?.slot.kind === 'provider_model'
    && acceptedTeamBinding.resourceId !== null
    && (acceptedTeamBinding.deliveryMode === 'brokered' || acceptedTeamBinding.deliveryMode === 'direct'
      || (acceptedTeamBinding.deliveryMode === 'vendor-native' && acceptedTeamBinding.nativeDelivery)));
  const hasConnectedAccountAuth = hasAgentConnectedAccount(selectedAgent,
    params.connectedServiceAuth?.qualifiedPurposeBindingSnapshot?.bindings);
  const accountOrProviderPicked = params.providerBindingContext || params.providerEnvironmentOverlay?.length
    || hasConnectedAccountAuth || hasAcceptedTeamPinnedInference;
  if (accountOrProviderPicked) {
    profileEnv = withoutReplacedPresetKeys([selectedAgent], profileEnv, params.savedSecretEnvironmentNames ?? []);
  }

  const explicitEnvKeysForChild = Array.from(new Set<string>([
    ...readAccountSettingsEnvironmentOverrideKeys(params.processEnv),
    ...Object.keys(profileEnv),
    ...Object.keys(sanitizedAuthEnv),
  ]));

  const literalEnvironmentNames = new Set([
    ...params.savedSecretEnvironmentNames ?? [],
    ...params.grantedLiteralEnvironmentNames ?? [],
  ]);
  const unresolvedProfileReferences = new Map<string, readonly string[]>();
  const expandedProfileEnv = expandSpawnProfileEnvironment(
    profileEnv, params.options.profileId, params.processEnv, params.allowNativeAccountCredentials,
    literalEnvironmentNames, (key, references) => unresolvedProfileReferences.set(key, references),
  );
  // Connected Account materialization is producer-authored credential output,
  // not a profile template. Preserve its bytes exactly even when a secret
  // happens to contain `${NAME}` that exists in the daemon environment.
  const literalAuthEnv = sanitizedAuthEnv;

  let extraEnv = { ...expandedProfileEnv, ...literalAuthEnv };
  runtimeSelectionEnv = extraEnv;
  // The start's own sign-in for this Agent: an account, a Provider, a Team credential or a key.
  const signInPicked = accountOrProviderPicked
    || picksAgentSignIn([selectedAgent], { plain: expandedProfileEnv, secretNames: params.savedSecretEnvironmentNames ?? [] });
  readsSignInAtStart = params.readsSignInAtStart ?? (!signInPicked && params.allowNativeAccountCredentials !== false
    && selectedAgentCredentialEnvironmentVariables.some(name => params.processEnv[name]?.trim()));
  params.logDebug(
    `[DAEMON RUN] Final environment variable set prepared (${Object.keys(extraEnv).length} vars)`,
  );

  function validateAgentCliLaunch(agentId: string, processEnv: NodeJS.ProcessEnv) {
    return validateSpawnAgentCliLaunch({ agentId, processEnv, options: params.options,
      ...(Object.keys(expandedProfileEnv).length ? { hostProcessEnv: params.processEnv } : {}),
      admittedPresetEnvironment: params.admittedPresetEnvironment, presetLaunchValues: profileEnv,
      memberAgentCliLaunch: params.memberAgentCliLaunch, suppliedDefinition: params.suppliedDefinition, signal: params.signal,
      pluginRuntimeRegistry: params.pluginRuntimeRegistry,
      savedSecretOperationContext: params.savedSecretOperationContext });
  }

  let agentCliLaunchSpec = params.admittedAgentCliLaunch?.launchSpec;
  // One executable admission per spawn: the final launch reuses this decision.
  let agentCliAdmitted = params.admittedAgentCliLaunch !== undefined;
  const preliminaryIsolation = params.providerBindingPrerequisitesOnly && !params.memberAgentCliLaunch
    ? params.agentIsolation?.read()
    : undefined;
  const memberLaunchPending = preliminaryIsolation
    && resolveMachineAgentExecutionPlacementV1({ policy: preliminaryIsolation, platform: process.platform }) === 'member';
  // Only a new Session is refused; one that already exists keeps opening with the list it has.
  const unknownListedActions = params.options.existingSessionId ? null : describeUnknownToolListActions(params.options);
  if (unknownListedActions) {
    return {
      ok: false,
      errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
      errorMessage: unknownListedActions,
      errorDetail: projectSpawnValidationFailure('tool_list_action_unknown', unknownListedActions).errorDetail,
      cleanupOnFailure,
      cleanupOnExit,
      ...(materializationDiagnostics ? { materializationDiagnostics } : {}),
    };
  }
  if (resolvedAgentId && !memberLaunchPending && !agentCliAdmitted) {
    // Admission precedes prerequisite hooks: dependency setup cannot substitute
    // for the Agent executable or start a download for a missing Agent. A
    // member's admission runs as that member, and the hooks reuse it.
    // As at a Session's birth, the program is looked up on this computer: the start's own sign-in
    // may bring a home of its own, and nothing is installed there.
    const agentCliValidation = await validateAgentCliLaunch(resolvedAgentId, {
      ...mergeProcessEnv({ baseEnv: params.processEnv, explicitEnv: extraEnv }),
      ...(params.memberAgentCliLaunch ? {}
        : Object.fromEntries(Object.keys(literalAuthEnv).map((name) => [name, params.processEnv[name]]))),
      ...(params.happyHomeDir ? { HAPPIER_HOME_DIR: params.happyHomeDir } : {}),
    });
    if (!agentCliValidation.ok) {
      return {
        ok: false,
        errorCode: agentCliValidation.errorCode ?? SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING,
        errorMessage: agentCliValidation.errorMessage,
        ...(agentCliValidation.errorDetail ? { errorDetail: agentCliValidation.errorDetail } : {}),
        agentId: resolvedAgentId,
        cleanupOnFailure,
        cleanupOnExit,
        ...(materializationDiagnostics ? { materializationDiagnostics } : {}),
      };
    }
    agentCliLaunchSpec = agentCliValidation.launchSpec;
    agentCliAdmitted = true;
  }

  if (!memberLaunchPending && (!params.runtimePrerequisitesAlreadyResolved || params.memberAgentCliLaunch)
    && params.daemonSpawnHooks?.resolveRuntimePrerequisites) {
    const validation = await params.daemonSpawnHooks.resolveRuntimePrerequisites(buildRuntimeSelection());
    if (!validation.ok) {
      return {
        ok: false,
        errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
        errorMessage: validation.errorMessage,
        errorDetail: projectSpawnValidationFailure(
          validation.reasonCode ?? 'agent_runtime_prerequisites_refused',
          validation.errorMessage,
        ).errorDetail,
        cleanupOnFailure,
        cleanupOnExit,
        ...(materializationDiagnostics ? { materializationDiagnostics } : {}),
      };
    }
  }

  recordEnvironmentPhase('agent_prerequisites');
  // Provider launches enter this function once after connection/grant
  // authorization and again after their final environment is materialized.
  // The preliminary pass has no member launch material. Validate those
  // prerequisites on the final pass, after the member's executable admission
  // and before delivering the Provider environment to the Agent.
  const shouldResolvePluginPrerequisites = !memberLaunchPending && (
    params.providerBindingPrerequisitesOnly
    || !params.runtimePrerequisitesAlreadyResolved
    || params.pluginRuntimeRegistry !== undefined
    || params.providerBindingContext !== undefined);
  let agentPluginAllowed = false;
  if (shouldResolvePluginPrerequisites) {
    const pluginSpawnDecision = await readPluginSpawnDecision();
    if (!pluginSpawnDecision.allowed) {
      const { errorCode, errorMessage, errorDetail } = projectSpawnValidationFailure(
        pluginSpawnDecision.reasonCode ?? 'plugin_spawn_prerequisite_denied',
        pluginSpawnDecision.errorMessage ?? 'Plugin spawn prerequisite hook denied daemon spawn.',
      );
      return {
        ok: false,
        errorCode,
        errorMessage,
        errorDetail,
        cleanupOnFailure,
        cleanupOnExit,
        ...(materializationDiagnostics ? { materializationDiagnostics } : {}),
      };
    }
    agentPluginAllowed = pluginSpawnDecision.agentPluginAllowed === true;
  }

  recordEnvironmentPhase('plugin_prerequisites');
  if (params.providerBindingPrerequisitesOnly) {
    const providerToolPrerequisitesAdmitted: AdmittedProviderToolPrerequisites | undefined =
      agentPluginAllowed && resolvedAgentId && params.pluginRuntimeRegistry
      ? basis => basis.agentId === resolvedAgentId && basis.registry === params.pluginRuntimeRegistry
        && basis.processEnv === params.processEnv
      : undefined;
    return {
      ok: true,
      expandedEnvironmentVariables: extraEnv,
      extraEnvForChild: {},
      unsetEnvKeys: [],
      providerEnvKeys: [],
      ...(agentCliLaunchSpec ? { agentCliLaunchSpec } : {}),
      ...(agentCliAdmitted ? { admittedAgentCliLaunch: { ok: true, launchSpec: agentCliLaunchSpec } } : {}),
      ...(providerToolPrerequisitesAdmitted ? { providerToolPrerequisitesAdmitted } : {}),
      cleanupOnFailure,
      cleanupOnExit,
      ...(materializationDiagnostics ? { materializationDiagnostics } : {}),
    };
  }

  // The admitted runner has a data-only Agent declaration. Resolve its local
  // native home here and carry it through the existing explicit launch scope.
  const nativeHomeEnvironment = params.nativeAccountSettings && params.allowNativeAccountCredentials !== false
    && !params.memberAgentCliLaunch
    ? stripSessionControlEnvOverrides(await resolveAgentNativeHomeLaunchEnvironment({
        agent: await readCatalogEntry(),
        settings: params.nativeAccountSettings,
        environment: { ...params.processEnv, ...extraEnv },
        directory: params.options.directory,
      }))
    : {};
  explicitEnvKeysForChild.push(...Object.keys(nativeHomeEnvironment));
  // The home a chosen account or Preset names stays; the ordinary one fills a missing or blank value.
  let extraEnvForChild = { ...extraEnv, ...Object.fromEntries(Object.entries(nativeHomeEnvironment)
    .filter(([name]) => !extraEnv[name]?.trim())) };
  delete extraEnvForChild.TMUX_SESSION_NAME;
  delete extraEnvForChild.TMUX_TMPDIR;
  if (params.daemonSpawnHooks?.augmentEnv) {
    let augmentedEnvironment: Record<string, string>;
    try {
      augmentedEnvironment = stripSessionControlEnvOverrides(sanitizeEnvVarRecord(
        params.daemonSpawnHooks.augmentEnv(buildRuntimeSelection()),
      ));
    } catch (error) {
      params.logWarn('[DAEMON RUN] Agent daemon spawn environment hook failed');
      const failure = isPluginError(error)
        ? projectSpawnValidationFailure(error.code, projectPluginFailureMessage(error.message))
        : projectSpawnValidationFailure('agent_spawn_environment_hook_failed', 'Agent daemon spawn environment hook failed.');
      return {
        ok: false,
        errorCode: failure.errorCode,
        errorMessage: failure.errorMessage,
        errorDetail: failure.errorDetail,
        cleanupOnFailure,
        cleanupOnExit,
        ...(materializationDiagnostics ? { materializationDiagnostics } : {}),
      };
    }
    Object.assign(
      extraEnvForChild,
      augmentedEnvironment,
    );
    for (const name of Object.keys(augmentedEnvironment)) {
      literalEnvironmentNames.add(name);
    }
  }
  const pluginAugmentedEnvironment = stripSessionControlEnvOverrides(
    await readPluginSpawnEnvAugmentation(),
  );
  recordEnvironmentPhase('environment_hooks');
  Object.assign(extraEnvForChild, pluginAugmentedEnvironment);
  for (const name of Object.keys(pluginAugmentedEnvironment)) {
    literalEnvironmentNames.add(name);
  }
  function requesterNativeHomeUnavailable(agentId: string): ResolveSpawnChildEnvironmentResult {
    return {
      ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
      errorMessage: REQUESTER_AGENT_HOME_UNAVAILABLE_MESSAGE, agentId,
      errorDetail: projectSpawnValidationFailure('requester_agent_credential_isolation_unavailable', REQUESTER_AGENT_HOME_UNAVAILABLE_MESSAGE).errorDetail,
      cleanupOnFailure, cleanupOnExit, ...(materializationDiagnostics ? { materializationDiagnostics } : {}),
    };
  }
  let requesterNativeHome: Readonly<{ agentId: string; homeKey: string; root: string }> | undefined;
  const nativeHome = params.materializeProviderBindingAfterHooks || params.allowNativeAccountCredentials === false
    ? (await (await readCatalogEntry())?.getConnectedServiceStateSharingDescriptor?.())?.nativeHome
    : undefined;
  if (params.allowNativeAccountCredentials === false && resolvedAgentId) {
    const homeKey = nativeHome?.environmentKey;
    const root = params.connectedServiceAuth?.targetMaterializedRoot;
    if (!homeKey || !root || sanitizedAuthEnv[homeKey] !== root) return requesterNativeHomeUnavailable(resolvedAgentId);
    requesterNativeHome = { agentId: resolvedAgentId, homeKey, root };
  }
  const lateProviderMaterialization = params.materializeProviderBindingAfterHooks
    ? await params.materializeProviderBindingAfterHooks(requesterNativeHome?.root)
    : null;
  recordEnvironmentPhase('provider_materialization');
  if (lateProviderMaterialization && !lateProviderMaterialization.ok) {
    return {
      ok: false,
      errorCode: lateProviderMaterialization.errorCode,
      errorMessage: lateProviderMaterialization.errorMessage,
      ...(lateProviderMaterialization.providerError
        ? { providerError: lateProviderMaterialization.providerError }
        : {}),
      cleanupOnFailure,
      cleanupOnExit,
      ...(materializationDiagnostics ? { materializationDiagnostics } : {}),
    };
  }
  cleanupOnFailure = chainCleanupCallbacks(
    cleanupOnFailure,
    lateProviderMaterialization?.cleanupOnFailure ?? null,
  );
  cleanupOnExit = chainCleanupCallbacks(
    cleanupOnExit,
    lateProviderMaterialization?.cleanupOnExit ?? null,
  );
  const parsedProviderOverlay = SessionEnvOverlayV1Schema.parse([
    ...(params.providerEnvironmentOverlay ?? []),
    ...(lateProviderMaterialization?.providerEnvironmentOverlay ?? []),
  ]);
  const providerEnv: Record<string, string> = {};
  const providerUnsetEnvKeys: string[] = [];
  for (const entry of parsedProviderOverlay) {
    if (entry.source !== 'provider') {
      throw new Error(`Provider environment overlay cannot contain '${entry.source}' operations.`);
    }
    if (isSessionControlEnvKey(entry.name)) continue;
    explicitEnvKeysForChild.push(entry.name);
    if (entry.value === null) providerUnsetEnvKeys.push(entry.name);
    else {
      providerEnv[entry.name] = entry.value;
      literalEnvironmentNames.add(entry.name);
    }
  }
  const providerNativeHome = lateProviderMaterialization?.isolatedNativeHome;
  const requesterNativeHomeRoot = providerNativeHome && providerNativeHome.environmentKey === requesterNativeHome?.homeKey
    ? providerNativeHome.root
    : requesterNativeHome?.root;
  const preparedLaunch = prepareAgentLaunchEnvironment({
    processEnv: params.processEnv, environment: { ...extraEnvForChild, ...providerEnv },
    pickedSignIn: requesterNativeHome || signInPicked || parsedProviderOverlay.length > 0 ? {
      agents: [selectedAgent], values: { ...nativeHomeEnvironment, ...expandedProfileEnv, ...sanitizedAuthEnv, ...providerEnv },
    } : undefined,
    connectedAccountUnsets: params.connectedServiceAuth?.unsetEnvKeys,
    providerUnsets: providerUnsetEnvKeys,
    hostSignIn: params.allowNativeAccountCredentials === false ? {
      kind: 'withheld',
      agentCliPathKey: resolvedAgentId ? resolveAgentCliOverrideEnvKey(selectedAgent?.runtimeSpec?.id ?? resolvedAgentId) : undefined,
      // Windows programs find a generic native home through USERPROFILE.
      windowsRequesterProfile: requesterNativeHome?.homeKey === 'HOME' ? requesterNativeHomeRoot : undefined,
    } : { kind: 'own' },
  });
  const material = lateProviderMaterialization?.providerBindingLaunchHandoff?.materialization;
  const standInEnvKeys = material?.kind === 'spawnEnv' ? material.nativeSignInStandInEnvKeys : undefined;
  const ordinaryNativeHome = standInEnvKeys && params.allowNativeAccountCredentials !== false
    && !params.memberAgentCliLaunch && !params.connectedServiceAuth?.targetMaterializedRoot && !params.separateNativeHome
    ? resolveOrdinaryNativeHome(nativeHome, params.processEnv)
    : undefined;
  const launch = omitNativeSignInStandIns(preparedLaunch, {
    nativeHome, ordinaryNativeHome, standInEnvKeys, baseEnvironment: params.processEnv,
  });
  extraEnvForChild = { ...launch.values };
  // Compare after all overlays and unsets. Only a Provider home composed from
  // the admitted requester home may replace it.
  if (requesterNativeHome && extraEnvForChild[requesterNativeHome.homeKey] !== requesterNativeHomeRoot) {
    return requesterNativeHomeUnavailable(requesterNativeHome.agentId);
  }
  const survivingProfileCredentialEnvironmentVariables =
    selectedAgentCredentialEnvironmentVariables.filter((name) => (
      Object.prototype.hasOwnProperty.call(expandedProfileEnv, name)
      && !Object.prototype.hasOwnProperty.call(literalAuthEnv, name)
      && extraEnvForChild[name] === expandedProfileEnv[name]
      && !literalEnvironmentNames.has(name)
    ));
  const missingVarDetails = findUnexpandedAuthEnvironmentReferences(
    unresolvedProfileReferences,
    survivingProfileCredentialEnvironmentVariables,
  );
  if (missingVarDetails.length > 0) {
    const errorMessage = buildAuthEnvUnexpandedErrorMessage(missingVarDetails);
    params.logWarn(
      `[DAEMON RUN] Environment variable expansion validation failed (${missingVarDetails.length} unresolved reference(s))`,
    );
    return {
      ok: false,
      errorCode: SPAWN_SESSION_ERROR_CODES.AUTH_ENV_UNEXPANDED,
      errorMessage,
      cleanupOnFailure,
      cleanupOnExit,
      ...(materializationDiagnostics ? { materializationDiagnostics } : {}),
    };
  }
  const effectiveAgentEnvironment = buildScopedProcessEnv({
    baseEnv: params.processEnv,
    explicitEnv: { ...extraEnvForChild, ...(params.happyHomeDir ? { HAPPIER_HOME_DIR: params.happyHomeDir } : {}) },
    unsetEnvKeys: launch.unset,
  });
  if (params.options.handoffStateTransfer === 'existing') {
    try {
      if (!params.existingSessionMetadata || !explicitResumeId) throw new Error('Existing Session metadata is unavailable');
      const state = await resolveExistingSessionHandoffState({ metadata: { ...params.existingSessionMetadata },
        targetPath: params.options.directory, sessionStorageMode: params.options.transcriptStorage,
        environmentVariables: Object.fromEntries(Object.entries(effectiveAgentEnvironment).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) });
      if (state.remoteSessionId !== explicitResumeId) throw new Error('Existing native Session identity changed before launch');
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : 'existing_session_state_verification_failed';
      return { ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
        errorMessage: `${code}: ${error instanceof Error ? error.message : 'Existing native state could not be verified'}`,
        errorDetail: projectSpawnValidationFailure('existing_session_state_verification_failed').errorDetail,
        cleanupOnFailure, cleanupOnExit, ...(materializationDiagnostics ? { materializationDiagnostics } : {}) };
    }
  }
  if (resolvedAgentId) {
    const validation = agentCliAdmitted
      ? { ok: true as const, launchSpec: agentCliLaunchSpec }
      : await validateAgentCliLaunch(resolvedAgentId, effectiveAgentEnvironment);
    if (!validation.ok) {
      return {
        ok: false,
        errorCode: validation.errorCode ?? SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING,
        errorMessage: validation.errorMessage,
        ...(validation.errorDetail ? { errorDetail: validation.errorDetail } : {}),
        agentId: resolvedAgentId,
        cleanupOnFailure,
        cleanupOnExit,
        ...(materializationDiagnostics ? { materializationDiagnostics } : {}),
      };
    }
    agentCliLaunchSpec = validation.launchSpec;
    const retainedModel = readSessionModelSelectionV2FromMetadata(params.existingSessionMetadata);
    if (params.options.existingSessionId && retainedModel?.ref.source === 'team_resource'
      && (acceptedTeamBinding?.slot.kind !== 'provider_model'
        || acceptedTeamBinding.resourceId === null
        || resolveRetainedTeamProviderBindingRevisionV1(retainedModel.ref, acceptedTeamBinding) === null
        || (retainedModel.ref.deliveryMode === 'vendor-native' && (!retainedModel.ref.nativeDelivery || !acceptedTeamBinding.nativeDelivery)))) {
      return {
        ok: false,
        errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
        errorMessage: 'team_credential_provider_binding_unavailable',
        errorDetail: projectSpawnValidationFailure('team_credential_provider_binding_unavailable').errorDetail,
        agentId: resolvedAgentId,
        cleanupOnFailure,
        cleanupOnExit,
        ...(materializationDiagnostics ? { materializationDiagnostics } : {}),
      };
    }
    // The admitted Provider route owns credential transport. External bindings
    // materialize above; managed bindings materialize after Session admission.
    // The runner opens Direct Team material through the accepted Session slot.
    // Selected Connected Accounts have already passed purpose admission and
    // materialization, including native files/environment and request auth.
    // Their credential authority supersedes an unrelated ambient sign-in probe.
    const nativeAuthLaunch = params.providerBindingContext || hasConnectedAccountAuth || hasAcceptedTeamPinnedInference
      ? undefined
      : agentCliLaunchSpec;
    const authCatalogEntry = nativeAuthLaunch ? await readCatalogEntry() : undefined;
    const nativeHome = authCatalogEntry
      ? (await authCatalogEntry.getConnectedServiceStateSharingDescriptor?.())?.nativeHome
      : undefined;
    const auth = !nativeAuthLaunch
      ? null
      : await readHeldNativeAgentCliAuthStatus({
        agentId: resolvedAgentId,
        resolvedPath: nativeAuthLaunch.resolvedPath,
        processEnv: effectiveAgentEnvironment,
        ...(nativeHome ? { nativeHome } : {}),
        authEnvironmentVariables: selectedAgentCredentialEnvironmentVariables,
        forLaunch: true,
        ...(params.allowNativeAccountCredentials === false ? { guestStart: true } : {}),
        ...(params.pluginRuntimeRegistry ? { authSpec: await authCatalogEntry?.getCliAuthSpec?.() ?? null } : {}),
      });
    if (auth?.state === 'logged_out') {
      return {
        ok: false,
        errorCode: SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT,
        errorMessage: `Sign in to Agent '${resolvedAgentId}' before starting a session.`,
        agentId: resolvedAgentId,
        cleanupOnFailure,
        cleanupOnExit,
        ...(materializationDiagnostics ? { materializationDiagnostics } : {}),
      };
    }
  }
  recordEnvironmentPhase('native_auth_and_state');
  if (params.options.profileId !== undefined) {
    extraEnvForChild.HAPPIER_SESSION_PROFILE_ID = params.options.profileId;
  }
  if (params.options.attachMetadataIdentityPolicy) {
    extraEnvForChild.HAPPIER_SESSION_ATTACH_METADATA_IDENTITY_POLICY = params.options.attachMetadataIdentityPolicy;
  }
  if (!params.options.existingSessionId
    && (params.options.allowedTools !== undefined || params.options.unlistedTools !== undefined)) {
    extraEnvForChild.HAPPIER_SESSION_TOOL_POLICY_JSON = JSON.stringify({
      allowedTools: params.options.allowedTools,
      unlistedTools: params.options.unlistedTools,
    });
  }
  if (params.options.sessionConfigOptionOverrides) {
    extraEnvForChild.HAPPIER_SESSION_CONFIG_OPTION_OVERRIDES_JSON = JSON.stringify(params.options.sessionConfigOptionOverrides);
  }
  if (!params.options.existingSessionId && params.options.nativeSandbox !== undefined) {
    extraEnvForChild.HAPPIER_SESSION_NATIVE_SANDBOX = params.options.nativeSandbox;
  }
  if (!params.options.existingSessionId && params.options.identity !== undefined) {
    extraEnvForChild.HAPPIER_SESSION_INITIAL_IDENTITY_JSON = JSON.stringify(
      SessionIdentityAdditionsV1Schema.parse(params.options.identity),
    );
  }
  if (!params.options.existingSessionId && params.options.memoryEnabled !== undefined) {
    extraEnvForChild.HAPPIER_SESSION_INITIAL_MEMORY_ENABLED = JSON.stringify(params.options.memoryEnabled);
  }
  const connectedServicesBindingsJson = serializeSessionConnectedServicesBindingsForEnv(
    params.retainedConnectedServices ?? params.options.connectedServices,
  );
  if (connectedServicesBindingsJson) {
    extraEnvForChild[HAPPIER_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY] = connectedServicesBindingsJson;
    if (params.options.connectedServicesUpdatedAt !== undefined) {
      extraEnvForChild[HAPPIER_SESSION_CONNECTED_SERVICES_UPDATED_AT_ENV_KEY] = String(params.options.connectedServicesUpdatedAt);
    }
  }
  const connectedServiceMaterializationIdentityJson =
    serializeSessionConnectedServiceMaterializationIdentityForEnv(
      params.options.connectedServiceMaterializationIdentityV1,
    );
  if (connectedServiceMaterializationIdentityJson) {
    extraEnvForChild[HAPPIER_SESSION_CONNECTED_SERVICE_MATERIALIZATION_IDENTITY_ENV_KEY] =
      connectedServiceMaterializationIdentityJson;
  }
  extraEnvForChild[SESSION_REQUESTED_DIRECTORY_ENV] = params.options.directory;
  if (params.options.directoryKind === 'managed') {
    extraEnvForChild[SESSION_DIRECTORY_KIND_ENV] = 'managed';
  }
  // The Runner never gets the left-out key, so leaving the Provider for the own sign-in needs a full start.
  if (leavesOwnSignInOut([selectedAgent], {
    ...(params.allowNativeAccountCredentials === false ? {} : params.processEnv),
    ...Object.fromEntries((params.savedSecretEnvironmentNames ?? []).map(name => [name, params.profileEnvironmentVariables[name]])),
  }, buildScopedProcessEnv({ baseEnv: params.processEnv, explicitEnv: extraEnvForChild, unsetEnvKeys: launch.unset }))) {
    extraEnvForChild[SESSION_START_LEFT_SIGN_IN_OUT_ENV_KEY] = '1';
  }
  extraEnvForChild[SESSION_MACHINE_WORKSPACE_PATH_ENV] = params.options.directory;
  const uniqueExplicitEnvKeysForChild = Array.from(new Set(explicitEnvKeysForChild));
  extraEnvForChild[HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR] = JSON.stringify(
    uniqueExplicitEnvKeysForChild,
  );
  const providerEnvKeys = Object.keys(providerEnv);
  // The Session owns both overlays. A distinct Run uses its own admitted binding.
  if (providerEnvKeys.length > 0) {
    const materializedKeys = serializeConnectedServiceMaterializedEnvKeys([
      ...readConnectedServiceMaterializedEnvKeysFromEnv(extraEnvForChild),
      ...providerEnvKeys,
    ]);
    if (materializedKeys) extraEnvForChild[HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY] = materializedKeys;
  }

  return {
    ok: true,
    expandedEnvironmentVariables: extraEnv,
    extraEnvForChild,
    unsetEnvKeys: launch.unset,
    providerEnvKeys: Object.freeze(providerEnvKeys.concat(preparedLaunch.providerUnsets)),
    ...(lateProviderMaterialization
      ? { providerBindingLaunchHandoff: lateProviderMaterialization.providerBindingLaunchHandoff }
      : {}),
    ...(agentCliLaunchSpec ? { agentCliLaunchSpec } : {}),
    cleanupOnFailure,
    cleanupOnExit,
    ...(materializationDiagnostics ? { materializationDiagnostics } : {}),
  };
}
