import type { StoredCredentials } from '@/persistence';
import { readStoredCredentials } from '@/persistence';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { loadFreshMcpAccountSettingsContext } from './mcp/loadFreshMcpAccountSettingsContext';
import { McpServerCatalogUnavailableError } from '@/mcp/servers/readMcpServersSettingsFromAccountSettings';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import { initialMachineMetadata } from '@/daemon/machine/metadata';
import { initializeBackendApiContext } from '@/agent/runtime/initializeBackendApiContext';
import { listBuiltInHappierTools, type BuiltInHappierToolsSurface } from '@/agent/tools/happierTools/listBuiltInHappierTools';
import { callBuiltInHappierTool } from '@/agent/tools/happierTools/callBuiltInHappierTool';
import { resolveCustomHappierToolsContext } from '@/agent/tools/happierTools/customMcp/resolveCustomHappierToolsContext';
import { listResolvedCustomHappierTools } from '@/agent/tools/happierTools/customMcp/listResolvedCustomHappierTools';
import { callResolvedCustomHappierTool } from '@/agent/tools/happierTools/customMcp/callResolvedCustomHappierTool';
import { readDaemonPluginCatalog } from '@/daemon/controlClient';
import { isActionEnabledByActionsSettings } from '@happier-dev/protocol/actions/actionSettings';
import type { ActionId, ActionsSettingsV1, FeatureId } from '@happier-dev/protocol';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { readMcpExecutionSource, refuseMcpExecutionSource } from '@/mcp/runtime/mcpExecutionSource';
import { configuration } from '@/configuration';
import { readAgentShellSignInRefusal } from '@/session/actions/agentShellAction';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readServerIdentityIdFromFeaturesSnapshot, refreshServerFeaturesSnapshot, type CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { readServerEnabledBit } from '@happier-dev/protocol/features/serverEnabledBit';
import { ActionExecuteFailureSchema, createActionExecuteFailureError, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SESSION_TOOLS_CALL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { evaluateApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { SessionToolsSearchInputV1Schema, SessionToolsDescribeInputV1Schema,
  SessionToolsCallInputV1Schema, SessionToolsCallOutputV1Schema } from '@happier-dev/protocol/actions/specs/sessionTools';
import type { ResolvedSessionTransportTarget } from '@/session/services/resolveSessionTransportContext';
import type { ScriptToolConnection } from './toolsRun';

type BuiltInToolEntry = Awaited<ReturnType<typeof listBuiltInHappierTools>>[number];
type CustomToolEntry = Awaited<ReturnType<typeof listResolvedCustomHappierTools>>['tools'][number];
export type AccountToolCallResult = Awaited<ReturnType<typeof callBuiltInHappierTool>>
  | Awaited<ReturnType<typeof callResolvedCustomHappierTool>>;

export type ToolsCommandDeps = Readonly<{
  readCredentials: () => Promise<StoredCredentials | null>;
  initializeBackendApiContext: typeof initializeBackendApiContext;
  bootstrapAccountSettingsContext: typeof bootstrapAccountSettingsContext;
  listBuiltInHappierTools: (
    params: Readonly<{
      surface: BuiltInHappierToolsSurface;
      isActionEnabled: (id: ActionId) => boolean;
      isServerFeatureEnabled?: (id: FeatureId) => boolean;
      actionsSettings: ActionsSettingsV1;
    }>,
  ) => Promise<ReadonlyArray<BuiltInToolEntry>> | ReadonlyArray<BuiltInToolEntry>;
  callBuiltInHappierTool: typeof callBuiltInHappierTool;
  resolveCustomHappierToolsContext: typeof resolveCustomHappierToolsContext;
  listResolvedCustomHappierTools: typeof listResolvedCustomHappierTools;
  callResolvedCustomHappierTool: typeof callResolvedCustomHappierTool;
}>;

function resolveToolsCommandDeps(overrides?: Partial<ToolsCommandDeps>): ToolsCommandDeps {
  return {
    readCredentials: readStoredCredentials,
    initializeBackendApiContext,
    bootstrapAccountSettingsContext,
    listBuiltInHappierTools: async ({ surface, isActionEnabled, isServerFeatureEnabled, actionsSettings }) => {
      const catalog = await readDaemonPluginCatalog({ selection: 'tools' }).catch(() => ({
        kind: 'unavailable' as const,
        code: 'daemon_unavailable',
      }));
      return listBuiltInHappierTools({
        surface,
        isActionEnabled,
        ...(isServerFeatureEnabled ? { isServerFeatureEnabled } : {}),
        actionsSettings,
        pluginToolCatalog: catalog.kind === 'available' ? catalog.tools : Object.freeze([]),
      });
    },
    callBuiltInHappierTool,
    resolveCustomHappierToolsContext,
    listResolvedCustomHappierTools,
    callResolvedCustomHappierTool,
    ...overrides,
  };
}

type ToolsRequestContext = Readonly<{
  sessionId: string | null;
  directory: string;
  surface: Extract<BuiltInHappierToolsSurface, 'agent' | 'cli'>;
  json: boolean;
}>;

async function resolveToolsBaseContext(
  request: ToolsRequestContext,
  deps: ToolsCommandDeps,
): Promise<{ credentials: StoredCredentials; sessionId: string | null; directory: string }> {
  const credentials = await deps.readCredentials();
  if (!credentials) throw new Error('Not authenticated. Run "happier auth login" first.');
  return { credentials, sessionId: request.sessionId, directory: request.directory };
}

function isAccountApiToken(credentials: StoredCredentials): boolean {
  return credentials.credentialProvenance === 'api_token' && !('requesterSessionCredentialScope' in credentials);
}

async function resolveCustomToolsRuntimeContext(request: ToolsRequestContext, deps: ToolsCommandDeps,
  options?: Readonly<{ invocation?: 'call' | 'script'; signal?: AbortSignal; onlyServerName?: string;
    readCodeMode?: (features: CliServerFeaturesSnapshot | undefined) => void;
    base?: Awaited<ReturnType<typeof resolveToolsBaseContext>>;
  }>): Promise<{
  credentials: StoredCredentials;
  target?: ResolvedSessionTransportTarget;
  mcpServers: Awaited<ReturnType<typeof resolveCustomHappierToolsContext>>['mcpServers'];
  sessionConnections?: Awaited<ReturnType<typeof resolveCustomHappierToolsContext>>['sessionConnections'];
  settingsByName?: Awaited<ReturnType<typeof resolveCustomHappierToolsContext>>['settingsByName'];
  prepareTransport?: Awaited<ReturnType<typeof resolveCustomHappierToolsContext>>['prepareTransport'];
  materializationWarnings: Awaited<ReturnType<typeof resolveCustomHappierToolsContext>>['warnings'];
  accountSettings: Awaited<ReturnType<typeof bootstrapAccountSettingsContext>>['settings'];
  operationContext: SavedSecretOperationContextV1;
  cleanup: () => void;
  readCustomCallRefusal: () => ActionExecuteFailure | null;
  serverFeaturesSnapshot?: CliServerFeaturesSnapshot;
}> {
  const { credentials, sessionId, directory } = options?.base ?? await resolveToolsBaseContext(request, deps);
  // The person's own MCP servers and saved keys. Only an API token somebody named is a caller of its own.
  if (credentials.credentialProvenance !== 'api_token') {
    const refusal = await readAgentShellSignInRefusal(credentials);
    if (refusal) throw Object.assign(new Error(`${refusal} Use this Session's own Happier tools.`), { code: 'access_denied' });
  }
  if (options?.invocation && !sessionId) throw new Error('Missing required flag: --session-id');
  const localWorkflow = request.surface === 'cli';
  const accountAutomation = localWorkflow && isAccountApiToken(credentials);
  const serverHttpBaseUrl = resolveServerHttpBaseUrl();
  const serverId = configuration.activeServerId;
  const isHomeCurrent = () => configuration.activeServerId === serverId;
  const withHeldHome = <T>(read: () => T): T => accountAutomation
    ? runWithServerHttpBaseUrl(serverHttpBaseUrl, read) : read();
  if (!accountAutomation) await readMcpExecutionSource({ credentials, localWorkflow });
  const { api, machineId } = await withHeldHome(() => deps.initializeBackendApiContext({
    credentials,
    machineMetadata: initialMachineMetadata,
    ...(request.json ? { suppressMachineRegistrationRecoveryLogs: true } : {}),
  }));
  const resolveTarget = async (id: string): Promise<ResolvedSessionTransportTarget> => {
    const { resolveSessionTransportContext } = await import('@/session/services/resolveSessionTransportContext');
    const resolved = await withHeldHome(() => resolveSessionTransportContext({
      reason: 'session-action', credentials, idOrPrefix: id, signal: options?.signal,
    }));
    if (!resolved.ok) {
      if (options?.invocation === 'script') {
        const { refuseToolsScript } = await import('./toolsRun');
        return refuseToolsScript(resolved.code, resolved.code);
      }
      throw Object.assign(new Error(resolved.code), { code: resolved.code });
    }
    return resolved;
  };
  let target: ResolvedSessionTransportTarget | undefined;
  let serverFeatures: CliServerFeaturesSnapshot | undefined;
  let apiSource: Awaited<ReturnType<typeof readMcpExecutionSource>> | null = null;
  let accountSettingsContext: Awaited<ReturnType<typeof loadFreshMcpAccountSettingsContext>>;
  if (accountAutomation) {
    serverFeatures = await withHeldHome(() => api.getServerFeaturesSnapshot({ refresh: true, signal: options?.signal }));
    options?.readCodeMode?.(serverFeatures);
    [apiSource, accountSettingsContext] = await Promise.all([
      withHeldHome(async () => readMcpExecutionSource({
        credentials, catalogCredentials: credentials, machineId, serverHttpBaseUrl, localWorkflow,
        accountAutomation: { homeServerIdentityId: readServerIdentityIdFromFeaturesSnapshot(serverFeatures), isCurrent: isHomeCurrent },
      })),
      withHeldHome(() => loadFreshMcpAccountSettingsContext(credentials, deps)),
    ]);
  } else if (options?.readCodeMode && sessionId) {
    const { readCodeMode } = options;
    [target, accountSettingsContext] = await Promise.all([
      withHeldHome(() => api.getServerFeaturesSnapshot({ refresh: true, signal: options?.signal })).then(snapshot => {
        readCodeMode(snapshot);
        return resolveTarget(sessionId);
      }),
      withHeldHome(() => loadFreshMcpAccountSettingsContext(credentials, deps)),
    ]);
  } else if (request.surface === 'agent' && sessionId) {
    [serverFeatures, accountSettingsContext] = await Promise.all([
      withHeldHome(() => api.getServerFeaturesSnapshot({ refresh: true, signal: options?.signal }).catch(() => undefined)),
      withHeldHome(() => loadFreshMcpAccountSettingsContext(credentials, deps)),
    ]);
  } else {
    accountSettingsContext = await withHeldHome(() => loadFreshMcpAccountSettingsContext(credentials, deps));
  }
  const automationGrant = apiSource?.kind === 'requester' ? apiSource.automationGrant : undefined;
  if (!target && sessionId && (options?.invocation === 'script' || (options?.invocation === 'call' && automationGrant))) {
    target = await resolveTarget(sessionId);
  }
  const customContext = await withHeldHome(() => deps.resolveCustomHappierToolsContext({
    credentials,
    accountSettingsSnapshot: accountSettingsContext,
    operationContext: accountSettingsContext.operationContext,
    machineId,
    directory,
    localWorkflow,
    signal: options?.signal,
    ...(options?.onlyServerName !== undefined ? { onlyServerName: options.onlyServerName } : {}),
    ...(apiSource ? { readExecutionSource: async (signal?: AbortSignal) => {
      signal?.throwIfAborted();
      if (!isHomeCurrent() || !await accountSettingsContext.operationContext.isCurrent()) {
        return refuseMcpExecutionSource('requester_authority_unavailable');
      }
      return apiSource;
    } } : {}),
  }));
  const serverFeaturesSnapshot = request.surface === 'agent' && sessionId ? serverFeatures : undefined;
  return {
    readCustomCallRefusal() {
      if (!automationGrant) return null;
      const admission = evaluateApiTokenGrantV1({ grant: automationGrant, actionId: SESSION_TOOLS_CALL_ACTION_ID_V1,
        surface: 'api', target: target ? { kind: 'session', sessionId: target.sessionId } : null, targetMachineId: machineId });
      return admission.ok ? null : { ok: false, errorCode: 'credential_scope_denied', error: 'API Token cannot call this tool.',
        details: { reason: admission.reason } };
    },
    credentials,
    target,
    mcpServers: customContext.mcpServers,
    sessionConnections: customContext.sessionConnections,
    settingsByName: customContext.settingsByName,
    prepareTransport: customContext.prepareTransport,
    materializationWarnings: customContext.warnings,
    accountSettings: accountSettingsContext.settings,
    operationContext: accountSettingsContext.operationContext,
    cleanup: customContext.cleanup,
    ...(serverFeaturesSnapshot ? { serverFeaturesSnapshot } : {}),
  };
}

/** Use the CLI Action harness with the invocation's own credentials. */
export async function connectAccountToolScript(request: Omit<ToolsRequestContext, 'surface'>, signal: AbortSignal,
  overrides?: Partial<ToolsCommandDeps>): Promise<ScriptToolConnection> {
  const deps = resolveToolsCommandDeps(overrides);
  const [
    { refuseToolsScript }, { openCliHappierToolActionHarness },
    { createSessionCustomMcpClientPool }, { createSessionMcpCustomToolsBridge }, { bindSessionToolActions }, { SESSION_TOOL_OPERATION_IDS },
  ] = await Promise.all([
    import('./toolsRun'), import('@/agent/tools/happierTools/callBuiltInHappierTool'),
    import('@/agent/tools/happierTools/customMcp/sessionCustomMcpClientPool'), import('@/mcp/runtime/sessionMcpToolsBridge'),
    import('@/mcp/runtime/sessionToolActions'), import('./toolsSessionMcp'),
  ]);
  if (!request.sessionId) return refuseToolsScript('invalid_arguments', 'Pass --session-id to select a Session.');
  const toolsRequest = { ...request, surface: 'cli' as const };
  const base = await resolveToolsBaseContext(toolsRequest, deps);
  const readCodeMode = (snapshot: CliServerFeaturesSnapshot | undefined) => {
    if (snapshot?.status !== 'ready' || readServerEnabledBit(snapshot.features, 'sessions.codeMode') !== true) {
      refuseToolsScript('feature_disabled', 'Script runner is disabled for this Home.');
    }
  };
  const context = isAccountApiToken(base.credentials)
    ? null
    : await resolveCustomToolsRuntimeContext(toolsRequest, deps, { invocation: 'script', signal, readCodeMode, base });
  // API-token Actions go through Home admission. The person's settings, MCP catalog and keys
  // are only part of the signed-in MCP connection.
  if (!context) readCodeMode(await refreshServerFeaturesSnapshot({ serverUrl: resolveServerHttpBaseUrl(), signal }));
  const pool = context ? createSessionCustomMcpClientPool({ processEnv: process.env, prepareTransport: context.prepareTransport,
    isCurrent: context.operationContext.isCurrent, signal }) : null;
  const close = async () => { try { await pool?.dispose(); } finally { context?.cleanup(); } };
  try {
    const target = context?.target;
    if (context && !target) return refuseToolsScript('invalid_arguments', 'Pass --session-id to select a Session.');
    const harness = await openCliHappierToolActionHarness({
      credentials: base.credentials,
      rawSession: target?.rawSession ?? {},
      readCredentials: deps.readCredentials,
      ...(context ? { accountSettings: context.accountSettings } : { skipPolicySettingsBootstrap: true, pluginToolCatalog: [] }),
    });
    if (!harness.ok) return refuseToolsScript(harness.errorCode, harness.error);
    const servers = new Map(Object.entries(context?.mcpServers ?? {}).filter(([source]) => source !== 'happier')
      .map(([source, config]) => [source, {
        id: source, source,
        connection: context?.sessionConnections?.[source] ?? { kind: 'stdio' as const, config },
        settings: context?.settingsByName?.[source],
      }]));
    const refuseAccountMcp = async (): Promise<never> => {
      throw createActionExecuteFailureError({
        ok: false, errorCode: 'credential_scope_denied', error: 'API tokens cannot access the Account’s MCP servers.',
      });
    };
    const actions = bindSessionToolActions({
      sessionId: target?.sessionId ?? request.sessionId,
      execute: harness.actionToolBridge.executeActionByToolName,
      bridge: pool
        ? createSessionMcpCustomToolsBridge({ pool, readServers: () => servers, isConfined: () => false,
          authorize: async () => ({ ok: true }) })
        : { list: async () => ({ tools: [], warnings: [] }), describe: refuseAccountMcp, call: refuseAccountMcp },
    });
    return { close, execute: async (operation, input, activeSignal) => {
      if (!harness.actionToolBridge.isActionEnabled(SESSION_TOOL_OPERATION_IDS[operation])) {
        return { ok: false, errorCode: 'action_disabled', error: 'Action is disabled.' };
      }
      try {
        const ctx = { signal: activeSignal, surface: 'cli' as const };
        if (operation === 'search') return { ok: true, result: await actions.sessionToolsSearch(SessionToolsSearchInputV1Schema.parse({ limit: null, ...input }), ctx) };
        if (operation === 'describe') return { ok: true, result: await actions.sessionToolsDescribe(SessionToolsDescribeInputV1Schema.parse(input), ctx) };
        const call = SessionToolsCallInputV1Schema.parse(input);
        const result = SessionToolsCallOutputV1Schema.parse(await actions.sessionToolsCall(call, ctx));
        return result.ok ? result : { ok: false, error: result.signInMessage ?? result.errorCode,
          errorCode: result.errorCode, failureCause: result.refusalCause };
      } catch (error) {
        const failure = ActionExecuteFailureSchema.safeParse(error);
        if (failure.success) return failure.data;
        return { ok: false, errorCode: 'tool_failed', error: error instanceof Error ? error.message : 'Tool failed.' };
      }
    } };
  } catch (error) {
    await close().catch(() => undefined);
    throw error;
  }
}

function presentMaterializationWarning(warning: Awaited<ReturnType<typeof resolveCustomHappierToolsContext>>['warnings'][number]) {
  const { serverName: source, code } = warning;
  if (code === 'missing_value_ref') {
    return { source, code, detail: warning.detail, error: `Missing configured value for ${warning.detail}.` };
  }
  return { source, code, error: 'Invalid MCP server configuration.' };
}

export async function listAccountTools(request: ToolsRequestContext, overrides?: Partial<ToolsCommandDeps>): Promise<Readonly<{
  builtInTools: ReadonlyArray<BuiltInToolEntry>;
  customTools: ReadonlyArray<CustomToolEntry>;
  warnings: ReadonlyArray<
    Awaited<ReturnType<typeof listResolvedCustomHappierTools>>['warnings'][number] | ReturnType<typeof presentMaterializationWarning>
  >;
}>> {
  if (request.surface === 'agent') refuseMcpExecutionSource('session_requester_unavailable');
  const deps = resolveToolsCommandDeps(overrides);
  const context = await resolveCustomToolsRuntimeContext(request, deps);
  try {
    const actionsSettingsProvider = createActionSettingsProvider({
      accountSettings: context.accountSettings,
      scopeKey: resolveAccountSettingsScopeKeyForToken(context.credentials.token),
    });
    const actionsSettings = actionsSettingsProvider.getActionsSettings();
    const [builtInTools, { tools: customTools, warnings }] = await Promise.all([
      deps.listBuiltInHappierTools({
        surface: request.surface,
        actionsSettings,
        isActionEnabled: (id) => isActionEnabledByActionsSettings(id, actionsSettings, { surface: request.surface }),
      }),
      deps.listResolvedCustomHappierTools({ mcpServers: context.mcpServers,
        ...(context.settingsByName ? { settingsByName: context.settingsByName } : {}),
        ...(context.prepareTransport ? { prepareTransport: context.prepareTransport } : {}),
      }),
    ]);
    if (!await context.operationContext.isCurrent()) throw new McpServerCatalogUnavailableError('scope-retired');
    return {
      builtInTools,
      customTools,
      warnings: [...context.materializationWarnings.map(presentMaterializationWarning), ...warnings],
    };
  } finally {
    context.cleanup();
  }
}

export async function callAccountTool(request: ToolsRequestContext & Readonly<{
  source: string;
  toolName: string;
  args: unknown;
  toolCallId: string | null;
  signal?: AbortSignal;
}>, overrides?: Partial<ToolsCommandDeps>): Promise<AccountToolCallResult> {
  const deps = resolveToolsCommandDeps(overrides);
  if (request.source === 'happier') {
    const context = await resolveToolsBaseContext(request, deps);
    if (!context.sessionId) throw new Error('Missing required flag: --session-id');
    return await deps.callBuiltInHappierTool({
      credentials: context.credentials,
      sessionId: context.sessionId,
      toolName: request.toolName,
      args: request.args,
      surface: request.surface,
      ...(request.surface === 'agent' && request.toolCallId ? { toolCallId: request.toolCallId } : {}),
      readCredentials: deps.readCredentials,
      ...(request.signal ? { signal: request.signal } : {}),
    });
  }
  if (request.surface === 'agent') refuseMcpExecutionSource('session_requester_unavailable');
  const context = await resolveCustomToolsRuntimeContext(request, deps, {
    invocation: 'call', onlyServerName: request.source, signal: request.signal,
  });
  try {
    const refusal = context.readCustomCallRefusal();
    if (refusal) return refusal;
    const skipped = context.materializationWarnings.find(({ serverName }) => serverName === request.source);
    if (skipped) {
      const { code, error } = presentMaterializationWarning(skipped);
      return { ok: false, errorCode: code, error };
    }
    return await deps.callResolvedCustomHappierTool({
      source: request.source,
      toolName: request.toolName,
      args: request.args,
      mcpServers: context.mcpServers,
      operationContext: context.operationContext,
      ...(context.settingsByName?.[request.source]?.tools ? { policy: context.settingsByName[request.source].tools } : {}),
      ...(context.prepareTransport ? { prepareTransport: context.prepareTransport } : {}),
    });
  } finally {
    context.cleanup();
  }
}
