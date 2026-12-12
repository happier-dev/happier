import type { IncomingMessage, ServerResponse } from 'node:http';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { isJSONRPCErrorResponse, isJSONRPCNotification, type Tool } from '@modelcontextprotocol/sdk/types.js';
import {
  buildMcpServerDiscoverResultV1,
  isMcpProtocol2026OrNewer,
  MCP_PROTOCOL_VERSION_2025_11_25,
  MCP_PROTOCOL_VERSION_2026_07_28,
  McpServerDiscoverRequestSchema,
  readMcpRequestProtocolVersionV1,
  wrapMcp2026ResultV1,
  type McpProtocolVersion,
  type McpServerDiscoverResult,
} from '@happier-dev/protocol/mcp/protocol2026V1';

/**
 * Public-surface derivation of the MCP SDK tool schema union, replacing the
 * fragile `@modelcontextprotocol/sdk/server/zod-compat.js` internal subpath.
 */
export type SdkToolSchema = NonNullable<Parameters<McpServer['registerTool']>[1]['inputSchema']>;

/**
 * Classifies OAuth `invalid_client` errors across SDK v1 and v2 without
 * importing `@modelcontextprotocol/sdk/server/auth/errors.js` in client code.
 */
export function isMcpOAuthInvalidClientError(cause: unknown): boolean {
  if (!(cause instanceof Error)) return false;
  if (cause.name === 'InvalidClientError') return true;
  return 'errorCode' in cause && (cause as { errorCode?: unknown }).errorCode === 'invalid_client';
}

/**
 * Resolves tool display name (`title -> annotations.title -> name`) without
 * importing `@modelcontextprotocol/sdk/shared/metadataUtils.js`.
 */
export function getMcpToolDisplayName(tool: Pick<Tool, 'name' | 'title' | 'annotations'>): string {
  if (tool.title !== undefined && tool.title !== '') {
    return tool.title;
  }
  if (tool.annotations?.title) {
    return tool.annotations.title;
  }
  return tool.name;
}

export function isStatelessMcpDiscoveryRequest(body: unknown): boolean {
  const messages = Array.isArray(body) ? body : [body];
  return messages.some(
    message => message !== null && typeof message === 'object' && 'method' in message
      && (message as { method?: unknown }).method === 'server/discover',
  );
}

const attachedServers = new WeakMap<object, { protocolVersion?: McpProtocolVersion; sessionProtocolVersion?: McpProtocolVersion }>();
const UNCACHED_MCP_2026_RESULT = { ttlMs: 0, cacheScope: 'private' } as const;
const MCP_2026_CACHEABLE_METHODS = new Set([
  'tools/list',
  'prompts/list',
  'resources/list',
  'resources/templates/list',
  'resources/read',
]);

export function getAttachedMcpProtocolVersion(server: McpServer): McpProtocolVersion | undefined {
  const state = server.server ? attachedServers.get(server.server) : undefined;
  return state?.protocolVersion ?? state?.sessionProtocolVersion;
}

type InternalSdkServerShape = Readonly<{
  _serverInfo?: Readonly<{ name?: string; version?: string; title?: string }>;
  _capabilities?: Record<string, unknown>;
  _instructions?: string;
  getCapabilities?: () => Record<string, unknown>;
}>;

/**
 * Attaches the dual `2025-11-25` / `2026-07-28` boundary (`server/discover` and
 * versioned `wrapMcp2026ResultV1` result encoding) to an `McpServer` instance idempotently.
 */
export function attachDualMcpProtocolBoundary(
  server: McpServer,
  options?: Readonly<{
    serverInfo?: Readonly<{ name: string; version: string; title?: string }>;
    instructions?: string;
    protocolVersion?: McpProtocolVersion;
  }>,
): void {
  const lowLevel = server.server;
  if (!lowLevel || typeof lowLevel.setRequestHandler !== 'function') {
    return;
  }
  const existingState = attachedServers.get(lowLevel);
  if (existingState) {
    if (options?.protocolVersion) {
      existingState.protocolVersion = options.protocolVersion;
    }
    return;
  }
  const boundaryState: { protocolVersion?: McpProtocolVersion; sessionProtocolVersion?: McpProtocolVersion } = {
    ...(options?.protocolVersion ? { protocolVersion: options.protocolVersion } : {}),
  };
  attachedServers.set(lowLevel, boundaryState);

  lowLevel.setRequestHandler(McpServerDiscoverRequestSchema, async (): Promise<McpServerDiscoverResult & typeof UNCACHED_MCP_2026_RESULT> => {
    const internal = lowLevel as unknown as InternalSdkServerShape;
    const rawCapabilities = typeof internal.getCapabilities === 'function'
      ? internal.getCapabilities()
      : (internal._capabilities ?? {});
    const info = options?.serverInfo ?? internal._serverInfo;
    const instructions = options?.instructions ?? internal._instructions;
    return {
      ...buildMcpServerDiscoverResultV1({
        capabilities: rawCapabilities,
        serverInfo: info,
        ...(typeof instructions === 'string' ? { instructions } : {}),
      }),
      ...UNCACHED_MCP_2026_RESULT,
    };
  });

  if (typeof lowLevel.connect === 'function') {
    const origConnect = lowLevel.connect.bind(lowLevel);
    lowLevel.connect = async (transport) => {
      let sessionProtocolVersion: McpProtocolVersion | undefined;
      const pendingRequests = new Map<string | number, Readonly<{ version: McpProtocolVersion; method: string }>>();

      const origSend = transport.send.bind(transport);
      transport.send = (message, sendOptions) => {
        if (isJSONRPCErrorResponse(message) && message.id !== undefined) pendingRequests.delete(message.id);
        if (
          message
          && typeof message === 'object'
          && 'id' in message
          && 'result' in message
          && (typeof message.id === 'string' || typeof message.id === 'number')
        ) {
          const pending = pendingRequests.get(message.id);
          if (pending) {
            pendingRequests.delete(message.id);
          }
          const effectiveVersion = pending?.version ?? boundaryState.protocolVersion ?? sessionProtocolVersion;
          if (
            effectiveVersion === MCP_PROTOCOL_VERSION_2026_07_28
            && pending?.method !== 'initialize'
            && pending?.method !== 'server/discover'
            && message.result !== null
            && typeof message.result === 'object'
            && !Array.isArray(message.result)
          ) {
            const result = wrapMcp2026ResultV1(effectiveVersion, message.result as Readonly<Record<string, unknown>>);
            if (pending && MCP_2026_CACHEABLE_METHODS.has(pending.method)) {
              Object.assign(result, UNCACHED_MCP_2026_RESULT);
            }
            return origSend(
              { ...message, result } as typeof message,
              sendOptions,
            );
          }
        }
        return origSend(message, sendOptions);
      };

      const origStart = transport.start.bind(transport);
      transport.start = async () => {
        const currentOnMessage = transport.onmessage;
        if (currentOnMessage) {
          transport.onmessage = (message, extra) => {
            if (isJSONRPCNotification(message) && message.method === 'notifications/cancelled') {
              const cancelledId = message.params?.requestId;
              if (typeof cancelledId === 'string' || typeof cancelledId === 'number') pendingRequests.delete(cancelledId);
            }
            if (
              message
              && typeof message === 'object'
              && 'id' in message
              && 'method' in message
              && (typeof message.id === 'string' || typeof message.id === 'number')
              && typeof message.method === 'string'
            ) {
              const params = 'params' in message ? message.params : undefined;
              if (
                message.method === 'initialize'
                && params !== null
                && typeof params === 'object'
                && 'protocolVersion' in params
                && typeof (params as { protocolVersion?: unknown }).protocolVersion === 'string'
              ) {
                const initVersion = readMcpRequestProtocolVersionV1({
                  initializeProtocolVersion: (params as { protocolVersion?: unknown }).protocolVersion,
                });
                sessionProtocolVersion = initVersion;
                boundaryState.sessionProtocolVersion = initVersion;
              }
              const version = readMcpRequestProtocolVersionV1({
                headerVersion: boundaryState.protocolVersion,
                requestParams: params,
                initializeProtocolVersion: sessionProtocolVersion,
              });
              pendingRequests.set(message.id, { version, method: message.method });
            }
            currentOnMessage(message, extra);
          };
        }
        return origStart();
      };

      return origConnect(transport);
    };
  }
}

export type DualProtocolHttpRequestGuard = Readonly<{
  requestedProtocolVersion: McpProtocolVersion;
  is2026Client: boolean;
  restore: () => void;
}>;

/**
 * Normalizes `MCP-Protocol-Version: 2026-07-28` at the HTTP transport boundary
 * so SDK 1.x `StreamableHTTPServerTransport` accepts `2026-07-28` clients
 * without returning HTTP 400 while echoing `MCP-Protocol-Version: 2026-07-28`
 * on the response.
 */
export function prepareDualProtocolHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  requestParams?: unknown,
): DualProtocolHttpRequestGuard {
  const rawHeader = req.headers['mcp-protocol-version'];
  const headerValue = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  const requestedProtocolVersion = readMcpRequestProtocolVersionV1({
    headerVersion: headerValue,
    requestParams,
  });
  const is2026Client = isMcpProtocol2026OrNewer(requestedProtocolVersion);
  const savedRawHeaderIndices: Array<readonly [number, string]> = [];

  if (is2026Client) {
    if (!res.headersSent) {
      res.setHeader('MCP-Protocol-Version', requestedProtocolVersion);
    }
    req.headers['mcp-protocol-version'] = MCP_PROTOCOL_VERSION_2025_11_25;
    if (Array.isArray(req.rawHeaders)) {
      for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
        if (req.rawHeaders[i]?.toLowerCase() === 'mcp-protocol-version') {
          savedRawHeaderIndices.push([i + 1, req.rawHeaders[i + 1] ?? '']);
          req.rawHeaders[i + 1] = MCP_PROTOCOL_VERSION_2025_11_25;
        }
      }
    }
  }

  let restored = false;
  return {
    requestedProtocolVersion,
    is2026Client,
    restore() {
      if (restored) return;
      restored = true;
      if (is2026Client) {
        if (rawHeader === undefined) {
          delete req.headers['mcp-protocol-version'];
        } else {
          req.headers['mcp-protocol-version'] = rawHeader;
        }
        if (Array.isArray(req.rawHeaders)) {
          for (const [valueIndex, originalValue] of savedRawHeaderIndices) {
            req.rawHeaders[valueIndex] = originalValue;
          }
        }
      }
    },
  };
}
