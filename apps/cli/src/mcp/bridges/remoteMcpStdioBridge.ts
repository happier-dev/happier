import { CredentialRequestRedirectError } from '@happier-dev/cli-common/homeTarget';
/**
 * Remote MCP STDIO Bridge
 *
 * STDIO MCP server that proxies tools to a remote MCP server over:
 * - Streamable HTTP (`transport: http`)
 * - SSE (`transport: sse`)
 *
 * Bridge config is provided via env var `HAPPIER_MCP_REMOTE_BRIDGE_CONFIG_FILE`.
 *
 * SECURITY: never print secrets to stdout (stdout is reserved for MCP stdio).
 */

import '../../configureZodLocale';
import { readFile } from 'node:fs/promises';

import { CallToolResultSchema, JSONRPCMessageSchema } from "@/mcp/sdk/core";
import type { Client } from "@/mcp/sdk/client";
import { serveMcpStdio, registerMcpSubscriptionSource } from '@/mcp/sdk/protocolBoundary';
import type { StdioServerHandle } from '@/mcp/sdk/serverStdio';
import { getOutboundMcpListen } from './outboundMcpListen';
import { StdioServerTransport } from "@/mcp/sdk/serverStdio";
import { Server, ProtocolError, ProtocolErrorCode } from "@/mcp/sdk/server";
import { McpEventsListRequestSchema, McpServerDiscoverRequestSchema } from '@happier-dev/protocol/mcp/protocol2026V1';
import { RemoteMcpAuthenticationRequiredError } from './remoteMcpAuthenticationFailure';
import {
  addRemoteMcpRedactionValues, connectRemoteMcpClient, createRemoteMcpOutputRedaction,
  RemoteBridgeConfigSchema, type RemoteBridgeConfig,
} from './connectRemoteMcpClient';
import { callMcpToolWithResolvedTimeout } from '@/mcp/mcpToolCallRequestOptions';
import { runMcpStdioBridgeLifecycle } from '@/mcp/runtime/runMcpStdioBridgeLifecycle';
import { forwardHappierBridgeTool } from './registerHappierBridgeTools';

let projectMcpToolInputJsonSchemaPromise: Promise<typeof import('@/mcp/server/projectMcpToolInputJsonSchema')> | undefined;
function loadProjectMcpToolInputJsonSchema() {
  return projectMcpToolInputJsonSchemaPromise ??= import('@/mcp/server/projectMcpToolInputJsonSchema');
}

// Keep already-issued values protected through late responses and credential
// rotations; this lease ends with this single bridge process, not a request.
const outputRedaction = createRemoteMcpOutputRedaction();

function writeStderr(line: string): void {
  try {
    const safeLine = outputRedaction.redact(line);
    process.stderr.write(safeLine.endsWith('\n') ? safeLine : `${safeLine}\n`);
  } catch {
    // ignore
  }
}

async function main(): Promise<void> {
  const configPath = typeof process.env.HAPPIER_MCP_REMOTE_BRIDGE_CONFIG_FILE === 'string'
    ? process.env.HAPPIER_MCP_REMOTE_BRIDGE_CONFIG_FILE
    : '';
  if (!configPath) {
    writeStderr('[happier-mcp-remote-bridge] Missing HAPPIER_MCP_REMOTE_BRIDGE_CONFIG_FILE');
    process.exit(2);
  }

  let config: RemoteBridgeConfig;
  try {
    const raw = await readFile(configPath, 'utf8');
    config = RemoteBridgeConfigSchema.parse(JSON.parse(raw));
  } catch (err) {
    writeStderr(`[happier-mcp-remote-bridge] Failed to read config: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  }

  addRemoteMcpRedactionValues(outputRedaction, config);
  let remoteClient: Client;
  try { remoteClient = await connectRemoteMcpClient(config, outputRedaction); }
  catch (error) {
    if (!(error instanceof RemoteMcpAuthenticationRequiredError)) throw error;
    // Both client eras receive the same typed challenge over stdio.
    const stdio = new StdioServerTransport();
    try {
      await new Promise<void>((resolve, reject) => {
        stdio.onclose = resolve;
        stdio.onerror = reject;
        stdio.onmessage = message => {
          if (!('method' in message) || !('id' in message)) return;
          if (message.method !== 'initialize' && message.method !== McpServerDiscoverRequestSchema.shape.method.value) return;
          void stdio.send({ jsonrpc: '2.0', id: message.id, error: {
            code: ProtocolErrorCode.InternalError, message: error.message, data: error.data,
          } }).then(resolve, reject);
        };
        void stdio.start().catch(reject);
      });
    } finally { await stdio.close(); }
    return;
  }
  const serverInfo = remoteClient.getServerVersion();
  if (!serverInfo) {
    await remoteClient.close();
    throw new Error('Remote MCP server did not provide its identity.');
  }
  const instructions = remoteClient.getInstructions();
  const createServer = () => {
    const listen = getOutboundMcpListen(remoteClient.transport);
    const listChanged = remoteClient.getServerCapabilities()?.tools?.listChanged === true;
    const server = new Server(serverInfo, { capabilities: { tools: { listChanged } }, ...(instructions === undefined ? {} : { instructions }) });
    if (listen) registerMcpSubscriptionSource(server, async (filter, signal, notify) => {
      await listen({ notifications: filter }, { signal, onNotification: async notification => {
        if (notification.method === 'notifications/subscriptions/acknowledged') return;
        await notify(notification);
      } });
    });
    else if (listChanged) remoteClient.setNotificationHandler('notifications/tools/list_changed', async notification => {
      await server.notification(notification);
    });
    // Discovery has its own MCP request lifetime. Keeping it out of initialize
    // avoids charging upstream connection and every tool page to one handshake.
    server.setRequestHandler('tools/list', async (request, ctx) => {
      const [page, { projectMcpToolInputJsonSchema }] = await Promise.all([
        remoteClient.request({ method: 'tools/list', params: request.params }, { signal: ctx.mcpReq.signal }),
        loadProjectMcpToolInputJsonSchema(),
      ]);
      return { ...page, tools: page.tools.map(tool => ({ ...tool,
        inputSchema: { ...projectMcpToolInputJsonSchema(tool.inputSchema), type: 'object' as const },
      })) };
    });
    server.setRequestHandler('events/list', { params: McpEventsListRequestSchema.shape.params }, async (params, ctx) => {
      const { createMcpClientSep3415Transport, mcpServerAdvertisesEventsExtension } = await import('@/mcp/events/sep3415EventObserver');
      if (!mcpServerAdvertisesEventsExtension(remoteClient)) return { events: [] };
      try {
        return await createMcpClientSep3415Transport(remoteClient, outputRedaction).listEvents(params, ctx.mcpReq.signal);
      } catch (error) {
        ctx.mcpReq.signal.throwIfAborted();
        const { classifyMcpEventListFailure } = await import('@/mcp/events/mcpTestEventDiscovery');
        throw new ProtocolError(error instanceof ProtocolError ? error.code : ProtocolErrorCode.InternalError,
          'Could not read the upstream MCP event list', { eventListFailure: classifyMcpEventListFailure(error) });
      }
    });
    server.setRequestHandler('tools/call', async (request, ctx) => CallToolResultSchema.parse(
      await forwardHappierBridgeTool(request.params.name, request.params.arguments, {
        signal: ctx.mcpReq.signal, _meta: request.params._meta,
        notify: notification => ctx.mcpReq.notify(notification),
      }, (name, args, options) => callMcpToolWithResolvedTimeout({
        client: remoteClient, toolName: name, args,
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
        ...(options?.requestMetadata === undefined ? {} : { requestMetadata: options.requestMetadata }),
        ...(options?.onprogress === undefined ? {} : { onprogress: options.onprogress }),
      })),
    ));
    return server;
  };
  let serving: StdioServerHandle | undefined;
  const requestedSignal = await runMcpStdioBridgeLifecycle({
    stdin: process.stdin,
    start: async () => {
      const stdio = new StdioServerTransport();
      // One actual Agent-facing output boundary covers tool metadata, results,
      // protocol errors and progress without choosing or filtering any tools.
      const send = stdio.send.bind(stdio);
      stdio.send = async (message) => await send(JSONRPCMessageSchema.parse(
        outputRedaction.project(message),
      ));
      serving = serveMcpStdio(createServer, { transport: stdio, onerror: error => writeStderr(error.message) });
      return { transport: stdio, upstream: remoteClient };
    },
    closeServer: async () => await serving?.close(),
    closeUpstream: async () => await remoteClient.close(),
  });
  if (requestedSignal === 'SIGINT') process.exitCode = 130;
  if (requestedSignal === 'SIGTERM') process.exitCode = 143;
}

main().catch((err) => {
  const detail = err instanceof CredentialRequestRedirectError
    ? `${err.code} (HTTP ${err.status}, retryable=false)`
    : err instanceof Error ? err.message : String(err);
  writeStderr(`[happier-mcp-remote-bridge] Fatal: ${detail}`);
  process.exit(1);
}).finally(() => outputRedaction.close());
