import { afterEach, describe, expect, it } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { createServer, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { connect as connectTcp, type Socket } from 'node:net';
import { join, resolve } from 'node:path';

import { io as socketIo, type Socket as SocketIoClient } from 'socket.io-client';
import tweetnacl from 'tweetnacl';

import {
  FeaturesResponseSchema,
  PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT,
  readServerEnabledBit,
  type PeerTcpTunnelRelayEnvelope,
} from '@happier-dev/protocol';
import { DaemonLocalServicePreviewOpenOrCreateResponseV1Schema } from '@happier-dev/protocol/local/services/preview/v1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { createTestAuth } from '../../src/testkit/auth';
import { seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { fetchJson } from '../../src/testkit/http';
import { fetchMachineIdentities } from '../../src/testkit/machineIdentity';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { withWorkspaceSourceRuntime } from '../../src/testkit/process/tsxImportHook';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';
import { createTestAccountMachineRpcClient } from '../../src/testkit/syntheticAgent/rpcClient';
import { waitFor } from '../../src/testkit/timing';
import { waitForDaemonMachineId } from '../../src/testkit/uiE2e/daemonMachineId';

const run = createRunDirs({ runLabel: 'core' });

type PreviewApp = Readonly<{
  baseUrl: string;
  port: number;
  requests: string[];
  upgrades: string[];
  stop: () => Promise<void>;
}>;

function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}

function writePreviewResponse(req: IncomingMessage, res: ServerResponse, requests: string[]): void {
  const url = req.url ?? '/';
  requests.push(url);
  const body = JSON.stringify({
    ok: true,
    url,
    marker: 'live-preview-http-through-pms',
  });
  res.writeHead(200, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body),
    'x-live-preview-path': url,
  });
  res.end(body);
}

function webSocketAcceptKey(key: string): string {
  return createHash('sha1')
    .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest('base64');
}

async function startPreviewApp(port: number): Promise<PreviewApp> {
  const requests: string[] = [];
  const upgrades: string[] = [];
  const server: Server = createServer((req, res) => writePreviewResponse(req, res, requests));
  server.on('upgrade', (req, socket) => {
    const url = req.url ?? '/';
    upgrades.push(url);
    const requestedProtocol = Array.isArray(req.headers['sec-websocket-protocol'])
      ? req.headers['sec-websocket-protocol'][0]
      : req.headers['sec-websocket-protocol'];
    const key = Array.isArray(req.headers['sec-websocket-key'])
      ? req.headers['sec-websocket-key'][0]
      : req.headers['sec-websocket-key'];
    const protocolLine = requestedProtocol ? `Sec-WebSocket-Protocol: ${requestedProtocol}\r\n` : '';
    const acceptLine = key ? `Sec-WebSocket-Accept: ${webSocketAcceptKey(key)}\r\n` : '';
    socket.write([
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      acceptLine.trimEnd(),
      protocolLine.trimEnd(),
      '',
      '',
    ].filter((line) => line.length > 0).join('\r\n') + '\r\n\r\n');
    socket.end();
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    port,
    requests,
    upgrades,
    stop: async () => {
      await new Promise<void>((resolveClose, rejectClose) => {
        server.close((error) => {
          if (error) {
            rejectClose(error);
            return;
          }
          resolveClose();
        });
      });
    },
  };
}

type LocalServicesInventorySnapshotResponse = Readonly<{
  ok?: boolean;
  snapshot?: {
    entries?: readonly unknown[];
  };
}>;
type PreviewResponse = Readonly<{ status: number; body: string; cookie?: string; path?: string }>;

/** Sent to this computer with the preview's own Host, so the test needs no name service for `*.localhost`. */
async function requestPreview(url: URL, path: string, cookie?: string): Promise<Readonly<{ status: number; headers: IncomingHttpHeaders; body: string }>> {
  return await new Promise((resolveResponse, rejectResponse) => {
    const request = httpRequest({
      host: '127.0.0.1', port: url.port, path, headers: { host: url.host, ...(cookie ? { cookie } : {}) }, timeout: 15_000,
    }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => { body += chunk; });
      response.on('end', () => resolveResponse({ status: response.statusCode ?? 0, headers: response.headers, body }));
      response.on('error', rejectResponse);
    });
    request.on('timeout', () => request.destroy(new Error(`No answer from ${url.host}`)));
    request.on('error', rejectResponse);
    request.end();
  });
}

/** The access URL works once; while the computer's tunnel is still starting, the page itself is asked for again. */
async function openPreview(accessUrl: URL, previous: PreviewResponse | null): Promise<PreviewResponse> {
  if (previous?.cookie && previous.path) {
    const { status, body } = await requestPreview(accessUrl, previous.path, previous.cookie);
    return { ...previous, status, body };
  }
  const first = await requestPreview(accessUrl, `${accessUrl.pathname}${accessUrl.search}`);
  const cookie = first.headers['set-cookie']?.[0]?.split(';')[0];
  const location = first.headers.location;
  if (first.status !== 303 || !cookie || !location) return { status: first.status, body: first.body };
  const target = new URL(location, accessUrl);
  const path = `${target.pathname}${target.search}`;
  const { status, body } = await requestPreview(accessUrl, path, cookie);
  return { status, body, cookie, path };
}

function summarizeRelayEvents(events: readonly PeerTcpTunnelRelayEnvelope[]): unknown {
  return {
    count: events.length,
    last: events.slice(-12).map((event) => {
      if (event.v === 1) {
        return {
          v: 1,
          sender: event.sender.kind,
          recipient: event.recipient.kind,
          kind: event.frame.kind,
          reasonCode: event.frame.kind === 'abort' || event.frame.kind === 'close'
            ? event.frame.reasonCode
            : undefined,
        };
      }
      return {
        v: 2,
        sender: event.sender.kind,
        recipient: event.recipient.kind,
        encoding: event.encoding,
        frameBytes: event.frame.length,
      };
    }),
  };
}

async function readRawHttpResponse(socket: Socket): Promise<string> {
  return await new Promise<string>((resolveRead, rejectRead) => {
    let buffer = '';
    const timer = setTimeout(() => {
      cleanup();
      rejectRead(new Error(`Timed out waiting for raw HTTP response; partial=${JSON.stringify(buffer)}`));
    }, 20_000);

    const cleanup = () => {
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('end', onEnd);
    };
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      if (buffer.includes('\r\n\r\n')) {
        cleanup();
        resolveRead(buffer);
      }
    };
    const onError = (error: Error) => {
      cleanup();
      rejectRead(error);
    };
    const onEnd = () => {
      cleanup();
      resolveRead(buffer);
    };

    socket.on('data', onData);
    socket.on('error', onError);
    socket.on('end', onEnd);
  });
}

async function requestRawWebSocketUpgrade(params: {
  previewUrl: URL;
  pathAndSearch: string;
  protocol: string;
  cookie?: string;
}): Promise<string> {
  const socket = connectTcp({ host: '127.0.0.1', port: Number(params.previewUrl.port) });
  try {
    await new Promise<void>((resolveConnect, rejectConnect) => {
      socket.once('connect', resolveConnect);
      socket.once('error', rejectConnect);
    });
    socket.write([
      `GET ${params.pathAndSearch} HTTP/1.1`,
      `Host: ${params.previewUrl.host}`,
      'Upgrade: websocket',
      'Connection: Upgrade',
      'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
      'Sec-WebSocket-Version: 13',
      `Sec-WebSocket-Protocol: ${params.protocol}`,
      ...(params.cookie ? [`Cookie: ${params.cookie}`] : []),
      '',
      '',
    ].join('\r\n'));
    return await readRawHttpResponse(socket);
  } finally {
    socket.destroy();
  }
}

describe('core e2e: local service preview over production PMS relay', () => {
  let server: StartedServer | null = null;
  let daemon: StartedDaemon | null = null;
  let previewApp: PreviewApp | null = null;
  let relayProbeSocket: SocketIoClient | null = null;

  afterEach(async () => {
    relayProbeSocket?.close();
    relayProbeSocket = null;
    await daemon?.stop().catch(() => {});
    daemon = null;
    await server?.stop().catch(() => {});
    server = null;
    await previewApp?.stop().catch(() => {});
    previewApp = null;
  });

  it('proxies live HTTP and Vite-shaped WebSocket traffic through the daemon PMS opener', async () => {
    const testDir = run.testDir(`local-service-preview-live-pms-${randomUUID()}`);
    const daemonHomeDir = resolve(join(testDir, 'daemon-home'));
    await mkdir(daemonHomeDir, { recursive: true });

    const previewPort = await reserveAvailablePort();
    previewApp = await startPreviewApp(previewPort);

    const keyPair = tweetnacl.sign.keyPair();
    server = await startServerLight({
      testDir,
      dbProvider: 'sqlite',
      extraEnv: {
        HANDY_MASTER_SECRET: `preview-e2e-${randomUUID()}`,
        HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__ENABLED: '1',
        HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN: 'preview.localhost',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
        HAPPIER_FEATURE_MACHINES_TUNNEL_SERVER_ROUTED__ENABLED: '1',
        HAPPIER_FEATURE_MACHINES_TUNNEL_ALLOWED_PORTS: String(previewPort),
        HAPPIER_FEATURE_MACHINES_TUNNEL_SERVER_ROUTED__SUPPORTED_ENCODINGS: 'binary_frame_v2',
        HAPPIER_FEATURE_MACHINES_TUNNEL_SERVER_ROUTED__PREFERRED_ENCODING: 'binary_frame_v2',
        HAPPIER_FEATURE_MACHINES_TUNNEL_SERVER_ROUTED__MAX_BYTES: `${8 * 1024 * 1024}`,
        HAPPIER_FEATURE_MACHINES_TUNNEL_SERVER_ROUTED__MAX_FRAME_BYTES: `${64 * 1024}`,
        HAPPIER_FEATURE_MACHINES_TUNNEL_SERVER_ROUTED__MAX_RAW_PAYLOAD_BYTES: `${64 * 1024}`,
        HAPPIER_FEATURE_MACHINES_TUNNEL_SERVER_ROUTED__MAX_FRAMED_MESSAGE_BYTES: `${128 * 1024}`,
        HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_KEY_ID: 'preview-e2e-grant-key',
        HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_PRIVATE_KEY: toBase64Url(keyPair.secretKey),
        HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_PUBLIC_KEY: toBase64Url(keyPair.publicKey),
        HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_EXPIRES_AT: String(Date.now() + 60 * 60 * 1000),
      },
    });

    const auth = await createTestAuth(server.baseUrl);
    const featuresResponse = await fetchJson<unknown>(`${server.baseUrl}/v1/features`, { timeoutMs: 20_000 });
    const features = FeaturesResponseSchema.parse(featuresResponse.data);
    expect(readServerEnabledBit(features, 'localServices.preview')).toBe(true);
    expect(readServerEnabledBit(features, 'machines.tunnel.serverRouted')).toBe(true);
    expect(features.capabilities.machines.tunnel.directPeer.allowedPorts).toContain(previewPort);
    expect(features.capabilities.machines.peerMediation.grantSigningKeys.length).toBeGreaterThan(0);

    const relayEvents: PeerTcpTunnelRelayEnvelope[] = [];
    relayProbeSocket = socketIo(server.baseUrl, {
      path: '/v1/updates/',
      auth: { token: auth.token, clientType: 'user-scoped' },
      transports: ['websocket'],
      reconnection: false,
      autoConnect: false,
    });
    relayProbeSocket.on(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, (payload: PeerTcpTunnelRelayEnvelope) => {
      relayEvents.push(payload);
    });
    relayProbeSocket.connect();
    await waitFor(() => relayProbeSocket?.connected === true, {
      timeoutMs: 20_000,
      context: 'user relay probe socket connected before preview data-plane request',
    });

    const seeded = await seedCliAuthForTestAccount({
      cliHome: daemonHomeDir,
      serverUrl: server.baseUrl,
      auth,
      mode: 'tokenOnly',
    });

    daemon = await startTestDaemon({
      testDir,
      happyHomeDir: daemonHomeDir,
      env: {
        ...process.env,
        CI: '1',
        HAPPIER_VARIANT: 'dev',
        HAPPIER_DISABLE_CAFFEINATE: '1',
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
        HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1',
        NODE_OPTIONS: withWorkspaceSourceRuntime(process.env).NODE_OPTIONS,
        HAPPIER_E2E_CLI_SNAPSHOT_NODE_MODULES_MODE: 'symlink',
        HAPPIER_HOME_DIR: daemonHomeDir,
        HAPPIER_SERVER_URL: server.baseUrl,
        HAPPIER_WEBAPP_URL: server.baseUrl,
      },
      startupTimeoutMs: 300_000,
      requireMachineControlReady: true,
    });
    const controlToken = (daemon.state as { controlToken?: string }).controlToken;

    let detectedInventoryEntry: unknown = null;
    await waitFor(async () => {
      const inventory = await daemonControlPostJson<LocalServicesInventorySnapshotResponse>({
        port: daemon!.state.httpPort,
        path: '/local-services/inventory/refresh',
        controlToken,
        timeoutMs: 60_000,
      });
      if (inventory.status !== 200 || inventory.data.ok !== true) return false;
      const entries = Array.isArray(inventory.data.snapshot?.entries)
        ? inventory.data.snapshot.entries
        : [];
      detectedInventoryEntry = entries.find((entry) => {
        const row = entry as { port?: unknown };
        return Number(row.port) === previewPort;
      }) ?? null;
      return detectedInventoryEntry !== null;
    }, {
      timeoutMs: 120_000,
      intervalMs: 1_000,
      context: 'daemon local-services inventory detects the live preview app',
    });
    expect(detectedInventoryEntry).toMatchObject({
      port: previewPort,
      state: 'listening',
    });

    const machineId = await waitForDaemonMachineId({
      cliHomeDir: daemonHomeDir,
      timeoutMs: 120_000,
    });
    await waitFor(async () => {
      const machines = await fetchMachineIdentities({ baseUrl: server!.baseUrl, token: auth.token });
      const machine = machines.find((row) => row.id === machineId);
      return machine?.active === true;
    }, {
      timeoutMs: 120_000,
      intervalMs: 250,
      context: 'daemon machine active on server before preview relay',
    });

    // Opened the way the App opens it, so the computer and the Home both know the preview.
    const rpc = createTestAccountMachineRpcClient({ token: seeded.token, serverUrl: server.baseUrl });
    const opened = await rpc.call(`${machineId}:${RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_OPEN_OR_CREATE}`, {
      machineId,
      inventoryEntryId: (detectedInventoryEntry as unknown as { id: string }).id,
      initialPath: { pathname: '/dashboard', search: '?from=initial' },
    }, 60_000);
    if (!opened.ok) throw new Error(`The preview did not open: ${JSON.stringify(opened)}`);
    const { preview } = DaemonLocalServicePreviewOpenOrCreateResponseV1Schema.parse(opened.result);
    if (!preview.accessUrl) throw new Error(`Missing preview access URL: ${JSON.stringify(preview)}`);

    const previewUrl = new URL(preview.accessUrl);
    const httpResponse: { current: PreviewResponse | null } = { current: null };
    try {
      await waitFor(async () => {
        httpResponse.current = await openPreview(previewUrl, httpResponse.current);
        return httpResponse.current.status === 200
          && httpResponse.current.body.includes('live-preview-http-through-pms');
      }, {
        timeoutMs: 60_000,
        intervalMs: 250,
        context: 'preview HTTP data-plane through daemon PMS relay',
      });
    } catch (error) {
      throw new Error([
        error instanceof Error ? error.message : String(error),
        `lastHttpStatus=${httpResponse.current?.status ?? 'none'}`,
        `lastHttpBody=${httpResponse.current?.body ?? ''}`,
        `previewRequests=${JSON.stringify(previewApp.requests)}`,
        `relayEvents=${JSON.stringify(summarizeRelayEvents(relayEvents))}`,
      ].join(' | '));
    }
    expect(httpResponse.current?.status).toBe(200);
    expect(JSON.parse(httpResponse.current?.body ?? '')).toMatchObject({
      ok: true,
      marker: 'live-preview-http-through-pms',
      url: '/dashboard?from=initial',
    });

    await waitFor(() => previewApp!.requests.includes('/dashboard?from=initial'), {
      timeoutMs: 20_000,
      context: 'local preview HTTP request through daemon PMS relay',
    });

    // S-1 (lane C1): live, cross-process proof that a public/private preview URL cannot splice a
    // second HTTP request into the traffic delivered to the user's own localhost service.
    //
    // The payload is PERCENT-ENCODED on the wire on purpose: Fastify's router decodes `%0d%0a`
    // into a real CRLF before any handler sees it, and the preview proxy then hand-writes an
    // HTTP/1.1 request line onto the tunnel. This asserts against the REAL upstream app, so it
    // fails if the guard is absent anywhere along router -> route -> adapter -> relay -> socket.
    // The private preview is used because it reaches the identical sink over plain HTTP and its
    // required session access level is only `view`.
    const smuggledCookie = httpResponse.current?.cookie;
    if (!smuggledCookie) {
      throw new Error('Missing preview cookie for the CRLF smuggling probe');
    }
    const requestsBeforeSmugglingProbe = previewApp.requests.length;
    const smugglingResponse = await requestPreview(previewUrl,
      '/foo%0d%0aX-Injected:%20yes%0d%0a%0d%0aGET%20/admin%20HTTP/1.1', smuggledCookie);
    for (const [name, value] of Object.entries(smugglingResponse.headers)) {
      expect(`${name}: ${String(value)}`).not.toMatch(/[\r\n]/u);
    }

    await waitFor(() => previewApp!.requests.length > requestsBeforeSmugglingProbe, {
      timeoutMs: 20_000,
      context: 'CRLF smuggling probe reaches the upstream preview app',
    });
    const smugglingProbeRequests = previewApp.requests.slice(requestsBeforeSmugglingProbe);
    // Exactly ONE upstream request, and no second `GET /admin` spliced in behind it.
    expect(smugglingProbeRequests).toHaveLength(1);
    expect(smugglingProbeRequests[0]).not.toContain('\r');
    expect(smugglingProbeRequests[0]).not.toContain('\n');
    expect(previewApp.requests.some((entry) => entry.startsWith('/admin'))).toBe(false);

    const previewCookie = httpResponse.current?.cookie;
    if (!previewCookie) {
      throw new Error('Missing preview cookie from HTTP data-plane exchange');
    }
    const rawUpgradeResponse = await requestRawWebSocketUpgrade({
      previewUrl,
      pathAndSearch: '/@vite/client?hmr=1',
      protocol: 'vite-hmr',
      cookie: previewCookie,
    });

    expect(rawUpgradeResponse).toContain('HTTP/1.1 101 Switching Protocols');
    expect(rawUpgradeResponse.toLowerCase()).toContain('sec-websocket-protocol: vite-hmr');
    const hasExpectedUpgrade = () => previewApp!.upgrades.some((entry) => {
      const parsed = new URL(entry, previewApp!.baseUrl);
      return parsed.pathname === '/@vite/client'
        && parsed.searchParams.get('hmr') === '1'
        && !parsed.searchParams.has('previewToken');
    });
    try {
      await waitFor(hasExpectedUpgrade, {
        timeoutMs: 20_000,
        context: 'local preview WebSocket upgrade through daemon PMS relay',
      });
    } catch (error) {
      throw new Error([
        error instanceof Error ? error.message : String(error),
        `previewUpgrades=${JSON.stringify(previewApp.upgrades)}`,
        `rawUpgradeResponse=${JSON.stringify(rawUpgradeResponse)}`,
      ].join(' | '));
    }
  });
});
