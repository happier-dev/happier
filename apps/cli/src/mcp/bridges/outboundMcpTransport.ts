import { randomUUID } from 'node:crypto';
import { DEFAULT_REQUEST_TIMEOUT_MSEC, ProtocolError, isJSONRPCErrorResponse, isJSONRPCNotification, isJSONRPCRequest, isJSONRPCResultResponse, ProtocolErrorCode, SdkErrorCode, SdkError } from "@/mcp/sdk/server";
import type { Transport, ClientCapabilities, Implementation, JSONRPCErrorResponse, JSONRPCRequest, JSONRPCNotification, JSONRPCResultResponse, RequestId } from "@/mcp/sdk/server";
import {
  MCP_PROTOCOL_VERSION_2025_11_25,
  MCP_PROTOCOL_VERSION_2026_07_28,
  createMcp2026RequestMetadataV1,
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
type ActiveWatch =
  | { kind: 'legacy'; uri: string; acknowledged: boolean }
  | { kind: 'relay'; receive: (response: DiscoverResponse) => void; fail: (error: unknown) => void;
      notify: Parameters<OutboundMcpListen>[1]['onNotification'] };
export type OutboundMcpPeer = Readonly<{
  clientInfo: Implementation;
  capabilities: ClientCapabilities;
  signal?: AbortSignal;
  onResourceWatchEnded?: (uri: string) => void;
}>;
type McpListenParams = ReturnType<typeof McpSubscriptionsListenRequestSchema.parse>['params'];
export type OutboundMcpListen = (params: McpListenParams, options: Readonly<{
  signal: AbortSignal;
  onNotification: (notification: JSONRPCNotification) => Promise<void>;
  requestId?: RequestId;
}>) => Promise<JSONRPCResultResponse['result']>;
export type OutboundMcpTransport = Transport & Readonly<{ protocolVersion?: string; listen: OutboundMcpListen }>;

const DISCOVERY_ID = 'happier:server/discover';
const MODERN_VERSION = MCP_PROTOCOL_VERSION_2026_07_28;
const UNSUPPORTED_PROTOCOL_VERSION = -32022;

function isLegacyDiscoveryRejection({ code, message }: JSONRPCErrorResponse['error']): boolean {
  return code === ProtocolErrorCode.MethodNotFound || code === ProtocolErrorCode.InvalidRequest || code === ProtocolErrorCode.InvalidParams
    // SDK 1.x also uses -32000 for unrelated failures. Match its legacy handshake refusals.
    || (code === -32000 && (
      message === 'Bad Request: Server not initialized'
      || message.startsWith(`Bad Request: Unsupported protocol version: ${MODERN_VERSION} (supported versions: `)
    ));
}

function readDiscovery(response: DiscoverResponse): McpServerDiscoverResult | undefined {
  if (isJSONRPCErrorResponse(response)) {
    const { code, message, data } = response.error;
    if (isLegacyDiscoveryRejection(response.error)) return undefined;
    throw ProtocolError.fromError(code, message, data);
  }
  const parsed = McpServerDiscoverResultSchema.safeParse(response.result);
  if (!parsed.success) {
    if ('resultType' in response.result || 'supportedVersions' in response.result) {
      throw new ProtocolError(ProtocolErrorCode.InvalidRequest, 'Invalid MCP server discovery result');
    }
    return undefined;
  }
  if (!parsed.data.supportedVersions.includes(MODERN_VERSION)) {
    throw new ProtocolError(UNSUPPORTED_PROTOCOL_VERSION, 'No mutually supported modern MCP protocol version', {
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
  const metadata = createMcp2026RequestMetadataV1(peer.clientInfo, peer.capabilities);
  let active = modern;
  let discovery: McpServerDiscoverResult | undefined;
  let protocolVersion: string | undefined;
  let pendingDiscovery: { onResponse: (response: DiscoverResponse) => void; reject: (error: unknown) => void } | undefined;
  const watches = new Map<RequestId, ActiveWatch>();
  let closed = false;
  const onClose = () => {
    if (closed) return;
    closed = true;
    for (const watch of watches.values()) {
      if (watch.kind === 'relay') watch.fail(new SdkError(SdkErrorCode.ConnectionClosed, 'MCP connection closed during watch'));
    }
    watches.clear();
    pendingDiscovery?.reject(new SdkError(SdkErrorCode.ConnectionClosed, 'MCP connection closed during discovery'));
    outbound.onclose?.();
  };
  const reportError = (error: unknown) => outbound.onerror?.(error instanceof Error ? error : new Error(String(error)));
  const acknowledgeRequest = (id: RequestId) => outbound.onmessage?.({ jsonrpc: '2.0', id, result: {} });
  const rejectWatch = (id: RequestId, message: string) => outbound.onmessage?.({
    jsonrpc: '2.0', id, error: { code: ProtocolErrorCode.InvalidRequest, message },
  });
  const cancelWatch = async (id: RequestId) => {
    if (watches.delete(id)) await active.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id } });
  };
  const attach = (transport: Transport) => {
    transport.onclose = () => { if (active === transport) onClose(); };
    transport.onerror = reportError;
    transport.onmessage = (message, extra) => {
      if (isJSONRPCResultResponse(message) || isJSONRPCErrorResponse(message)) {
        const { id } = message;
        if (id === DISCOVERY_ID && pendingDiscovery) {
          pendingDiscovery.onResponse(message);
          return;
        }
        const watch = id === undefined ? undefined : watches.get(id);
        if (watch && id !== undefined) {
          watches.delete(id);
          if (watch.kind === 'relay') {
            watch.receive(message);
            return;
          }
          if (watch.acknowledged) {
            peer.onResourceWatchEnded?.(watch.uri);
            if (isJSONRPCErrorResponse(message)) reportError(ProtocolError.fromError(message.error.code, message.error.message, message.error.data));
            return;
          }
          if (isJSONRPCResultResponse(message)) {
            rejectWatch(id, 'MCP resource watch ended before acknowledgement');
            return;
          }
        }
      } else if (isJSONRPCNotification(message)) {
        const id = message.params?._meta?.[MCP_SUBSCRIPTION_ID_META_KEY];
        const watch = typeof id === 'string' || typeof id === 'number' ? watches.get(id) : undefined;
        if (watch && (typeof id === 'string' || typeof id === 'number')) {
          if (watch.kind === 'relay') {
            void watch.notify(message).catch(watch.fail);
            return;
          }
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
    const timeout = new SdkError(SdkErrorCode.RequestTimeout, 'MCP server discovery timed out');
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
    async listen(params, options) {
      const { signal, onNotification, requestId } = options;
      signal.throwIfAborted();
      if (closed) throw new SdkError(SdkErrorCode.ConnectionClosed, 'MCP connection is closed');
      if (!discovery) throw new ProtocolError(ProtocolErrorCode.InvalidRequest, 'The upstream does not support MCP watch streams', {
        code: 'watch_subscriptions_unavailable', reason: 'upstream_protocol_version',
      });
      const id = requestId ?? `happier:watch:${randomUUID()}`;
      const request: JSONRPCRequest = {
        jsonrpc: '2.0',
        id,
        method: McpSubscriptionsListenRequestSchema.shape.method.value,
        params: { ...params, _meta: { ...params._meta, ...metadata } },
      };
      const abort = () => {
        const watch = watches.get(id);
        if (watch?.kind === 'relay') watch.fail(signal.reason);
      };
      try {
        const response = await new Promise<DiscoverResponse>((receive, fail) => {
          watches.set(id, { kind: 'relay', receive, fail, notify: onNotification });
          signal.addEventListener('abort', abort, { once: true });
          void active.send(request).catch(fail);
        });
        if (isJSONRPCErrorResponse(response)) {
          const { code, message, data } = response.error;
          throw ProtocolError.fromError(code, message, data);
        }
        return response.result;
      } finally {
        signal.removeEventListener('abort', abort);
        await cancelWatch(id).catch(reportError);
      }
    },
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
        if ((typeof id === 'number' || typeof id === 'string') && watches.get(id)?.kind === 'legacy') return await cancelWatch(id);
      }
      if (!isJSONRPCRequest(message)) return await active.send(message, options);
      const request = { ...message, params: { ...message.params, _meta: { ...message.params?._meta, ...metadata } } };
      const uri = message.params?.uri;
      if (typeof uri === 'string' && message.method === 'resources/subscribe') {
        for (const existing of watches.values()) {
          if (existing.kind === 'legacy' && existing.uri === uri && existing.acknowledged) {
            acknowledgeRequest(request.id);
            return;
          }
        }
        const watch = { kind: 'legacy' as const, uri, acknowledged: false };
        watches.set(request.id, watch);
        try {
          return await active.send({
            ...request,
            method: McpSubscriptionsListenRequestSchema.shape.method.value,
            params: { _meta: request.params._meta, notifications: { resourceSubscriptions: [uri] } },
          }, options);
        } catch (error) {
          const ended = watches.delete(request.id);
          if (!watch.acknowledged) throw error;
          if (ended) peer.onResourceWatchEnded?.(watch.uri);
          reportError(error);
          return;
        }
      }
      if (typeof uri === 'string' && message.method === 'resources/unsubscribe') {
        await Promise.all([...watches].flatMap(([id, watch]) => {
          if (watch.kind !== 'legacy' || watch.uri !== uri) return [];
          if (!watch.acknowledged) rejectWatch(id, 'MCP resource watch was stopped before acknowledgement');
          return [cancelWatch(id)];
        }));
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
