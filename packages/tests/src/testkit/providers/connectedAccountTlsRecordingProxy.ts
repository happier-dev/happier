import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import { createServer as createTcpServer, type Server } from 'node:net';
import { join } from 'node:path';
import { TLSSocket } from 'node:tls';
import { pathToFileURL } from 'node:url';

import {
  createEphemeralTlsServerFixture,
} from '../tls/ephemeralTlsServerFixture.mjs';
import { repoRootDir } from '../paths';

const MAX_RECORDED_REQUEST_BYTES = 512 * 1024;

export type RecordedConnectedAccountTlsRequest = Readonly<{
  connectTarget: string;
  method: string;
  path: string;
  observedAtMs: number;
  body: string;
  authorizationFingerprint: string | null;
  accountHeader: string | null;
}>;

export type ConnectedAccountTlsResponse = Readonly<{
  statusCode: number;
  body: unknown;
  headers?: Readonly<Record<string, string>>;
  rawBody?: string | Buffer;
}>;

export type ConnectedAccountTlsRecordingProxy = Readonly<{
  url: string;
  caCertPath: string;
  pinnedHttpsPort?: number;
  entries: () => readonly RecordedConnectedAccountTlsRequest[];
  connectTargets: () => readonly string[];
  holdNextRequestBodyContaining(value: string): Readonly<{
    release(): void;
    completed: Promise<void>;
  }>;
  clear(): void;
  stop(): Promise<void>;
}>;

/** Installs the same external socket fixture in a spawned Node process. */
export async function writeConnectedAccountTlsProxyPreload(
  directory: string,
  proxy: Pick<ConnectedAccountTlsRecordingProxy, 'url' | 'caCertPath' | 'pinnedHttpsPort'>,
  hosts: readonly string[],
  nativeGateway?: string,
  isolated: Readonly<{ localNetworkHost?: string; pinnedIdentityTls?: true }> = {},
): Promise<string> {
  const { localNetworkHost, pinnedIdentityTls = false } = isolated;
  if (pinnedIdentityTls && (!localNetworkHost || proxy.pinnedHttpsPort === undefined)) throw new Error('Pinned identity TLS requires a fixture network');
  const preload = join(directory, pinnedIdentityTls ? 'provider-pinned-identity-tls-preload.mjs' : 'provider-tls-preload.mjs');
  const cliPackage = pathToFileURL(join(repoRootDir(), 'apps/cli/package.json')).href;
  await writeFile(preload, `import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
const undici = createRequire(${JSON.stringify(cliPackage)})('undici/index.js');
const dispatcher = new undici.ProxyAgent({ uri: ${JSON.stringify(proxy.url)}, requestTls: { ca: await readFile(${JSON.stringify(proxy.caCertPath)}) } });
const hosts = new Set(${JSON.stringify(hosts)});
const external = input => {
  const url = typeof input === 'object' && input !== null && 'url' in input ? input.url : String(input);
  return hosts.has(new URL(url).hostname);
};
const originalUndiciFetch = undici.fetch;
const originalFetch = globalThis.fetch;
// A caller that owns a pinned dispatcher still uses its real address and TLS checks.
const useProxy = (input, init) => external(input) && !(${pinnedIdentityTls} && init?.dispatcher);
undici.fetch = (input, init) => originalUndiciFetch(input, useProxy(input, init) ? { ...init, dispatcher } : init);
globalThis.fetch = (input, init) => useProxy(input, init) ? originalUndiciFetch(input, { ...init, dispatcher }) : originalFetch(input, init);
${proxy.pinnedHttpsPort === undefined ? '' : `
// The pinned HTTP client uses the native resolver and TLS socket instead of a proxy.
import dns from 'node:dns/promises';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
const lookup = dns.lookup;
dns.lookup = (host, options) => lookup(hosts.has(host) ? '127.0.0.1' : host, options);
const request = https.request;
https.request = function (options, ...args) {
  if (options && hosts.has(options.servername)) options = { ...options, port: ${proxy.pinnedHttpsPort} };
  return Reflect.apply(request, this, [options, ...args]);
};
syncBuiltinESMExports();
`}
${!pinnedIdentityTls ? '' : `
// Keep the actual identity resolver, allowlist, TLS verification and pinned peer.
// Only the test vendor's loopback socket uses the fixture's ephemeral port.
import tls from 'node:tls';
const connectTls = tls.connect;
tls.connect = function (options, ...args) {
  if (options && hosts.has(options.servername) && options.host === '127.0.0.1') {
    options = { ...options, port: ${proxy.pinnedHttpsPort} };
  }
  return Reflect.apply(connectTls, this, [options, ...args]);
};
syncBuiltinESMExports();
`}
${localNetworkHost === undefined ? '' : `
// Contain every Node TCP client, even a caller with its own dispatcher.
import { Socket } from 'node:net';
const socketConnect = Socket.prototype.connect;
const local = new Set(['localhost', '127.0.0.1', '::1', ${JSON.stringify(localNetworkHost)}]);
Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = typeof first === 'object' && first !== null ? first.host
    : typeof first === 'number' ? args[1] : undefined;
  if (typeof host === 'string' && !local.has(host.toLowerCase())) {
    throw new Error('Fixture refuses a non-local TCP connection');
  }
  return Reflect.apply(socketConnect, this, args);
};
`}
${nativeGateway === undefined ? '' : `
import childProcess from 'node:child_process';
import { basename } from 'node:path';
import { syncBuiltinESMExports as syncProcessExports } from 'node:module';
const spawn = childProcess.spawn;
childProcess.spawn = function (command, args, options) {
  // Inject the external transport fixture after the supervisor builds the child environment.
  if ([command, ...(Array.isArray(args) ? args : [])].some(path => basename(path) === ${JSON.stringify(nativeGateway)})) {
    options = { ...options, env: { ...(options?.env ?? process.env),
      HTTPS_PROXY: ${JSON.stringify(proxy.url)}, SSL_CERT_FILE: ${JSON.stringify(proxy.caCertPath)},
      NO_PROXY: '127.0.0.1,localhost',
    } };
  }
  return Reflect.apply(spawn, this, [command, args, options]);
};
syncProcessExports();
`}
`);
  return pathToFileURL(preload).href;
}

function assert(condition: unknown, code: string): asserts condition {
  if (!condition) throw new Error(code);
}

function scalarHeader(
  value: string | readonly string[] | undefined,
): string | null {
  return typeof value === 'string' ? value : value?.[0] ?? null;
}

function authorizationFingerprint(
  value: string | readonly string[] | undefined,
): string | null {
  const header = scalarHeader(value);
  if (!header) return null;
  const bearer = /^Bearer\s+(.+)$/iu.exec(header);
  return `sha256:${createHash('sha256')
    .update(bearer?.[1] ?? header, 'utf8')
    .digest('hex')}`;
}

async function readRequestBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += bytes.length;
    assert(
      length <= MAX_RECORDED_REQUEST_BYTES,
      'connected_account_tls_observer_request_too_large',
    );
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}

export async function startConnectedAccountTlsRecordingProxy(input: Readonly<{
  additionalDnsNames?: readonly string[];
  pinnedHttpsHost?: string;
  responseForRequest?: (
    request: RecordedConnectedAccountTlsRequest,
    context: Readonly<{ wasHeld: boolean; rawBody: Buffer }>,
  ) => ConnectedAccountTlsResponse | Promise<ConnectedAccountTlsResponse>;
}> = {}): Promise<ConnectedAccountTlsRecordingProxy> {
  const tlsFixture = await createEphemeralTlsServerFixture({
    additionalDnsNames: ['chatgpt.com', ...(input.additionalDnsNames ?? [])],
  });
  const requests: RecordedConnectedAccountTlsRequest[] = [];
  const connectTargets: string[] = [];
  const holds: Array<{
    bodyValue: string;
    matched: boolean;
    release(): void;
    released: Promise<void>;
    complete(): void;
    completed: Promise<void>;
  }> = [];
  const sockets = new Set<import('node:stream').Duplex>();
  const targetsBySocket = new WeakMap<object, string>();
  const decryptedServer = createServer(async (request, response) => {
    const body = await readRequestBody(request).catch(() => Buffer.alloc(0));
    const entry: RecordedConnectedAccountTlsRequest = {
      connectTarget: targetsBySocket.get(request.socket) ?? '',
      method: request.method ?? '',
      path: request.url ?? '',
      observedAtMs: Date.now(),
      body: body.toString('utf8'),
      authorizationFingerprint:
        authorizationFingerprint(request.headers.authorization),
      accountHeader:
        scalarHeader(request.headers['chatgpt-account-id'])
        ?? scalarHeader(request.headers['x-openai-account-id'])
        ?? scalarHeader(request.headers['openai-account-id']),
    };
    requests.push(entry);
    const hold = holds.find((candidate) => (
      !candidate.matched && entry.body.includes(candidate.bodyValue)
    ));
    if (hold) {
      hold.matched = true;
      await hold.released;
    }
    const result: ConnectedAccountTlsResponse = input.responseForRequest
      ? await input.responseForRequest(entry, { wasHeld: Boolean(hold), rawBody: body })
      : {
          statusCode: hold ? 400 : 502,
          body: {
            error: {
              type: hold
                ? 'connected_account_tls_observer_held_attempt_completed'
                : 'connected_account_tls_observer_upstream_observed',
              message: 'The isolated test observer does not forward upstream.',
            },
          },
        };
    response.statusCode = result.statusCode;
    response.setHeader('content-type', 'application/json');
    for (const [name, value] of Object.entries(result.headers ?? {})) response.setHeader(name, value);
    const finished = once(response, 'finish').catch(() => {});
    response.end(result.rawBody ?? JSON.stringify(result.body));
    await finished;
    hold?.complete();
  });
  const server = createServer((_request, response) => {
    response.statusCode = 400;
    response.end('CONNECT required');
  });
  let pinnedHttpsServer: Server | undefined;
  let stopPromise: Promise<void> | null = null;
  const stopProxy = (): Promise<void> => {
    stopPromise ??= (async () => {
      for (const hold of holds) hold.release();
      const closed = Promise.all([server, pinnedHttpsServer].map(listener => listener?.listening
        ? new Promise<void>((resolveClosed) => listener.close(() => resolveClosed()))
        : Promise.resolve()));
      for (const socket of sockets) socket.destroy();
      try {
        await closed;
      } finally {
        await tlsFixture.cleanup();
      }
    })().catch((error) => {
      stopPromise = null;
      throw error;
    });
    return stopPromise;
  };
  const receiveTls = (socket: import('node:stream').Duplex, connectTarget: string) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    const tlsSocket = new TLSSocket(socket, {
      isServer: true,
      secureContext: tlsFixture.secureContext,
      ALPNProtocols: ['http/1.1'],
    });
    sockets.add(tlsSocket);
    targetsBySocket.set(tlsSocket, connectTarget);
    tlsSocket.once('close', () => sockets.delete(tlsSocket));
    tlsSocket.once('secure', () => decryptedServer.emit('connection', tlsSocket));
    tlsSocket.once('error', () => tlsSocket.destroy());
  };
  server.on('connect', (request, socket, head) => {
    const connectTarget = request.url ?? '';
    connectTargets.push(connectTarget);
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head.length > 0) socket.unshift(head);
    receiveTls(socket, connectTarget);
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert(
      address && typeof address === 'object',
      'connected_account_tls_observer_address_missing',
    );
    const pinnedHttpsHost = input.pinnedHttpsHost;
    if (pinnedHttpsHost) {
      pinnedHttpsServer = createTcpServer(socket => receiveTls(socket, `${pinnedHttpsHost}:443`));
      pinnedHttpsServer.listen(0, '127.0.0.1');
      await once(pinnedHttpsServer, 'listening');
    }
    const pinnedAddress = pinnedHttpsServer?.address();
    return {
      url: `http://127.0.0.1:${address.port}`,
      ...(pinnedAddress && typeof pinnedAddress === 'object' ? { pinnedHttpsPort: pinnedAddress.port } : {}),
      entries: () => requests.map((entry) => ({ ...entry })),
      connectTargets: () => [...connectTargets],
      caCertPath: tlsFixture.caCertificatePath,
      holdNextRequestBodyContaining: (bodyValue) => {
        assert(bodyValue.length > 0, 'connected_account_tls_observer_hold_value_missing');
        let release!: () => void;
        const released = new Promise<void>((resolveRelease) => {
          release = resolveRelease;
        });
        let complete!: () => void;
        const completed = new Promise<void>((resolveCompleted) => {
          complete = resolveCompleted;
        });
        holds.push({
          bodyValue,
          matched: false,
          release,
          released,
          complete,
          completed,
        });
        return { release, completed };
      },
      clear: () => {
        requests.length = 0;
        connectTargets.length = 0;
      },
      stop: stopProxy,
    };
  } catch (error) {
    await stopProxy();
    throw error;
  }
}
