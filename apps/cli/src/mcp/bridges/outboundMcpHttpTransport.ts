import { loadUndici } from '@/utils/loadUndici';
import { JSONRPCMessageSchema } from "@/mcp/sdk/core";
import { StreamableHTTPClientTransport, ProtocolError, isJSONRPCErrorResponse, isJSONRPCNotification, isJSONRPCRequest, isJSONRPCResultResponse, ProtocolErrorCode, SdkErrorCode, SdkError, SdkHttpError } from "@/mcp/sdk/client";
import { fetchWithCredentialRedirectRefusal } from '@happier-dev/release-runtime/httpRedirects';
import type { FetchLike, Transport, JSONRPCMessage, JSONRPCRequest, RequestId, TransportSendOptions } from "@/mcp/sdk/client";
import {
  createMcp2026HttpRequestHeadersV1,
  encodeMcp2026HttpHeaderValueV1,
  MCP_2026_ARGUMENT_HEADER_NAME_PATTERN_V1,
  McpServerDiscoverRequestSchema,
  readMcpHttpEventStream,
} from '@happier-dev/protocol/mcp/protocol2026V1';

import { createOutboundMcpTransport, type OutboundMcpPeer, type OutboundMcpTransport } from './outboundMcpTransport';

type McpHttpHeaders = Parameters<typeof createMcp2026HttpRequestHeadersV1>[1];
type HttpOptions = Readonly<{ headers?: McpHttpHeaders; fetch?: FetchLike }>;
type ArgumentHeader = Readonly<{ name: string; path: readonly string[]; type: 'string' | 'boolean' | 'integer' }>;

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

/** MCP 2026 permits annotations only along a static chain of properties. */
function argumentHeaders(inputSchema: unknown): readonly ArgumentHeader[] | undefined {
  const headers: ArgumentHeader[] = [];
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
      const annotation = schema['x-mcp-header'];
      const name = typeof annotation === 'string' ? `Mcp-Param-${annotation}` : undefined;
      const type = schema.type;
      if (!reachable || path.length === 0 || name === undefined
        || !MCP_2026_ARGUMENT_HEADER_NAME_PATTERN_V1.test(name)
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

const NAMED_METHODS = new Set([
  'tools/call', 'prompts/get', 'events/poll', 'events/stream', 'events/subscribe', 'events/unsubscribe',
]);

function encodeArgumentHeaders(parameters: readonly ArgumentHeader[], args: unknown): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const parameter of parameters) {
    let value: unknown = args;
    for (const key of parameter.path) {
      const parent = record(value);
      value = parent && Object.hasOwn(parent, key) ? parent[key] : undefined;
    }
    if ((parameter.type === 'string' && typeof value === 'string')
      || (parameter.type === 'boolean' && typeof value === 'boolean')
      || (parameter.type === 'integer' && typeof value === 'number' && Number.isSafeInteger(value))) {
      headers[parameter.name] = encodeMcp2026HttpHeaderValueV1(String(value));
    }
  }
  return headers;
}

function requestHeaders(message: JSONRPCRequest, configured: McpHttpHeaders | undefined, parameters: readonly ArgumentHeader[]): Headers {
  const name = message.method === 'resources/read' ? message.params?.uri
    : NAMED_METHODS.has(message.method) ? message.params?.name : undefined;
  const headers = createMcp2026HttpRequestHeadersV1(message.method, configured, typeof name === 'string' ? name : undefined);
  for (const [header, value] of Object.entries(encodeArgumentHeaders(parameters, message.params?.arguments))) {
    headers.set(header, value);
  }
  return headers;
}

/** The global fetch has this option only where Node's own types describe it. */
type FetchDispatcher = RequestInit extends { dispatcher?: infer Dispatcher } ? Dispatcher : unknown;

async function eventStreamDispatcher(): Promise<FetchDispatcher> {
  const { Dispatcher1Wrapper, getGlobalDispatcher } = await loadUndici();
  // The Events SDK request, negotiated heartbeat, and cancellation own the stream lifetime.
  return new Dispatcher1Wrapper(getGlobalDispatcher().compose(dispatch => (options, handler) =>
    // Node types its global fetch against its own copy of undici's types.
    dispatch({ ...options, bodyTimeout: 0 }, handler))) as unknown as FetchDispatcher;
}

function createModernHttpTransport(url: URL, options: HttpOptions) {
  const fetchRequest: FetchLike = options.fetch ?? ((target, init) => fetchWithCredentialRedirectRefusal(
    target, init, undefined, new Set(new Headers(init?.headers).keys()),
  ));
  const inFlight = new Map<RequestId, AbortController>();
  const toolParameters = new Map<string, readonly ArgumentHeader[]>();
  const eventParameters = new Map<string, readonly ArgumentHeader[]>();
  /** Learns each listed item's argument headers and leaves out items whose annotations are invalid. */
  const readListed = (listed: readonly unknown[], kind: 'tool' | 'event') => listed.filter((item) => {
    const definition = record(item);
    if (!definition || typeof definition.name !== 'string') return true;
    const known = kind === 'tool' ? toolParameters : eventParameters;
    const parameters = argumentHeaders(definition.inputSchema);
    if (parameters === undefined) {
      known.delete(definition.name);
      // Loaded when needed: the logger brings the configuration, which a starting MCP bridge does without.
      const excluded = { [kind]: definition.name };
      void import('@/ui/logger').then(({ logger }) =>
        logger.debug(`[MCP] Excluding ${kind} with invalid x-mcp-header annotations`, excluded)).catch(() => {});
      return false;
    }
    known.set(definition.name, parameters);
    return true;
  });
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
      response = { ...response, result: { ...response.result, tools: readListed(response.result.tools, 'tool') } };
    }
    if (request.method === 'events/list' && isJSONRPCResultResponse(response) && Array.isArray(response.result.events)) {
      response = { ...response, result: { ...response.result, events: readListed(response.result.events, 'event') } };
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
          ...(message.method === 'events/stream' ? { dispatcher: await eventStreamDispatcher() } : {}),
          method: 'POST',
          headers: requestHeaders(message, options.headers, typeof message.params?.name !== 'string' ? []
            : (message.method === 'tools/call' ? toolParameters
              : message.method.startsWith('events/') ? eventParameters : undefined)?.get(message.params.name) ?? []),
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
  return {
    transport,
    eventHasArgumentHeaders: (name: string) => (eventParameters.get(name)?.length ?? 0) > 0,
    readEventArgumentHeaders(name: string, args: unknown) {
      const parameters = eventParameters.get(name);
      return parameters?.length ? encodeArgumentHeaders(parameters, args) : undefined;
    },
  };
}

const SESSION_RENEWAL_ID = 'happier:session/renew';
/** The error code MCP SDKs use for a closed connection. */
export const MCP_HTTP_STREAM_CLOSED_CODE = -32000;

/** Fills two gaps of the SDK's older-protocol transport: a reply stream that ends unanswered, and a session the server forgot. */
function createLegacyHttpTransport(url: URL, options: HttpOptions): Transport {
  const http = new StreamableHTTPClientTransport(url, {
    requestInit: { headers: options.headers },
    fetch: options.fetch,
  });
  const unanswered = new Set<RequestId>();
  let handshake: JSONRPCRequest | undefined;
  let renewal: { settled: Promise<void>; receive: (response: JSONRPCMessage) => void } | undefined;
  const receive = (message: JSONRPCMessage) => {
    if (isJSONRPCResultResponse(message) || isJSONRPCErrorResponse(message)) {
      if (message.id === SESSION_RENEWAL_ID) {
        renewal?.receive(message);
        return;
      }
      if (message.id !== undefined) unanswered.delete(message.id);
    }
    transport.onmessage?.(message);
  };
  const post = (message: JSONRPCMessage, sendOptions?: TransportSendOptions) => http.send(message, isJSONRPCRequest(message) ? {
    ...sendOptions,
    onRequestStreamEnd: () => {
      sendOptions?.onRequestStreamEnd?.();
      if (!unanswered.has(message.id) && message.id !== SESSION_RENEWAL_ID) return;
      receive({ jsonrpc: '2.0', id: message.id, error: { code: MCP_HTTP_STREAM_CLOSED_CODE, message: 'MCP response stream closed' } });
    },
  } : sendOptions);
  /** The MCP specification has a client answer 404 for its session with a new handshake. */
  const renewSession = (initialize: JSONRPCRequest) => {
    if (renewal) return renewal.settled;
    let respond!: (response: JSONRPCMessage) => void;
    const response = new Promise<JSONRPCMessage>((resolve) => { respond = resolve; });
    const settled = (async () => {
      await post({ ...initialize, id: SESSION_RENEWAL_ID });
      const answer = await response;
      if (isJSONRPCErrorResponse(answer)) throw ProtocolError.fromError(answer.error.code, answer.error.message, answer.error.data);
      await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
    })().finally(() => { renewal = undefined; });
    renewal = { settled, receive: respond };
    return settled;
  };
  const transport: Transport = {
    get sessionId() { return http.sessionId; },
    setProtocolVersion(version) { http.setProtocolVersion(version); },
    async start() {
      http.onmessage = receive;
      http.onerror = (error) => transport.onerror?.(error);
      http.onclose = () => transport.onclose?.();
      await http.start();
    },
    async send(message, sendOptions) {
      if (isJSONRPCNotification(message) && message.method === 'notifications/cancelled') {
        const id = message.params?.requestId;
        if (typeof id === 'string' || typeof id === 'number') unanswered.delete(id);
      }
      if (!isJSONRPCRequest(message)) return await post(message, sendOptions);
      if (message.method === 'initialize') handshake = message;
      unanswered.add(message.id);
      const sessionId = http.sessionId;
      try {
        await post(message, sendOptions);
      } catch (error) {
        try {
          if (!handshake || message === handshake || sessionId === undefined
            || !(error instanceof SdkHttpError) || error.status !== 404) throw error;
          if (http.sessionId === sessionId) await renewSession(handshake);
          await post(message, sendOptions);
        } catch (failure) {
          unanswered.delete(message.id);
          throw failure;
        }
      }
    },
    async close() {
      unanswered.clear();
      renewal?.receive({ jsonrpc: '2.0', id: SESSION_RENEWAL_ID, error: { code: MCP_HTTP_STREAM_CLOSED_CODE, message: 'MCP connection closed' } });
      await http.close();
    },
  };
  return transport;
}

export type OutboundMcpHttpTransport = OutboundMcpTransport & Readonly<{
  /** Whether the last read `events/list` asks for this event's arguments in request headers. */
  eventHasArgumentHeaders(name: string): boolean;
  /** The encoded headers for the last listed event, or undefined if it has no annotations. */
  readEventArgumentHeaders(name: string, args: unknown): Record<string, string> | undefined;
}>;

export function createOutboundMcpHttpTransport(url: URL, peer: OutboundMcpPeer, options: HttpOptions = {}): OutboundMcpHttpTransport {
  const { transport, eventHasArgumentHeaders, readEventArgumentHeaders } = createModernHttpTransport(url, options);
  return Object.assign(createOutboundMcpTransport(transport, createLegacyHttpTransport(url, options), peer), { eventHasArgumentHeaders, readEventArgumentHeaders });
}
