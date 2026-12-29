import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { request as httpRequest } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { clearTimeout, setTimeout } from 'node:timers';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import type { Metadata } from '@/api/types';
import type { ExecutionRunHostRuntime } from '@/agent/runtime/bridges/executionRun/executionRunHostRuntime';
import { createTestExecutionRunHostRuntime } from '@/agent/runtime/bridges/executionRun/testkit';
import { buildExecutionRunProfileCatalog } from '@/agent/executionRuns/profiles/intentRegistry';
import { reloadConfiguration } from '@/configuration';
import { registerExecutionRunHandlers as registerExecutionRunHandlersBase } from '@/rpc/handlers/executionRuns';
import { HAPPIER_MCP_ACTION_SPECS_RESOURCE_URI } from '@/mcp/resources/registerHappierMcpResources';
import { registerHappierSessionAgentToolRpc } from '@/mcp/sessionAgentToolRpc';
import {
  startHappyServer as startHappyServerBase,
  type HappyMcpSessionClient,
} from '@/mcp/startHappyServer';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { createSessionDaemonAuthorityFixture } from '@/mcp/runtime/sessionDaemonAuthority.testkit';
import { accountSettingsParse } from '@happier-dev/protocol';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { sessionMcpAuthorizationHeaders, sessionMcpTestFetch, sessionMcpTestTransport } from '@/mcp/runtime/sessionMcpClient.testkit';
import {
  createMcp2026HttpRequestHeadersV1, createMcp2026RequestMetadataV1,
  MCP_SUBSCRIPTION_ID_META_KEY, readMcpHttpEventStream,
} from '@happier-dev/protocol/mcp/protocol2026V1';

const env = process.env;

const getTestServerBinding = () => ({
  serverId: 'test-home',
  serverUrl: 'https://test-home.example.test',
} as const);

type TestExecutionRunRuntimeFactory = (opts: Readonly<{
  runId?: string;
  backendId: string;
  backendTarget?: unknown;
  permissionMode: string;
  modelId?: string;
  accountSettings?: Readonly<Record<string, unknown>> | null;
  start?: unknown;
}>) => ExecutionRunHostRuntime;

const runtimeFactoryState = vi.hoisted(() => ({
  current: null as TestExecutionRunRuntimeFactory | null,
}));

vi.mock('@/agent/runtime/bridges/executionRun/createExecutionRunBridgeRuntime', () => ({
  createExecutionRunBridgeRuntime: vi.fn((opts: Parameters<TestExecutionRunRuntimeFactory>[0]) => {
    const factory = runtimeFactoryState.current;
    if (!factory) {
      throw new Error('Missing test execution-run runtime factory');
    }
    return factory(opts);
  }),
}));

type TestExecutionRunHandlerContext = Parameters<typeof registerExecutionRunHandlersBase>[1] & Readonly<{
  createBackend?: TestExecutionRunRuntimeFactory;
}>;

function registerExecutionRunHandlers(
  rpc: Parameters<typeof registerExecutionRunHandlersBase>[0],
  ctx: TestExecutionRunHandlerContext,
): void {
  const { createBackend, ...baseCtx } = ctx;
  runtimeFactoryState.current = createBackend ?? (() => {
    throw new Error('Missing test execution-run runtime factory');
  });
  registerExecutionRunHandlersBase(rpc, {
    ...baseCtx,
    executionRunProfileCatalog: baseCtx.executionRunProfileCatalog ?? buildExecutionRunProfileCatalog(),
  });
}

function createStaticRuntime(responseText: string): ExecutionRunHostRuntime {
  let fullText = '';

  let runtime: ReturnType<typeof createTestExecutionRunHostRuntime>;
  runtime = createTestExecutionRunHostRuntime({
    runtimeId: 'child_sess_1',
    onSendPrompt() {
      fullText = responseText;
      runtime.emitMessage({ type: 'model-output', fullText });
    },
  });
  return runtime;
}

function parseMcpJsonText(result: any): any {
  const text = result?.content?.[0]?.text;
  if (typeof text !== 'string' || text.length === 0) {
    throw new Error('Missing MCP text response');
  }
  return JSON.parse(text);
}

function isTextResourceContentEntry(
  entry: unknown,
): entry is { uri: string; text: string; mimeType?: string | undefined } {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
  const record = entry as Record<string, unknown>;
  return typeof record.uri === 'string' && typeof record.text === 'string';
}

async function withTimeout<T>(promise: Promise<T>, label: string, timeoutMs = 3_000): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function createDefaultActiveTurnPermissionWitness(turnId: string) {
  return {
    turnId,
    causalPermissionAuthority: {
      kind: 'admittedSessionInputV1' as const,
      admittedPermissionCeiling: 'default' as const,
    },
  };
}

let pluginRuntimeHomeDir: string | null = null;
let pluginRuntimeRegistryLease: PluginRuntimeRegistryLease | undefined;

/** What a live Session says about its current turn; the server admits a tool call only with it. */
function withLiveTurn(client: HappyMcpSessionClient): HappyMcpSessionClient {
  return {
    getWorkDepth: () => 0,
    getHostTurnWorkDepth: () => 0,
    getMetadataSnapshot: () => createTestMetadata({ flavor: 'claude', machineId: 'machine-1', path: '/repo' }),
    getActiveTurnPermissionWitness: () => createDefaultActiveTurnPermissionWitness(`turn_${client.sessionId}`),
    getActiveTurnAdmissionWitness: () => ({ ...createDefaultActiveTurnPermissionWitness(`turn_${client.sessionId}`),
      inputId: `input_${client.sessionId}`, userMessageSeq: 1, userMessageSeqs: [1] }),
    ...client,
  };
}

const openDaemons: Awaited<ReturnType<typeof createSessionDaemonAuthorityFixture>>[] = [];

/** The Session asks this computer's daemon what its Agent may start; no case here reaches an Action. */
async function openSessionDaemon({ sessionId }: HappyMcpSessionClient): Promise<void> {
  openDaemons.push(await createSessionDaemonAuthorityFixture({ sessionId, agentStartPolicy: accountSettingsParse({}),
    execute: async operation => { throw new Error(`Unexpected daemon Action: ${operation.actionId}`); } }));
}

async function startHappyServer(...[client, opts]: Parameters<typeof startHappyServerBase>) {
  await openSessionDaemon(client);
  return await startHappyServerBase(withLiveTurn(client), { ...opts, pluginRuntimeRegistryLease });
}

describe('startHappyServer (MCP integration)', () => {
  beforeAll(async () => {
    pluginRuntimeHomeDir = await mkdtemp(join(tmpdir(), 'happier-mcp-plugin-runtime-'));
    pluginRuntimeRegistryLease = await pluginReloadController.acquireRuntimeRegistry({
      resolveRuntimeRegistry: async () => await resolveExecutablePluginRuntimeRegistry({
        generation: 1,
        happyHomeDir: pluginRuntimeHomeDir!,
      }),
    });
  });

  afterAll(async () => {
    await pluginRuntimeRegistryLease?.release();
    pluginRuntimeRegistryLease = undefined;
    await pluginReloadController.shutdown();
    if (pluginRuntimeHomeDir) {
      await rm(pluginRuntimeHomeDir, { recursive: true, force: true });
      pluginRuntimeHomeDir = null;
    }
  });

  beforeEach(() => {
    process.env = { ...env };
    delete process.env.HAPPIER_ACTIONS_SETTINGS_V1;
    delete process.env.HAPPIER_MCP_SSE_KEEPALIVE_INTERVAL_MS;
    reloadConfiguration();
  });

  afterEach(async () => {
    for (const daemon of openDaemons.splice(0)) await daemon.close();
  });

  it('emits SSE keepalive comments on the standalone GET stream (prevents idle timeouts)', async () => {
    const prev = process.env.HAPPIER_MCP_SSE_KEEPALIVE_INTERVAL_MS;
    process.env.HAPPIER_MCP_SSE_KEEPALIVE_INTERVAL_MS = '25';
    reloadConfiguration();

    const rpcHandlerManager = new RpcHandlerManager({
      scopePrefix: 'sess_mcp_keepalive_1',
      encryptionKey: new Uint8Array([1, 2, 3, 4]),
      encryptionVariant: 'legacy',
    });

    registerExecutionRunHandlers(rpcHandlerManager, {
      sessionId: 'sess_mcp_keepalive_1',
      cwd: process.cwd(),
      parentProvider: 'claude',
      createBackend: () => createStaticRuntime(JSON.stringify({ ok: true })),
      sendAcp: async () => {},
    });

    const fakeClient: HappyMcpSessionClient = {
      sessionId: 'sess_mcp_keepalive_1',
      getServerBinding: getTestServerBinding,
      rpcHandlerManager,
      updateMetadata: () => {},
    };

    const server = await startHappyServer(fakeClient);
    try {
      const url = new URL(server.url);
      const firstChunk = await new Promise<string>((resolve, reject) => {
        let settled = false;
        let timeoutId: NodeJS.Timeout | null = null;
        const finish = (value: { ok: true; chunk: string } | { ok: false; error: Error }) => {
          if (settled) return;
          settled = true;
          if (timeoutId) clearTimeout(timeoutId);
          if (value.ok) resolve(value.chunk);
          else reject(value.error);
        };

        const req = httpRequest(
          {
            method: 'GET',
            host: url.hostname,
            port: Number(url.port),
            path: `${url.pathname}${url.search}`,
            headers: {
              Accept: 'text/event-stream',
              ...sessionMcpAuthorizationHeaders(server),
            },
          },
          (res) => {
            if (res.statusCode !== 200) {
              finish({ ok: false, error: new Error(`Unexpected status: ${res.statusCode}`) });
              req.destroy();
              return;
            }
            res.once('data', (chunk) => {
              finish({ ok: true, chunk: Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk) });
              req.destroy();
            });
            res.once('end', () => {
              finish({ ok: false, error: new Error('SSE stream ended before any keepalive data was received') });
            });
            res.once('close', () => {
              finish({ ok: false, error: new Error('SSE stream closed before any keepalive data was received') });
            });
          },
        );
        req.on('error', (err) => finish({ ok: false, error: err instanceof Error ? err : new Error(String(err)) }));
        req.end();

        timeoutId = setTimeout(() => {
          req.destroy();
          finish({ ok: false, error: new Error('Timed out waiting for SSE keepalive chunk') });
        }, 1000);
      });

      // SSE comments start with ":" and are safe to interleave with event streams.
      expect(firstChunk).toContain(':');
    } finally {
      server.stop();
      if (prev === undefined) delete process.env.HAPPIER_MCP_SSE_KEEPALIVE_INTERVAL_MS;
      else process.env.HAPPIER_MCP_SSE_KEEPALIVE_INTERVAL_MS = prev;
      reloadConfiguration();
    }
  });

  it('snapshots tool names from account action settings when provided', async () => {
    const rpcHandlerManager = new RpcHandlerManager({
      scopePrefix: 'sess_mcp_account_tool_names_1',
      encryptionKey: new Uint8Array([1, 2, 3, 4]),
      encryptionVariant: 'legacy',
    });

    const fakeClient: HappyMcpSessionClient = {
      sessionId: 'sess_mcp_account_tool_names_1',
      getServerBinding: getTestServerBinding,
      rpcHandlerManager,
      updateMetadata: () => {},
    };

    const server = await startHappyServer(fakeClient, {
      accountSettings: {
        actionsSettingsV1: {
          v: 1,
          actions: {
            'session.list': { disabledSurfaces: [], toolExposureModes: { agent: 'direct' } },
          },
        },
      },
    } as any);
    try {
      expect(server.toolNames).toContain('session_list');
    } finally {
      server.stop();
    }
  });

  it('owns native Agent tool dispatch on the live Session and rejects caller-supplied authority fields', async () => {
    const rpcHandlerManager = new RpcHandlerManager({
      scopePrefix: 'sess_native_agent_tool_rpc_1',
      encryptionMode: 'plain',
    });
    const fakeClient: HappyMcpSessionClient = {
      sessionId: 'sess_native_agent_tool_rpc_1',
      getServerBinding: getTestServerBinding,
      rpcHandlerManager,
      updateMetadata: () => {},
      getPermissionMode: () => 'default',
      getActiveTurnPermissionWitness: () => ({
        turnId: 'turn_native_agent_tool_rpc_1',
        causalPermissionAuthority: {
          kind: 'admittedSessionInputV1',
          admittedPermissionCeiling: 'default',
        },
      }),
    };

    await openSessionDaemon(fakeClient);
    registerHappierSessionAgentToolRpc(withLiveTurn(fakeClient), { pluginRuntimeRegistryLease });
    await expect(rpcHandlerManager.invokeLocal(
      SESSION_RPC_METHODS.SESSION_AGENT_TOOL_CALL_V1,
      {
        toolName: 'action_spec_get',
        args: { id: 'session.list' },
        causalPermissionAuthority: {
          kind: 'admittedSessionInputV1',
          admittedPermissionCeiling: 'yolo',
        },
      },
    )).resolves.toEqual({
      ok: false,
      errorCode: 'invalid_action_input',
      error: 'invalid_action_input',
    });

    await expect(rpcHandlerManager.invokeLocal(
      SESSION_RPC_METHODS.SESSION_AGENT_TOOL_CALL_V1,
      {
        toolName: 'action_spec_get',
        args: { id: 'session.list' },
        toolCallId: 'native_tool_call_rpc_1',
      },
    )).resolves.toMatchObject({ ok: true });
  });

  it('hides session-agent-disabled action-spec tools and rejects action_spec_get for disabled actions', async () => {
    const prev = process.env.HAPPIER_ACTIONS_SETTINGS_V1;
    process.env.HAPPIER_ACTIONS_SETTINGS_V1 = JSON.stringify({
      v: 1,
      actions: {
        'review.start': { enabled: true, disabledSurfaces: ['agent'], disabledPlacements: [] },
      },
    });

    const rpcHandlerManager = new RpcHandlerManager({
      scopePrefix: 'sess_mcp_disabled_1',
      encryptionKey: new Uint8Array([1, 2, 3, 4]),
      encryptionVariant: 'legacy',
    });

    registerExecutionRunHandlers(rpcHandlerManager, {
      sessionId: 'sess_mcp_disabled_1',
      cwd: process.cwd(),
      parentProvider: 'claude',
      createBackend: () => createStaticRuntime(JSON.stringify({ ok: true })),
      sendAcp: async () => {},
    });

    const fakeClient: HappyMcpSessionClient = {
      sessionId: 'sess_mcp_disabled_1',
      getServerBinding: getTestServerBinding,
      rpcHandlerManager,
      updateMetadata: () => {},
    };

    const server = await startHappyServer(fakeClient);
    let client: Client | null = null;
    try {
      client = new Client({ name: 'mcp-test-disabled', version: '1.0.0' }, { capabilities: {} });
      await client.connect(sessionMcpTestTransport(server));

      const tools = await client.listTools();
      const names = new Set((tools.tools ?? []).map((t: any) => String(t.name)));
      expect(names.has('review_start')).toBe(false);
      expect(names.has('subagents_plan_start')).toBe(false);

      const got = await client.callTool({
        name: 'action_spec_get',
        arguments: { id: 'review.start' },
      });
      const parsed = parseMcpJsonText(got);
      expect(parsed.errorCode).toBe('action_disabled');
    } finally {
      await (client as any)?.close?.();
      server.stop();
      if (prev === undefined) delete process.env.HAPPIER_ACTIONS_SETTINGS_V1;
      else process.env.HAPPIER_ACTIONS_SETTINGS_V1 = prev;
    }
  });

  it('acknowledges a 2026 watch on its authenticated HTTP response without an MCP session', async () => {
    const sessionId = 'sess_mcp_stateless_watch';
    const server = await startHappyServer({
      sessionId,
      getServerBinding: getTestServerBinding,
      rpcHandlerManager: new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' }),
      updateMetadata: () => {},
    });
    const abort = new AbortController();
    try {
      const method = 'subscriptions/listen';
      const requestId = 0;
      const response = await withTimeout(sessionMcpTestFetch(server)(server.url, {
        method: 'POST',
        headers: createMcp2026HttpRequestHeadersV1(method, sessionMcpAuthorizationHeaders(server)),
        body: JSON.stringify({
          jsonrpc: '2.0', id: requestId, method,
          params: {
            notifications: { toolsListChanged: true },
            _meta: createMcp2026RequestMetadataV1({ name: 'stateless-watch-fixture', version: '1' }, {}),
          },
        }),
        // Node fetch accepts this platform signal despite the conflicting ambient event types.
        signal: abort.signal as NonNullable<Parameters<typeof fetch>[1]>['signal'],
      }), 'watch response');
      expect(response.status).toBe(200);
      expect(response.headers.has('mcp-session-id')).toBe(false);
      if (!response.body) throw new Error('Session watch response has no stream');
      const events = readMcpHttpEventStream(response.body);
      const acknowledgement = await withTimeout(events.next(), 'watch acknowledgement');
      expect(acknowledgement.value).toMatchObject({
        method: 'notifications/subscriptions/acknowledged',
        params: { notifications: { toolsListChanged: true }, _meta: { [MCP_SUBSCRIPTION_ID_META_KEY]: requestId } },
      });
      await events.return(undefined);
    } finally {
      abort.abort();
      await server.stop();
    }
  });

  it('lists and reads Happier MCP resources over HTTP transport', async () => {
    const rpcHandlerManager = new RpcHandlerManager({
      scopePrefix: 'sess_mcp_resources_1',
      encryptionKey: new Uint8Array([1, 2, 3, 4]),
      encryptionVariant: 'legacy',
    });

    registerExecutionRunHandlers(rpcHandlerManager, {
      sessionId: 'sess_mcp_resources_1',
      cwd: process.cwd(),
      parentProvider: 'claude',
      createBackend: () => createStaticRuntime(JSON.stringify({ ok: true })),
      sendAcp: async () => {},
    });

    const fakeClient: HappyMcpSessionClient = {
      sessionId: 'sess_mcp_resources_1',
      getServerBinding: getTestServerBinding,
      rpcHandlerManager,
      updateMetadata: () => {},
    };

    const server = await startHappyServer(fakeClient);
    let client: Client | null = null;
    try {
      client = new Client({ name: 'mcp-test-resources', version: '1.0.0' }, { capabilities: {} });
      await client.connect(sessionMcpTestTransport(server));

      const resources = await withTimeout(client.listResources(), 'resources/list');
      const actionSpecsResource = resources.resources.find(
        (resource: any) => String(resource.uri) === HAPPIER_MCP_ACTION_SPECS_RESOURCE_URI,
      );
      expect(actionSpecsResource).toBeDefined();

      const read = await withTimeout(
        client.readResource({ uri: HAPPIER_MCP_ACTION_SPECS_RESOURCE_URI }),
        'resources/read',
      );
      const textContent = read.contents.find(
        (entry) => isTextResourceContentEntry(entry) && entry.uri === HAPPIER_MCP_ACTION_SPECS_RESOURCE_URI,
      );
      expect(textContent?.mimeType).toBe('application/json');
      expect(textContent && 'text' in textContent).toBe(true);
      if (!textContent || !('text' in textContent)) {
        throw new Error('Expected text MCP resource content');
      }

      const parsed = JSON.parse(textContent.text);
      expect(Array.isArray(parsed.actionSpecs)).toBe(true);
      expect(parsed.actionSpecs.some((spec: any) => spec.id === 'review.start')).toBe(true);
    } finally {
      await (client as any)?.close?.();
      server.stop();
    }
  });

  it('allows multiple independent MCP clients to connect without sharing transport initialization state', async () => {
    const rpcHandlerManager = new RpcHandlerManager({
      scopePrefix: 'sess_mcp_seq_1',
      encryptionKey: new Uint8Array([1, 2, 3, 4]),
      encryptionVariant: 'legacy',
    });

    registerExecutionRunHandlers(rpcHandlerManager, {
      sessionId: 'sess_mcp_seq_1',
      cwd: process.cwd(),
      parentProvider: 'claude',
      createBackend: () => createStaticRuntime(JSON.stringify({ ok: true })),
      sendAcp: async () => {},
    });

    const fakeClient: HappyMcpSessionClient = {
      sessionId: 'sess_mcp_seq_1',
      getServerBinding: getTestServerBinding,
      rpcHandlerManager,
      updateMetadata: () => {},
    };

    const server = await startHappyServer(fakeClient);
    try {
      const clientA = new Client({ name: 'mcp-test-a', version: '1.0.0' }, { capabilities: {} });
      const clientB = new Client({ name: 'mcp-test-b', version: '1.0.0' }, { capabilities: {} });

      await clientA.connect(sessionMcpTestTransport(server));
      const toolsA = await clientA.listTools();
      const namesA = new Set((toolsA.tools ?? []).map((t: any) => String(t.name)));
      expect(namesA.has('action_execute')).toBe(true);
      expect(namesA.has('execution_run_start')).toBe(false);

      await clientB.connect(sessionMcpTestTransport(server));
      const toolsB = await clientB.listTools();
      const namesB = new Set((toolsB.tools ?? []).map((t: any) => String(t.name)));
      expect(namesB.has('action_execute')).toBe(true);
      expect(namesB.has('execution_run_start')).toBe(false);

      await (clientA as any).close?.();
      await (clientB as any).close?.();
    } finally {
      server.stop();
    }
  });
});
