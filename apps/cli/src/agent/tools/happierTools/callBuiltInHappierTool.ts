import { sameStoredCredentials, type StoredCredentials } from '@/persistence';
import { describeSessionIdLookupFailure } from '@/session/query/sessionIdPrefixScanBudget';
import type { AccountSettings } from '@happier-dev/protocol';
import type { ProjectedPluginToolCatalogEntry } from '@/plugins/runtime/toolCatalog';
import { dispatchBuiltInHappierTool } from './dispatchBuiltInHappierTool';
import { createActionToolExecutorBridge } from './createActionToolExecutorBridge';
import { resolveSessionDefaultWorkspaceAddress } from './actionToolContext';
import { getActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import { createChangeTitleToolHandler } from './createChangeTitleToolHandler';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import { readDaemonPluginCatalog } from '@/daemon/controlClient';
import { configuration } from '@/configuration';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { isActionEnabledByActionsSettings } from '@happier-dev/protocol/actions/actionSettings';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { ensureCliActionPolicySettings } from '@/session/actions/ensureCliActionPolicySettings';
import { callSessionRpc } from '@/session/transport/rpc/sessionRpc';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { resolveMcpToolCallRequestTimeoutMs } from '@/mcp/mcpToolCallRequestOptions';
import { supportsSessionMcpLocalTransport } from '@/mcp/runtime/sessionMcpLocalTransport';
import { sessionActionTransportUnavailable } from '@/mcp/runtime/sessionMcpLocalContext';

function normalizeNativeAgentToolResponse(value: unknown): Awaited<ReturnType<typeof dispatchBuiltInHappierTool>> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, errorCode: 'invalid_action_transport_output', error: 'invalid_action_transport_output' };
  }
  const response = value as Readonly<Record<string, unknown>>;
  if (response.ok === true && Object.prototype.hasOwnProperty.call(response, 'result')) {
    return { ok: true, result: response.result };
  }
  if (response.ok === false && typeof response.errorCode === 'string' && typeof response.error === 'string') {
    return { ok: false, errorCode: response.errorCode, error: response.error,
      ...(typeof response.requestId === 'string' && response.requestId ? { requestId: response.requestId } : {}),
      ...(Object.prototype.hasOwnProperty.call(response, 'details') ? { details: response.details } : {}) };
  }
  return { ok: false, errorCode: 'invalid_action_transport_output', error: 'invalid_action_transport_output' };
}

export async function callBuiltInHappierTool(params: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  toolName: string;
  args: unknown;
  /** Retained current-user Windows bridge. POSIX Agent calls use Session MCP. */
  surface?: 'cli' | 'agent';
  toolCallId?: string | null;
  /** Tool-call or command cancellation; omitted programmatic callers live until process exit. */
  signal?: AbortSignal;
  /** Live credential reader for the one-shot CLI fence; omitted callers retain their existing fixed snapshot. */
  readCredentials?: () => Promise<StoredCredentials | null>;
}>): Promise<Awaited<ReturnType<typeof dispatchBuiltInHappierTool>>> {
  params.signal?.throwIfAborted();
  if (params.surface === 'agent' && supportsSessionMcpLocalTransport()) return sessionActionTransportUnavailable();
  const credentialSnapshot = params.readCredentials
    ? await params.readCredentials().catch(() => null)
    : params.credentials;
  if (!credentialSnapshot || !sameStoredCredentials(params.credentials, credentialSnapshot)) {
    return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
  }
  const isAgentSurface = params.surface === 'agent';
  const [sessionTarget, _policyReady, preloadedDaemonCatalog] = await Promise.all([
    resolveSessionTransportContext({
      reason: 'session-action',
      credentials: credentialSnapshot,
      idOrPrefix: params.sessionId,
      ...(params.signal ? { signal: params.signal } : {}),
    }),
    isAgentSurface ? Promise.resolve(undefined) : ensureCliActionPolicySettings(credentialSnapshot),
    isAgentSurface
      ? Promise.resolve(undefined)
      : readDaemonPluginCatalog({ selection: 'tools' }).catch(() => ({
          kind: 'unavailable' as const,
          code: 'daemon_unavailable',
        })),
  ]);
  if (params.readCredentials) {
    const currentCredentials = await params.readCredentials().catch(() => null);
    if (!sameStoredCredentials(credentialSnapshot, currentCredentials)) {
      return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
    }
  }
  if (!sessionTarget.ok) {
    if (sessionTarget.code === 'session_id_ambiguous') {
      return {
        ok: false,
        errorCode: sessionTarget.code,
        error: 'Session id is ambiguous',
        ...(sessionTarget.candidates ? { candidates: sessionTarget.candidates } : {}),
      };
    }
    const lookupFailure = describeSessionIdLookupFailure(sessionTarget.code);
    if (lookupFailure) return { ok: false, errorCode: sessionTarget.code, error: lookupFailure };
    return {
      ok: false,
      errorCode: sessionTarget.code,
      error: sessionTarget.code === 'unsupported'
        ? `Session transport unsupported for: ${params.sessionId}`
        : `Session not found: ${params.sessionId}`,
      ...(sessionTarget.candidates ? { candidates: sessionTarget.candidates } : {}),
    };
  }
  const { rawSession, sessionId } = sessionTarget;
  if (isAgentSurface) {
    const request = {
      token: credentialSnapshot.token,
      sessionId,
      method: SESSION_RPC_METHODS.SESSION_AGENT_TOOL_CALL_V1,
      request: { toolName: params.toolName, args: params.args,
        ...(typeof params.toolCallId === 'string' && params.toolCallId.trim()
          ? { toolCallId: params.toolCallId.trim() } : {}),
      },
      timeoutMs: resolveMcpToolCallRequestTimeoutMs({ toolName: params.toolName, args: params.args }),
      ...(params.signal ? { signal: params.signal } : {}),
    };
    const response = await callSessionRpc(sessionTarget.mode === 'plain'
      ? { ...request, mode: 'plain', ctx: null }
      : { ...request, mode: 'e2ee', ctx: sessionTarget.ctx });
    return normalizeNativeAgentToolResponse(response);
  }
  const surface = 'cli';
  const preloadedPluginToolCatalog: readonly ProjectedPluginToolCatalogEntry[] = preloadedDaemonCatalog?.kind === 'available'
    ? preloadedDaemonCatalog.tools
    : Object.freeze([]);
  const harness = await openCliHappierToolActionHarness({
    credentials: credentialSnapshot,
    rawSession,
    readCredentials: params.readCredentials,
    skipPolicySettingsBootstrap: true,
    pluginToolCatalog: preloadedPluginToolCatalog,
  });
  if (!harness.ok) return harness;
  const { executor, actionToolBridge, actionsSettingsProvider, pluginToolCatalog, sessionMachineId, sessionRootPath, sessionWorkspace, callerPermissionMode } = harness;
  return await dispatchBuiltInHappierTool({
    toolName: params.toolName,
    args: params.args,
    sessionId,
    sessionMachineId,
    sessionRootPath,
    sessionWorkspace,
    surface,
    ...(params.signal ? { signal: params.signal } : {}),
    getActionsSettings: actionsSettingsProvider.getActionsSettings,
    pluginToolCatalog,
    deps: {
      changeTitle: createChangeTitleToolHandler({
        executor,
        surface,
        resolveCallerPermissionMode: () => callerPermissionMode,
      }),
      executeActionByToolName: actionToolBridge.executeActionByToolName,
      resolveActionOptions: (args) => actionToolBridge.resolveActionOptions(args, sessionId),
      isActionEnabled: actionToolBridge.isActionEnabled,
    },
  });
}

export async function openCliHappierToolActionHarness(params: Readonly<{
  credentials: StoredCredentials;
  rawSession: { machineId?: string | null; path?: string | null; metadata?: unknown };
  readCredentials?: () => Promise<StoredCredentials | null>;
  readFeatures?: Parameters<typeof createCliActionExecutorFromCredentials>[0]['resolveServerFeaturesSnapshot'];
  /** Caller already bootstrapped fresh Account settings; skip redundant bootstrapAccountSettingsContext. */
  accountSettings?: AccountSettings | null;
  /** Caller already ran ensureCliActionPolicySettings in an overlapped wave. */
  skipPolicySettingsBootstrap?: boolean;
  /** Caller already fetched daemon plugin tool catalog in an overlapped wave. */
  pluginToolCatalog?: readonly ProjectedPluginToolCatalogEntry[];
}>) {
  const surface = 'cli';
  const callerPermissionMode = null;
  const sessionMachineId = typeof params.rawSession.machineId === 'string' && params.rawSession.machineId.trim().length > 0
    ? params.rawSession.machineId.trim()
    : null;
  const sessionRootPath = typeof params.rawSession.path === 'string' && params.rawSession.path.trim().length > 0
    ? params.rawSession.path.trim()
    : null;
  const sessionWorkspace = resolveSessionDefaultWorkspaceAddress({
    serverId: configuration.activeServerId,
    metadata: params.rawSession.metadata,
    machineId: sessionMachineId,
    rootPath: sessionRootPath,
    workspaceRefs: getActiveProjectAccountRowsSnapshot()?.workspaceRefs,
  });
  const needsPolicyBootstrap = !params.skipPolicySettingsBootstrap && !params.accountSettings;
  const [, daemonCatalog] = await Promise.all([
    needsPolicyBootstrap ? ensureCliActionPolicySettings(params.credentials) : Promise.resolve(undefined),
    params.pluginToolCatalog !== undefined
      ? Promise.resolve(undefined)
      : readDaemonPluginCatalog({ selection: 'tools' }).catch(() => ({
          kind: 'unavailable' as const,
          code: 'daemon_unavailable',
        })),
  ]);
  if (params.readCredentials) {
    const currentCredentials = await params.readCredentials().catch(() => null);
    if (!sameStoredCredentials(params.credentials, currentCredentials)) {
      return { ok: false as const, errorCode: 'not_authenticated', error: 'not_authenticated' };
    }
  }
  const actionsSettingsProvider = createActionSettingsProvider({
    ...(params.accountSettings ? { accountSettings: params.accountSettings } : {}),
    scopeKey: resolveAccountSettingsScopeKeyForToken(params.credentials.token),
  });
  const isActionEnabled = (id: Parameters<typeof isActionEnabledByActionsSettings>[0]) =>
    isActionEnabledByActionsSettings(id, actionsSettingsProvider.getActionsSettings(), { surface });
  const executor = createCliActionExecutorFromCredentials({
    credentials: params.credentials,
    actionsSettingsProvider,
    serverId: configuration.activeServerId,
    serverApiUrl: resolveServerHttpBaseUrl(),
    ...(params.readFeatures ? { resolveServerFeaturesSnapshot: params.readFeatures } : {}),
    ...(params.readCredentials
      ? {
          readCredentials: async () => {
            const currentCredentials = await params.readCredentials!().catch(() => null);
            return sameStoredCredentials(params.credentials, currentCredentials)
              ? currentCredentials
              : null;
          },
        }
      : {}),
    ...(sessionMachineId ? { machineId: sessionMachineId } : {}),
  });
  const pluginToolCatalog = params.pluginToolCatalog
    ?? (daemonCatalog?.kind === 'available' ? daemonCatalog.tools : Object.freeze([]));
  const actionToolBridge = createActionToolExecutorBridge({
    executor,
    isActionEnabled,
    surface,
    getActionsSettings: actionsSettingsProvider.getActionsSettings,
    pluginToolCatalog,
    resolveCallerPermissionMode: () => callerPermissionMode,
    defaultSessionMachineId: sessionMachineId,
    defaultSessionRootPath: sessionRootPath,
    defaultSessionWorkspace: sessionWorkspace,
  });

  return { ok: true as const, executor, actionToolBridge, actionsSettingsProvider, pluginToolCatalog, sessionMachineId, sessionRootPath, sessionWorkspace, callerPermissionMode };
}
