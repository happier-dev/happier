import { DEFAULT_REQUEST_TIMEOUT_MSEC } from '@modelcontextprotocol/sdk/shared/protocol.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  ErrorCode, McpError, isJSONRPCErrorResponse, isJSONRPCNotification, isJSONRPCRequest, isJSONRPCResultResponse,
  type ClientCapabilities, type Implementation, type JSONRPCErrorResponse, type JSONRPCRequest,
  type JSONRPCResultResponse, type RequestId,
} from '@modelcontextprotocol/sdk/types.js';
import {
  MCP_PROTOCOL_VERSION_2025_11_25,
  MCP_PROTOCOL_VERSION_2026_07_28,
  MCP_PROTOCOL_VERSION_META_KEY,
  MCP_SERVER_INFO_META_KEY,
  MCP_SUBSCRIPTION_ID_META_KEY,
  McpServerDiscoverRequestSchema,
  McpServerDiscoverResultSchema,
  McpServerInfoV1Schema,
  McpSubscriptionAcknowledgedNotificationSchema,
  McpSubscriptionsListenRequestSchema,
  type McpServerDiscoverResult,
} from '@happier-dev/protocol/mcp/protocol2026V1';

type DiscoverResponse = JSONRPCErrorResponse | JSONRPCResultResponse;
export type OutboundMcpPeer = Readonly<{
  clientInfo: Implementation;
  capabilities: ClientCapabilities;
  signal?: AbortSignal;
}>;
export type OutboundMcpTransport = Transport & Readonly<{ protocolVersion?: string }>;

const DISCOVERY_ID = 'happier:server/discover';
const MODERN_VERSION = MCP_PROTOCOL_VERSION_2026_07_28;
const UNSUPPORTED_PROTOCOL_VERSION = -32022;

function isLegacyDiscoveryRejection({ code, message }: JSONRPCErrorResponse['error']): boolean {
  return code === ErrorCode.MethodNotFound || code === ErrorCode.InvalidRequest || code === ErrorCode.InvalidParams
    // SDK 1.x also uses -32000 for unrelated failures. Match its legacy handshake refusals.
    || (code === ErrorCode.ConnectionClosed && (
      message === 'Bad Request: Server not initialized'
      || message.startsWith(`Bad Request: Unsupported protocol version: ${MODERN_VERSION} (supported versions: `)
    ));
}

function modernRequestMetadata(peer: OutboundMcpPeer) {
  return {
    [MCP_PROTOCOL_VERSION_META_KEY]: MODERN_VERSION,
    'io.modelcontextprotocol/clientInfo': peer.clientInfo,
    'io.modelcontextprotocol/clientCapabilities': peer.capabilities,
  };
}

function readDiscovery(response: DiscoverResponse): McpServerDiscoverResult | undefined {
  if (isJSONRPCErrorResponse(response)) {
    const { code, message, data } = response.error;
    if (isLegacyDiscoveryRejection(response.error)) return undefined;
    throw McpError.fromError(code, message, data);
  }
  const parsed = McpServerDiscoverResultSchema.safeParse(response.result);
  if (!parsed.success) {
    if ('resultType' in response.result || 'supportedVersions' in response.result) {
      throw new McpError(ErrorCode.InvalidRequest, 'Invalid MCP server discovery result');
    }
    return undefined;
  }
  if (!parsed.data.supportedVersions.includes(MODERN_VERSION)) {
    throw new McpError(UNSUPPORTED_PROTOCOL_VERSION, 'No mutually supported modern MCP protocol version', {
      supported: parsed.data.supportedVersions,
      requested: MODERN_VERSION,
    });
  }
  return parsed.data;
}

export function createOutboundMcpStdioTransport(transport: Transport, peer: OutboundMcpPeer): OutboundMcpTransport {
  return createOutboundMcpTransport(transport, transport, peer);
}

/** Negotiate outside the SDK 1.x handshake, then adapt only its local client initialization. */
export function createOutboundMcpTransport(
  modern: Transport,
  legacy: Transport,
  peer: OutboundMcpPeer,
): OutboundMcpTransport {
  const metadata = modernRequestMetadata(peer);
  let active = modern;
  let discovery: McpServerDiscoverResult | undefined;
  let protocolVersion: string | undefined;
  let pendingDiscovery: { onResponse: (response: DiscoverResponse) => void; reject: (error: unknown) => void } | undefined;
  const resourceWatches = new Map<RequestId, { uri: string; acknowledged: boolean }>();
  let closed = false;
  const onClose = () => {
    if (closed) return;
    closed = true;
    resourceWatches.clear();
    pendingDiscovery?.reject(new McpError(ErrorCode.ConnectionClosed, 'MCP connection closed during discovery'));
    outbound.onclose?.();
  };
  const reportError = (error: unknown) => outbound.onerror?.(error instanceof Error ? error : new Error(String(error)));
  const acknowledgeRequest = (id: RequestId) => outbound.onmessage?.({ jsonrpc: '2.0', id, result: {} });
  const rejectWatch = (id: RequestId, message: string) => outbound.onmessage?.({
    jsonrpc: '2.0', id, error: { code: ErrorCode.InvalidRequest, message },
  });
  const cancelWatch = async (id: RequestId) => {
    resourceWatches.delete(id);
    await active.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id } });
  };
  const attach = (transport: Transport) => {
    transport.onclose = () => { if (active === transport) onClose(); };
    transport.onerror = reportError;
    transport.onmessage = (message, extra) => {
      if (isJSONRPCResultResponse(message) || isJSONRPCErrorResponse(message)) {
        const { id } = message;
        if (id === DISCOVERY_ID) {
          pendingDiscovery?.onResponse(message);
          return;
        }
        const watch = id === undefined ? undefined : resourceWatches.get(id);
        if (watch && id !== undefined) {
          resourceWatches.delete(id);
          if (watch.acknowledged) {
            if (isJSONRPCErrorResponse(message)) reportError(McpError.fromError(message.error.code, message.error.message, message.error.data));
            return;
          }
          if (isJSONRPCResultResponse(message)) {
            rejectWatch(id, 'MCP resource watch ended before acknowledgement');
            return;
          }
        }
      } else if (isJSONRPCNotification(message)) {
        const id = message.params?._meta?.[MCP_SUBSCRIPTION_ID_META_KEY];
        const watch = typeof id === 'string' || typeof id === 'number' ? resourceWatches.get(id) : undefined;
        if (watch && (typeof id === 'string' || typeof id === 'number')) {
          if (message.method === McpSubscriptionAcknowledgedNotificationSchema.shape.method.value) {
            if (watch.acknowledged) return;
            const parsed = McpSubscriptionAcknowledgedNotificationSchema.safeParse(message);
            const uris = parsed.success ? parsed.data.params.notifications?.resourceSubscriptions : undefined;
            if (!uris?.includes(watch.uri)) {
              rejectWatch(id, 'MCP peer did not accept the requested resource watch');
              void cancelWatch(id).catch(reportError);
              return;
            }
            watch.acknowledged = true;
            acknowledgeRequest(id);
            return;
          }
          if (!watch.acknowledged) return;
        }
      }
      outbound.onmessage?.(message, extra);
    };
  };
  const probe = async () => {
    const signal = peer.signal;
    signal?.throwIfAborted();
    const request: JSONRPCRequest = {
      jsonrpc: '2.0',
      id: DISCOVERY_ID,
      method: McpServerDiscoverRequestSchema.shape.method.value,
      params: { _meta: metadata },
    };
    // This is the existing SDK request lifetime. A silent legacy subprocess may
    // ignore unknown pre-initialize requests, so it gets the same wait as an RPC.
    const timeout = new McpError(ErrorCode.RequestTimeout, 'MCP server discovery timed out');
    let timer: ReturnType<typeof setTimeout> | undefined;
    const abort = () => pendingDiscovery?.reject(signal?.reason);
    try {
      const response = await new Promise<DiscoverResponse>((resolve, reject) => {
        pendingDiscovery = { onResponse: resolve, reject };
        timer = setTimeout(() => reject(timeout), DEFAULT_REQUEST_TIMEOUT_MSEC);
        signal?.addEventListener('abort', abort, { once: true });
        void modern.send(request).catch(reject);
      });
      return readDiscovery(response);
    } catch (error) {
      if (modern === legacy && error === timeout) return undefined;
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      pendingDiscovery = undefined;
    }
  };
  const outbound: OutboundMcpTransport = {
    get protocolVersion() { return protocolVersion; },
    get sessionId() { return active.sessionId; },
    setProtocolVersion(version) {
      protocolVersion = discovery ? MODERN_VERSION : version;
      if (!discovery) active.setProtocolVersion?.(version);
    },
    async start() {
      attach(modern);
      await modern.start();
      discovery = await probe();
      if (!discovery && legacy !== modern) {
        active = legacy;
        await modern.close();
        attach(legacy);
        await legacy.start();
      }
    },
    async send(message, options) {
      if (!discovery || !('method' in message)) return await active.send(message, options);
      if (message.method === 'initialize' && 'id' in message) {
        const info = McpServerInfoV1Schema.safeParse(discovery._meta?.[MCP_SERVER_INFO_META_KEY]);
        outbound.onmessage?.({
          jsonrpc: '2.0',
          id: message.id,
          result: {
            // SDK 1.x will validate and retain the remote capability/identity
            // projection only when the local reply uses its own supported version.
            protocolVersion: MCP_PROTOCOL_VERSION_2025_11_25,
            capabilities: discovery.capabilities,
            serverInfo: info.success ? info.data : discovery.serverInfo ?? { name: 'MCP server', version: 'unknown' },
            instructions: discovery.instructions,
          },
        });
        return;
      }
      if (message.method === 'notifications/initialized') return;
      if (isJSONRPCNotification(message) && message.method === 'notifications/cancelled') {
        const id = message.params?.requestId;
        if ((typeof id === 'number' || typeof id === 'string') && resourceWatches.has(id)) return await cancelWatch(id);
      }
      if (!isJSONRPCRequest(message)) return await active.send(message, options);
      const request = { ...message, params: { ...message.params, _meta: { ...message.params?._meta, ...metadata } } };
      const uri = message.params?.uri;
      if (typeof uri === 'string' && message.method === 'resources/subscribe') {
        const watch = { uri, acknowledged: false };
        resourceWatches.set(request.id, watch);
        try {
          return await active.send({
            ...request,
            method: McpSubscriptionsListenRequestSchema.shape.method.value,
            params: { _meta: request.params._meta, notifications: { resourceSubscriptions: [uri] } },
          }, options);
        } catch (error) {
          resourceWatches.delete(request.id);
          if (!watch.acknowledged) throw error;
          reportError(error);
          return;
        }
      }
      if (typeof uri === 'string' && message.method === 'resources/unsubscribe') {
        await Promise.all([...resourceWatches].flatMap(([id, watch]) => watch.uri === uri ? [cancelWatch(id)] : []));
        acknowledgeRequest(message.id);
        return;
      }
      return await active.send(request, options);
    },
    async close() {
      try { await active.close(); } finally { onClose(); }
    },
  };
  return outbound;
}
