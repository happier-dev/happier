import { Agent as HttpAgent } from 'node:http';
import { Agent as HttpsAgent } from 'node:https';
import type { Socket } from 'node:net';

import { SERVER_HTTP_KEEP_ALIVE_TIMEOUT_MS_V1 } from '@happier-dev/protocol/server/http/connectionLifetimeV1';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { readHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';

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
function createHttpAgentPool() {
  let direct: DirectHttpAgents | undefined;
  const proxies = new Map<string, HttpsProxyAgent<string>>();
  return {
    direct() {
      return direct ??= {
        httpAgent: new HttpAgent(clientKeepAliveAgentOptions),
        httpsAgent: new HttpsAgent(clientKeepAliveAgentOptions),
      };
    },
    proxy(url: string) {
      const existing = proxies.get(url);
      if (existing) return existing;

      // The agent logs the proxy URL in debug mode. Send credentials only in the CONNECT headers.
      const proxy = new URL(url);
      const headers: Record<string, string> = {};
      if (proxy.username || proxy.password) {
        const credentials = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
        headers['Proxy-Authorization'] = `Basic ${Buffer.from(credentials).toString('base64')}`;
        proxy.username = '';
        proxy.password = '';
      }

      const agent = new HttpsProxyAgent(proxy, { ...clientKeepAliveAgentOptions, headers });
      proxies.set(url, agent);
      return agent;
    },
  };
}

const processPool = createHttpAgentPool();

export type HostedSessionHttpTransport = ReturnType<typeof createHttpAgentPool> & { retire(): void };

/** Give a hosted Session's HTTP requests a pool that can retire with its command. */
export function createHostedSessionHttpTransport(): HostedSessionHttpTransport {
  const pool = createHttpAgentPool();
  const agents = new Set<HttpAgent>();
  let retired = false;

  function own<T extends HttpAgent>(agent: T): T {
    if (agents.has(agent)) return agent;
    agents.add(agent);
    // Account-scoped work can still be reading a response after its initiating
    // Session ends. Let that request finish and retire its socket when returned.
    agent.on('free', (socket: Socket) => {
      if (retired && Object.values(agent.freeSockets).some(sockets => sockets?.includes(socket))) socket.destroy();
    });
    return agent;
  }

  return {
    direct() {
      const pair = pool.direct();
      own(pair.httpAgent);
      own(pair.httpsAgent);
      return pair;
    },
    proxy: url => own(pool.proxy(url)),
    retire(): void {
      retired = true;
      for (const agent of agents) {
        for (const sockets of Object.values(agent.freeSockets)) {
          for (const socket of sockets ?? []) socket.destroy();
        }
      }
    },
  };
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

