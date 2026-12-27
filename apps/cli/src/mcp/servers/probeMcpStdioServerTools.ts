import type { Tool, Transport } from "@/mcp/sdk/server";
import type { Readable, Stream } from 'node:stream';
import type { McpServerToolsSnapshotV1, McpToolAnnotationsV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import type { McpRemoteTestFailure } from '@happier-dev/protocol/mcp/servers/daemonRpcV1';
import { readMcpToolVisibilityV1, type McpToolVisibilityV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolVisibilityV1';

import type { McpServerConfig } from '@/agent';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { RemoteMcpAuthenticationFailureSchema } from '../bridges/remoteMcpAuthenticationFailure';
import type { OutboundMcpTransport } from '../bridges/outboundMcpTransport';
import { withMcpTimeout } from '@/mcp/runtime/withMcpTimeout';
import { MCP_APP_CLIENT_CAPABILITIES } from '@/mcp/mcpAppClientCapabilities';
import { appendBoundedStderrTail, sanitizeChildStderrTail } from '@/daemon/spawn/childStderrDiagnostic';
import type { ProviderStreamingSanitizer } from '@/providers/spawn/redaction';
import { StdioMcpServerStartupFailureSchema, type StdioMcpServerStartupFailure } from '@/mcp/launchers/stdioMcpServerStartupFailure';
import { prepareHostMcpStdioTransport } from '@/mcp/runtime/supervisedStdioTransport';
import { buildScopedProcessEnv, type ProcessEnvInput } from '@/utils/processEnv/buildScopedProcessEnv';

export type McpServerProbeTool = Readonly<{
  name: string; title?: string; description?: string; annotations?: McpToolAnnotationsV1;
  inputSchema: Tool['inputSchema']; visibility?: McpToolVisibilityV1;
}>;
export type McpServerProbeResult = Readonly<{
  tools: readonly McpServerProbeTool[]; protocolVersion?: string;
  serverInfo?: Readonly<{ name: string; version?: string }>; instructions?: string; stderrTail?: string;
}> & Pick<McpServerToolsSnapshotV1, 'events'>;

export class McpServerProbeError extends Error {
  readonly code: 'mcp_tool_catalog_unavailable' | 'mcp_sign_in_required';
  readonly phase: 'connect' | 'list_tools';
  readonly stderrTail: string | undefined;
  readonly spawnFailure: StdioMcpServerStartupFailure | undefined;
  readonly remoteFailure: McpRemoteTestFailure | undefined;

  constructor(cause: unknown, phase: 'connect' | 'list_tools', stderrTail: string | undefined, spawnFailure?: StdioMcpServerStartupFailure, authenticationRequired = false, remoteFailure?: McpRemoteTestFailure) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = 'McpServerProbeError';
    this.code = authenticationRequired ? 'mcp_sign_in_required' : 'mcp_tool_catalog_unavailable';
    this.phase = phase;
    this.stderrTail = stderrTail;
    this.spawnFailure = spawnFailure;
    this.remoteFailure = remoteFailure;
  }
}

export async function probeMcpStdioServerTools(params: Readonly<{
  config: McpServerConfig;
  baseEnv?: ProcessEnvInput;
  connectTimeoutMs?: number;
  listToolsTimeoutMs?: number;
  discoverBridgedEvents?: boolean;
  signal?: AbortSignal;
  assertCurrent?: () => Promise<void>;
  sanitizeDiagnosticText?: (value: string) => string;
  createDiagnosticStreamingSanitizer?: () => ProviderStreamingSanitizer;
  /** Private installed native producer; never read from an MCP/RPC config.
   * That producer retains the process/materials through strong settlement. */
  prepareTransport?: () => Promise<Readonly<{ transport: Transport; stderr?: Readable }>>;
}>): Promise<McpServerProbeResult> {
  params.signal?.throwIfAborted();
  const [{ Client, getDisplayName }, { ProtocolError }, { createOutboundMcpStdioTransport }] = await Promise.all([
    import('@/mcp/sdk/client'),
    import('@/mcp/sdk/server'),
    import('../bridges/outboundMcpTransport'),
  ]);
  params.signal?.throwIfAborted();
  const baseEnv = params.baseEnv ?? sessionProcessEnvironment();
  const env = buildScopedProcessEnv({ baseEnv, explicitEnv: params.config.env });

  let transport: OutboundMcpTransport | undefined;
  let stderr: Stream | undefined;
  let prepared: Awaited<ReturnType<NonNullable<typeof params.prepareTransport>>> | undefined;
  let capturedStderr = '';
  const streamingSanitizer = params.createDiagnosticStreamingSanitizer?.();
  const onStderr = (chunk: string | Uint8Array) => {
    capturedStderr = appendBoundedStderrTail(capturedStderr, streamingSanitizer ? streamingSanitizer.push(chunk) : chunk);
  };
  const stderrTail = () => sanitizeChildStderrTail(capturedStderr, params.sanitizeDiagnosticText ?? (value => value)) ?? undefined;

  const clientInfo = { name: 'happier-mcp-test', version: '1.0.0' };
  const capabilities = MCP_APP_CLIENT_CAPABILITIES;
  const client = new Client(clientInfo, { capabilities, listMaxPages: 0 });
  let closing: Promise<void> | undefined;
  const close = () => closing ??= (async () => {
    if (!prepared) return await client.close().catch(() => {});
    // A cancellation between native preparation and Client.connect still owns
    // the selected process. Its existing supervisor, not SDK spawn, closes it.
    try { await client.close(); } finally { await prepared.transport.close(); }
  })();
  const finishStderr = () => {
    stderr?.off('data', onStderr);
    if (streamingSanitizer) capturedStderr = appendBoundedStderrTail(capturedStderr, streamingSanitizer.flush());
  };
  const onAbort = () => { if (transport) void close().catch(() => {}); };
  params.signal?.addEventListener('abort', onAbort, { once: true });

  let phase: 'connect' | 'list_tools' = 'connect';
  try {
    await params.assertCurrent?.();
    params.signal?.throwIfAborted();
    prepared = params.prepareTransport ? await params.prepareTransport()
      : await prepareHostMcpStdioTransport({ command: params.config.command, args: params.config.args,
        environment: env, signal: params.signal });
    transport = createOutboundMcpStdioTransport(prepared.transport, { clientInfo, capabilities, signal: params.signal });
    stderr = prepared.stderr;
    stderr?.on('data', onStderr);
    await params.assertCurrent?.();
    params.signal?.throwIfAborted();
    await withMcpTimeout(client.connect(transport, { signal: params.signal }), {
      timeoutMs: params.connectTimeoutMs ?? 0,
      label: 'mcp_connect_timeout',
    });
    phase = 'list_tools';
    params.signal?.throwIfAborted();
    await params.assertCurrent?.();
    params.signal?.throwIfAborted();
    const page = await withMcpTimeout(client.listTools(undefined, { signal: params.signal }), {
      timeoutMs: params.listToolsTimeoutMs ?? 0,
      label: 'mcp_list_tools_timeout',
    });
    params.signal?.throwIfAborted();
    const tools: McpServerProbeTool[] = page.tools.map(tool => ({ name: tool.name, inputSchema: tool.inputSchema,
      visibility: readMcpToolVisibilityV1(tool._meta),
          ...(tool.title === undefined && tool.annotations?.title === undefined ? {} : { title: getDisplayName(tool) }),
      ...(tool.description === undefined ? {} : { description: tool.description }),
      ...(tool.annotations === undefined ? {} : { annotations: {
        ...(tool.annotations.readOnlyHint === undefined ? {} : { readOnlyHint: tool.annotations.readOnlyHint }),
        ...(tool.annotations.destructiveHint === undefined ? {} : { destructiveHint: tool.annotations.destructiveHint }),
        ...(tool.annotations.idempotentHint === undefined ? {} : { idempotentHint: tool.annotations.idempotentHint }),
        ...(tool.annotations.openWorldHint === undefined ? {} : { openWorldHint: tool.annotations.openWorldHint }),
      } }),
    }));
    const server = client.getServerVersion();
    const instructions = client.getInstructions();
    const protocolVersion = transport.protocolVersion;
    const events = params.discoverBridgedEvents ? await (async () => {
      const [{ discoverMcpEventDefinitions }, { createMcpClientSep3415Transport }] = await Promise.all([
        import('@/mcp/events/projectMcpEventsToAutomationCatalog'),
        import('@/mcp/events/sep3415EventObserver'),
      ]);
      return await discoverMcpEventDefinitions({
        transport: createMcpClientSep3415Transport(client), signal: params.signal,
      });
    })().catch(() => undefined) : undefined;
    await close();
    finishStderr();
    params.signal?.throwIfAborted();
    await params.assertCurrent?.();
    const diagnostic = stderrTail();
    return { tools, ...(events ? { events: { v: 1, configUpdatedAt: 0, descriptors: events } } : {}),
      ...(protocolVersion === undefined ? {} : { protocolVersion }),
      ...(server === undefined ? {} : { serverInfo: { name: server.name, version: server.version } }),
      ...(instructions === undefined ? {} : { instructions }), ...(diagnostic ? { stderrTail: diagnostic } : {}) };
  } catch (error) {
    // A failed native Stop is owned by the same finite invocation outside this
    // protocol adapter. It must not replace the original admission/probe error.
    await close().catch(() => {});
    finishStderr();
    const failure = error instanceof ProtocolError ? StdioMcpServerStartupFailureSchema.safeParse(error.data) : null;
    throw new McpServerProbeError(error, phase, stderrTail(), failure?.success ? failure.data : undefined,
      error instanceof ProtocolError && RemoteMcpAuthenticationFailureSchema.safeParse(error.data).success);
  } finally {
    params.signal?.removeEventListener('abort', onAbort);
    await close().catch(() => {});
    stderr?.off('data', onStderr);
  }
}
