import { createServer, type ClientRequest } from 'node:http';
import type { Socket } from 'node:net';

type HomeCarrierOrigin = Readonly<{
  origin: string;
  setVerifiedUpstream(upstream: string): void;
  release(): Promise<void>;
}>;

/** The daemon's local origin outlives the verified upstream carrier leases. */
export async function createHomeCarrierOrigin(upstream: string): Promise<HomeCarrierOrigin> {
  let target = upstream;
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
    // A normal FIN is a valid half-close, so signal abandonment with RST.
    request.socket?.resetAndDestroy();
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
  proxy.on('proxyReqWs', trackRequest);
  proxy.on('open', trackSocket);
  proxy.on('error', (_error, _request, response) => {
    // Preserve network failure without exposing native errors or request data.
    response.destroy();
  });
  const server = createServer((request, response) => proxy.web(request, response, { target }));
  server.on('connection', trackSocket);
  server.on('upgrade', (request, socket, head) => proxy.ws(request, socket, head, { target }));
  const disconnect = () => {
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
  return {
    origin,
    setVerifiedUpstream(upstream: string) {
      if (target === upstream) return;
      target = upstream;
      // Existing streams belong to the retired lease. Their ordinary clients
      // reconnect through this same listener, now reaching the verified lease.
      disconnect();
    },
    async release() {
      const closed = new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      disconnect();
      await closed;
    },
  };
}
