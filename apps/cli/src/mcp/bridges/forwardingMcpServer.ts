import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  CallToolRequestSchema, ListToolsRequestSchema, ListToolsResultSchema,
  ListResourcesRequestSchema, ReadResourceRequestSchema, ListResourceTemplatesRequestSchema,
  SubscribeRequestSchema, UnsubscribeRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { MCP_SUBSCRIPTION_ID_META_KEY, McpSubscriptionsListenRequestSchema } from '@happier-dev/protocol/mcp/protocol2026V1';
import { forwardHappierBridgeTool } from './registerHappierBridgeTools';
import type { OutboundMcpListen } from './outboundMcpTransport';
import { callMcpToolWithResolvedTimeout } from '@/mcp/mcpToolCallRequestOptions';
import { isMcpToolNameAlias, projectMcpToolNames } from '@/mcp/runtime/projectMcpToolNames';
import { createLazyMcpJsonSchemaValidator } from '@/mcp/sdk/lazyJsonSchemaValidator';
import { attachDualMcpProtocolBoundary } from '@/mcp/sdk/protocolBoundary';

/** `call` executes a tool (it inherits turn cancellation); `list_tools` is pure tool discovery; `read` is resources. */
export type ForwardingMcpUpstreamKind = 'call' | 'read' | 'list_tools';
/** Runs one upstream operation; the owner decides whether the upstream is shared or per request. */
export type ForwardingMcpUpstream = <T>(operation: (client: Client) => Promise<T>, kind: ForwardingMcpUpstreamKind) => Promise<T>;

/**
 * The MCP server an Agent talks to, forwarding discovery and calls to the Session's upstream
 * MCP server: the public `happier-mcp --url` bridge (HTTP upstream) and the session host's
 * relay endpoint (in-process upstream). Tool names are projected to the Agent's name budget
 * (`toolNameMaxLength`) and aliases resolved back here, so the upstream keeps real names.
 */
export function createForwardingMcpServer(input: Readonly<{
  upstream: ForwardingMcpUpstream;
  listen?: OutboundMcpListen;
  toolNameMaxLength?: number;
  /** Forward resources to the upstream (the Session owns its catalog and subscriptions). */
  forwardResources: boolean | 'read';
}>): McpServer {
  const { upstream, toolNameMaxLength } = input;
  if (toolNameMaxLength !== undefined) projectMcpToolNames([], toolNameMaxLength);
  const server = new McpServer(
    { name: 'Happier MCP Bridge', version: '1.0.0' },
    { jsonSchemaValidator: createLazyMcpJsonSchemaValidator() },
  );
  let aliasToOriginalName: Map<string, string> | null = null;
  const originalSendToolListChanged = server.sendToolListChanged.bind(server);
  server.sendToolListChanged = () => {
    aliasToOriginalName = null;
    originalSendToolListChanged();
  };
  // Initialize without an upstream round trip; discovery and execution still go upstream.
  server.server.registerCapabilities({ tools: { listChanged: false } });
  server.server.setRequestHandler(ListToolsRequestSchema, async (request, extra) => {
    // Discovery is forwarded unchanged; compiling every upstream output schema
    // here repeats the tool owner's validation and can block the entire catalog.
    const result = await upstream(client => client.request({ method: 'tools/list', params: request.params },
      ListToolsResultSchema, { signal: extra.signal }), 'list_tools');
    const names = projectMcpToolNames(result.tools.map(tool => tool.name), toolNameMaxLength);
    if (toolNameMaxLength !== undefined) {
      const targetMap = request.params?.cursor === undefined ? new Map<string, string>() : (aliasToOriginalName ?? new Map<string, string>());
      for (const entry of names) {
        if (entry.projectedName !== entry.originalName) {
          targetMap.set(entry.projectedName, entry.originalName);
        }
      }
      aliasToOriginalName = targetMap;
    }
    return { ...result, tools: result.tools.map((tool, index) => ({ ...tool, name: names[index]!.projectedName })) };
  });
  server.server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    let originalName = request.params.name;
    if (toolNameMaxLength !== undefined && isMcpToolNameAlias(originalName)) {
      const cachedOriginal = aliasToOriginalName?.get(originalName);
      if (cachedOriginal !== undefined) {
        originalName = cachedOriginal;
      } else {
        const originalNames = await upstream(async client => {
          const names: string[] = [];
          let cursor: string | undefined;
          do {
            const page = await client.request({ method: 'tools/list', params: cursor === undefined ? {} : { cursor } },
              ListToolsResultSchema, { signal: extra.signal });
            names.push(...page.tools.map(tool => tool.name));
            cursor = page.nextCursor;
          } while (cursor !== undefined);
          return names;
        }, 'list_tools');
        const projected = projectMcpToolNames(originalNames, toolNameMaxLength);
        const refreshed = new Map<string, string>();
        for (const entry of projected) {
          if (entry.projectedName !== entry.originalName) {
            refreshed.set(entry.projectedName, entry.originalName);
          }
        }
        aliasToOriginalName = refreshed;
        const match = projected.find(tool => tool.projectedName === request.params.name);
        if (!match) throw new Error('MCP transport tool is no longer advertised');
        originalName = match.originalName;
      }
    }
    return await forwardHappierBridgeTool(originalName, request.params.arguments, extra,
      async (name, args, options) => await upstream(client => callMcpToolWithResolvedTimeout({
        client,
        toolName: name,
        args,
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
        ...(options?.requestMetadata === undefined ? {} : { requestMetadata: options.requestMetadata }),
        ...(options?.onprogress === undefined ? {} : { onprogress: options.onprogress }),
      }), 'call'));
  });
  if (input.forwardResources) {
    server.server.registerCapabilities({ resources: input.forwardResources === 'read' ? {} : { subscribe: true, listChanged: true } });
    server.server.setRequestHandler(ListResourcesRequestSchema, async (request, extra) =>
      await upstream(client => client.listResources(request.params, { signal: extra.signal }), 'read'));
    server.server.setRequestHandler(ReadResourceRequestSchema, async (request, extra) =>
      await upstream(client => client.readResource(request.params, { signal: extra.signal }), 'read'));
    server.server.setRequestHandler(ListResourceTemplatesRequestSchema, async (request, extra) =>
      await upstream(client => client.listResourceTemplates(request.params, { signal: extra.signal }), 'read'));
    if (input.forwardResources === true) {
      server.server.setRequestHandler(SubscribeRequestSchema, async (request, extra) =>
        await upstream(client => client.subscribeResource(request.params, { signal: extra.signal }), 'read'));
      server.server.setRequestHandler(UnsubscribeRequestSchema, async (request, extra) =>
        await upstream(client => client.unsubscribeResource(request.params, { signal: extra.signal }), 'read'));
      const listen = input.listen;
      if (listen) server.server.setRequestHandler(McpSubscriptionsListenRequestSchema, async (request, extra) => {
        const correlate = <T extends { _meta?: Record<string, unknown> }>(params: T) => ({
          ...params,
          _meta: { ...params._meta, [MCP_SUBSCRIPTION_ID_META_KEY]: extra.requestId },
        });
        const result = await listen(request.params, {
          requestId: extra.requestId,
          signal: extra.signal,
          onNotification: async ({ method, params }) => await extra.sendNotification({ method, params: correlate(params ?? {}) }),
        });
        return correlate(result);
      });
    }
  }
  attachDualMcpProtocolBoundary(server);
  return server;
}
