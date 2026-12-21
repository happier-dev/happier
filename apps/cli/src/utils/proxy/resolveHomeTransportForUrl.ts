import { isIP } from 'node:net';
import { satisfies } from 'semver';
import type { CreateHappierSocketParams } from '@happier-dev/sync-client';

import {
  createOriginBoundHttpsAgent, getDirectHttpAgents, getHttpRequestProxyAgent, getHttpsProxyAgent, resolveConnectProxyCredentials,
} from './agents';
import { InvalidHomeProxyConfigurationError, resolveProxyForUrl, type ProxyResolution } from './resolveProxyForUrl';
import {
  assertHomeClientCertificateValidity,
  HomeClientCertificateUnavailableError,
  readHomeHttpsOrigin,
  parseHomeClientCertificateFiles,
  readHomeClientCertificateFileRevisions,
  readHomeClientCertificateIdentity,
  readProtectedHomeConnectionFailure,
  type HomeClientCertificateFiles,
} from '@/server/homeClientCertificateFiles';
import { configuration } from '@/configuration';
import { sameFileRevision } from '@/utils/fs/sameFileRevision';

type HomeIdentity = Awaited<ReturnType<typeof readHomeClientCertificateIdentity>>;
type BoundIdentity = Readonly<{ origin: string; identity: HomeIdentity }>;

type HomeSocketFactory = NonNullable<CreateHappierSocketParams['websocketFactory']>;
type BunHomeWebSocketOptions = Readonly<{
  protocols?: string | string[];
  headers?: Record<string, string>;
  tls: Readonly<{ cert: string; key: string; rejectUnauthorized: true }>;
  proxy: Readonly<{ url: string; headers?: Record<string, string>; tls: Readonly<{ rejectUnauthorized: true }> }>;
}>;

function createBunHomeProxyWebSocket(certificate: BoundIdentity, proxyUrl: string, bunVersion: string): HomeSocketFactory {
  // Before Bun 1.4.4, target TLS options were also used to connect to an HTTPS proxy.
  if (!satisfies(bunVersion, '>=1.4.4')) {
    throw new InvalidHomeProxyConfigurationError('Protected Home sockets through CONNECT require Bun 1.4.4 or newer. Update Bun or run the CLI with Node.');
  }
  const { proxy, authorization } = resolveConnectProxyCredentials(proxyUrl);
  const targetTls = { cert: certificate.identity.cert.toString('utf8'), key: certificate.identity.key.toString('utf8'), rejectUnauthorized: true } as const;
  const proxyOptions = {
    url: proxy.href,
    ...(authorization ? { headers: { 'Proxy-Authorization': authorization } } : {}),
    tls: { rejectUnauthorized: true },
  } as const;
  // Bun extends the WebSocket constructor with per-connection TLS and proxy options.
  const NativeWebSocket = globalThis.WebSocket as unknown as new (uri: string, options: BunHomeWebSocketOptions) => WebSocket;
  return (uri, protocols, options) => {
    if (new URL(uri).protocol !== 'wss:' || readHomeHttpsOrigin(uri) !== certificate.origin) {
      throw new HomeClientCertificateUnavailableError('invalid_configuration');
    }
    assertHomeClientCertificateValidity(certificate.identity);
    const suppliedHeaders = options?.headers;
    const headers = typeof suppliedHeaders === 'object' && suppliedHeaders !== null
      ? Object.fromEntries(Object.entries(suppliedHeaders).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
      : undefined;
    return new NativeWebSocket(uri, { protocols, headers, tls: targetTls, proxy: proxyOptions });
  };
}

const loadUndici = () => import('undici/index.js').then(module => module.default);

function readHomeProxyUrl(resolution: ProxyResolution, protectedHome: boolean): string | undefined {
  if (resolution.mode === 'proxy') return resolution.proxyUrl;
  if (protectedHome && resolution.mode === 'none' && resolution.invalidProxyConfiguration) {
    throw new InvalidHomeProxyConfigurationError();
  }
  return undefined;
}

let activeCertificate: {
  association: unknown;
  identity: Promise<HomeIdentity>;
  revisions: ReturnType<typeof readHomeClientCertificateFileRevisions>;
  routes: Map<string | undefined, ReturnType<typeof resolveHomeTransportForUrl>>;
} | undefined;

function hasScopedHomeCertificateFiles(targetUrl: string): boolean {
  const association = configuration.homeClientCertificate;
  if (association === undefined) return false;
  const targetOrigin = readHomeHttpsOrigin(targetUrl);
  if (!targetOrigin) return false;
  const declaredOrigin = association && typeof association === 'object' && 'origin' in association
    && typeof association.origin === 'string' && readHomeHttpsOrigin(association.origin) === association.origin
    ? association.origin : readHomeHttpsOrigin(configuration.apiServerUrl);
  return declaredOrigin === targetOrigin;
}

export function hasConfiguredHomeCertificateForUrl(targetUrl: string): boolean {
  return hasScopedHomeCertificateFiles(targetUrl);
}

export function assertManagedClientCertificateAvailable(
  targetUrl: string,
  scope: 'home' | 'accountService' = 'home',
): void {
  const installed = configuration.organizationPolicy;
  if (installed.status !== 'loaded' || installed.policy.schemaVersion !== 4) return;
  const endpoint = installed.policy[scope];
  if (!endpoint?.clientCertificate?.locked) return;
  const origin = readHomeHttpsOrigin(targetUrl);
  if (origin && readHomeHttpsOrigin(endpoint.url) === origin) {
    // The CLI has no native identity grant for this reference. A file binding cannot satisfy it.
    throw new HomeClientCertificateUnavailableError('managed_identity_unavailable');
  }
}

export async function resolveConfiguredHomeTransportForUrl(
  targetUrl: string,
  signal?: AbortSignal,
  env = process.env,
  recheckFiles = false,
) {
  assertManagedClientCertificateAvailable(targetUrl);
  const association = configuration.homeClientCertificate;
  if (association === undefined) {
    if (activeCertificate) retireCertificateRoutes(activeCertificate.routes);
    activeCertificate = undefined;
  }
  if (!hasConfiguredHomeCertificateForUrl(targetUrl)) return undefined;
  const files = parseHomeClientCertificateFiles(association);
  if (!files) return undefined;
  let held = activeCertificate?.association === association ? activeCertificate : undefined;
  let revisions: ReturnType<typeof readHomeClientCertificateFileRevisions> | undefined;
  if (held && recheckFiles) {
    revisions = readHomeClientCertificateFileRevisions(files);
    const [previous, current] = await Promise.all([held.revisions, revisions]);
    signal?.throwIfAborted();
    if (activeCertificate !== held) return resolveConfiguredHomeTransportForUrl(targetUrl, signal, env);
    if (previous.some((value, index) => {
      const observed = current[index];
      return !value || !observed || !sameFileRevision(value, observed);
    })) held = undefined;
  }
  if (!held) {
    const previous = activeCertificate;
    const observedRevisions = revisions ?? readHomeClientCertificateFileRevisions(files);
    held = activeCertificate = {
      association,
      // Sample before reading so a replacement cannot label old PEM bytes with new file revisions.
      identity: observedRevisions.then(() => readHomeClientCertificateIdentity(files)),
      revisions: observedRevisions,
      routes: new Map(),
    };
    if (previous) retireCertificateRoutes(previous.routes);
  }
  const entry = held;
  try {
    const identity = await entry.identity;
    signal?.throwIfAborted();
    assertHomeClientCertificateValidity(identity);
    const target = new URL(targetUrl);
    if (target.protocol === 'wss:') target.protocol = 'https:';
    const resolution = resolveProxyForUrl({ targetUrl: target.href, env });
    const route = readHomeProxyUrl(resolution, true);
    let transport = entry.routes.get(route);
    if (!transport) {
      transport = resolveHomeTransportForUrl({
        targetUrl: target,
        env,
        certificate: { origin: files.origin, identity },
        resolution,
      });
      entry.routes.set(route, transport);
    }
    return transport;
  } catch (error) {
    if (error instanceof HomeClientCertificateUnavailableError && activeCertificate === entry) {
      activeCertificate = undefined;
      retireCertificateRoutes(entry.routes);
    }
    throw error;
  }
}

export async function prepareHomeCertificateTrial(targetUrl: string, files?: HomeClientCertificateFiles) {
  assertManagedClientCertificateAvailable(targetUrl);
  if (!files || files.origin !== readHomeHttpsOrigin(targetUrl)) return undefined;
  return resolveHomeTransportForUrl({
    targetUrl,
    env: process.env,
    certificate: { origin: files.origin, identity: await readHomeClientCertificateIdentity(files) },
  });
}

export async function resolveHomeSocketTransport(targetUrl: string, env: NodeJS.ProcessEnv, signal?: AbortSignal) {
  const transport = await resolveConfiguredHomeTransportForUrl(targetUrl, signal, env, true);
  if (transport) return { agent: transport.socketAgent, pollingFetch: transport.fetch, websocketFactory: transport.socketWebSocketFactory };
  return { agent: resolveHomeTransportForUrl({ targetUrl, env }).socketAgent };
}

function retireCertificateRoutes(routes: NonNullable<typeof activeCertificate>['routes']): void {
  for (const transport of routes.values()) {
    void transport.close().catch(() => process.emitWarning('Failed to release a Home certificate connection.'));
  }
  routes.clear();
}

async function fetchWithSelectedHomeTransport(input: Parameters<typeof fetch>[0], init: RequestInit | undefined, recheckFiles: boolean) {
  const url = input instanceof Request ? input.url : String(input);
  const transport = await resolveConfiguredHomeTransportForUrl(url, init?.signal ?? undefined, process.env, recheckFiles);
  return transport ? transport.fetch(input, init) : fetch(input, init);
}

export const fetchWithConfiguredHomeTransport: typeof fetch = (input, init) => fetchWithSelectedHomeTransport(input, init, false);
export const fetchWithRecheckedHomeTransport: typeof fetch = (input, init) => fetchWithSelectedHomeTransport(input, init, true);

export function resolveHomeTransportForUrl(params: Readonly<{
  targetUrl: string | URL;
  env: NodeJS.ProcessEnv;
  certificate?: BoundIdentity;
  resolution?: ReturnType<typeof resolveProxyForUrl>;
}>) {
  const target = new URL(params.targetUrl);
  if (target.protocol === 'wss:') target.protocol = 'https:';
  if (target.protocol === 'ws:') target.protocol = 'http:';
  const certificate = params.certificate;
  if (certificate && readHomeHttpsOrigin(target) !== certificate.origin) {
    throw new HomeClientCertificateUnavailableError('invalid_configuration');
  }
  if (certificate) assertHomeClientCertificateValidity(certificate.identity);

  const resolution = params.resolution ?? resolveProxyForUrl({ targetUrl: target.href, env: params.env });
  const proxyUrl = readHomeProxyUrl(resolution, Boolean(certificate));
  const boundAgent = certificate
    ? createOriginBoundHttpsAgent(certificate.origin, certificate.identity, proxyUrl)
    : undefined;
  const targetTls = certificate
    ? { cert: certificate.identity.cert, key: certificate.identity.key, rejectUnauthorized: true }
    : undefined;

  let dispatcherPromise: Promise<import('undici/index.js').Dispatcher> | undefined;
  function resolveFetchDispatcher() {
    dispatcherPromise ??= loadUndici().then(({ Agent, Pool, ProxyAgent, buildConnector }) => {
      if (resolution.mode !== 'proxy') return new Agent({ connect: targetTls });
      const { proxy, authorization } = resolveConnectProxyCredentials(resolution.proxyUrl);
      const needsIpConnector = proxy.protocol === 'https:' && isIP(proxy.hostname.replace(/^\[|\]$/gu, '')) !== 0;
      const connectProxy = needsIpConnector ? buildConnector({}) : undefined;
      return new ProxyAgent({
        uri: proxy.href,
        ...(authorization ? { token: authorization } : {}),
        requestTls: targetTls,
        // ProxyAgent supplies the proxy host as SNI. Node rejects an IP SNI,
        // while HTTPS proxy certificate validation still requires the IP SAN.
        ...(connectProxy ? {
          clientFactory: (origin, options) => new Pool(origin, {
            ...options,
            connect: (destination, callback) => connectProxy({ ...destination, servername: undefined }, callback),
          }),
        } : {}),
      });
    });
    return dispatcherPromise;
  }

  return {
    get axios() {
      if (boundAgent) return { proxy: false as const, httpAgent: undefined, httpsAgent: boundAgent };
      const proxy = proxyUrl ? getHttpRequestProxyAgent(proxyUrl) : undefined;
      const direct = proxy ? undefined : getDirectHttpAgents();
      return { proxy: false as const, httpAgent: proxy ?? direct?.httpAgent, httpsAgent: proxy ?? direct?.httpsAgent };
    },
    get socketAgent() {
      return boundAgent ?? (proxyUrl ? getHttpsProxyAgent(proxyUrl) : undefined);
    },
    get socketWebSocketFactory() {
      const bunVersion = process.versions.bun;
      return certificate && proxyUrl && bunVersion ? createBunHomeProxyWebSocket(certificate, proxyUrl, bunVersion) : undefined;
    },
    fetch: async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const requestUrl = new URL(input instanceof Request ? input.url : input);
      if (requestUrl.origin !== target.origin || requestUrl.username || requestUrl.password) {
        throw new HomeClientCertificateUnavailableError('invalid_configuration');
      }
      if (!targetTls && resolution.mode !== 'proxy') return fetch(input, init);
      const redirect = init?.redirect === 'error' ? 'error' : 'manual';
      try {
        if (typeof process.versions.bun === 'string' && resolution.mode !== 'proxy') {
          return await fetch(input, { ...init, redirect, tls: targetTls } as RequestInit);
        }
        const undici = await loadUndici();
        const dispatcher = await resolveFetchDispatcher();
        return await undici.fetch(
          input as Parameters<typeof undici.fetch>[0],
          { ...init, redirect, dispatcher } as Parameters<typeof undici.fetch>[1],
        ) as unknown as Response;
      } catch (error) {
        throw (certificate && readProtectedHomeConnectionFailure(error)) || error;
      }
    },
    async close() {
      boundAgent?.destroy();
      if (dispatcherPromise) await (await dispatcherPromise).close();
    },
  };
}
