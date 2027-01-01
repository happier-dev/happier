import { Agent as HttpAgent } from 'node:http';
import { Agent as HttpsAgent } from 'node:https';
import { isIPv6, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';

import { SERVER_HTTP_KEEP_ALIVE_TIMEOUT_MS_V1 } from '@happier-dev/protocol/server/http/connectionLifetimeV1';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { forgetSavedHttpHomeAnswersAtOrigin } from '@/api/client/savedHttpHomeAnswer';
import { readHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { HomeClientCertificateUnavailableError, readHomeHttpsOrigin } from '@/server/homeClientCertificateFiles';

export type DirectHttpAgents = Readonly<{
  httpAgent: HttpAgent;
  httpsAgent: HttpsAgent;
}>;

// Match Node's one-second margin for retiring client sockets before the server.
const CLIENT_HTTP_FREE_SOCKET_RETIRE_BUFFER_MS = 1_000;

export function createKeepAliveAgentOptions(input: Readonly<{
  serverKeepAliveTimeoutMs: number;
  retireBufferMs?: number;
}>) {
  const { serverKeepAliveTimeoutMs, retireBufferMs = CLIENT_HTTP_FREE_SOCKET_RETIRE_BUFFER_MS } = input;
  if (!Number.isSafeInteger(serverKeepAliveTimeoutMs) || serverKeepAliveTimeoutMs < 2) {
    throw new Error('Server keep-alive timeout must be an integer of at least 2ms');
  }
  if (!Number.isSafeInteger(retireBufferMs) || retireBufferMs < 1 || retireBufferMs >= serverKeepAliveTimeoutMs) {
    throw new Error('HTTP free-socket retirement buffer must be below the server keep-alive timeout');
  }
  return {
    keepAlive: true,
    agentKeepAliveTimeoutBuffer: retireBufferMs,
    // Node's Agent timeout handler destroys a timed-out socket only while it
    // is in the free pool, so this bounds idle reuse without capping a request.
    timeout: serverKeepAliveTimeoutMs - retireBufferMs,
  };
}

export function createDirectHttpAgents(input: Readonly<{
  serverKeepAliveTimeoutMs: number;
  retireBufferMs: number;
}>): DirectHttpAgents {
  const options = createKeepAliveAgentOptions(input);
  return {
    httpAgent: new HttpAgent(options),
    httpsAgent: new HttpsAgent(options),
  };
}

// An HTTP intermediary can omit the server's Keep-Alive hint, so the client
// also retires free sockets against the known server interval.
const clientKeepAliveAgentOptions = createKeepAliveAgentOptions({
  serverKeepAliveTimeoutMs: SERVER_HTTP_KEEP_ALIVE_TIMEOUT_MS_V1,
});

export function resolveConnectProxyCredentials(url: string): Readonly<{ proxy: URL; authorization?: string }> {
  const proxy = new URL(url);
  if (!proxy.username && !proxy.password) return { proxy };
  const credentials = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
  proxy.username = '';
  proxy.password = '';
  return { proxy, authorization: `Basic ${Buffer.from(credentials).toString('base64')}` };
}

function closeFreeSockets(agent: HttpAgent, poolKey?: string): void {
  const pools = poolKey === undefined ? Object.values(agent.freeSockets) : [agent.freeSockets[poolKey]];
  for (const sockets of pools) {
    for (const socket of sockets ?? []) socket.destroy();
  }
}

type HomeAgentIdentity = Readonly<{ origin: string; cert: Buffer; key: Buffer }>;

export function assertHomeAgentTarget(origin: string, host: string | null | undefined, port: string | number | null | undefined): void {
  const domain = host && isIPv6(host) ? `[${host}]` : host;
  if (!domain || readHomeHttpsOrigin(`https://${domain}:${port || 443}`) !== origin) {
    throw new HomeClientCertificateUnavailableError('invalid_configuration');
  }
}

/** A plain http address may lead to another machine on the next connection, so a closed one makes signed requests ask again. */
function forgetHomeAnswerOnClose(socket: Duplex, host: string | null | undefined, port: string | number | null | undefined): void {
  const domain = host && isIPv6(host) ? `[${host}]` : host;
  if (domain) socket.once('close', () => forgetSavedHttpHomeAnswersAtOrigin(`http://${domain}:${port || 80}`));
}

function createHttpAgentPool(identity?: HomeAgentIdentity) {
  let direct: DirectHttpAgents | undefined;
  const proxies = new Map<string, HttpsProxyAgent<string>>();
  const tls = identity && { cert: identity.cert, key: identity.key, rejectUnauthorized: true };
  return {
    closeIdle(target: URL) {
      const secureEndpoint = target.protocol === 'https:';
      const destination = {
        host: target.hostname.replace(/^\[|\]$/gu, ''),
        port: Number(target.port) || (secureEndpoint ? 443 : 80),
        secureEndpoint,
      };
      const directAgent = secureEndpoint ? direct?.httpsAgent : direct?.httpAgent;
      for (const agent of [directAgent, ...proxies.values()]) {
        if (!agent) continue;
        closeFreeSockets(agent, agent.getName(destination));
        if (secureEndpoint) {
          // The bridge explicitly enables certificate verification, which has its own HTTPS pool key.
          const verifiedDestination = { ...destination, rejectUnauthorized: true };
          closeFreeSockets(agent, agent.getName(verifiedDestination));
        }
      }
    },
    direct() {
      if (direct) return direct;
      const httpsAgent = new HttpsAgent(clientKeepAliveAgentOptions);
      if (identity) {
        const createConnection = httpsAgent.createConnection.bind(httpsAgent);
        httpsAgent.createConnection = (options, callback) => {
          assertHomeAgentTarget(identity.origin, options.hostname ?? options.host, options.port);
          return createConnection({ ...options, ...tls }, callback);
        };
      }
      const httpAgent = new HttpAgent(clientKeepAliveAgentOptions);
      const createHttpConnection = httpAgent.createConnection.bind(httpAgent);
      httpAgent.createConnection = (options, callback) => {
        const socket = createHttpConnection(options, callback);
        if (socket) forgetHomeAnswerOnClose(socket, options.host, options.port);
        return socket;
      };
      return direct = { httpAgent, httpsAgent };
    },
    proxy(url: string) {
      const existing = proxies.get(url);
      if (existing) return existing;

      // The agent logs the proxy URL in debug mode. Send credentials only in the CONNECT headers.
      const { proxy, authorization } = resolveConnectProxyCredentials(url);
      const headers = authorization ? { 'Proxy-Authorization': authorization } : {};

      const agent = new HttpsProxyAgent(proxy, { ...clientKeepAliveAgentOptions, headers });
      if (identity) {
        // The proxy connection is already established when its CONNECT
        // request is upgraded to the Home's authenticated TLS connection.
        const connect = agent.connect.bind(agent);
        agent.connect = async (request, options) => {
          if (!options.secureEndpoint) throw new HomeClientCertificateUnavailableError('invalid_configuration');
          assertHomeAgentTarget(identity.origin, options.host, options.port);
          return await connect(request, { ...options, ...tls });
        };
      } else {
        const connect = agent.connect.bind(agent);
        agent.connect = async (request, options) => {
          const socket = await connect(request, options);
          if (!options.secureEndpoint) forgetHomeAnswerOnClose(socket, options.host, options.port);
          return socket;
        };
      }
      proxies.set(url, agent);
      return agent;
    },
  };
}

/** A selected identity owns this pool for its lifetime and only for its Home. */
export function createOriginBoundHttpsAgent(
  origin: string,
  identity: Readonly<{ cert: Buffer; key: Buffer }>,
  proxyUrl: string | undefined,
): Readonly<{ agent: HttpsAgent | HttpsProxyAgent<string>; closeIdle(): void; retire(): void }> {
  const pool = createHttpAgentPool({ origin, ...identity });
  const { own, retire } = createAgentRetirement();
  const agent = proxyUrl ? own(pool.proxy(proxyUrl)) : own(pool.direct().httpsAgent);
  return { agent, closeIdle: () => closeFreeSockets(agent), retire };
}

const processPool = createHttpAgentPool();

export type HostedSessionHttpTransport = ReturnType<typeof createHttpAgentPool> & { retire(): void };

/** Lets admitted requests finish and closes every connection as soon as it is free. */
function createAgentRetirement() {
  const agents = new Set<HttpAgent>();
  let retired = false;

  function own<T extends HttpAgent>(agent: T): T {
    if (agents.has(agent)) return agent;
    agents.add(agent);
    agent.on('free', (socket: Socket) => {
      if (retired && Object.values(agent.freeSockets).some(sockets => sockets?.includes(socket))) socket.destroy();
    });
    return agent;
  }

  return {
    own,
    retire(): void {
      retired = true;
      for (const agent of agents) closeFreeSockets(agent);
    },
  };
}

/** Give a hosted Session's HTTP requests a pool that can retire with its command. */
export function createHostedSessionHttpTransport(): HostedSessionHttpTransport {
  const pool = createHttpAgentPool();
  // Account-scoped work can still be reading a response after its initiating Session ends.
  const { own, retire } = createAgentRetirement();
  return {
    direct() {
      const pair = pool.direct();
      own(pair.httpAgent);
      own(pair.httpsAgent);
      return pair;
    },
    proxy: url => own(pool.proxy(url)),
    closeIdle: pool.closeIdle,
    retire,
  };
}

export function closeIdleHomeHttpAgentSockets(target: URL): void {
  processPool.closeIdle(target);
  readHostedSessionScope()?.httpTransport?.closeIdle(target);
}

export function getDirectHttpAgents(): DirectHttpAgents {
  return (readHostedSessionScope()?.httpTransport ?? processPool).direct();
}

export function getHttpRequestProxyAgent(proxyUrl: string): HttpsProxyAgent<string> {
  return (readHostedSessionScope()?.httpTransport ?? processPool).proxy(proxyUrl);
}

/** Account and machine Socket.IO connections have their own process-wide owner. */
export function getHttpsProxyAgent(proxyUrl: string): HttpsProxyAgent<string> {
  return processPool.proxy(proxyUrl);
}

