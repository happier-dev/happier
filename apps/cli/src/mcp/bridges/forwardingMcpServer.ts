import type { Client } from "@/mcp/sdk/client";
import { McpServer } from "@/mcp/sdk/server";
import { forwardHappierBridgeTool } from './registerHappierBridgeTools';
import type { OutboundMcpListen } from './outboundMcpTransport';
import { callMcpToolWithResolvedTimeout } from '@/mcp/mcpToolCallRequestOptions';
import { isMcpToolNameAlias, projectMcpToolNames } from '@/mcp/runtime/projectMcpToolNames';
import { registerMcpSubscriptionSource } from '@/mcp/sdk/protocolBoundary';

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
  const server = new McpServer({ name: 'Happier MCP Bridge', version: '1.0.0' });
  let aliasToOriginalName: Map<string, string> | null = null;
  const originalSendToolListChanged = server.sendToolListChanged.bind(server);
  server.sendToolListChanged = () => {
    aliasToOriginalName = null;
    originalSendToolListChanged();
  };
  // Initialize without an upstream round trip; discovery and execution still go upstream.
  server.server.registerCapabilities({ tools: { listChanged: input.listen !== undefined } });
  server.server.setRequestHandler('tools/list', async (request, ctx) => {
    // Discovery is forwarded unchanged; compiling every upstream output schema
    // here repeats the tool owner's validation and can block the entire catalog.
    const result = await upstream(client => client.request({ method: 'tools/list', params: request.params }, { signal: ctx.mcpReq.signal }), 'list_tools');
    const publishedAliases = request.params?.cursor === undefined ? undefined : aliasToOriginalName ?? undefined;
    const names = projectMcpToolNames(result.tools.map(tool => tool.name), toolNameMaxLength, publishedAliases);
    if (toolNameMaxLength !== undefined) {
      const targetMap = publishedAliases ?? new Map<string, string>();
      for (const entry of names) {
        if (entry.projectedName !== entry.originalName) {
          targetMap.set(entry.projectedName, entry.originalName);
        }
      }
      aliasToOriginalName = targetMap;
    }
    return { ...result, tools: result.tools.map((tool, index) => ({ ...tool, name: names[index]!.projectedName })) };
  });
  server.server.setRequestHandler('tools/call', async (request, ctx) => {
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
            const page = await client.request({ method: 'tools/list', params: cursor === undefined ? {} : { cursor } }, { signal: ctx.mcpReq.signal });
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
    return await forwardHappierBridgeTool(originalName, request.params.arguments, ctx.mcpReq,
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
    server.server.setRequestHandler('resources/list', async (request, ctx) =>
      await upstream(client => client.request({ method: 'resources/list', params: request.params }, { signal: ctx.mcpReq.signal }), 'read'));
    server.server.setRequestHandler('resources/read', async (request, ctx) =>
      await upstream(client => client.readResource(request.params, { signal: ctx.mcpReq.signal }), 'read'));
    server.server.setRequestHandler('resources/templates/list', async (request, ctx) =>
      await upstream(client => client.request({ method: 'resources/templates/list', params: request.params }, { signal: ctx.mcpReq.signal }), 'read'));
    if (input.forwardResources === true) {
      server.server.setRequestHandler('resources/subscribe', async (request, ctx) =>
        await upstream(client => client.subscribeResource(request.params, { signal: ctx.mcpReq.signal }), 'read'));
      server.server.setRequestHandler('resources/unsubscribe', async (request, ctx) =>
        await upstream(client => client.unsubscribeResource(request.params, { signal: ctx.mcpReq.signal }), 'read'));

    }
  }
  if (input.listen) registerMcpSubscriptionSource(server, async (filter, signal, notify) => {
    await input.listen!({ notifications: filter }, {
      signal,
      onNotification: async notification => {
        if (notification.method === 'notifications/subscriptions/acknowledged') return;
        if (notification.method === 'notifications/tools/list_changed') aliasToOriginalName = null;
        await notify(notification);
      },
    });
  });
  return server;
}
