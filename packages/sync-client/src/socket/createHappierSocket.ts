import { io, NodeWebSocket, type Socket } from 'socket.io-client';
import type { ManagedConnectionTransport } from '@happier-dev/connection-supervisor';
import { createSocketTransportAdapter } from './socketTransportAdapter.js';
import { scopedPollingTransport } from './scopedPollingTransport.js';
import { websocketFactoryTransport, type HappierWebSocketFactory } from './websocketFactoryTransport.js';

export type HappierSocket = Socket;
export type HappierSocketRole =
  | Readonly<{ clientType: 'user-scoped' }>
  | Readonly<{ clientType: 'session-scoped'; sessionId: string; machineId?: string }>
  | Readonly<{ clientType: 'machine-scoped'; machineId: string }>;
export type CreateHappierSocketParams = HappierSocketRole & Readonly<{
  endpoint: string; token: string; clientPurpose?: string;
  resolveToken?: () => Promise<string>;
  authExtras?: Readonly<Record<string, unknown>>;
  transports?: readonly string[];
  websocketFactory?: HappierWebSocketFactory;
  withCredentials?: boolean;
  engineOptions?: Readonly<Record<string, unknown>>;
  resolveSocketTransport?: (signal: AbortSignal) => Promise<Readonly<{
    agent?: unknown;
    pollingFetch?: (url: string, init: RequestInit) => Promise<Response>;
    /** Supplies the upgrade socket for the scoped polling transport. */
    websocketFactory?: HappierWebSocketFactory;
  }> | undefined>;
  connectTimeoutMs?: number;
  mapTransportError?: (error: unknown) => unknown;
}>;
export function createHappierSocket(params: CreateHappierSocketParams): Readonly<{ socket: HappierSocket; transport: ManagedConnectionTransport }> {
  const auth: Record<string, unknown> = { ...params.authExtras, token: params.token, clientType: params.clientType };
  delete auth.sessionId;
  delete auth.machineId;
  if (params.clientType === 'session-scoped') {
    auth.sessionId = params.sessionId;
    if (params.machineId !== undefined) auth.machineId = params.machineId;
  } else if (params.clientType === 'machine-scoped') auth.machineId = params.machineId;
  if (params.clientPurpose !== undefined) auth.clientPurpose = params.clientPurpose;
  const transports = params.websocketFactory ? websocketFactoryTransport(params.websocketFactory) : params.transports ? [...params.transports] : undefined;
  const endpoint = new URL(params.endpoint.trim());
  // Socket.IO treats a path in its connection URL as a namespace. A Home
  // mounted under a reverse-proxy prefix needs that path on the Engine.IO transport.
  const updatesPath = `${endpoint.pathname.replace(/\/+$/, '')}/v1/updates/`;
  endpoint.pathname = '/';
  const socket = io(endpoint.href, {
    ...params.engineOptions,
    path: updatesPath, auth,
    ...(transports ? { transports } : {}),
    withCredentials: params.withCredentials ?? false,
    forceNew: true, multiplex: false, reconnection: false, autoConnect: false,
    ...(params.connectTimeoutMs === undefined ? {} : { timeout: params.connectTimeoutMs }),
  });
  // Manager.timeout supports false; constructor options only type numbers.
  // autoConnect is disabled, so configure the caller's bound before any attempt.
  socket.io.timeout(params.connectTimeoutMs ?? false);
  const resolveToken = params.resolveToken;
  const resolveSocketTransport = params.resolveSocketTransport;
  const originalAgent = socket.io.opts.agent;
  const originalTransports = socket.io.opts.transports;
  let polling: ReturnType<typeof scopedPollingTransport> | undefined;
  if (resolveSocketTransport) {
    socket.io.on('close', reason => {
      const engine = socket.io.engine;
      // Manager close also covers raw Socket.IO disconnects. Engine.IO may
      // still be waiting for a polling write or an upgrade to finish here.
      if (reason === 'forced close' && engine?.readyState === 'closing' && polling && engine.transport instanceof polling) {
        engine.transport.finishLocalClose();
      }
    });
  }
  const prepareConnect = resolveToken || resolveSocketTransport ? async (signal: AbortSignal) => {
    const currentToken = resolveToken ? await resolveToken() : undefined;
    signal.throwIfAborted();
    if (resolveSocketTransport) {
      const resolved = await resolveSocketTransport(signal);
      signal.throwIfAborted();
      socket.io.opts.agent = (resolved?.agent ?? originalAgent) as typeof originalAgent;
      if (resolved?.pollingFetch) {
        const scopedPolling = scopedPollingTransport(resolved.pollingFetch);
        polling = scopedPolling;
        const factory = params.websocketFactory ?? resolved.websocketFactory;
        const websocket = factory ? websocketFactoryTransport(factory)[0]! : NodeWebSocket;
        socket.io.opts.transports = (params.websocketFactory ? ['websocket'] : params.transports ?? ['polling', 'websocket']).map(name => {
          if (name === 'polling') return scopedPolling;
          if (name === 'websocket') return websocket;
          throw new Error('Unsupported Home socket transport');
        });
      } else {
        polling = undefined;
        socket.io.opts.transports = originalTransports;
      }
    }
    if (currentToken !== undefined) socket.auth = { ...auth, token: currentToken };
  } : undefined;
  const transport = createSocketTransportAdapter(socket, {
    connectTimeoutMs: params.connectTimeoutMs,
    prepareConnect,
    mapTransportError: params.mapTransportError,
  });
  return { socket, transport };
}
