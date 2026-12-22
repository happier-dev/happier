import { JSONRPCMessageSchema } from "@/mcp/sdk/core";
import { StreamableHTTPClientTransport, ProtocolError, isJSONRPCErrorResponse, isJSONRPCNotification, isJSONRPCRequest, isJSONRPCResultResponse, ProtocolErrorCode, SdkErrorCode, SdkError, SdkHttpError } from "@/mcp/sdk/client";
import { fetchWithCredentialRedirectRefusal } from '@happier-dev/cli-common/homeTarget';
import type { FetchLike, Transport, JSONRPCMessage, JSONRPCRequest, RequestId } from "@/mcp/sdk/client";
import {
  createMcp2026HttpRequestHeadersV1,
  McpServerDiscoverRequestSchema,
  readMcpHttpEventStream,
} from '@happier-dev/protocol/mcp/protocol2026V1';

import { createOutboundMcpTransport, type OutboundMcpPeer, type OutboundMcpTransport } from './outboundMcpTransport';
import { logger } from '@/ui/logger';

type McpHttpHeaders = Parameters<typeof createMcp2026HttpRequestHeadersV1>[1];
type HttpOptions = Readonly<{ headers?: McpHttpHeaders; fetch?: FetchLike }>;
type ToolHeader = Readonly<{ name: string; path: readonly string[]; type: 'string' | 'boolean' | 'integer' }>;

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

/** MCP 2026 permits annotations only along a static chain of properties. */
function toolHeaders(inputSchema: unknown): readonly ToolHeader[] | undefined {
  const headers: ToolHeader[] = [];
  const names = new Set<string>();
  const nonStaticSchemas = new Set([
    'items', 'prefixItems', 'contains', 'additionalProperties', 'unevaluatedProperties',
    'unevaluatedItems', 'propertyNames', 'patternProperties', 'dependentSchemas',
    'oneOf', 'anyOf', 'allOf', 'not', 'if', 'then', 'else', '$defs', 'definitions',
  ]);
  const schemaMaps = new Set(['patternProperties', 'dependentSchemas', '$defs', 'definitions']);
  const visit = (value: unknown, path: readonly string[], reachable: boolean): boolean => {
    const schema = record(value);
    if (!schema) return true;
    if ('x-mcp-header' in schema) {
      const name = schema['x-mcp-header'];
      const type = schema.type;
      if (!reachable || path.length === 0 || typeof name !== 'string'
        || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u.test(name)
        || (type !== 'string' && type !== 'boolean' && type !== 'integer')
        || names.has(name.toLowerCase())) return false;
      names.add(name.toLowerCase());
      headers.push({ name, path, type });
    }
    for (const [name, child] of Object.entries(record(schema.properties) ?? {})) {
      if (!visit(child, [...path, name], reachable)) return false;
    }
    for (const keyword of nonStaticSchemas) {
      const child = schema[keyword];
      const children = Array.isArray(child) ? child
        : schemaMaps.has(keyword) ? Object.values(record(child) ?? {}) : [child];
      if (children.some((item) => !visit(item, path, false))) return false;
    }
    return true;
  };
  return visit(inputSchema, [], true) ? headers : undefined;
}

function encodeHeader(value: string): string {
  const unsafe = !/^[\x09\x20-\x7e]*$/u.test(value) || value.trim() !== value
    || (value.startsWith('=?base64?') && value.endsWith('?='));
  return unsafe ? `=?base64?${Buffer.from(value, 'utf8').toString('base64')}?=` : value;
}

function requestHeaders(message: JSONRPCRequest, configured: McpHttpHeaders | undefined, parameters: readonly ToolHeader[]): Headers {
  const headers = createMcp2026HttpRequestHeadersV1(message.method, configured);
  const name = message.method === 'resources/read' ? message.params?.uri
    : message.method === 'tools/call' || message.method === 'prompts/get' ? message.params?.name
      : undefined;
  if (typeof name === 'string') {
    headers.set('mcp-name', encodeHeader(name));
  }
  for (const parameter of parameters) {
    let value: unknown = message.params?.arguments;
    for (const key of parameter.path) {
      const parent = record(value);
      value = parent && Object.hasOwn(parent, key) ? parent[key] : undefined;
    }
    if ((parameter.type === 'string' && typeof value === 'string')
      || (parameter.type === 'boolean' && typeof value === 'boolean')
      || (parameter.type === 'integer' && typeof value === 'number' && Number.isSafeInteger(value))) {
      headers.set(`Mcp-Param-${parameter.name}`, encodeHeader(String(value)));
    }
  }
  return headers;
}

function createModernHttpTransport(url: URL, options: HttpOptions): Transport {
  const fetchRequest: FetchLike = options.fetch ?? ((target, init) => fetchWithCredentialRedirectRefusal(
    target, init, undefined, new Set(new Headers(init?.headers).keys()),
  ));
  const inFlight = new Map<RequestId, AbortController>();
  const toolParameters = new Map<string, readonly ToolHeader[]>();
  const onResponse = (request: JSONRPCRequest, response: JSONRPCMessage) => {
    if (isJSONRPCNotification(response)) {
      transport.onmessage?.(response);
      return false;
    }
    if (!('id' in response) || response.id !== request.id || isJSONRPCRequest(response)) {
      throw new ProtocolError(ProtocolErrorCode.InvalidRequest, 'Invalid MCP response correlation');
    }
    if (request.method === 'tools/list' && isJSONRPCResultResponse(response) && Array.isArray(response.result.tools)) {
      if (request.params?.cursor === undefined) toolParameters.clear();
      const tools = response.result.tools.filter((tool: unknown) => {
        const definition = record(tool);
        if (!definition || typeof definition.name !== 'string') return true;
        toolParameters.delete(definition.name);
        const parameters = toolHeaders(definition.inputSchema);
        if (parameters === undefined) {
          logger.debug('[MCP] Excluding tool with invalid x-mcp-header annotations', { tool: definition.name });
          return false;
        }
        toolParameters.set(definition.name, parameters);
        return true;
      });
      response = { ...response, result: { ...response.result, tools } };
    }
    transport.onmessage?.(response);
    return true;
  };
  const transport: Transport = {
    async start() {},
    async send(message) {
      if (isJSONRPCNotification(message) && message.method === 'notifications/cancelled') {
        const id = message.params?.requestId;
        if (typeof id === 'string' || typeof id === 'number') inFlight.get(id)?.abort();
        return;
      }
      if (!isJSONRPCRequest(message)) return;
      const controller = new AbortController();
      inFlight.set(message.id, controller);
      try {
        const response = await fetchRequest(url, {
          method: 'POST',
          headers: requestHeaders(message, options.headers,
            message.method === 'tools/call' && typeof message.params?.name === 'string'
              ? toolParameters.get(message.params.name) ?? [] : []),
          body: JSON.stringify(message),
          signal: controller.signal,
        });
        const mediaType = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
        if (!response.ok) {
          const failure = `MCP endpoint responded with HTTP ${response.status}`;
          if (response.status === 401 || response.status === 403) {
            await response.body?.cancel().catch(() => undefined);
            throw new SdkHttpError(response.status === 401 ? SdkErrorCode.ClientHttpAuthentication : SdkErrorCode.ClientHttpForbidden, failure, { status: response.status, statusText: response.statusText });
          }
          const isDiscovery = message.method === McpServerDiscoverRequestSchema.shape.method.value;
          const parsed = mediaType === 'application/json' ? await response.json().catch((): unknown => undefined) : undefined;
          const error = parsed && typeof parsed === 'object' && 'id' in parsed && parsed.id === null
            ? { ...parsed, id: undefined }
            : parsed;
          if (isJSONRPCErrorResponse(error)) {
            if (isDiscovery && response.status !== 400) {
              throw ProtocolError.fromError(error.error.code, error.error.message, error.error.data);
            }
            onResponse(message, error.id === undefined ? { ...error, id: message.id } : error);
            return;
          }
          if (isDiscovery && response.status === 400) {
            if (mediaType !== 'application/json') await response.body?.cancel().catch(() => undefined);
            onResponse(message, { jsonrpc: '2.0', id: message.id, error: {
              code: ProtocolErrorCode.InvalidRequest, message: 'Server rejected MCP discovery',
            } });
            return;
          }
          const diagnostic = mediaType === 'application/json' ? undefined : await response.text().catch(() => undefined);
          throw new SdkHttpError(SdkErrorCode.ClientHttpUnexpectedContent, diagnostic ? `${failure}: ${diagnostic}` : failure, { status: response.status, statusText: response.statusText });
        }
        if (mediaType === 'application/json') {
          onResponse(message, JSONRPCMessageSchema.parse(await response.json()));
          return;
        }
        if (mediaType === 'text/event-stream' && response.body) {
          for await (const notificationOrReply of readMcpHttpEventStream(response.body)) {
            if (onResponse(message, JSONRPCMessageSchema.parse(notificationOrReply))) return;
          }
          throw new SdkError(SdkErrorCode.ConnectionClosed, 'MCP response stream closed');
        }
        await response.body?.cancel().catch(() => undefined);
        throw new SdkHttpError(SdkErrorCode.ClientHttpUnexpectedContent, 'MCP endpoint did not return JSON or an event stream', { status: response.status, statusText: response.statusText });
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      } finally {
        inFlight.delete(message.id);
      }
    },
    async close() {
      for (const controller of inFlight.values()) controller.abort();
      inFlight.clear();
      transport.onclose?.();
    },
  };
  return transport;
}

export function createOutboundMcpHttpTransport(url: URL, peer: OutboundMcpPeer, options: HttpOptions = {}): OutboundMcpTransport {
  return createOutboundMcpTransport(createModernHttpTransport(url, options), new StreamableHTTPClientTransport(url, {
    requestInit: { headers: options.headers },
    fetch: options.fetch,
  }), peer);
}
