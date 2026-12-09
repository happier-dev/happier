import type { IncomingMessage, ServerResponse } from 'node:http';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import {
  isMcpProtocol2026OrNewer,
  MCP_PROTOCOL_VERSION_2025_11_25,
  MCP_PROTOCOL_VERSION_2026_07_28,
  McpServerDiscoverRequestSchema,
  negotiateMcpProtocolVersion,
  SUPPORTED_MCP_PROTOCOL_VERSIONS,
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

const attachedServers = new WeakSet<object>();

type InternalSdkServerShape = Readonly<{
  _serverInfo?: Readonly<{ name?: string; version?: string; title?: string }>;
  _capabilities?: Record<string, unknown>;
  _instructions?: string;
  getCapabilities?: () => Record<string, unknown>;
}>;

/**
 * Attaches the dual `2025-11-25` / `2026-07-28` boundary (`server/discover`)
 * to an `McpServer` instance idempotently.
 */
export function attachDualMcpProtocolBoundary(
  server: McpServer,
  options?: Readonly<{
    serverInfo?: Readonly<{ name: string; version: string; title?: string }>;
    instructions?: string;
  }>,
): void {
  const lowLevel = server.server;
  if (!lowLevel || typeof lowLevel.setRequestHandler !== 'function' || attachedServers.has(lowLevel)) {
    return;
  }
  attachedServers.add(lowLevel);

  lowLevel.setRequestHandler(McpServerDiscoverRequestSchema, async (): Promise<McpServerDiscoverResult> => {
    const internal = lowLevel as unknown as InternalSdkServerShape;
    const rawCapabilities = typeof internal.getCapabilities === 'function'
      ? internal.getCapabilities()
      : (internal._capabilities ?? {});
    const info = options?.serverInfo ?? internal._serverInfo;
    const instructions = options?.instructions ?? internal._instructions;
    return {
      resultType: 'server/discover',
      supportedVersions: [...SUPPORTED_MCP_PROTOCOL_VERSIONS],
      protocolVersion: MCP_PROTOCOL_VERSION_2026_07_28,
      capabilities: { ...rawCapabilities },
      serverInfo: {
        name: typeof info?.name === 'string' && info.name.length > 0 ? info.name : 'happier-mcp',
        version: typeof info?.version === 'string' && info.version.length > 0 ? info.version : '1.0.0',
        ...(typeof info?.title === 'string' ? { title: info.title } : {}),
      },
      ...(typeof instructions === 'string' ? { instructions } : {}),
    };
  });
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
): DualProtocolHttpRequestGuard {
  const rawHeader = req.headers['mcp-protocol-version'];
  const headerValue = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  const is2026Client = isMcpProtocol2026OrNewer(headerValue);
  const requestedProtocolVersion = negotiateMcpProtocolVersion(headerValue);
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
