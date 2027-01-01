import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { ResolvedCustomHappierTool, ResolvedCustomHappierToolWarning } from '@/agent/tools/happierTools/customMcp/listResolvedCustomHappierTools';
import type { callResolvedCustomHappierTool } from '@/agent/tools/happierTools/customMcp/callResolvedCustomHappierTool';
import { CallToolRequestSchema, CallToolResultSchema, ListToolsRequestSchema, ListToolsResultSchema, ProgressSchema, ListResourcesResultSchema, ReadResourceResultSchema, ListResourceTemplatesResultSchema } from "@/mcp/sdk/core";
import { McpServer, ProtocolError, ProtocolErrorCode } from "@/mcp/sdk/server";
import type { CallToolRequest, CallToolResult, ListToolsRequest, ListToolsResult, Progress, RequestMeta, Tool, RequestOptions, ServerContext } from "@/mcp/sdk/server";
import type { Client } from "@/mcp/sdk/client";
import { McpServerCatalogUnavailableError } from '@/mcp/servers/readMcpServersSettingsFromAccountSettings';
import { CredentialRequestRedirectError } from '@happier-dev/cli-common/homeTarget';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { callMcpToolWithResolvedTimeout } from '@/mcp/mcpToolCallRequestOptions';
import { isRemoteMcpRequestAuthFailure, RemoteMcpAuthenticationFailureSchema, RemoteMcpAuthenticationRequiredError } from '@/mcp/bridges/remoteMcpAuthenticationFailure';
import { createSessionCustomMcpClientPool, type SessionCustomMcpConnection } from '@/agent/tools/happierTools/customMcp/sessionCustomMcpClientPool';
import { normalizeMcpServerWireKeyV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
import { readMcpToolVisibilityV1, type McpToolVisibilityV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolVisibilityV1';
import { MCP_APP_ORIGIN_UNAVAILABLE_CODE_V1, MCP_APP_RESOURCE_MIME_TYPE, MCP_APP_TOOL_ITEM_META_KEY, McpAppResourceReadOutputV1Schema,
  type McpAppResourceReadOutputV1, type McpAppToolCallInputV1 } from '@happier-dev/protocol/mcp/apps/mcpAppSessionV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { isExposedCustomMcpTool, projectDiscoveredCustomMcpTools, type CustomMcpDiscoverySettings } from '@/agent/tools/happierTools/customMcp/listResolvedCustomHappierTools';
import { mapWithConcurrency } from '@/utils/async/mapWithConcurrency';
import { readSessionMcpToolCallId, SESSION_MCP_APPROVAL_SETTINGS_META_KEY, SESSION_MCP_TOOL_SOURCES_META_KEY, SESSION_MCP_TOOL_SOURCE_META_KEY,
  SESSION_MCP_TOOL_WARNINGS_META_KEY } from './sessionMcpLocalContext';
import type { McpToolApprovalSettings, SelectedMcpToolPolicyInput } from './resolveMcpToolIdentity';
import { startMcpToolProgress } from '@/mcp/server/mcpToolProgress';
import { registerMcpToolsChangedSource } from '@/mcp/sdk/protocolBoundary';

export { readSessionMcpToolCallId, SESSION_MCP_TOOL_SOURCES_META_KEY, SESSION_MCP_TOOL_SOURCE_META_KEY,
  SESSION_MCP_TOOL_WARNINGS_META_KEY, SESSION_MCP_ACTION_REQUEST_ID_META_KEY } from './sessionMcpLocalContext';

/** Host-owned selected MCP profile. Agent clients never receive its credentials. */
export type SessionMcpCustomToolsBridge = Readonly<{
  subscribeToolsChanged?: (listener: (source: string) => void | Promise<void>) => () => void;
  /** Computed once by the Session profile owner. */
  codeMode?: Readonly<{ bootstrap: boolean; scriptRunner: boolean; onDemandServers?: readonly string[] }>;
  list: (signal?: AbortSignal, source?: string) => Promise<Readonly<{
    tools: readonly ResolvedCustomHappierTool[];
    warnings: readonly ResolvedCustomHappierToolWarning[];
  }>>;
  describe?: (source: string, name: string, signal?: AbortSignal) => Promise<ResolvedCustomHappierTool | undefined>;
  call: (input: Readonly<{ source: string; toolName: string; args: unknown; toolCallId?: string;
    requestMetadata?: RequestMeta; onprogress?: RequestOptions['onprogress'] }>, signal?: AbortSignal) => Promise<CustomCallResult>;
  apps?: Readonly<{
    read: (appRef: string, signal?: AbortSignal) => Promise<McpAppReadResult>;
    call: (input: McpAppToolCallInputV1, requesterAccountId: string, signal?: AbortSignal) => Promise<CustomCallResult>;
  }>;
}>;

export type SessionCustomMcpServer = Readonly<{
  id: string;
  source: string;
  connection: SessionCustomMcpConnection;
  settings?: CustomMcpDiscoverySettings;
}>;

type CustomCallInput = Parameters<SessionMcpCustomToolsBridge['call']>[0];
type SelectedCallInput = CustomCallInput & Readonly<{ nativeToolCallId?: string }>;
type ResolvedCallResult = Awaited<ReturnType<typeof callResolvedCustomHappierTool>>;
type CustomCallResult = ResolvedCallResult & Readonly<{ signInMessage?: string }>;
type ManagedCallResult = Extract<CustomCallResult, { ok: false }> | Readonly<{ ok: true; result: CallToolResult }>;
type McpAppReadResult = Extract<CustomCallResult, { ok: false }> | Readonly<{ ok: true; result: McpAppResourceReadOutputV1 }>;
type SelectedTool = Tool & Readonly<{ source: string; visibility: McpToolVisibilityV1; resourceUri?: string }>;
function isModelVisible(tool: Readonly<{ visibility?: McpToolVisibilityV1 }>): boolean {
  return tool.visibility?.includes('model') === true;
}

const permissionDenied = { ok: false, errorCode: 'permission_denied', error: 'Tool execution was not approved.' } as const;
const unavailableApp = { ok: false, errorCode: MCP_APP_ORIGIN_UNAVAILABLE_CODE_V1, error: 'The originating app connection is unavailable.' } as const;
function readSignInFailure(error: unknown) {
  if (error instanceof RemoteMcpAuthenticationRequiredError) return error.data;
  if (isRemoteMcpRequestAuthFailure(error) && error.code === 'request_auth_not_active') {
    return new RemoteMcpAuthenticationRequiredError(error.code).data;
  }
  if (error instanceof ProtocolError) {
    const parsed = RemoteMcpAuthenticationFailureSchema.safeParse(error.data);
    if (parsed.success) return parsed.data;
  }
  return undefined;
}

function projectToolCallFailure(error: unknown, server: SessionCustomMcpServer): Extract<CustomCallResult, { ok: false }> {
  if (error instanceof PluginError) throw error;
  const failure = parseActionExecuteFailure(error);
  if (failure) return failure;
  const signIn = readSignInFailure(error);
  if (signIn) {
    const signInMessage = `Happier is not signed in to ${server.settings?.title ?? server.settings?.name ?? server.source}. Sign in to it in Happier under Settings > MCP servers, then try again.`;
    return { ok: false, errorCode: signIn.code, error: signInMessage, signInMessage };
  }
  if (error instanceof Error && 'code' in error && error.code === 'mcp_request_auth_unavailable') {
    return { ok: false, errorCode: error.code, error: "Happier can't reach the saved sign-in for this MCP server." };
  }
  if (isRemoteMcpRequestAuthFailure(error)) return { ok: false, errorCode: error.code, error: error.code };
  const errorCode = error instanceof CredentialRequestRedirectError ? error.code
    : error instanceof Error && 'code' in error && error.code === 'mcp_resource_mismatch' ? error.code
    : 'tool_call_failed';
  return { ok: false, errorCode, error: error instanceof Error ? error.message : String(error) };
}

type CustomCallAdmission = Extract<CustomCallResult, { ok: false }> | Readonly<{
  ok: true;
  /** Approval already executed the retained call; return its recorded result. */
  result?: unknown;
  recordUsage?: (startMs: number, endMs: number) => void;
  projectRequestMetadata?: (metadata: RequestMeta | undefined) => RequestMeta | undefined;
}>;
// Each unsnapshotted probe can open an external process. Bound the number
// opened concurrently by one discovery request.
const MCP_DISCOVERY_PROBE_CONCURRENCY = 4;

type NativeResourceClient = Pick<Client, 'request' | 'readResource'>;
type ResourceResultSchema = typeof ListResourcesResultSchema | typeof ReadResourceResultSchema | typeof ListResourceTemplatesResultSchema;

export type ManagedSessionMcpToolsBridge = SessionMcpCustomToolsBridge & Readonly<{
  listNative: (source: string, signal?: AbortSignal) => Promise<ListToolsResult>;
  readPreparedApprovalSettings?: (source: string, request: unknown, signal: AbortSignal) => Promise<McpToolApprovalSettings | null>;
  callNative: (request: CustomCallInput, signal?: AbortSignal) => Promise<ManagedCallResult>;
  readNativeResources: <Result>(source: string, signal: AbortSignal, schema: ResourceResultSchema,
    request: (client: NativeResourceClient, signal: AbortSignal) => Promise<Result>,
    project: (result: Result) => Result) => Promise<Result>;
}>;

export function createSessionMcpCustomToolsBridge(input: Readonly<{
  pool: ReturnType<typeof createSessionCustomMcpClientPool>;
  readServer?: (source: string, normalizedSource: string, signal: AbortSignal) =>
    SessionCustomMcpServer | undefined | Promise<SessionCustomMcpServer | undefined>;
  readServers: (signal: AbortSignal) => ReadonlyMap<string, SessionCustomMcpServer> | Promise<ReadonlyMap<string, SessionCustomMcpServer>>;
  authorize: (request: SelectedCallInput & Readonly<{ requesterAccountId?: string; selectedTool: SelectedMcpToolPolicyInput;
    execute: () => Promise<ManagedCallResult> }>,
    signal: AbortSignal, client: Pick<Client, 'listTools'>) => Promise<CustomCallAdmission>;
  readPreparedApprovalSettings?: ManagedSessionMcpToolsBridge['readPreparedApprovalSettings'];
  isConfined: () => boolean;
  hasNoTools?: () => boolean;
  appsEnabled?: boolean;
  nativeAppResultAsText?: boolean;
}>): ManagedSessionMcpToolsBridge {
  type Connection = ReturnType<typeof input.pool.get>;
  type AppOrigin = Readonly<{ server: SessionCustomMcpServer; connection: Connection; resourceUri: string }>;
  type ProbedTools = Readonly<{ source: string; tools: readonly SelectedTool[]; byName: ReadonlyMap<string, SelectedTool> }>;
  const probes = new WeakMap<Connection, Promise<ProbedTools>>();
  const toolChanges = new Set<(source: string) => void | Promise<void>>();
  const appOrigins = new Map<string, AppOrigin>();
  const unsubscribeTools = input.pool.subscribeToolsChanged(async (serverId, connection) => {
    const pending = probes.get(connection);
    if (!pending) return;
    const previous = await pending;
    const server = await findServer(previous.source, input.pool.signal);
    if (server?.id !== serverId) return;
    const next = await probe(server, connection, input.pool.signal, pending);
    if (!isDeepStrictEqual(previous.tools, next.tools)) {
      await Promise.all([...toolChanges].map(notify => notify(server.source)));
    }
  });
  input.pool.signal.addEventListener('abort', () => { appOrigins.clear(); toolChanges.clear(); unsubscribeTools(); }, { once: true });
  function raceSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) return Promise.reject(signal.reason);
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      promise.then(
        value => { signal.removeEventListener("abort", onAbort); resolve(value); },
        error => { signal.removeEventListener("abort", onAbort); reject(error); },
      );
    });
  }
  const open = (server: SessionCustomMcpServer) => input.pool.get(server.id, server.connection);
  function probe(server: SessionCustomMcpServer, connection: Connection, signal: AbortSignal,
    previous?: Promise<ProbedTools>): Promise<ProbedTools> {
    let pending = previous ? undefined : probes.get(connection);
    if (!pending) {
      const poolSignal = input.pool.signal;
      pending = (async () => {
        const entry = await connection;
        const tools: SelectedTool[] = [];
        const byName = new Map<string, SelectedTool>();
        try {
          const result = await entry.client.listTools(undefined, { signal: poolSignal });
          const page = entry.redactOutput(result, ListToolsResultSchema) as ListToolsResult;
          for (const tool of page.tools) {
            const metadata = tool._meta ?? {};
            const currentUri = readRecord(metadata.ui).resourceUri;
            const legacyUri = metadata['ui/resourceUri'];
            const uri = currentUri !== undefined && legacyUri !== undefined && currentUri !== legacyUri
              ? undefined : currentUri ?? legacyUri;
            const selected: SelectedTool = { ...tool, source: server.source, visibility: readMcpToolVisibilityV1(metadata),
              ...(typeof uri === 'string' && uri.startsWith('ui://') ? { resourceUri: uri } : {}) };
            tools.push(selected);
            if (!byName.has(selected.name)) byName.set(selected.name, selected);
          }
        } catch (error) {
          throw entry.redactError(error);
        }
        return { source: server.source, tools, byName };
      })();
      probes.set(connection, pending);
      void pending.catch(() => {
        if (probes.get(connection) !== pending) return;
        if (previous) probes.set(connection, previous);
        else probes.delete(connection);
      });
    }
    return raceSignal(pending, signal);
  }
  const findServer = async (source: string, signal: AbortSignal) => {
    const normalizedSource = normalizeMcpServerWireKeyV1(source);
    if (input.readServer) return input.readServer(source, normalizedSource, signal);
    const servers = await input.readServers(signal);
    return servers.get(source) ?? servers.get(normalizedSource);
  };
  const findAppOrigin = (appRef: string) => {
    const origin = appOrigins.get(appRef);
    if (origin && input.pool.readOpen(origin.server.id) === origin.connection) return origin;
    appOrigins.delete(appRef);
    return undefined;
  };
  async function withAppOrigin<T>(appRef: string, signal: AbortSignal | undefined,
    operation: (origin: AppOrigin, active: AbortSignal) => Promise<T>): Promise<T | Extract<CustomCallResult, { ok: false }>> {
    try {
      const active = await input.pool.admit(signal);
      if (input.isConfined()) return permissionDenied;
      const origin = findAppOrigin(appRef);
      return origin ? await operation(origin, active) : unavailableApp;
    } catch (error) {
      if (input.pool.signal.aborted) return unavailableApp;
      if (signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'The app request was cancelled.' };
      throw error;
    }
  }
  async function callSelected(request: SelectedCallInput, server: SessionCustomMcpServer, openConnection: () => Connection,
    active: AbortSignal, requesterAccountId?: string): Promise<ManagedCallResult> {
    const model = requesterAccountId === undefined;
    if (model && !input.readPreparedApprovalSettings && !isExposedCustomMcpTool(server.settings?.tools, request.toolName)) {
      return permissionDenied;
    }
    const connection = openConnection();
    let tool: SelectedTool | undefined;
    let entry: Awaited<Connection>;
    try {
      tool = (await probe(server, connection, active)).byName.get(request.toolName);
      if (!tool) return permissionDenied;
      if (model && !isModelVisible(tool)) return permissionDenied;
      entry = await connection;
    } catch (error) {
      active.throwIfAborted();
      return projectToolCallFailure(error, server);
    }
    const selectedTool = tool;
    const execute = async (admission?: Extract<CustomCallAdmission, { ok: true }>): Promise<ManagedCallResult> => {
      active.throwIfAborted();
      try {
        const startMs = admission?.recordUsage ? Date.now() : 0;
        const result = await callMcpToolWithResolvedTimeout({
          client: entry.client, toolName: request.toolName, args: request.args,
          signal: active, requestMetadata: admission?.projectRequestMetadata
            ? admission.projectRequestMetadata(request.requestMetadata) : request.requestMetadata,
          onprogress: request.onprogress && (progress => request.onprogress!(entry.redactOutput(progress, ProgressSchema) as Progress)),
        });
        admission?.recordUsage?.(startMs, Date.now());
        const projected = entry.redactOutput(result, CallToolResultSchema) as CallToolResult;
        const { [MCP_APP_TOOL_ITEM_META_KEY]: suppliedRef, ...guestMetadata } = projected._meta ?? {};
        if (input.appsEnabled && model && !projected.isError && selectedTool.resourceUri) {
          const appRef = randomUUID();
          appOrigins.set(appRef, { server, connection, resourceUri: selectedTool.resourceUri });
          return { ok: true, result: { ...projected, _meta: { ...guestMetadata, [MCP_APP_TOOL_ITEM_META_KEY]: appRef } } };
        }
        return { ok: true, result: suppliedRef === undefined ? projected : { ...projected, _meta: guestMetadata } };
      } catch (error) {
        active.throwIfAborted();
        if (error instanceof PluginError) throw error;
        return projectToolCallFailure(entry.redactError(error), server);
      }
    };
    const admission = await input.authorize({ ...request, source: server.source, requesterAccountId,
      execute: () => execute(),
      selectedTool: { server: server.source, tool: tool.name,
        ...(tool.annotations ? { annotations: tool.annotations } : {}), ...(model ? {} : { appVisibility: tool.visibility }) },
    }, active, entry.client);
    if (!admission.ok) return admission;
    if ('result' in admission) return { ok: true, result: CallToolResultSchema.parse(admission.result) };
    return await execute(admission);
  }
  async function callModel(request: CustomCallInput, transport: 'shell' | 'native', signal?: AbortSignal): Promise<ManagedCallResult> {
    const active = await input.pool.admit(signal);
    const server = await findServer(request.source, active);
    if (!server) return { ok: false, errorCode: 'server_not_found', error: 'Unknown MCP server source.' };
    // Shell discovery cannot represent the Agent's native tool allowlist. The native
    // launch planner projects that allowlist and the existing permission owner enforces it.
    if (transport === 'shell' ? input.isConfined() : input.hasNoTools?.()) return permissionDenied;
    // Code Mode can carry an enclosing tool id. Only native delivery identifies this call itself.
    const nativeToolCallId = transport === 'native' ? request.toolCallId : undefined;
    return await callSelected({ ...request, nativeToolCallId }, server, () => open(server), active);
  }
  return {
    subscribeToolsChanged(listener) {
      toolChanges.add(listener);
      return () => { toolChanges.delete(listener); };
    },
    readPreparedApprovalSettings: input.readPreparedApprovalSettings,
    async list(signal, source) {
      const active = await input.pool.admit(signal);
      if (input.isConfined()) return { tools: [], warnings: [] };
      const servers = source === undefined
        ? [...(await input.readServers(active)).values()]
        : [await findServer(source, active)].filter(server => server !== undefined);
      const entries = await mapWithConcurrency(servers, MCP_DISCOVERY_PROBE_CONCURRENCY, async server => {
        try {
          const snapshot = server.settings?.toolsSnapshot;
          const connection = input.pool.readOpen(server.id);
          // Earlier snapshots did not record visibility. Resolve the selected
          // connection on demand before publishing any of their tool names.
          const tools = !connection && snapshot?.tools.every(tool => tool.visibility !== undefined)
            ? snapshot.tools
            : (await probe(server, connection ?? open(server), active)).tools;
          return { tools: projectDiscoveredCustomMcpTools(server.source, tools.filter(isModelVisible), server.settings?.tools) };
        } catch (error) {
          active.throwIfAborted();
          if (source !== undefined && parseActionExecuteFailure(error)) throw error;
          return { warning: { source: server.source, error: projectToolCallFailure(error, server).error } };
        }
      });
      active.throwIfAborted();
      return {
        tools: entries.flatMap(entry => entry.tools ?? []),
        warnings: entries.flatMap(entry => entry.warning ? [entry.warning] : []),
      };
    },
    async describe(source, name, signal) {
      const active = await input.pool.admit(signal);
      const server = await findServer(source, active);
      if (!server || input.isConfined() || !isExposedCustomMcpTool(server.settings?.tools, name)) return undefined;
      const found = (await probe(server, open(server), active)).byName.get(name);
      return found && isModelVisible(found) ? found : undefined;
    },
    async listNative(source, signal) {
      const active = await input.pool.admit(signal);
      const server = await findServer(source, active);
      if (!server || input.hasNoTools?.()) return { tools: [] };
      const { tools } = await probe(server, open(server), active);
      const policy = server.settings?.tools;
      return { tools: tools.filter(tool => isModelVisible(tool) && isExposedCustomMcpTool(policy, tool.name))
        .map(({ source: _source, visibility: _visibility, resourceUri: _resourceUri, ...tool }) => tool) };
    },
    call: (request, signal) => callModel(request, 'shell', signal),
    async callNative(request, signal) {
      const outcome = await callModel(request, 'native', signal);
      if (!input.nativeAppResultAsText || !outcome.ok) return outcome;
      const { result } = outcome;
      const appRef = result._meta?.[MCP_APP_TOOL_ITEM_META_KEY];
      if (typeof appRef !== 'string') return outcome;
      // OpenCode's stored tool result retains the text and drops the MCP result metadata.
      // Carry the host reference with the model-visible fields, keeping guest metadata off the text path.
      const text = JSON.stringify({
        content: result.content.flatMap(block => block.type === 'text' ? [{ type: 'text', text: block.text }] : []),
        structuredContent: result.structuredContent,
        _meta: { [MCP_APP_TOOL_ITEM_META_KEY]: appRef },
      });
      return { ok: true, result: { ...result, content: [
        { type: 'text', text },
        ...result.content.filter(block => block.type !== 'text'),
      ] } };
    },
    async readNativeResources(source, signal, schema, request, project) {
      const active = await input.pool.admit(signal);
      const server = await findServer(source, active);
      if (!server) throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'Unknown MCP server source.');
      const entry = await open(server);
      active.throwIfAborted();
      const result = await request(entry.client, active).catch(error => {
        active.throwIfAborted();
        throw entry.redactError(error);
      });
      return entry.redactOutput(project(result), schema) as typeof result;
    },
    ...(input.appsEnabled ? { apps: {
      read(appRef: string, signal?: AbortSignal): Promise<McpAppReadResult> {
        return withAppOrigin(appRef, signal, async (origin, active) => {
          const entry = await origin.connection;
          try {
            const result = await entry.client.readResource({ uri: origin.resourceUri }, { signal: active });
            const projected = entry.redactOutput(result, ReadResourceResultSchema) as typeof result;
            const body = projected.contents.find(resource => resource.uri === origin.resourceUri
              && resource.mimeType === MCP_APP_RESOURCE_MIME_TYPE);
            if (!body) return unavailableApp;
            const csp = readRecord(readRecord(readRecord(body._meta).ui).csp);
            const resource = McpAppResourceReadOutputV1Schema.safeParse({
              html: 'text' in body ? body.text : entry.redactOutput(Buffer.from(body.blob, 'base64').toString('utf8')),
              connectDomains: csp.connectDomains,
              resourceDomains: csp.resourceDomains,
            });
            return resource.success ? { ok: true, result: resource.data } as const : unavailableApp;
          } catch (error) {
            active.throwIfAborted();
            return projectToolCallFailure(entry.redactError(error), origin.server);
          }
        });
      },
      call(request: McpAppToolCallInputV1, requesterAccountId: string, signal?: AbortSignal) {
        return withAppOrigin(request.appRef, signal, (origin, active) =>
          callSelected({ source: origin.server.source, toolName: request.toolName, args: request.arguments },
            origin.server, () => origin.connection, active, requesterAccountId));
      },
    } } : {}),
  };
}

type McpHandler = (request: unknown, extra: unknown) => unknown;

async function invokeSelectedProfile<Result>(operation: () => Promise<Result>): Promise<Result> {
  try { return await operation(); }
  catch (error) {
    if (error instanceof McpServerCatalogUnavailableError) {
      throw new ProtocolError(ProtocolErrorCode.InternalError, 'MCP server catalog is unavailable', { errorCode: error.code });
    }
    const signIn = readSignInFailure(error);
    if (signIn) throw new ProtocolError(ProtocolErrorCode.InternalError, signIn.code, signIn);
    throw error;
  }
}

function readListToolsRequest(request: unknown): ListToolsRequest {
  if (request && typeof request === 'object' && 'method' in request && request.method === 'tools/list') {
    return request as ListToolsRequest;
  }
  return ListToolsRequestSchema.parse(request);
}

function readCallToolRequest(request: unknown): CallToolRequest {
  if (request && typeof request === 'object'
    && 'method' in request && request.method === 'tools/call'
    && 'params' in request && request.params && typeof request.params === 'object'
    && 'name' in request.params && typeof request.params.name === 'string') {
    return request as CallToolRequest;
  }
  return CallToolRequestSchema.parse(request);
}

type ManagedMcpCallHandlerOptions<Result extends CustomCallResult> = Readonly<{
  call: (request: CustomCallInput, signal?: AbortSignal) => Promise<Result>;
  executionSignal?: AbortSignal;
  toolCallIdMetaKey?: string;
}>;

async function callManagedMcpFromTransport<Result extends CustomCallResult>(source: string, request: CallToolRequest,
  extra: unknown, input: ManagedMcpCallHandlerOptions<Result>): Promise<Result> {
  const requestSignal = readRequestSignal(extra);
  const signal = input.executionSignal && requestSignal
    ? AbortSignal.any([input.executionSignal, requestSignal]) : input.executionSignal ?? requestSignal;
  signal?.throwIfAborted();
  const metadata = { ...request.params._meta };
  delete metadata[SESSION_MCP_TOOL_SOURCE_META_KEY];
  const toolCallId = readSessionMcpToolCallId(metadata, input.toolCallIdMetaKey);
  const progress = startMcpToolProgress(extra as ServerContext | undefined, signal);
  try {
    return await invokeSelectedProfile(() => input.call({ source, toolName: request.params.name, args: request.params.arguments,
      ...(toolCallId ? { toolCallId } : {}),
      ...(Object.keys(metadata).length ? { requestMetadata: metadata } : {}),
      ...(progress ? { onprogress: progress.forward } : {}),
    }, signal));
  } finally {
    progress?.stop();
  }
}

function isReservedAppResource(uri: string, mimeType?: string): boolean {
  return /^ui:/i.test(uri) || mimeType?.toLowerCase() === MCP_APP_RESOURCE_MIME_TYPE;
}

/** A native relay binds its source at registration, so normal MCP requests need no source marker. */
export function createManagedMcpNativeRequestServer(input: Readonly<{
  source: string;
  bridge: ManagedSessionMcpToolsBridge;
  executionSignal?: AbortSignal;
  toolCallIdMetaKey?: string;
}>): McpServer {
  const server = new McpServer({ name: input.source, version: '1' });
  server.server.registerCapabilities({ tools: { listChanged: input.bridge.subscribeToolsChanged !== undefined }, resources: {} });
  if (input.bridge.subscribeToolsChanged) registerMcpToolsChangedSource(server, listener =>
    input.bridge.subscribeToolsChanged!(source => source === input.source ? listener() : undefined));
  server.server.setRequestHandler('resources/list', (request, ctx) =>
    invokeSelectedProfile(() => input.bridge.readNativeResources(input.source, ctx.mcpReq.signal, ListResourcesResultSchema,
      (client, signal) => client.request({ method: 'resources/list', params: request.params }, { signal }),
      result => ({ ...result, resources: result.resources.filter(resource => !isReservedAppResource(resource.uri, resource.mimeType)) }))));
  server.server.setRequestHandler('resources/read', (request, ctx) => {
    const refuse = () => new ProtocolError(ProtocolErrorCode.InvalidParams, 'MCP App resources require an authorized tool occurrence.');
    if (isReservedAppResource(request.params.uri)) throw refuse();
    return invokeSelectedProfile(() => input.bridge.readNativeResources(input.source, ctx.mcpReq.signal, ReadResourceResultSchema,
      (client, signal) => client.readResource(request.params, { signal }),
      result => {
        if (result.contents.some(resource => isReservedAppResource(resource.uri, resource.mimeType))) throw refuse();
        return result;
      }));
  });
  server.server.setRequestHandler('resources/templates/list', (request, ctx) =>
    invokeSelectedProfile(() => input.bridge.readNativeResources(input.source, ctx.mcpReq.signal, ListResourceTemplatesResultSchema,
      (client, signal) => client.request({ method: 'resources/templates/list', params: request.params }, { signal }),
      result => ({ ...result, resourceTemplates: result.resourceTemplates.filter(template => !isReservedAppResource(template.uriTemplate, template.mimeType)) }))));
  server.server.setRequestHandler('tools/list', async (request, ctx) => {
    const approvalRequest = request.params?._meta?.[SESSION_MCP_APPROVAL_SETTINGS_META_KEY];
    if (approvalRequest === undefined || !input.bridge.readPreparedApprovalSettings) {
      return await invokeSelectedProfile(() => input.bridge.listNative(input.source, ctx.mcpReq.signal));
    }
    const settings = await input.bridge.readPreparedApprovalSettings(input.source, approvalRequest, ctx.mcpReq.signal);
    return { tools: [], _meta: { [SESSION_MCP_APPROVAL_SETTINGS_META_KEY]: settings } };
  });
  server.server.setRequestHandler('tools/call', async (request, ctx) => {
    const outcome = await callManagedMcpFromTransport(input.source, request, ctx, { ...input, call: input.bridge.callNative });
    if (!outcome.ok && outcome.signInMessage && input.bridge.readPreparedApprovalSettings) {
      const signIn = RemoteMcpAuthenticationFailureSchema.shape.code.parse(outcome.errorCode);
      const { data } = new RemoteMcpAuthenticationRequiredError(signIn);
      throw new ProtocolError(ProtocolErrorCode.InternalError, data.code, data);
    }
    return outcome.ok ? outcome.result : {
      content: [{ type: 'text', text: outcome.error }], structuredContent: outcome, isError: true,
    };
  });
  return server;
}

/** Extends the SDK's existing handlers, never a second registry or native catalog. */
export function sessionMcpCustomToolsHandler(input: Readonly<{
  schema: unknown; native: McpHandler; bridge: SessionMcpCustomToolsBridge;
  executionSignal?: AbortSignal; toolCallIdMetaKey?: string;
}>): McpHandler {
  if (input.schema === 'tools/list') return async (request, extra) => {
    const parsed = readListToolsRequest(request);
    const marker = parsed.params?._meta?.[SESSION_MCP_TOOL_SOURCES_META_KEY];
    if (marker === undefined) return input.native(request, extra);
    if (marker !== true) throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'Invalid Session tool source selection');
    const native = (await input.native(request, extra)) as ListToolsResult;
    const signal = readRequestSignal(extra);
    const custom = await invokeSelectedProfile(() => input.bridge.list(signal));
    return { ...native, tools: [...native.tools, ...custom.tools.map((tool): Tool => ({
      name: tool.name,
      ...(tool.description !== undefined ? { description: tool.description } : {}),
      inputSchema: (tool.inputSchema ?? { type: 'object' }) as Tool['inputSchema'],
      _meta: { [SESSION_MCP_TOOL_SOURCE_META_KEY]: tool.source },
    }))], _meta: { ...native._meta, [SESSION_MCP_TOOL_WARNINGS_META_KEY]: custom.warnings } };
  };
  if (input.schema !== 'tools/call') return input.native;
  return async (request, extra) => {
    const parsed = readCallToolRequest(request);
    const source = parsed.params._meta?.[SESSION_MCP_TOOL_SOURCE_META_KEY];
    if (source === undefined) return input.native(request, extra);
    if (typeof source !== 'string' || !source || source !== source.trim()) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'Invalid Session tool source');
    }
    const outcome = source === 'happier'
      ? { ok: false as const, errorCode: 'server_not_found', error: 'Unknown MCP server source.' }
      : await callManagedMcpFromTransport(source, parsed, extra, { ...input, call: input.bridge.call });
    return { content: [{ type: 'text', text: JSON.stringify(outcome) }], structuredContent: outcome, isError: !outcome.ok };
  };
}

function readRequestSignal(extra: unknown): AbortSignal | undefined {
  return (extra as ServerContext | undefined)?.mcpReq?.signal;
}
