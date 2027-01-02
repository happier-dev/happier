import { get as httpsGet } from 'node:https';
import { isIP } from 'node:net';
import { checkServerIdentity, type TLSSocket } from 'node:tls';
import { satisfies } from 'semver';
import type { CreateHappierSocketParams } from '@happier-dev/sync-client';
import { getOrganizationPolicyClientCertificateSelector } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';

import {
  closeIdleHomeHttpAgentSockets, createOriginBoundHttpsAgent, getDirectHttpAgents, getHttpRequestProxyAgent, getHttpsProxyAgent, resolveConnectProxyCredentials,
} from './agents';
import { InvalidHomeProxyConfigurationError, resolveProxyForUrl, type ProxyResolution } from './resolveProxyForUrl';
import { readVerifiedHomeCarrierUpstream, sendAdmittedHomeCarrierRequest } from './homeCarrierAdmission';
import { resolveManagedHomeHttpsTransport, retainManagedHomeHttpsRoute, type CertificateScope } from './resolveManagedHomeHttpsTransport';
import {
  resolveDaemonServiceLabelFromEnv, resolveDaemonStartupSourceFromEnv, resolveDaemonStartupSourceServiceManagedState,
} from '@/daemon/ownership/daemonOwnershipMetadata';
import {
  assertHomeClientCertificateValidity,
  ConfiguredHomeGatewayRefusal,
  HomeClientCertificateUnavailableError,
  readHomeHttpsOrigin,
  parseHomeClientCertificateFiles,
  readHomeClientCertificateFileRevisions,
  readHomeClientCertificateIdentity,
  readProtectedHomeConnectionFailure,
  type HomeClientCertificateFiles,
} from '@/server/homeClientCertificateFiles';
import { assertSavedHttpHomeAnswering, recordSavedHomeHttpResponse } from '@/api/client/savedHttpHomeAnswer';
import { readInvocationServerProfileId } from '@/api/client/serverHttpBaseUrl';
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
type HomeTransport = ReturnType<typeof resolveHomeTransportForUrl>;
const activeFetchRoutes = new Map<string, { key: string; transport: HomeTransport }>();

function closeTransport(transport: HomeTransport): void {
  void transport.close().catch(() => process.emitWarning('Failed to release a Home connection.'));
}

function retireHomeFetchRoute(origin: string): void {
  const route = activeFetchRoutes.get(origin);
  if (!route) return;
  activeFetchRoutes.delete(origin);
  closeTransport(route.transport);
}

function readHomeProxyUrl(resolution: ProxyResolution, protectedHome: boolean): string | undefined {
  if (resolution.mode === 'proxy') return resolution.proxyUrl;
  if (protectedHome && resolution.mode === 'none' && resolution.invalidProxyConfiguration) {
    throw new InvalidHomeProxyConfigurationError();
  }
  return undefined;
}

type CertificateRoute = {
  origin: string;
  serverId: string | undefined;
  accountServiceEndpoint: string | undefined;
  association: unknown;
  identity: Promise<HomeIdentity>;
  revisions: ReturnType<typeof readHomeClientCertificateFileRevisions>;
  route?: { key: string | undefined; transport: HomeTransport };
};

const activeCertificates = new Map<string, CertificateRoute>();
let readLastCertificate: typeof configuration.readHomeClientCertificateForUrl | undefined;

function certificateRouteKey(origin: string, serverId?: string): string {
  return serverId === undefined ? origin : `${origin}/${serverId}`;
}

function retireCertificate(key: string, entry: CertificateRoute): void {
  if (entry.route) closeTransport(entry.route.transport);
  activeCertificates.delete(key);
}

function readManagedReference(
  targetUrl: string,
  scope: CertificateScope,
  personalFiles = scope === 'home' && configuration.readHomeClientCertificateForUrl(targetUrl, readInvocationServerProfileId()) !== undefined,
): string | undefined {
  const selector = getOrganizationPolicyClientCertificateSelector(configuration.organizationPolicy, scope, targetUrl);
  return selector && (selector.locked || !personalFiles) ? selector.reference : undefined;
}

export function hasConfiguredHomeCertificateForUrl(targetUrl: string): boolean {
  return configuration.readHomeClientCertificateForUrl(targetUrl, readInvocationServerProfileId()) !== undefined
    || readManagedReference(targetUrl, 'home', false) !== undefined;
}

/** The caller already established that this response lacks the Home's own mark. */
export function readConfiguredHomeGatewayRefusal(url: string, status: number): ConfiguredHomeGatewayRefusal | undefined {
  if ((status !== 400 && status !== 401 && status !== 403) || !hasConfiguredHomeCertificateForUrl(readVerifiedHomeCarrierUpstream(url) ?? url)) return undefined;
  return new ConfiguredHomeGatewayRefusal(status);
}

function assertManagedCertificateProcessAccess(scope: CertificateScope): void {
  const startupSource = resolveDaemonStartupSourceFromEnv();
  const serviceLabel = resolveDaemonServiceLabelFromEnv();
  // A service's replacement process inherits its service label on self-restart.
  if ((startupSource === 'self-restart' && serviceLabel !== undefined)
    || resolveDaemonStartupSourceServiceManagedState(startupSource, serviceLabel)) {
    retainManagedHomeHttpsRoute(scope, () => false);
    throw new HomeClientCertificateUnavailableError('managed_identity_unavailable');
  }
}

export function assertDaemonHomeCertificateProcessAccess(targetUrl: string): void {
  if (readManagedReference(targetUrl, 'home') !== undefined) assertManagedCertificateProcessAccess('home');
}

export function prepareConfiguredManagedCertificateForUrl(
  targetUrl: string,
  scope: CertificateScope,
  options: Readonly<{ signal?: AbortSignal; env?: NodeJS.ProcessEnv; recheck?: boolean; trial?: Readonly<{ personalFiles: boolean }> }> = {},
) {
  const { signal, env = process.env, recheck = false, trial } = options;
  const reference = readManagedReference(targetUrl, scope, trial?.personalFiles);
  if (reference === undefined) return undefined;
  const origin = readHomeHttpsOrigin(targetUrl);
  if (!origin) throw new HomeClientCertificateUnavailableError('invalid_configuration');
  assertManagedCertificateProcessAccess(scope);
  let proxyUrl: string | undefined;
  try {
    proxyUrl = readHomeProxyUrl(resolveProxyForUrl({ targetUrl: origin, env }), true);
  } catch (error) {
    retainManagedHomeHttpsRoute(scope, () => false);
    throw error;
  }
  return resolveManagedHomeHttpsTransport({ scope, origin, reference, proxyUrl, recheck, signal, trial: trial ? true : undefined });
}

export async function resolveConfiguredHomeTransportForUrl(
  targetUrl: string,
  signal?: AbortSignal,
  env = process.env,
  recheckManaged = false,
) {
  const managed = prepareConfiguredManagedCertificateForUrl(targetUrl, 'home', { signal, env, recheck: recheckManaged });
  if (managed) {
    const origin = readHomeHttpsOrigin(targetUrl);
    const key = origin && certificateRouteKey(origin, readInvocationServerProfileId());
    const entry = key && activeCertificates.get(key);
    if (key && entry) retireCertificate(key, entry);
    return managed;
  }
  return resolveConfiguredCertificateFilesTransportForUrl(targetUrl, signal, env);
}

async function resolveConfiguredCertificateFilesTransportForUrl(
  targetUrl: string,
  signal?: AbortSignal,
  env = process.env,
  accountServiceEndpoint?: string,
) {
  const readCertificate = configuration.readHomeClientCertificateForUrl;
  if (readCertificate !== readLastCertificate) {
    readLastCertificate = readCertificate;
    for (const [key, entry] of activeCertificates) {
      const association = entry.accountServiceEndpoint === undefined
        ? readCertificate(entry.origin, entry.serverId)
        : readCertificate.accountServiceCertificate(entry.accountServiceEndpoint);
      if (entry.association !== association) {
        retireCertificate(key, entry);
      }
    }
  }

  const serverId = accountServiceEndpoint === undefined ? readInvocationServerProfileId() : undefined;
  const association = accountServiceEndpoint === undefined
    ? readCertificate(targetUrl, serverId)
    : readCertificate.accountServiceCertificate(accountServiceEndpoint);
  const files = parseHomeClientCertificateFiles(association);
  if (!files) return undefined;
  const { origin } = files;
  if (accountServiceEndpoint !== undefined && readHomeHttpsOrigin(targetUrl) !== origin) return undefined;
  const routeKey = accountServiceEndpoint === undefined
    ? certificateRouteKey(origin, serverId)
    : `accountService:${accountServiceEndpoint}`;
  let held = activeCertificates.get(routeKey);
  let revisions: ReturnType<typeof readHomeClientCertificateFileRevisions> | undefined;
  if (held && held.association !== association) held = undefined;
  if (held) {
    // A renewal replaces these files while Sessions run, and an open socket may outlive the old certificate.
    revisions = readHomeClientCertificateFileRevisions(files);
    const [previous, current] = await Promise.all([held.revisions, revisions]);
    signal?.throwIfAborted();
    if (activeCertificates.get(routeKey) !== held) return resolveConfiguredCertificateFilesTransportForUrl(targetUrl, signal, env, accountServiceEndpoint);
    if (previous.some((value, index) => {
      const observed = current[index];
      return !value || !observed || !sameFileRevision(value, observed);
    })) held = undefined;
  }
  if (!held) {
    const previous = activeCertificates.get(routeKey);
    if (previous) retireCertificate(routeKey, previous);
    const observedRevisions = revisions ?? readHomeClientCertificateFileRevisions(files);
    held = {
      origin,
      serverId,
      accountServiceEndpoint,
      association,
      // Sample before reading so a replacement cannot label old PEM bytes with new file revisions.
      identity: observedRevisions.then(() => readHomeClientCertificateIdentity(files)),
      revisions: observedRevisions,
    };
    activeCertificates.set(routeKey, held);
  }
  const entry = held;
  try {
    const identity = await entry.identity;
    signal?.throwIfAborted();
    if (activeCertificates.get(routeKey) !== entry) return resolveConfiguredCertificateFilesTransportForUrl(targetUrl, signal, env, accountServiceEndpoint);
    assertHomeClientCertificateValidity(identity);
    const target = new URL(targetUrl);
    if (target.protocol === 'wss:') target.protocol = 'https:';
    const resolution = resolveProxyForUrl({ targetUrl: target.href, env });
    const proxyUrl = readHomeProxyUrl(resolution, true);
    const key = resolution.mode === 'bypass' ? 'bypass' : proxyUrl;
    if (entry.route && entry.route.key === key) return entry.route.transport;
    if (entry.route) closeTransport(entry.route.transport);
    const transport = resolveHomeTransportForUrl({
      targetUrl: target,
      env,
      certificate: { origin: files.origin, identity },
      resolution,
    });
    entry.route = { key, transport };
    return transport;
  } catch (error) {
    if (error instanceof HomeClientCertificateUnavailableError && activeCertificates.get(routeKey) === entry) {
      retireCertificate(routeKey, entry);
    }
    throw error;
  }
}

export async function prepareHomeCertificateTrial(
  targetUrl: string,
  files?: HomeClientCertificateFiles,
  options: Readonly<{ savedFiles?: true }> = {},
) {
  if (!files || options.savedFiles) {
    const managed = prepareConfiguredManagedCertificateForUrl(targetUrl, 'home', {
      trial: { personalFiles: files?.origin === readHomeHttpsOrigin(targetUrl) },
    });
    if (managed) return managed;
  } else if (readManagedReference(targetUrl, 'home', true) !== undefined) {
    throw new HomeClientCertificateUnavailableError('managed_identity_unavailable');
  }
  if (!files || files.origin !== readHomeHttpsOrigin(targetUrl)) return undefined;
  return resolveHomeTransportForUrl({
    targetUrl,
    env: process.env,
    certificate: { origin: files.origin, identity: await readHomeClientCertificateIdentity(files) },
  });
}

export async function resolveHomeSocketTransport(targetUrl: string, env: NodeJS.ProcessEnv, signal?: AbortSignal, token?: string) {
  // Every Home socket sends the sign-in in its handshake.
  await assertSavedHttpHomeAnswering(targetUrl, { signal, token });
  const transport = await resolveConfiguredHomeTransportForUrl(targetUrl, signal, env, true);
  if (transport) return {
    agent: 'managed' in transport ? undefined : transport.socketAgent,
    pollingFetch: transport.fetch,
    websocketFactory: transport.socketWebSocketFactory,
  };
  return { agent: resolveHomeTransportForUrl({ targetUrl, env }).socketAgent };
}

export function closeIdleHomeConnections(targetUrl: string): void {
  for (const url of [targetUrl, readVerifiedHomeCarrierUpstream(targetUrl)]) {
    if (!url) continue;
    const target = new URL(url);
    closeIdleHomeHttpAgentSockets(target);
    activeCertificates.get(certificateRouteKey(target.origin, readInvocationServerProfileId()))?.route?.transport.closeIdle(target.origin);
    retireHomeFetchRoute(target.origin);
  }
}

async function fetchWithSelectedHomeTransport(
  input: string | URL | Request,
  init: RequestInit | undefined,
  recheckManaged: boolean,
  observation?: 'fresh' | 'initial_readiness',
) {
  const url = input instanceof Request ? input.url : String(input);
  const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
  const authorization = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)).get('authorization');
  if (authorization !== null) {
    await assertSavedHttpHomeAnswering(url, { signal, token: authorization.replace(/^Bearer /u, '') });
  }
  const response = await sendWithSelectedHomeTransport(input, init, url, signal, recheckManaged, observation);
  if (/^https?:/iu.test(url)) recordSavedHomeHttpResponse(url);
  return response;
}

async function sendWithSelectedHomeTransport(
  input: string | URL | Request,
  init: RequestInit | undefined,
  url: string,
  signal: AbortSignal | undefined,
  recheckManaged: boolean,
  observation?: 'fresh' | 'initial_readiness',
) {
  const fresh = observation !== undefined;
  const transport = await resolveConfiguredHomeTransportForUrl(url, signal, process.env, recheckManaged);
  const resolution = transport ? undefined : resolveProxyForUrl({ targetUrl: url, env: process.env });
  const origin = URL.parse(url)?.origin;
  const routeKey = resolution?.mode === 'proxy' ? resolution.proxyUrl : resolution?.mode === 'bypass' ? 'bypass' : undefined;
  let route = origin ? activeFetchRoutes.get(origin) : undefined;
  if (origin && route && route.key !== routeKey) {
    retireHomeFetchRoute(origin);
    route = undefined;
  }
  if (transport) {
    if ('managed' in transport) return transport.fetch(input, init);
    return transport.fetch(input, init, fresh);
  }
  const createTransport = () => resolveHomeTransportForUrl({
    targetUrl: url, env: process.env, resolution,
    readMissingCertificate: observation === 'initial_readiness',
  });
  if (origin && routeKey && !fresh && !route) {
    route = { key: routeKey, transport: createTransport() };
    activeFetchRoutes.set(origin, route);
  }
  const send: typeof fetch = fresh || routeKey
    ? (input, init) => (route?.transport ?? createTransport()).fetch(input, init, fresh)
    : fetch;
  return sendAdmittedHomeCarrierRequest(url, admission => {
    if (!admission) return send(input, init);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    for (const [name, value] of Object.entries(admission)) headers.set(name, value);
    // Fetch would repeat a private header at a redirect's destination. As on a protected route, the caller decides on it.
    const redirect = (init?.redirect ?? (input instanceof Request ? input.redirect : undefined)) === 'error' ? 'error' : 'manual';
    return send(input, { ...init, headers, redirect });
  });
}

export const fetchWithConfiguredHomeTransport: typeof fetch = (input, init) => fetchWithSelectedHomeTransport(input, init, false);
export const fetchWithRecheckedHomeTransport: typeof fetch = (input, init) => fetchWithSelectedHomeTransport(input, init, true);

/** A new connection must be verified even if the global Fetch pool has idle sockets from before a pause. */
export function createHomeConnectionObservationFetch(
  recheckManaged: boolean,
  options: Readonly<{ readMissingCertificateOnFirstConnection?: true }> = {},
): typeof fetch {
  // The redirect executor calls this Fetch again for each hop, even redirects back to the same URL.
  let readMissingCertificate = options.readMissingCertificateOnFirstConnection;
  return (input, init) => {
    const observation = readMissingCertificate ? 'initial_readiness' : 'fresh';
    readMissingCertificate = undefined;
    return fetchWithSelectedHomeTransport(input, init, recheckManaged, observation);
  };
}

export const fetchHomeConnectionObservation = createHomeConnectionObservationFetch(true);

/** The Account Service uses its scoped managed identity or the files on its exact saved endpoint. */
export async function resolveConfiguredAccountServiceTransportForUrl(
  targetUrl: string,
  options: Readonly<{ endpoint?: string; signal?: AbortSignal; recheck?: boolean }>,
) {
  const managed = prepareConfiguredManagedCertificateForUrl(targetUrl, 'accountService', options);
  if (managed || !options.endpoint) return managed;
  return resolveConfiguredCertificateFilesTransportForUrl(targetUrl, options.signal, process.env, options.endpoint);
}

export function createAccountServiceTransportFetch(
  options: Readonly<
    ({ endpoint: string; useHomeTransport?: false } | { useHomeTransport: true }) & { recheck?: boolean }
  >,
): typeof fetch {
  return async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const certificateOptions = { signal, recheck: options.recheck };
    if (options.useHomeTransport) {
      const managed = await prepareConfiguredManagedCertificateForUrl(url, 'accountService', certificateOptions);
      return managed ? managed.fetch(input, init) : fetchWithSelectedHomeTransport(input, init, options.recheck ?? false);
    }

    const credentials = init?.credentials ?? (input instanceof Request ? input.credentials : undefined);
    // The shared redirect executor marks a cross-origin replay as omitting credentials.
    if (credentials === 'omit') return fetch(input, init);

    const transport = await resolveConfiguredAccountServiceTransportForUrl(url, { ...certificateOptions, endpoint: options.endpoint });
    return transport ? transport.fetch(input, init) : fetch(input, init);
  };
}

function diagnoseBunMissingClientCertificate(
  url: URL, fingerprint256: string, signal: AbortSignal,
): Promise<HomeClientCertificateUnavailableError | undefined> {
  return new Promise(resolve => {
    let matchedPeer = false;
    let authorized = false;
    httpsGet(url, {
      method: 'HEAD', agent: false, signal, rejectUnauthorized: true,
      // Native Fetch already verified its peer. The diagnostic only speaks for that same certificate.
      checkServerIdentity(host, certificate) {
        const error = checkServerIdentity(host, certificate)
          ?? (certificate.fingerprint256 === fingerprint256 ? undefined : new Error('The Home TLS peer changed.'));
        matchedPeer = !error;
        return error;
      },
    }, response => {
      response.resume();
      resolve(undefined);
    }).on('socket', socket => socket.once('secureConnect', () => {
      authorized = matchedPeer && (socket as TLSSocket).authorized;
    })).on('error', error => resolve(authorized ? readProtectedHomeConnectionFailure(error, false) : undefined));
  });
}

export function resolveHomeTransportForUrl(params: Readonly<{
  targetUrl: string | URL;
  env: NodeJS.ProcessEnv;
  certificate?: BoundIdentity;
  resolution?: ReturnType<typeof resolveProxyForUrl>;
  readMissingCertificate?: boolean;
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
  const bound = certificate
    ? createOriginBoundHttpsAgent(certificate.origin, certificate.identity, proxyUrl)
    : undefined;
  const boundAgent = bound?.agent;
  const targetTls = certificate
    ? { cert: certificate.identity.cert, key: certificate.identity.key, rejectUnauthorized: true }
    : undefined;

  let dispatcherPromise: ReturnType<typeof createFetchDispatcher> | undefined;
  function createFetchDispatcher(verifiedErrors?: WeakSet<Error>) {
    return loadUndici().then(undici => {
      const { Agent, Pool, ProxyAgent, buildConnector } = undici;
      if (verifiedErrors) {
        const connect = buildConnector({});
        return { undici, dispatcher: new Agent({ connect(destination, callback) {
          connect(destination, (...result) => {
            const [error, socket] = result;
            // Undici returns a TLS socket here only after its secureConnect event.
            if (!error && (socket as TLSSocket).authorized) socket.prependListener('error', cause => verifiedErrors.add(cause));
            callback(...result);
          });
        } }) };
      }
      if (resolution.mode !== 'proxy') return { undici, dispatcher: new Agent({ connect: targetTls }) };
      const { proxy, authorization } = resolveConnectProxyCredentials(resolution.proxyUrl);
      const needsIpConnector = proxy.protocol === 'https:' && isIP(proxy.hostname.replace(/^\[|\]$/gu, '')) !== 0;
      const connectProxy = needsIpConnector ? buildConnector({}) : undefined;
      const dispatcher = new ProxyAgent({
        uri: proxy.href,
        // Home HTTP checks use the same CONNECT route as credential Axios and Socket.IO.
        proxyTunnel: true,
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
      return { undici, dispatcher };
    });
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
    fetch: async (input: string | URL | Request, init?: RequestInit, fresh = false): Promise<Response> => {
      const requestUrl = new URL(input instanceof Request ? input.url : input);
      if (requestUrl.origin !== target.origin || requestUrl.username || requestUrl.password) {
        throw new HomeClientCertificateUnavailableError('invalid_configuration');
      }
      const direct = resolution.mode !== 'proxy';
      if (!targetTls && resolution.mode === 'none' && !fresh) return fetch(input, init);
      const redirect = init?.redirect === 'error' ? 'error' : 'manual';
      const observeMissingCertificate = params.readMissingCertificate && !certificate && target.protocol === 'https:'
        && (resolution.mode === 'bypass' || (resolution.mode === 'none' && !resolution.invalidProxyConfiguration));
      const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
      const bun = typeof process.versions.bun === 'string';
      const verifiedErrors = observeMissingCertificate && !bun ? new WeakSet<Error>() : undefined;
      let verifiedBunPeer: string | undefined;
      try {
        if (bun && direct) {
          return await fetch(input, {
            ...init,
            ...(targetTls ? { redirect, tls: targetTls } : observeMissingCertificate ? {
              redirect,
              tls: {
                checkServerIdentity(host: string, peer: Parameters<typeof checkServerIdentity>[1]) {
                  const error = checkServerIdentity(host, peer);
                  if (!error) verifiedBunPeer = peer.fingerprint256;
                  return error;
                },
              },
            } : {}),
            ...(resolution.mode === 'bypass' ? { proxy: false } : {}),
            ...(fresh ? { keepalive: false } : {}),
          } as RequestInit);
        }
        // Node's native fetch can also have an environment proxy. A bypass uses an explicitly direct dispatcher.
        // Start dispatch in this continuation so a retiring route can drain the request.
        const { undici, dispatcher } = await (fresh ? createFetchDispatcher(verifiedErrors) : (dispatcherPromise ??= createFetchDispatcher()));
        try {
          // Node 22 and 24 bring an older undici, whose Fetch takes the package's dispatcher only through this wrapper.
          if (!targetTls && !bun) {
            return await fetch(input, {
              ...init, ...(!direct ? { redirect } : {}), dispatcher: new undici.Dispatcher1Wrapper(dispatcher),
            } as unknown as RequestInit);
          }
          return await undici.fetch(
            input as Parameters<typeof undici.fetch>[0],
            { ...init, redirect, dispatcher } as Parameters<typeof undici.fetch>[1],
          ) as unknown as Response;
        } finally {
          // A graceful close lets Fetch finish streaming the response on the new connection.
          if (fresh) void dispatcher.close().catch(() => process.emitWarning('Failed to release a Home observation connection.'));
        }
      } catch (error) {
        const cause = error instanceof Error ? error.cause : undefined;
        const nativeError = cause instanceof Error ? cause : error;
        const refusal = certificate ? readProtectedHomeConnectionFailure(error)
          : nativeError instanceof Error && verifiedErrors?.has(nativeError) ? readProtectedHomeConnectionFailure(nativeError, false) : undefined;
        if (refusal) throw refusal;
        const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code
          : error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        if (verifiedBunPeer && code === 'EPROTO' && signal) {
          signal.throwIfAborted();
          const diagnostic = await diagnoseBunMissingClientCertificate(requestUrl, verifiedBunPeer, signal).catch(() => undefined);
          signal.throwIfAborted();
          if (diagnostic) throw diagnostic;
        }
        throw error;
      }
    },
    closeIdle(origin: string) {
      if (target.origin === origin) bound?.closeIdle();
    },
    async close() {
      bound?.retire();
      if (dispatcherPromise) await (await dispatcherPromise).dispatcher.close();
    },
  };
}
