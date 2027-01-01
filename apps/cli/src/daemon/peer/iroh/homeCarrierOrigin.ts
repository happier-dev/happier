import { createServer, type ClientRequest, type IncomingMessage } from 'node:http';
import type { Socket } from 'node:net';
import { TLSSocket } from 'node:tls';
import type { ServerOptions } from 'http-proxy';

import { HOME_HTTPS_LOCAL_FAILURE_HEADER } from '@happier-dev/iroh-native/node';
import { isPublishedIrohOrigin } from '@/api/client/serverHttpBaseUrl';
import { readProtectedHomeConnectionFailure } from '@/server/homeClientCertificateFiles';
import { getDirectHttpAgents } from '@/utils/proxy/agents';
import { HOME_CARRIER_ADMISSION_HEADER, openHomeCarrierAdmission } from '@/utils/proxy/homeCarrierAdmission';
import {
  closeIdleHomeConnections, resolveConfiguredHomeTransportForUrl, resolveHomeTransportForUrl,
} from '@/utils/proxy/resolveHomeTransportForUrl';

const managedFailure = Symbol('managed Home response failure');
type CarrierRequest = IncomingMessage & {
  [managedFailure]?: (upstream: IncomingMessage) => void;
};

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
  proxy.on('proxyRes', (response, request: CarrierRequest, local) => {
    request[managedFailure]?.(response);
    response.once('close', () => {
      if (!response.complete) local.destroy();
    });
    // Loopback connection lifetime is independent of the upstream hop.
    delete response.headers.connection;
    delete response.headers['keep-alive'];
  });
  proxy.on('proxyReqWs', trackRequest);
  proxy.on('open', trackSocket);
  const forward = (
    request: IncomingMessage,
    upgraded: boolean,
    send: (
      options: ServerOptions,
      onError: (error: Error) => void,
      transport?: Awaited<ReturnType<typeof resolveConfiguredHomeTransportForUrl>>,
    ) => void,
    destroy: (error: Error) => void,
  ) => {
    const destination = target;
    if (destination.protocol !== 'https:') {
      // A plain Home's existing HTTP agent clears its identity answer when the upstream socket closes.
      const agent = upgraded || isPublishedIrohOrigin(origin) ? undefined : getDirectHttpAgents().httpAgent;
      send({ target: destination.href, agent }, destroy);
      return;
    }
    void resolveConfiguredHomeTransportForUrl(destination.href, undefined, process.env, true).then(transport => {
      if (target !== destination || request.socket.destroyed) return;
      const route = transport ?? resolveHomeTransportForUrl({ targetUrl: destination, env: process.env });
      const agent = upgraded && !('managed' in route) ? route.socketAgent : route.axios.httpsAgent;
      const onError = (error: Error) => {
        const refusal = transport && !('managed' in transport) ? readProtectedHomeConnectionFailure(error) : undefined;
        destroy(refusal && refusal.reason !== 'handshake_closed' ? refusal : error);
      };
      send({ target: destination.href, agent }, onError, transport);
    }).catch(destroy);
  };
  let admission: ReturnType<typeof openHomeCarrierAdmission> | undefined;
  // Everyone on the computer can reach a loopback port; only this process may use its Home connection.
  const admits = (request: IncomingMessage) => {
    const admitted = admission?.admit(request.headers[HOME_CARRIER_ADMISSION_HEADER]);
    delete request.headers[HOME_CARRIER_ADMISSION_HEADER];
    return admitted;
  };
  const server = createServer((request: CarrierRequest, response) => {
    const admitted = admits(request);
    if (!admitted) {
      response.writeHead(403, { connection: 'close' }).end();
      return;
    }
    const destroy = (error: Error) => {
      if (!response.headersSent) admitted.reportFailure?.(error);
      response.destroy();
    };
    forward(request, false, (options, onError, transport) => {
      if (transport && 'managed' in transport) {
        request[managedFailure] = upstream => {
          const failure = transport.readFailure(upstream.statusCode ?? 0, name => upstream.headers[name]);
          delete upstream.headers[HOME_HTTPS_LOCAL_FAILURE_HEADER];
          if (failure) destroy(failure);
        };
      }
      proxy.web(request, response, options, onError);
    }, destroy);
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
    const destroy = () => { socket.destroy(); };
    forward(request, true, (options, onError) => proxy.ws(request, socket, head, options, onError), destroy);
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
  admission = openHomeCarrierAdmission(origin, () => target.href);
  return {
    origin,
    setVerifiedUpstream(upstream: string) {
      const replacement = new URL(upstream);
      if (target.href === replacement.href) return;
      // Clear idle sockets for the retired lease while it is still the registered upstream.
      disconnect();
      target = replacement;
    },
    async release() {
      const closed = new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      disconnect();
      admission?.close();
      await closed;
    },
  };
}
