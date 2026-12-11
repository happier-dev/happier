import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { fetchWithinOrigin, type FetchLike, type Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  ErrorCode, JSONRPCMessageSchema, McpError, isJSONRPCErrorResponse, isJSONRPCNotification, isJSONRPCRequest,
  type JSONRPCMessage, type JSONRPCRequest, type RequestId,
} from '@modelcontextprotocol/sdk/types.js';
import {
  MCP_PROTOCOL_VERSION_2026_07_28,
  McpServerDiscoverRequestSchema,
} from '@happier-dev/protocol/mcp/protocol2026V1';

import { createOutboundMcpTransport, type OutboundMcpPeer, type OutboundMcpTransport } from './outboundMcpTransport';

type HttpOptions = Readonly<{ headers?: HeadersInit; fetch?: FetchLike }>;

/** Streamable HTTP uses SSE framing for a single POST and ends on the response for that POST. */
async function* readSseMessages(body: ReadableStream<Uint8Array>): AsyncGenerator<JSONRPCMessage> {
  const reader = body.getReader();
  async function* chunks() {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      yield value;
    }
  }
  const input = Readable.from(chunks(), { objectMode: false });
  const lines = createInterface({ input, crlfDelay: Infinity });
  try {
    let data: string[] = [];
    let event = '';
    for await (const line of lines) {
      if (line === '') {
        if (data.length && (!event || event === 'message')) {
          yield JSONRPCMessageSchema.parse(JSON.parse(data.join('\n')));
        }
        data = [];
        event = '';
      } else if (line.startsWith('data:')) {
        data.push(line.slice(5).replace(/^ /u, ''));
      } else if (line.startsWith('event:')) {
        event = line.slice(6).replace(/^ /u, '');
      } else if (line === 'data') {
        data.push('');
      } else if (line === 'event') {
        event = '';
      }
    }
  } finally {
    lines.close();
    input.destroy();
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function requestHeaders(message: JSONRPCRequest, configured?: HeadersInit): Headers {
  const headers = new Headers(configured);
  headers.set('accept', 'application/json, text/event-stream');
  headers.set('content-type', 'application/json');
  headers.set('mcp-protocol-version', MCP_PROTOCOL_VERSION_2026_07_28);
  headers.set('mcp-method', message.method);
  headers.delete('mcp-session-id');
  headers.delete('last-event-id');
  const name = message.method === 'resources/read' ? message.params?.uri
    : message.method === 'tools/call' || message.method === 'prompts/get' ? message.params?.name
      : undefined;
  headers.delete('mcp-name');
  if (typeof name === 'string') {
    const unsafe = !/^[\x09\x20-\x7e]*$/u.test(name) || name.trim() !== name
      || (name.startsWith('=?base64?') && name.endsWith('?='));
    headers.set('mcp-name', unsafe ? `=?base64?${Buffer.from(name, 'utf8').toString('base64')}?=` : name);
  }
  return headers;
}

function createModernHttpTransport(url: URL, options: HttpOptions): Transport {
  const fetchRequest = fetchWithinOrigin(options.fetch ?? fetch);
  const inFlight = new Map<RequestId, AbortController>();
  const onResponse = (request: JSONRPCRequest, response: JSONRPCMessage) => {
    if (isJSONRPCNotification(response)) {
      transport.onmessage?.(response);
      return false;
    }
    if (!('id' in response) || response.id !== request.id || isJSONRPCRequest(response)) {
      throw new McpError(ErrorCode.InvalidRequest, 'Invalid MCP response correlation');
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
          headers: requestHeaders(message, options.headers),
          body: JSON.stringify(message),
          signal: controller.signal,
        });
        const mediaType = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
        if (!response.ok) {
          const failure = `MCP endpoint responded with HTTP ${response.status}`;
          if (response.status === 401 || response.status === 403) {
            await response.body?.cancel().catch(() => undefined);
            throw new StreamableHTTPError(response.status, failure);
          }
          const isDiscovery = message.method === McpServerDiscoverRequestSchema.shape.method.value;
          const parsed = mediaType === 'application/json' ? await response.json().catch((): unknown => undefined) : undefined;
          const error = parsed && typeof parsed === 'object' && 'id' in parsed && parsed.id === null
            ? { ...parsed, id: undefined }
            : parsed;
          if (isJSONRPCErrorResponse(error)) {
            if (isDiscovery && response.status !== 400) {
              throw McpError.fromError(error.error.code, error.error.message, error.error.data);
            }
            onResponse(message, error.id === undefined ? { ...error, id: message.id } : error);
            return;
          }
          if (isDiscovery && response.status === 400) {
            if (mediaType !== 'application/json') await response.body?.cancel().catch(() => undefined);
            onResponse(message, { jsonrpc: '2.0', id: message.id, error: {
              code: ErrorCode.InvalidRequest, message: 'Server rejected MCP discovery',
            } });
            return;
          }
          const diagnostic = mediaType === 'application/json' ? undefined : await response.text().catch(() => undefined);
          throw new StreamableHTTPError(response.status, diagnostic ? `${failure}: ${diagnostic}` : failure);
        }
        if (mediaType === 'application/json') {
          onResponse(message, JSONRPCMessageSchema.parse(await response.json()));
          return;
        }
        if (mediaType === 'text/event-stream' && response.body) {
          for await (const notificationOrReply of readSseMessages(response.body)) {
            if (onResponse(message, notificationOrReply)) return;
          }
          throw new McpError(ErrorCode.ConnectionClosed, 'MCP response stream closed');
        }
        await response.body?.cancel().catch(() => undefined);
        throw new StreamableHTTPError(response.status, 'MCP endpoint did not return JSON or an event stream');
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
