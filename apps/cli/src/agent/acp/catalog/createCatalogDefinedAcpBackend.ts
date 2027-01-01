import { type AgentId, getBuiltInAcpConfig, normalizePermissionModeForAgent, resolveAcpAgentModeId, resolveAcpSessionMode } from '@happier-dev/agents';

import type { AcpBackendOptions, AcpPermissionHandler } from '@/agent/acp/AcpBackend';
import { HAPPIER_SESSION_ID_ENV_KEY, withCurrentHappierSessionId } from '@/agent/runtime/session/currentSessionIdEnv';
import type { PermissionMode } from '@/api/types';
import { createAcpBackend } from '@/agent/acp/createAcpBackend';
import type { AgentBackend, AgentFactoryOptions, AgentSessionOpenOptions, McpServerConfig, SessionId, StartSessionResult } from '@/agent/core';
import { requireProviderCliLaunchSpec } from '@/runtime/managedTools/requireProviderCliLaunchSpec';
import { buildEffectiveProcessEnv } from '@/runtime/isolation/effectiveProcessEnv';
import { SessionControlApplyError } from '@/agent/runtime/sessionControlApplyError';
import { resolveAcpCatalogTransportHandler } from './transport/resolveAcpCatalogTransportHandler';

type CatalogLaunch = Readonly<{ command: string; args: readonly string[] }>;
type PreparedCatalogLaunch = Awaited<ReturnType<NonNullable<AcpBackendOptions['prepareProcessLaunch']>>> & CatalogLaunch;
type PrepareCatalogLaunch = (context: Readonly<{
  loadSessionId: string | null;
  resolveDefaultLaunch: () => CatalogLaunch;
}>) => Promise<PreparedCatalogLaunch>;

export type CatalogDefinedAcpBackendOptions = AgentFactoryOptions & Readonly<{
  mcpServers?: Record<string, McpServerConfig>;
  happierSessionId?: string;
  permissionHandler?: AcpPermissionHandler;
  cancelTurnOnPermissionDenied?: AcpBackendOptions['cancelTurnOnPermissionDenied'];
  formElicitation?: boolean;
  permissionMode?: PermissionMode;
  getPermissionMode?: () => PermissionMode | null | undefined;
  prepareProcessLaunch?: AcpBackendOptions['prepareProcessLaunch'];
  providerTurnSource?: AcpBackendOptions['providerTurnSource'];
  unsetEnv?: AcpBackendOptions['unsetEnv'];
  isAuthenticationSetupFailure?: AcpBackendOptions['isAuthenticationSetupFailure'];
  sessionModelAdapter?: AcpBackendOptions['sessionModelAdapter'];
  initialSessionModeId?: AcpBackendOptions['initialSessionModeId'];
  canUseAgentModes?: (agentVersion: string | undefined) => boolean;
  projectPlanReview?: AcpBackendOptions['projectPlanReview'];
  /** Provider-owned transport policy; defaults to the catalog transport profile. */
  transportHandler?: AcpBackendOptions['transportHandler'];
  launch?: CatalogLaunch | PrepareCatalogLaunch;
}>;

/**
 * Compose catalog transport policy with launch/source ownership. Every native mode write for a mapped
 * agent goes through the shared agent-mode/permission-mode resolution: after native open or resume,
 * on a mode override, and when the override is cleared.
 */
export function createCatalogDefinedAcpBackend(
  agentId: AgentId,
  options: CatalogDefinedAcpBackendOptions,
): AgentBackend {
  const config = getBuiltInAcpConfig(agentId);
  if (!config) {
    throw new Error(`Agent '${agentId}' is not a built-in generic ACP agent`);
  }
  const resolveDefaultLaunch = (): CatalogLaunch => {
    const launch = requireProviderCliLaunchSpec(agentId, {
      processEnv: buildEffectiveProcessEnv(process.env, options.env, options.unsetEnv),
    });
    return { command: launch.command, args: [...launch.args, ...config.launcher.args] };
  };
  const prepareLaunch = typeof options.launch === 'function' ? options.launch : undefined;
  const launch = typeof options.launch === 'function' ? undefined : options.launch ?? resolveDefaultLaunch();

  const env = { ...options.env, NODE_ENV: 'production', DEBUG: '' };
  const canUseAgentModes = options.canUseAgentModes;
  const permissionModeIds = new Set(Object.values(config.permissionModeMapping ?? {}).flatMap((mapping) => mapping ?? []));
  const isWorkflowMode = (modeId: string) => resolveAcpAgentModeId(agentId, modeId) !== null;
  const currentPermissionMode = () => options.getPermissionMode?.() ?? options.permissionMode ?? 'default';
  const resolveSessionMode = (agentModeId: string | null, availableModes: ReadonlyArray<{ id: string }>) => {
    const permissionMode = currentPermissionMode();
    return resolveAcpSessionMode({
      agentId,
      agentModeId,
      permissionMode: canUseAgentModes ? normalizePermissionModeForAgent({ agentId, mode: permissionMode }) : permissionMode,
      availableModes,
    });
  };
  const backend: AgentBackend = createAcpBackend({
    agentName: agentId,
    cwd: options.cwd,
    command: launch?.command,
    args: launch ? [...launch.args] : undefined,
    env: options.happierSessionId !== undefined
      ? withCurrentHappierSessionId(env, options.happierSessionId)
      : env,
    prepareProcessLaunch: prepareLaunch
      ? (context) => prepareLaunch({ ...context, resolveDefaultLaunch })
      : options.prepareProcessLaunch,
    unsetEnv: options.happierSessionId !== undefined
      ? [...(options.unsetEnv ?? []), HAPPIER_SESSION_ID_ENV_KEY]
      : options.unsetEnv,
    isAuthenticationSetupFailure: options.isAuthenticationSetupFailure,
    sessionModelAdapter: options.sessionModelAdapter,
    sessionModesEnabled: config.supportsModes !== 'no',
    permissionModeConfigOptionId: config.permissionModeConfigOptionId,
    isSessionModeAllowed: canUseAgentModes
      ? (modeId, version) => modeId === options.initialSessionModeId
        || permissionModeIds.has(modeId)
        || (canUseAgentModes(version) && isWorkflowMode(modeId))
      : undefined,
    isWorkflowSessionMode: canUseAgentModes ? isWorkflowMode : undefined,
    resolveBuildSessionModeId: canUseAgentModes && config.permissionModeMapping
      ? (availableModes) => {
        const mode = resolveSessionMode(null, availableModes);
        return mode.kind === 'mode' ? mode.modeId : null;
      }
      : undefined,
    projectPlanReview: options.projectPlanReview,
    initialSessionModeId: options.initialSessionModeId,
    mcpServers: config.mcpServers === 'drop' ? undefined : options.mcpServers,
    permissionHandler: options.permissionHandler,
    cancelTurnOnPermissionDenied: options.cancelTurnOnPermissionDenied,
    formElicitation: options.formElicitation ?? (config.formElicitation === true),
    permissionMode: options.permissionMode,
    getPermissionMode: options.getPermissionMode,
    providerTurnSource: options.providerTurnSource,
    transportHandler: options.transportHandler ?? resolveAcpCatalogTransportHandler(config.transportProfile, agentId),
    declaredSessionLoadSupport: config.supportsLoadSession,
  });

  if (!config.permissionModeMapping) return backend;

  const configurable = backend as AgentBackend & {
    setSessionMode?: (sessionId: SessionId, modeId: string) => Promise<void>;
    clearSessionModeOverride?: (sessionId: SessionId) => Promise<void>;
    applyPermissionModeInPlace?: (sessionId: SessionId) => Promise<boolean>;
    rebasePermissionPolicyOnLiveWork?: () => void;
    getSessionModeState?: () => { currentModeId: string; availableModes: ReadonlyArray<{ id: string }> } | null;
  };
  if (typeof configurable.setSessionMode !== 'function') return backend;

  const setNativeSessionMode = configurable.setSessionMode.bind(backend);
  // The agent mode this session runs, and whether Happier replaced the agent's own approval policy on it.
  let agentModeOverride: string | null = null;
  let nativeModeWritten = false;
  const resolveLiveSessionMode = (agentModeId: string | null) =>
    resolveSessionMode(agentModeId, configurable.getSessionModeState?.()?.availableModes ?? []);
  const applySessionMode = async (sessionId: SessionId, agentModeId: string | null): Promise<void> => {
    const resolution = resolveLiveSessionMode(agentModeId);
    if (resolution.kind === 'unavailable') {
      throw new Error(`Agent '${agentId}' has no advertised permission mode for '${currentPermissionMode()}'`);
    }
    // Provider policy delegates to the agent; it does not imply a native reset token.
    if (resolution.kind === 'mode') {
      await setNativeSessionMode(sessionId, resolution.modeId);
      nativeModeWritten = true;
    }
    agentModeOverride = agentModeId;
  };
  const applyPermissionMode = (sessionId: SessionId): Promise<void> => applySessionMode(sessionId, null);
  configurable.setSessionMode = async (sessionId, modeId) => {
    if (canUseAgentModes && modeId.trim() !== options.initialSessionModeId && !isWorkflowMode(modeId)) {
      throw SessionControlApplyError.definitive(new Error('Session mode is unavailable or disabled by provider policy'));
    }
    await applySessionMode(sessionId, modeId);
  };
  configurable.clearSessionModeOverride = applyPermissionMode;
  // A mapped mode is a live native write. The agent's own policy cannot be restored once Happier replaced it,
  // so a permission mode that leaves Build to the agent's policy needs a fresh native session.
  configurable.applyPermissionModeInPlace = async (sessionId: SessionId): Promise<boolean> => {
    const build = resolveLiveSessionMode(null);
    if (build.kind === 'unavailable' || (build.kind === 'provider-policy' && nativeModeWritten)) return false;
    // Restricted workflow modes can finish inside the provider. Its observed state owns that transition.
    const activeWorkflowMode = canUseAgentModes
      ? resolveAcpAgentModeId(agentId, configurable.getSessionModeState?.()?.currentModeId)
      : agentModeOverride;
    await applySessionMode(sessionId, activeWorkflowMode);
    configurable.rebasePermissionPolicyOnLiveWork?.();
    return true;
  };

  // The restricted backend applies the same Build policy while opening the native session,
  // before publishing controls or sending an initial prompt. This also covers fork and reopen.
  if (canUseAgentModes) return backend;

  const applyMode = async (result: StartSessionResult): Promise<StartSessionResult> => {
    nativeModeWritten = false;
    await applyPermissionMode(result.sessionId);
    return result;
  };

  const startSession = backend.startSession.bind(backend);
  configurable.startSession = async (
    initialPrompt?: string,
    openOptions?: AgentSessionOpenOptions,
  ): Promise<StartSessionResult> => applyMode(await startSession(initialPrompt, openOptions));

  if (typeof backend.loadSession === 'function') {
    const loadSession = backend.loadSession.bind(backend);
    configurable.loadSession = async (
      sessionId: SessionId,
      openOptions?: AgentSessionOpenOptions,
    ): Promise<StartSessionResult> => applyMode(await loadSession(sessionId, openOptions));
  }

  // ACP replay capture delegates to this same wrapped loadSession. Applying the
  // mode again around capture would send a second provider configuration write.

  return backend;
}
