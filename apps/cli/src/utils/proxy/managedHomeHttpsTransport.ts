import { Agent as HttpsAgent } from 'node:https';
import type { ClientRequest, ClientRequestArgs } from 'node:http';
import { createConnection } from 'node:net';
import type { CreateHappierSocketParams } from '@happier-dev/sync-client';
import {
  HOME_HTTPS_FORWARDED_STATUS_HEADER as statusHeader,
  HOME_HTTPS_LOCAL_ADMISSION_HEADER as admissionHeader,
  HOME_HTTPS_LOCAL_FAILURE_HEADER as failureHeader,
  type ManagedHomeHttpsBinding,
} from '@happier-dev/iroh-native/node';
import WebSocket from 'ws';

import { HomeClientCertificateUnavailableError, readHomeHttpsOrigin } from '@/server/homeClientCertificateFiles';
import { assertHomeAgentTarget, resolveConnectProxyCredentials } from './agents';
import { InvalidHomeProxyConfigurationError } from './resolveProxyForUrl';

const loadUndici = () => import('undici/index.js').then(module => module.default);

type HomeWebSocketFactory = NonNullable<CreateHappierSocketParams['websocketFactory']>;

export function readManagedHomeProxy(proxyUrl: string | undefined) {
  if (!proxyUrl) return null;
  try {
    const { proxy, authorization } = resolveConnectProxyCredentials(proxyUrl);
    return { url: proxy.href, ...(authorization ? { authorization } : {}) };
  } catch {
    throw new InvalidHomeProxyConfigurationError();
  }
}

function readForwardedRedirect(status: number | undefined, header: unknown): number | undefined {
  if (status !== 502 || typeof header !== 'string') return undefined;
  const code = Number(header);
  return [301, 302, 303, 307, 308].includes(code) ? code : undefined;
}

export function readManagedHomeHttpsFailure(code: unknown): Error | undefined {
  switch (code) {
    case 'client_certificate_required':
    case 'client_certificate_rejected':
      return new HomeClientCertificateUnavailableError('rejected');
    case 'server_certificate_untrusted':
      return Object.assign(new Error('The Home gateway certificate could not be verified.'), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' });
    case 'client_certificate_proxy_required':
      return new InvalidHomeProxyConfigurationError('Check the HTTP or HTTPS CONNECT proxy required by the managed Home.');
    case 'client_certificate_expired':
      return new HomeClientCertificateUnavailableError('expired');
    case 'client_certificate_unavailable':
    case 'client_certificate_unsupported':
      return new HomeClientCertificateUnavailableError('managed_identity_unavailable');
    default:
      return undefined;
  }
}

function withHomeResponseUrl(response: Response, url: string): Response {
  const clone = response.clone.bind(response);
  return Object.defineProperties(response, {
    url: { value: url },
    clone: { value: () => withHomeResponseUrl(clone(), url) },
  });
}

export function createManagedHomeHttpsTransport(origin: string, lease: ManagedHomeHttpsBinding, stop: () => Promise<void>) {
  let retired = false;
  const active = () => {
    if (retired) throw new HomeClientCertificateUnavailableError('managed_identity_unavailable');
  };
  const assertOrigin = (url: string | URL) => {
    active();
    if (readHomeHttpsOrigin(url) !== origin) throw new HomeClientCertificateUnavailableError('invalid_configuration');
  };
  const loopback = `http://127.0.0.1:${lease.port}`;
  // The protected native listener owns an upstream pool. Keep the public HTTPS
  // URL and Node HTTP semantics (including streaming) in Axios and ws, while
  // routing their wire requests over the private local HTTP connection.
  const httpsAgent = new HttpsAgent() as HttpsAgent & {
    addRequest(request: ClientRequest, options: ClientRequestArgs): void;
  };
  const addRequest = httpsAgent.addRequest.bind(httpsAgent);
  httpsAgent.addRequest = (request, options) => {
    try {
      active();
      assertHomeAgentTarget(origin, options.hostname ?? options.host, options.port);
    } catch (error) {
      request.destroy(error instanceof Error ? error : undefined);
      return;
    }
    request.removeHeader('cookie');
    request.setHeader(admissionHeader, lease.capability);
    request.prependOnceListener('response', response => {
      const redirected = readForwardedRedirect(response.statusCode, response.headers[statusHeader]);
      if (redirected !== undefined) response.statusCode = redirected;
      delete response.headers[statusHeader];
    });
    addRequest(request, options);
  };
  httpsAgent.createConnection = (_options, callback) => {
    const socket = createConnection(lease.port, '127.0.0.1');
    if (!callback) return socket;
    const reportFailure = () => callback(new HomeClientCertificateUnavailableError('handshake_closed'), socket);
    socket.once('error', reportFailure);
    socket.once('connect', () => {
      socket.removeListener('error', reportFailure);
      callback(null, socket);
    });
    return undefined;
  };

  const socketWebSocketFactory: HomeWebSocketFactory = (uri, protocols, options) => {
    assertOrigin(uri);
    const headers = typeof options?.headers === 'object' && options.headers !== null
      ? Object.fromEntries(Object.entries(options.headers).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
      : undefined;
    const socket = new WebSocket(uri, protocols, { headers, agent: httpsAgent, followRedirects: false });
    socket.once('unexpected-response', (request, response) => {
      const failure = response.statusCode === 502 ? readManagedHomeHttpsFailure(response.headers[failureHeader]) : undefined;
      response.resume();
      request.destroy(failure ?? new Error(`Home WebSocket request refused (HTTP ${response.statusCode ?? 502})`));
    });
    return socket;
  };

  let undici: Promise<Readonly<{ mod: Awaited<ReturnType<typeof loadUndici>>; dispatcher: import('undici/index.js').Agent }>> | undefined;
  return {
    managed: true as const,
    axios: { proxy: false as const, adapter: 'http', transport: undefined, socketPath: undefined, httpVersion: 1, httpAgent: undefined, httpsAgent },
    readFailure(status: number, header: (name: string) => unknown): Error | undefined {
      return status === 502 ? readManagedHomeHttpsFailure(header(failureHeader)) : undefined;
    },
    socketWebSocketFactory,
    async fetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
      const requestUrl = new URL(input instanceof Request ? input.url : input);
      if (requestUrl.protocol !== 'https:') throw new HomeClientCertificateUnavailableError('invalid_configuration');
      assertOrigin(requestUrl);
      const route = `${loopback}${requestUrl.pathname}${requestUrl.search}`;
      const request = input instanceof Request ? new Request(input, init) : undefined;
      const headers = new Headers(request?.headers ?? init?.headers);
      headers.delete('cookie');
      headers.set(admissionHeader, lease.capability);
      undici ??= loadUndici().then(mod => ({ mod, dispatcher: new mod.Agent() }));
      const { mod, dispatcher } = await undici;
      active();
      const signal = request?.signal ?? init?.signal;
      const body = request?.body ?? init?.body;
      const rejectRedirect = (request?.redirect ?? init?.redirect) === 'error';
      let response: Response;
      try {
        response = await mod.fetch(route, {
          ...init, method: request?.method ?? init?.method, signal, headers: Array.from(headers.entries()), body,
          ...(body ? { duplex: 'half' } : {}), credentials: 'omit', redirect: 'manual', dispatcher,
        } as Parameters<typeof mod.fetch>[1]) as unknown as Response;
      } catch {
        signal?.throwIfAborted();
        throw new HomeClientCertificateUnavailableError('handshake_closed');
      }
      const failure = response.status === 502 ? readManagedHomeHttpsFailure(response.headers.get(failureHeader)) : undefined;
      const status = readForwardedRedirect(response.status, response.headers.get(statusHeader));
      if (failure || status !== undefined || (rejectRedirect && response.status >= 300 && response.status < 400)) {
        await response.body?.cancel();
        if (failure) throw failure;
        if (rejectRedirect) throw new Error('Home request refused a redirect');
        const location = response.headers.get('location');
        return withHomeResponseUrl(new Response(null, {
          status, ...(location === null ? {} : { headers: { location } }),
        }), requestUrl.href);
      }
      // Keep the logical URL on the response and let its streaming body retain
      // the original cancellation signal. No local URL leaves the transport.
      return withHomeResponseUrl(response, requestUrl.href);
    },
    async close() {
      retired = true;
      await stop();
      if (undici) await (await undici).dispatcher.close();
      // The local agent has no idle pool. The native stop drains admitted finite
      // requests and closes upgrades, so it remains the owner of their lifetime.
    },
  };
}
