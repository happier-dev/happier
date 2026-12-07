import type { Credentials } from '@/persistence';
import { readProfilesFromAccountSettings } from '@/settings/profiles/readProfilesFromAccountSettings';
import { resolveProfileForBackendTarget } from '@/settings/profiles/resolveProfileForAgent';
import { buildProfileEnvOverlay } from '@/settings/profiles/buildProfileEnvOverlay';
import { SPAWN_SESSION_ERROR_CODES } from '@/rpc/handlers/registerSessionHandlers';
import type { SpawnSessionOptions } from '@/rpc/handlers/registerSessionHandlers';
import type { SpawnSessionErrorCode } from '@/rpc/handlers/registerSessionHandlers';
import { resolveCanonicalCodexBackendMode } from '@/rpc/handlers/codexBackendMode';
import { expandEnvironmentVariables } from '@/utils/expandEnvVars';
import { sanitizeEnvVarRecord } from '@/terminal/runtime/envVarSanitization';
import { isAllowedExactEnvKey } from '@/utils/env/isAllowedExactEnvKey';
import { validateDaemonSpawn, type DaemonSpawnHooks } from '../spawnHooks';
import { readBuiltInCatalogAgentIdFromBackendTarget } from '../sessions/resolveTrackedSessionCatalogAgentId';
import { buildAuthEnvUnexpandedErrorMessage, findUnexpandedAuthEnvironmentReferences } from './authEnvValidation';
import { resolveCodexBackendModeForRun } from '@/backends/codex/utils/resolveCodexBackendModeForRun';
import { SESSION_REQUESTED_DIRECTORY_ENV } from '@/agent/runtime/resolveRequestedSessionDirectory';
import { SESSION_MACHINE_WORKSPACE_PATH_ENV } from '@/agent/runtime/sessionWorkspaceLocation';
import {
  HAPPIER_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY,
  HAPPIER_SESSION_CONNECTED_SERVICES_UPDATED_AT_ENV_KEY,
  serializeSessionConnectedServicesBindingsForEnv,
} from '@/agent/runtime/sessionConnectedServicesBindingsEnv';
import {
  HAPPIER_SESSION_CONNECTED_SERVICE_MATERIALIZATION_IDENTITY_ENV_KEY,
  serializeSessionConnectedServiceMaterializationIdentityForEnv,
} from '@/agent/runtime/sessionConnectedServiceMaterializationIdentityEnv';
import { HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR } from './spawnExplicitEnvKeysMarker';
import { stripDaemonOwnedChildEnvOverrides } from './stripDaemonOwnedChildEnvOverrides';
import { selectMachineSessionEnvironment } from './selectMachineSessionEnvironment';
import type { ConnectedServicesMaterializationDiagnostic } from '@/daemon/connectedServices/materialize/providerMaterializerTypes';
import { resolveExistingSessionHandoffStateThroughCatalog } from '@/backends/catalog';
import { ExistingSessionStateUnavailableError } from '@/session/handoff/sessionHandoffErrors';

function sanitizeCodexAcpFallbackDetail(detail: string): string {
  const normalized = detail.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (normalized.length <= 160) return normalized;
  return `${normalized.slice(0, 157)}...`;
}

type ResolveSpawnChildEnvironmentSuccess = {
  ok: true;
  expandedEnvironmentVariables: Record<string, string>;
  extraEnvForChild: Record<string, string>;
  cleanupOnFailure: (() => void) | null;
  cleanupOnExit: (() => void) | null;
  materializationDiagnostics?: readonly ConnectedServicesMaterializationDiagnostic[];
};

type ResolveSpawnChildEnvironmentFailure = {
  ok: false;
  errorCode: SpawnSessionErrorCode;
  errorMessage: string;
  cleanupOnFailure: (() => void) | null;
  cleanupOnExit: (() => void) | null;
  materializationDiagnostics?: readonly ConnectedServicesMaterializationDiagnostic[];
};

export type ResolveSpawnChildEnvironmentResult =
  | ResolveSpawnChildEnvironmentSuccess
  | ResolveSpawnChildEnvironmentFailure;

export async function resolveSpawnChildEnvironment(params: {
  options: SpawnSessionOptions;
  profileEnvironmentVariables: Record<string, string>;
  daemonSpawnHooks: DaemonSpawnHooks | null;
  processEnv: NodeJS.ProcessEnv;
  logDebug: (message: string) => void;
  logInfo: (message: string) => void;
  logWarn: (message: string) => void;
  connectedServiceAuth?: {
    env: Record<string, string>;
    cleanupOnFailure: (() => void) | null;
    cleanupOnExit: (() => void) | null;
    diagnostics?: readonly ConnectedServicesMaterializationDiagnostic[];
  } | null;
  existingSessionMetadata?: unknown;
  accountSettings?: Readonly<Record<string, unknown>> | null;
  credentials?: Credentials;
}): Promise<ResolveSpawnChildEnvironmentResult> {
  const connectedCleanupOnFailure = params.connectedServiceAuth?.cleanupOnFailure ?? null;
  const connectedCleanupOnExit = params.connectedServiceAuth?.cleanupOnExit ?? null;
  const materializationDiagnostics = params.connectedServiceAuth?.diagnostics;

  const agentId = readBuiltInCatalogAgentIdFromBackendTarget(params.options.backendTarget);
  const explicitResumeId = typeof params.options.resume === 'string' && params.options.resume.trim().length > 0
    ? params.options.resume.trim()
    : null;

  let cleanupOnFailure: (() => void) | null = null;
  let cleanupOnExit: (() => void) | null = null;
  let effectiveExperimentalCodexAcp = params.options.experimentalCodexAcp;
  let effectiveCodexBackendMode = resolveCanonicalCodexBackendMode({
    codexBackendMode: params.options.codexBackendMode,
    experimentalCodexAcp: params.options.experimentalCodexAcp,
    agentRuntimeDescriptorV1: params.options.agentRuntimeDescriptorV1,
  });
  let codexAcpFallbackMessage: string | null = null;

  if (agentId === 'codex') {
    effectiveCodexBackendMode = resolveCodexBackendModeForRun({
      codexBackendMode: effectiveCodexBackendMode,
      experimentalCodexAcp: params.options.experimentalCodexAcp,
      experimentalCodexAcpEnabledByDefault: false,
    });
    effectiveExperimentalCodexAcp = params.options.codexBackendMode === undefined && effectiveCodexBackendMode === 'acp'
      ? true
      : undefined;
  }

  const authEnv: Record<string, string> = {};
  if (params.connectedServiceAuth?.env) {
    Object.assign(authEnv, params.connectedServiceAuth.env);
    cleanupOnFailure = connectedCleanupOnFailure;
    cleanupOnExit = connectedCleanupOnExit;
  }
  const sanitizedAuthEnv = sanitizeEnvVarRecord(authEnv);

  let resolvedProfileEnvironment = params.profileEnvironmentVariables;
  let resolvedProfileId: string | undefined;
  if (params.options.profileId) {
    try {
      if (!params.accountSettings || !params.credentials || !params.options.backendTarget) {
        throw new Error('Account settings and credentials are required to resolve the session profile.');
      }
      const profile = resolveProfileForBackendTarget({
        backendTarget: params.options.backendTarget,
        query: params.options.profileId,
        customProfiles: readProfilesFromAccountSettings(params.accountSettings).customProfiles,
      });
      // resolveProfileForBackendTarget matches by id or by display name
      // (case-insensitive); a name that resolves is accepted, and the
      // resolved profile id is recorded below so session metadata keeps
      // the canonical id. Unknown/ambiguous names still fail closed here.
      resolvedProfileId = profile.id;
      const overlay = await buildProfileEnvOverlay({
        backendTarget: params.options.backendTarget,
        profile,
        accountSettings: params.accountSettings,
        credentials: params.credentials,
        processEnv: params.processEnv,
        environmentVariables: params.profileEnvironmentVariables,
        promptSecretFn: null,
        startedBy: 'daemon',
      });
      resolvedProfileEnvironment = overlay.envOverlayExpanded;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Session profile resolution failed.';
      params.logWarn(`[DAEMON RUN] ${errorMessage}`);
      return {
        ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED, errorMessage,
        cleanupOnFailure, cleanupOnExit,
        ...(materializationDiagnostics ? { materializationDiagnostics } : {}),
      };
    }
  }

  let profileEnv: Record<string, string> = {};
  if (Object.keys(resolvedProfileEnvironment).length > 0) {
    profileEnv = stripDaemonOwnedChildEnvOverrides(sanitizeEnvVarRecord(resolvedProfileEnvironment));
    params.logInfo(`[DAEMON RUN] Using resolved profile environment variables (${Object.keys(profileEnv).length} vars)`);
    params.logDebug(`[DAEMON RUN] Profile env var keys: ${Object.keys(profileEnv).join(', ')}`);
  } else {
    params.logDebug('[DAEMON RUN] No profile environment variables provided by caller; skipping profile env injection');
  }

  const authoredEnvKeys = new Set([
    ...Object.keys(profileEnv),
    ...Object.keys(sanitizedAuthEnv),
  ]);

  const sessionProfileEnv: Record<string, string> = {};
  if (params.options.profileId !== undefined) {
    sessionProfileEnv.HAPPIER_SESSION_PROFILE_ID = resolvedProfileId ?? params.options.profileId;
  }

  const expandedProfileEnv = expandEnvironmentVariables(
    { ...profileEnv, ...sessionProfileEnv },
    { ...params.processEnv, ...profileEnv, ...sessionProfileEnv },
  );
  const expandedAuthEnv = expandEnvironmentVariables(
    sanitizedAuthEnv,
    { ...params.processEnv, ...sanitizedAuthEnv },
  );

  let extraEnv = { ...expandedProfileEnv, ...expandedAuthEnv };
  params.logDebug(
    `[DAEMON RUN] Final environment variable keys (${Object.keys(extraEnv).length}): ${Object.keys(extraEnv).join(', ')}`,
  );
  params.logDebug(`[DAEMON RUN] After variable expansion: ${Object.keys(extraEnv).join(', ')}`);

  const missingVarDetails = findUnexpandedAuthEnvironmentReferences(extraEnv);
  if (missingVarDetails.length > 0) {
    const errorMessage = buildAuthEnvUnexpandedErrorMessage(missingVarDetails);
    params.logWarn(`[DAEMON RUN] ${errorMessage}`);
    return {
      ok: false,
      errorCode: SPAWN_SESSION_ERROR_CODES.AUTH_ENV_UNEXPANDED,
      errorMessage,
      cleanupOnFailure,
      cleanupOnExit,
      ...(materializationDiagnostics ? { materializationDiagnostics } : {}),
    };
  }

  const validationContext = {
    directory: params.options.directory,
    environmentVariables: { ...params.processEnv, ...extraEnv },
  };
  const validation = await validateDaemonSpawn({
    hooks: params.daemonSpawnHooks,
    agentId,
    runtimeSelection: {
      experimentalCodexAcp: effectiveExperimentalCodexAcp,
      codexBackendMode: effectiveCodexBackendMode,
      ...validationContext,
    },
  });
  if (!validation.ok) {
    const shouldFallbackToMcp =
      agentId === 'codex' &&
      effectiveCodexBackendMode === 'acp' &&
      explicitResumeId === null &&
      validation.reasonCode === 'codex_acp_unavailable';

    if (!shouldFallbackToMcp) {
      return {
        ok: false,
        errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
        errorMessage: validation.errorMessage,
        cleanupOnFailure,
        cleanupOnExit,
        ...(materializationDiagnostics ? { materializationDiagnostics } : {}),
      };
    }

    // New sessions only: fall back to MCP when Codex ACP cannot run.
    // Explicit resume must fail closed (resuming via MCP is not supported).
    effectiveExperimentalCodexAcp = undefined;
    effectiveCodexBackendMode = 'mcp';
    codexAcpFallbackMessage = `Codex ACP could not start (${sanitizeCodexAcpFallbackDetail(validation.errorMessage)}). Falling back to MCP for this new session.`;
    params.logWarn(`[DAEMON RUN] ${codexAcpFallbackMessage}`);

    const validationAfterFallback = await validateDaemonSpawn({
      hooks: params.daemonSpawnHooks,
      agentId,
      runtimeSelection: {
        experimentalCodexAcp: effectiveExperimentalCodexAcp,
        codexBackendMode: effectiveCodexBackendMode,
        ...validationContext,
      },
    });
    if (!validationAfterFallback.ok) {
      return {
        ok: false,
        errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
        errorMessage: validationAfterFallback.errorMessage,
        cleanupOnFailure,
        cleanupOnExit,
        ...(materializationDiagnostics ? { materializationDiagnostics } : {}),
      };
    }
  }

  const extraEnvForChild = { ...extraEnv };
  delete extraEnvForChild.TMUX_SESSION_NAME;
  delete extraEnvForChild.TMUX_TMPDIR;
  if (params.daemonSpawnHooks?.buildExtraEnvForChild) {
    const hookExtraEnvForChild = params.daemonSpawnHooks.buildExtraEnvForChild({
      experimentalCodexAcp: effectiveExperimentalCodexAcp,
      codexBackendMode: effectiveCodexBackendMode,
    });
    for (const [key, value] of Object.entries(hookExtraEnvForChild)) {
      if (typeof extraEnvForChild[key] === 'string') continue;
      extraEnvForChild[key] = value;
    }
  }
  if (params.options.transcriptStorage === 'direct') {
    extraEnvForChild.HAPPIER_TRANSCRIPT_STORAGE = 'direct';
  }
  if (params.options.attachMetadataIdentityPolicy) {
    extraEnvForChild.HAPPIER_SESSION_ATTACH_METADATA_IDENTITY_POLICY = params.options.attachMetadataIdentityPolicy;
  }
  if (params.options.mcpSelection) {
    extraEnvForChild.HAPPIER_SESSION_MCP_SELECTION_JSON = JSON.stringify(params.options.mcpSelection);
  }
  if (params.options.sessionConfigOptionOverrides) {
    extraEnvForChild.HAPPIER_SESSION_CONFIG_OPTION_OVERRIDES_JSON = JSON.stringify(params.options.sessionConfigOptionOverrides);
  }
  const connectedServicesBindingsJson = serializeSessionConnectedServicesBindingsForEnv(params.options.connectedServices);
  if (connectedServicesBindingsJson) {
    extraEnvForChild[HAPPIER_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY] = connectedServicesBindingsJson;
    if (typeof params.options.connectedServicesUpdatedAt === 'number' && Number.isSafeInteger(params.options.connectedServicesUpdatedAt)) {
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
  extraEnvForChild[SESSION_MACHINE_WORKSPACE_PATH_ENV] = params.options.directory;
  if (
    effectiveCodexBackendMode === 'mcp'
    || effectiveCodexBackendMode === 'acp'
    || effectiveCodexBackendMode === 'appServer'
  ) {
    extraEnvForChild.HAPPIER_CODEX_BACKEND_MODE = effectiveCodexBackendMode;
  }
  if (codexAcpFallbackMessage) {
    extraEnvForChild.HAPPIER_CODEX_ACP_FALLBACK_TO_MCP_MESSAGE = codexAcpFallbackMessage;
  }

  const childOverlayKeys = new Set([...Object.keys(extraEnvForChild), 'TMUX_SESSION_NAME', 'TMUX_TMPDIR']);
  const explicitEnvKeysForChild = new Set(authoredEnvKeys);
  for (const [name, value] of Object.entries(selectMachineSessionEnvironment(params.processEnv))) {
    if (isAllowedExactEnvKey(name, childOverlayKeys)) continue;
    extraEnvForChild[name] = value;
    explicitEnvKeysForChild.add(name);
  }
  if (explicitEnvKeysForChild.size > 0) {
    extraEnvForChild[HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR] = JSON.stringify([...explicitEnvKeysForChild]);
  }

  if (params.options.handoffStateTransfer === 'existing') {
    try {
      const existing = await resolveExistingSessionHandoffStateThroughCatalog({
        metadata: params.existingSessionMetadata,
        targetPath: params.options.directory,
        env: { ...params.processEnv, ...extraEnvForChild },
        sessionStorageMode: params.options.transcriptStorage,
      });
      if (!explicitResumeId || existing.remoteSessionId !== explicitResumeId) {
        throw new Error('Existing-state handoff resume id does not match the provider session');
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Existing provider session state is unavailable';
      params.logWarn(`[DAEMON RUN] Existing-state handoff resume validation failed: ${errorMessage}`);
      return {
        ok: false,
        errorCode: error instanceof ExistingSessionStateUnavailableError
          ? SPAWN_SESSION_ERROR_CODES.EXISTING_SESSION_STATE_UNAVAILABLE
          : SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
        errorMessage,
        cleanupOnFailure,
        cleanupOnExit,
        ...(materializationDiagnostics ? { materializationDiagnostics } : {}),
      };
    }
  }

  return {
    ok: true,
    expandedEnvironmentVariables: extraEnv,
    extraEnvForChild,
    cleanupOnFailure,
    cleanupOnExit,
    ...(materializationDiagnostics ? { materializationDiagnostics } : {}),
  };
}
