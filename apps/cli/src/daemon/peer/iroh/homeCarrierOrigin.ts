import { createServer, type ClientRequest, type IncomingMessage } from 'node:http';
import type { Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { TLSSocket } from 'node:tls';
import type { ServerOptions } from 'http-proxy';

import { HOME_CARRIER_ADMISSION_HEADER, openHomeCarrierAdmission } from '@/utils/proxy/homeCarrierAdmission';
import { closeIdleHomeConnections, resolveConfiguredHomeTransportForUrl } from '@/utils/proxy/resolveHomeTransportForUrl';

type HomeCarrierOrigin = Readonly<{
  origin: string;
  setVerifiedUpstream(upstream: string): void;
  release(): Promise<void>;
}>;

/** The daemon's local origin outlives the verified upstream carrier leases. */
export async function createHomeCarrierOrigin(upstream: string): Promise<HomeCarrierOrigin> {
  let target = new URL(upstream);
  const sockets = new Set<Socket>();
  const requests = new Set<ClientRequest>();
  const { default: httpProxy } = await import('http-proxy');
  const proxy = httpProxy.createProxyServer({ changeOrigin: true, secure: true });
  const trackSocket = (socket: Socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  };
  const trackRequest = (request: ClientRequest) => {
    requests.add(request);
    request.once('close', () => requests.delete(request));
  };
  const abandonRequest = (request: ClientRequest) => {
    // Cancellation must remain observable behind unread upload bytes.
    // A normal FIN is a valid half-close on a raw TCP carrier.
    if (request.socket && !(request.socket instanceof TLSSocket)) request.socket.resetAndDestroy();
    request.destroy();
  };
  proxy.on('proxyReq', (upstreamRequest, request, response) => {
    trackRequest(upstreamRequest);
    const disconnectClient = () => {
      if (!response.writableEnded) abandonRequest(upstreamRequest);
    };
    const requestClosed = () => {
      // IncomingMessage also closes after a normally completed request body.
      // The response still owns that exchange until it finishes or closes.
      if (!request.complete || request.socket.destroyed) disconnectClient();
    };
    // Run before http-proxy's abort(), which would otherwise send FIN first.
    request.prependOnceListener('aborted', disconnectClient);
    request.once('close', requestClosed);
    response.once('close', disconnectClient);
    upstreamRequest.once('close', () => {
      request.removeListener('aborted', disconnectClient);
      request.removeListener('close', requestClosed);
      response.removeListener('close', disconnectClient);
    });
    // The client may have gone away before http-proxy emitted proxyReq.
    if (request.aborted || request.socket.destroyed || response.destroyed) disconnectClient();
  });
  proxy.on('proxyRes', (response) => {
    // Loopback connection lifetime is independent of the upstream hop.
    delete response.headers.connection;
    delete response.headers['keep-alive'];
  });
  proxy.on('proxyReqWs', trackRequest);
  proxy.on('open', trackSocket);
  proxy.on('error', (_error, _request, response) => {
    // Preserve network failure without exposing native errors or request data.
    response.destroy();
  });
  const forward = (socket: Duplex, send: (options: ServerOptions) => void) => {
    const destination = target;
    if (destination.protocol !== 'https:') {
      send({ target: destination.href });
      return;
    }
    void resolveConfiguredHomeTransportForUrl(destination.href, undefined, process.env, true).then(transport => {
      if (target !== destination || socket.destroyed) return;
      const agent = transport && 'managed' in transport ? transport.axios.httpsAgent : transport?.socketAgent;
      send({ target: destination.href, agent });
    }).catch(() => socket.destroy());
  };
  let admission: ReturnType<typeof openHomeCarrierAdmission> | undefined;
  // Everyone on the computer can reach a loopback port; only this process may use its Home connection.
  const admits = (request: IncomingMessage) => {
    const admitted = admission?.admits(request.headers[HOME_CARRIER_ADMISSION_HEADER]) ?? false;
    delete request.headers[HOME_CARRIER_ADMISSION_HEADER];
    return admitted;
  };
  const server = createServer((request, response) => {
    if (!admits(request)) {
      response.writeHead(403, { connection: 'close' }).end();
      return;
    }
    forward(request.socket, options => proxy.web(request, response, options));
  });
  server.on('connection', trackSocket);
  server.on('upgrade', (request, socket, head) => {
    // Node hands over an upgraded socket without an error listener, and http-proxy adds one only
    // after the Home accepted. A client that leaves earlier must not end the whole process.
    socket.on('error', () => socket.destroy());
    if (!admits(request)) {
      socket.destroy();
      return;
    }
    forward(socket, options => proxy.ws(request, socket, head, options));
  });
  const disconnect = () => {
    // Drop the pools before a new request can race the closed sockets.
    closeIdleHomeConnections(origin);
    for (const request of requests) abandonRequest(request);
    for (const socket of sockets) socket.destroy();
  };
  const origin = await new Promise<string>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('Home carrier listener has no local address'));
        return;
      }
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
  admission = openHomeCarrierAdmission(origin);
  return {
    origin,
    setVerifiedUpstream(upstream: string) {
      const replacement = new URL(upstream);
      if (target.href === replacement.href) return;
      target = replacement;
      // Existing streams belong to the retired lease. Their ordinary clients
      // reconnect through this same listener, now reaching the verified lease.
      disconnect();
    },
    async release() {
      admission?.close();
      const closed = new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      disconnect();
      await closed;
    },
  };
}
