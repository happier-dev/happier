import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { json } from 'node:stream/consumers';
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import { Server, McpServer } from "@modelcontextprotocol/server";
import { vi } from 'vitest';
import type { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { createHappierToolInventory } from '@/agent/tools/happierTools/listBuiltInHappierTools';
import { formatHappierMcpToolFailure, prepareHappierMcpToolInventory, registerHappierMcpBuiltInTools } from '@/mcp/server/registerHappierMcpBuiltInTools';
import { createHappierMcpServer } from '@/mcp/createHappierMcpServer';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';

export const skillResult = { skillId: 'selected-skill', name: 'review', skillMd: 'Review the owning Session.',
  revision: '1:1', provenance: { kind: 'written' }, modified: false, trust: 'text_only',
  cost: { descriptionTokens: 0, bodyTokens: 6 }, rules: [], files: [] };

export const deploymentSettings = normalizeActionsSettingsV1({ v: 1,
  approvalWaivedSurfaces: { 'deployments.deploy': ['agent', 'cli'] } });
export const actionSessionId = 'cmvbeu0ig0040m203zcysq5v8';
export const diagnosticFailure = { ok: false, errorCode: 'action_failed', error: 'Action failed',
  requestId: 'diagnostic-action', effectAttempted: false, details: { expectedRevision: 3 },
  failureCause: { phase: 'execution_authorization', errorClass: 'Error', errorCode: 'machine_manage_required', httpStatus: null },
} as const;

// Real Unix HTTP + MCP SDK server is the CLI's network boundary. It deliberately
// binds one owner independently of the untrusted CLI --session-id argument.
export async function openSessionMcpBoundary(useHappierOwner = false, actionExecutor?: Pick<ReturnType<typeof createActionExecutor>, 'execute'>, options?: { includeDirectTools?: boolean }) {
  const root = await mkdtemp(join(tmpdir(), 'happier-agent-tools-'));
  const socketPath = join(root, 'mcp.sock');
  const bearer = 's'.repeat(43);
  const calls: unknown[] = [];
  const server = createServer(async (request, response) => {
    if (request.headers.authorization !== `Bearer ${bearer}`) {
      response.writeHead(401).end();
      return;
    }
    const mcp = actionExecutor ? new McpServer({ name: 'owning-session', version: '1' })
      : useHappierOwner ? createHappierMcpServer({ sessionId: 'owning-session',
      getServerBinding: () => ({ serverId: 'home', serverUrl: 'https://home.example.test' }),
      rpcHandlerManager: new RpcHandlerManager({ scopePrefix: 'owning-session', encryptionMode: 'plain' }),
      updateMetadata: () => undefined,
    }, { authorityScope: 'session' }).mcp
      : new Server({ name: 'owning-session', version: '1' }, { capabilities: { tools: {} } });
    if (actionExecutor && mcp instanceof McpServer) {
      const bridge = createActionToolExecutorBridge({ surface: 'agent', actionsSettings: deploymentSettings, defaultSessionMachineId: 'runtime-machine',
        prepareContributedToolInputAtExecution: true,
        executor: { execute: (actionId, input, context) => actionExecutor.execute(actionId, input, {
          ...context, serverId: 'home', runtimeAccountId: 'owner',
          actionCaller: { kind: 'session', sessionId: actionSessionId, starterDepth: 0, turnDepth: 0 },
          actionRequestAttributionV1: { requestRef: 'owner-turn', requester: { serverId: 'home', accountId: 'owner' },
            persona: { serverId: 'home', sessionId: actionSessionId }, origin: null },
        }) } });
      const inventory = createHappierToolInventory({ surface: 'agent' });
      registerHappierMcpBuiltInTools(mcp, { sessionId: actionSessionId, surface: 'agent',
        toolInventory: prepareHappierMcpToolInventory({ sessionId: actionSessionId, inventory: {
          ...inventory, tools: inventory.tools.filter(tool => options?.includeDirectTools || tool.name === 'action_execute'),
        } }), deps: { ...bridge, changeTitle: async () => ({ success: true }),
          resolveActionOptions: args => bridge.resolveActionOptions(args, actionSessionId) },
      });
    }
    if (mcp instanceof Server) {
    mcp.setRequestHandler('tools/list', async request => ({ tools: [{ name: 'change_title',
      description: 'Rename the owning Session', inputSchema: { type: 'object' as const } },
      ...(request.params?._meta?.['happier/tool-sources'] === true ? [{ name: 'echo', inputSchema: { type: 'object' as const },
        _meta: { 'happier/tool-source': 'selected-custom' } }] : [])] }));
    mcp.setRequestHandler('tools/call', async request => {
      calls.push(request.params);
      if (request.params._meta?.['happier/tool-source'] === 'selected-custom') {
        const result = {
          content: [{ type: 'text' as const, text: JSON.stringify(request.params.arguments) }],
          ...(request.params.arguments?.refuse === true ? { isError: true, structuredContent: { retryable: false } } : {}),
        };
        return { content: [{ type: 'text' as const, text: JSON.stringify({ ok: true, result }) }], structuredContent: { ok: true, result } };
      }
      if (request.params.name === 'action_execute') {
        // The real registrar serializes ActionExecuteResult.result, not another
        // ActionExecuteResult wrapper. Keep this network fixture at that seam.
        const input = request.params.arguments?.input;
        if (input && typeof input === 'object' && 'skillId' in input && input.skillId === 'diagnostic') {
          return formatHappierMcpToolFailure(diagnosticFailure);
        }
        const refused = input && typeof input === 'object' && 'skillId' in input && input.skillId === 'refused';
        return { content: [{ type: 'text' as const, text: JSON.stringify(refused
          ? { errorCode: 'approval_required', error: 'Approval required', details: { scope: 'owning-session' } }
          : skillResult) }], isError: Boolean(refused) };
      }
      return request.params.arguments?.refuse === true
        ? { content: [{ type: 'text' as const, text: JSON.stringify({ errorCode: 'approval_required', error: 'Approval required' }) }], isError: true }
        : { content: [{ type: 'text' as const, text: JSON.stringify({ sessionId: 'owning-session', title: request.params.arguments?.title }) }], isError: false };
    });
    }
    const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    response.once('close', () => { void transport.close(); void mcp.close(); });
    try {
      const body = request.method === 'POST' ? await json(request) : undefined;
      if (actionExecutor && body && typeof body === 'object' && 'method' in body && body.method === 'tools/call') {
        calls.push('params' in body ? body.params : undefined);
      }
      await mcp.connect(transport);
      await transport.handleRequest(request, response, body);
    } catch {
      if (!response.headersSent) response.writeHead(500).end();
    }
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(socketPath, resolve); });
  const contextPath = join(root, 'session-mcp.json');
  await writeFile(contextPath, JSON.stringify({ v: 1, socketPath, bearerToken: bearer }), { mode: 0o600 });
  vi.stubEnv('HAPPIER_SESSION_MCP_CONTEXT_FILE', contextPath);
  return { calls, bearer, socketPath, contextPath, async close() {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await rm(root, { recursive: true, force: true });
  } };
}
