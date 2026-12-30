import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type RequestListener, type Server } from 'node:http';
import { createServer as createTcpServer, type AddressInfo, type Socket } from 'node:net';
import { HomeConnectionDescriptorV1Schema } from '@happier-dev/protocol';
import { createNodeIrohHomeTunnelSession, IrohError } from '@happier-dev/iroh-native/node';

import { configuration, reloadConfiguration } from '@/configuration';
import { readStoredCredentialsForServerId, updateSettings, writeCredentialsTokenOnlyForServerId } from '@/persistence';
import { createAccountSessionClientTransport } from '@/api/client/createAccountSessionClientTransport';
import { resolveServerHttpBaseUrl, resolveServerSocketIoTransports } from '@/api/client/serverHttpBaseUrl';
import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { createRequesterSessionCredentialCustody, readRequesterSessionCredentialsForChild,
  REQUESTER_SESSION_ID_ENV } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { readMcpExecutionSource } from '@/mcp/runtime/mcpExecutionSource';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { HomeClientCertificateUnavailableError } from '@/server/homeClientCertificateFiles';
import { seedTestServerProfile } from '@/testkit/serverProfiles';

import { fetchWithConfiguredHomeTransport } from '@/utils/proxy/resolveHomeTransportForUrl';
import { validateStoredAuthTokenAgainstActiveServer } from '@/auth/validateStoredAuthTokenAgainstActiveServer';

import { runWithRunnerHomeTransport, runWithTypedCommandHomeTransport } from './runWithRunnerHomeTransport';
import { createLoopbackReadinessProbe } from './createLoopbackReadinessProbe';

type NativeModule = NonNullable<Parameters<typeof createNodeIrohHomeTunnelSession>[0]['native']>;
const nativeBoundary = vi.hoisted(() => ({ current: null as NativeModule | null }));

// The addon is the OS/network boundary. Keep the default session factory,
// Home identity verification, carrier policy, and settings resolution real.
vi.mock('@happier-dev/iroh-native/node', async importOriginal => {
  const original = await importOriginal<typeof import('@happier-dev/iroh-native/node')>();
  return { ...original,
    resolveIrohNodeAddonPath: () => import.meta.filename,
    loadIrohNodeNativeAtPath: () => {
      if (!nativeBoundary.current) throw new Error('Native boundary fixture is not installed');
      return { available: true, native: nativeBoundary.current, addonPath: import.meta.filename };
    },
  };
});

const SERVER_ID = 'runner-home';
const DESCRIPTOR = HomeConnectionDescriptorV1Schema.parse({
  v: 1,
  homeServerIdentityId: 'srv_runner_home',
  canonicalServerUrl: 'https://runner-home.example.test',
  revision: 1,
  endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64) }],
});

function createNativeBoundary() {
  let route: RequestListener | undefined;
  let nextEndpoint = 0;
  let nextTunnel = 0;
  let connectionActive = true;
  let failure: IrohError | null = null;
  let reportedHomeId = DESCRIPTOR.homeServerIdentityId;
  let reportedEndpointId = 'a'.repeat(64);
  const endpoints = new Set<string>();
  const listeners = new Map<string, { server: Server; origin: string; endpointHandle: string }>();
  const unexpected = async (): Promise<never> => { throw new Error('Unexpected native operation'); };
  const closeListener = async (tunnelId: string) => {
    const listener = listeners.get(tunnelId);
    if (!listener) return;
    await new Promise<void>((resolve, reject) => {
      listener.server.close(error => error ? reject(error) : resolve());
      listener.server.closeAllConnections();
    });
    listeners.delete(tunnelId);
  };
  const native = {
    getAvailability: (): never => { throw new Error('Unexpected availability read'); },
    startHomeAcceptor: unexpected, stopHomeAcceptor: unexpected,
    getEndpointStatus: unexpected,
    getTunnelStatus: async (tunnelId) => {
      const listener = listeners.get(tunnelId);
      return listener ? { tunnelId, endpointHandle: listener.endpointHandle, runtimeOrigin: listener.origin,
        homeServerIdentityId: reportedHomeId, carrier: 'iroh', observedPath: 'direct', connectionActive,
        streamsOpened: 0, startedAtMs: 1 } : null;
    },
    startMachineAcceptor: unexpected, stopMachineAcceptor: unexpected,
    getMachineAcceptorStatus: unexpected, startMachineTunnel: unexpected,
    startMachineHttpTunnel: unexpected, stopMachineTunnel: unexpected, getMachineTunnelStatus: unexpected,
    createEndpoint: async (input) => {
      const endpointHandle = `endpoint-${++nextEndpoint}`;
      endpoints.add(endpointHandle);
      return { endpointHandle, endpointId: nextEndpoint.toString(16).padStart(64, '0'),
        relayPolicy: input.relayPolicy ?? 'automatic', relayMode: 'disabled' as const,
        capProfile: 'homeInteractive' as const, relayUrls: [] };
    },
    ensureHomeTunnel: async (input) => {
      if (failure) throw failure;
      // This substitutes the native tunnel's loopback HTTP listener only. It
      // intentionally exposes public features, not synthetic Session/RPC routes.
      const server = createServer((request, response) => {
        if (!connectionActive) { request.socket.destroy(); return; }
        if (route && request.url !== '/v1/features') { route(request, response); return; }
        if (request.url === '/v1/auth/ping') { response.writeHead(200).end(); return; }
        if (request.url !== '/v1/features') { response.writeHead(404).end(); return; }
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ features: {}, capabilities: {
          ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: DESCRIPTOR.homeServerIdentityId },
        } }));
      });
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected native fixture TCP address');
      const runtimeOrigin = `http://127.0.0.1:${address.port}`;
      const tunnelId = `tunnel-${++nextTunnel}`;
      listeners.set(tunnelId, { server, origin: runtimeOrigin, endpointHandle: input.endpointHandle });
      return { tunnelId, endpointHandle: input.endpointHandle,
        homeServerIdentityId: reportedHomeId, homeEndpointId: reportedEndpointId,
        runtimeOrigin, observedPath: 'direct' as const, carrier: 'iroh' as const, startedAtMs: 1 };
    },
    releaseHomeTunnel: closeListener,
    shutdownEndpoint: async ({ endpointHandle }) => {
      for (const [id, listener] of listeners) {
        if (listener.endpointHandle === endpointHandle) await closeListener(id);
      }
      endpoints.delete(endpointHandle);
    },
  } satisfies NativeModule;
  return { native, endpoints, listeners,
    openedTunnels: () => nextTunnel,
    serveAccountRoutes: (handler: RequestListener) => { route = handler; },
    failWith: (error: IrohError) => { failure = error; },
    disconnectHome: () => {
      connectionActive = false;
      for (const listener of listeners.values()) listener.server.closeAllConnections();
      failure = new IrohError('home_unreachable', 'Home no longer answers at the old Iroh address');
    },
    reportHomeId: (id: string) => { reportedHomeId = id; },
    reportEndpointId: (id: string) => { reportedEndpointId = id; },
    close: async () => {
      for (const id of listeners.keys()) await closeListener(id);
      endpoints.clear();
    },
  };
}

describe('runWithRunnerHomeTransport', () => {
  const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
    'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL',
    'HAPPIER_HOME_CARRIER_POLICY', 'HAPPIER_IROH_RELAY_POLICY', 'HAPPIER_IROH_RELAY_URLS']);
  let homeDir: string;
  let boundary: ReturnType<typeof createNativeBoundary>;

  beforeEach(async () => {
    homeDir = await createTempDir('happier-runner-home-');
    env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: SERVER_ID,
      HAPPIER_SERVER_URL: undefined, HAPPIER_LOCAL_SERVER_URL: undefined,
      HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined,
      HAPPIER_HOME_CARRIER_POLICY: 'automatic', HAPPIER_IROH_RELAY_POLICY: 'disabled',
      HAPPIER_IROH_RELAY_URLS: undefined });
    reloadConfiguration();
    await seedTestServerProfile({ id: SERVER_ID, homeId: DESCRIPTOR.homeServerIdentityId,
      serverUrl: DESCRIPTOR.canonicalServerUrl });
    await updateSettings(settings => ({ ...settings, activeServerId: SERVER_ID,
      servers: { ...settings.servers, [SERVER_ID]: {
        ...settings.servers![SERVER_ID], homeConnectionDescriptor: DESCRIPTOR,
      } } }));
    reloadConfiguration();
    boundary = createNativeBoundary();
    nativeBoundary.current = boundary.native;
  });

  afterEach(async () => {
    await boundary?.close();
    nativeBoundary.current = null;
    env.restore();
    reloadConfiguration();
    await removeTempDir(homeDir);
    vi.unstubAllGlobals();
  });

  describe('a command typed on a computer', () => {
    async function saveHomeAt(canonicalServerUrl: string) {
      await seedTestServerProfile({ id: SERVER_ID, homeId: DESCRIPTOR.homeServerIdentityId, serverUrl: canonicalServerUrl });
      await updateSettings(settings => ({ ...settings, activeServerId: SERVER_ID, servers: { ...settings.servers,
        [SERVER_ID]: { ...settings.servers![SERVER_ID], homeConnectionDescriptor: { ...DESCRIPTOR, canonicalServerUrl } } } }));
      reloadConfiguration();
    }
    async function listenAsHome(identity: string) {
      const requests: string[] = [];
      const server = createServer((request, response) => {
        requests.push(String(request.url));
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ features: {}, capabilities: {
          ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: identity } } }));
      });
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected a TCP address');
      return { requests, origin: `http://127.0.0.1:${address.port}`,
        close: () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }) };
    }

    it.each(['nothing', 'another Home'] as const)('uses the private connection where %s answers at the Home’s own address', async (there) => {
      const listener = await listenAsHome('srv_other_home');
      if (there === 'nothing') await listener.close();
      await saveHomeAt(listener.origin);
      try {
        const answered = await runWithTypedCommandHomeTransport(async () => {
          expect(resolveServerHttpBaseUrl()).not.toBe(listener.origin);
          const features = await (await fetchWithConfiguredHomeTransport(`${resolveServerHttpBaseUrl()}/v1/features`)).json() as {
            capabilities: { serverIdentity: { serverIdentityId: string } } };
          return features.capabilities.serverIdentity.serverIdentityId;
        });
        expect(answered).toBe(DESCRIPTOR.homeServerIdentityId);
        expect(boundary.endpoints.size).toBe(0);
        expect(resolveServerHttpBaseUrl()).toBe(listener.origin);
      } finally {
        if (there !== 'nothing') await listener.close();
      }
    });

    it('carries a typed command that reads the Account, and leaves one that only manages this computer alone', async () => {
      const listener = await listenAsHome('srv_other_home');
      await listener.close();
      await saveHomeAt(listener.origin);
      await writeCredentialsTokenOnlyForServerId(SERVER_ID, { token: 'fixture-typed-command' });
      const read: string[] = [];
      boundary.serveAccountRoutes((request, response) => {
        if (request.headers.authorization === 'Bearer fixture-typed-command') read.push(String(request.url).split('?')[0]!);
        response.writeHead(request.url === '/v1/auth/ping' ? 200 : 404, { 'content-type': 'application/json' }).end('{}');
      });
      const { dispatchCli } = await import('@/cli/dispatch');
      const type = async (...args: string[]) => {
        const output = captureStdoutJsonOutput();
        const exitCode = process.exitCode;
        try {
          await dispatchCli({ args, rawArgv: ['happier', ...args], terminalRuntime: null });
        } finally {
          process.exitCode = exitCode;
          output.restore();
        }
      };

      await type('server', 'list', '--json');
      expect(boundary.openedTunnels()).toBe(0);
      await type('machines', 'list', '--json');
      expect(read.filter(path => path.startsWith('/v1/machines'))).not.toEqual([]);
      expect(boundary.endpoints.size).toBe(0);
    }, 60_000);

    it('says that the Home did not answer when an installed Agent can’t be started because of it', async () => {
      const listener = await listenAsHome('srv_other_home');
      await listener.close();
      await saveHomeAt(listener.origin);
      await writeCredentialsTokenOnlyForServerId(SERVER_ID, { token: 'fixture-typed-command' });
      boundary.failWith(new IrohError('home_unreachable', 'Home is off'));
      const { dispatchCli } = await import('@/cli/dispatch');
      const output = captureStdoutJsonOutput<{ ok: boolean; error: { code: string } }>();
      const exitCode = process.exitCode;
      try {
        await dispatchCli({ args: ['claude', '--json'], rawArgv: ['happier', 'claude', '--json'], terminalRuntime: null });
        expect(output.json()).toMatchObject({ ok: false, error: { code: 'plugin_account_census_failed', command: 'claude' } });
      } finally {
        process.exitCode = exitCode;
        output.restore();
      }
    }, 60_000);

    it('serves other programs from the focused Home, never through the Home of the environment', async () => {
      const away = await listenAsHome('srv_other_home');
      await away.close();
      await saveHomeAt(away.origin);
      const focused = await listenAsHome('srv_focused_home');
      await seedTestServerProfile({ id: 'focused-home', homeId: 'srv_focused_home', serverUrl: focused.origin });
      await updateSettings(settings => ({ ...settings, activeServerId: 'focused-home' }));
      reloadConfiguration();
      await writeCredentialsTokenOnlyForServerId('focused-home', { token: 'fixture-focused' });
      const { dispatchCli } = await import('@/cli/dispatch');
      const { disableMcpStdioConsolePatch } = await import('@/mcp/server/mcpStdioConsolePatch');
      const ended = Object.getOwnPropertyDescriptor(process.stdin, 'readableEnded');
      const exitCode = process.exitCode;
      // The other program has already closed the stream, so the command ends after its first reads.
      Object.defineProperty(process.stdin, 'readableEnded', { configurable: true, value: true });
      try {
        await dispatchCli({ args: ['mcp', 'serve'], rawArgv: ['happier', 'mcp', 'serve'], terminalRuntime: null });
        expect(focused.requests).not.toEqual([]);
        expect(boundary.openedTunnels()).toBe(0);
      } finally {
        if (ended) Object.defineProperty(process.stdin, 'readableEnded', ended);
        else Reflect.deleteProperty(process.stdin, 'readableEnded');
        process.exitCode = exitCode;
        disableMcpStdioConsolePatch();
        await focused.close();
      }
    }, 60_000);

    it('serves other programs over the private connection until they close the stream', async () => {
      const listener = await listenAsHome('srv_other_home');
      await listener.close();
      await saveHomeAt(listener.origin);
      await writeCredentialsTokenOnlyForServerId(SERVER_ID, { token: 'fixture-typed-command' });
      const { handleMcpCommand } = await import('@/cli/commands/mcp');
      const { disableMcpStdioConsolePatch } = await import('@/mcp/server/mcpStdioConsolePatch');
      const served: string[] = [];
      try {
        await handleMcpCommand(['serve'], {
          bootstrapAccountSettingsContext: vi.fn(async () => ({ settings: {} }) as any),
          ensureMachineIdForCredentials: async () => ({ machineId: 'machine-1' }),
          connectMcpStdio: async () => {
            const features = await (await fetchWithConfiguredHomeTransport(`${resolveServerHttpBaseUrl()}/v1/features`)).json() as {
              capabilities: { serverIdentity: { serverIdentityId: string } } };
            served.push(features.capabilities.serverIdentity.serverIdentityId);
          },
        });
      } finally {
        disableMcpStdioConsolePatch();
      }
      expect(served).toEqual([DESCRIPTOR.homeServerIdentityId]);
      expect(boundary.endpoints.size).toBe(0);
    }, 60_000);

    it.each([
      { where: 'in a terminal', isTTY: true, waitingLine: true, shown: true },
      { where: 'for a program that reads the answer', isTTY: true, waitingLine: false, shown: false },
      { where: 'in a pipe', isTTY: false, waitingLine: true, shown: false },
    ])('names the Home it waits for $where: $shown', async ({ isTTY, waitingLine, shown }) => {
      const listener = await listenAsHome('srv_other_home');
      await listener.close();
      await saveHomeAt(listener.origin);
      const ensureHomeTunnel = boundary.native.ensureHomeTunnel;
      let reached = () => {};
      let answer = () => {};
      const waiting = new Promise<void>(resolve => { reached = resolve; });
      const answered = new Promise<void>(resolve => { answer = resolve; });
      vi.spyOn(boundary.native, 'ensureHomeTunnel').mockImplementation(async input => {
        reached();
        await answered;
        return await ensureHomeTunnel(input);
      });
      const terminals = [process.stdout, process.stderr].map(stream => ({ stream, isTTY: Object.getOwnPropertyDescriptor(stream, 'isTTY') }));
      for (const { stream } of terminals) Object.defineProperty(stream, 'isTTY', { configurable: true, value: isTTY });
      const written = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      const lines = () => written.mock.calls.map(([text]) => String(text)).join('').split('Connecting to').length - 1;
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const command = runWithTypedCommandHomeTransport(async () => 'done', { waitingLine });
        await waiting;
        await vi.advanceTimersByTimeAsync(1_900);
        expect(lines()).toBe(0);
        await vi.advanceTimersByTimeAsync(200);
        expect(lines()).toBe(shown ? 1 : 0);
        vi.useRealTimers();
        answer();
        expect(await command).toBe('done');
        expect(lines()).toBe(shown ? 1 : 0);
      } finally {
        vi.useRealTimers();
        answer();
        written.mockRestore();
        for (const { stream, isTTY: saved } of terminals) {
          if (saved) Object.defineProperty(stream, 'isTTY', saved);
          else Reflect.deleteProperty(stream, 'isTTY');
        }
      }
    });

    it('uses the private connection, and says what it waits for, where the own address accepts and stays silent', async () => {
      const connections = new Set<Socket>();
      const silent = createTcpServer(socket => { connections.add(socket); socket.resume().on('error', () => {}).on('close', () => connections.delete(socket)); });
      await new Promise<void>(resolve => silent.listen(0, '127.0.0.1', resolve));
      await saveHomeAt(`http://127.0.0.1:${(silent.address() as AddressInfo).port}`);
      const patience = new AbortController();
      const timeLimit = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(patience.signal);
      const terminals = [process.stdout, process.stderr].map(stream => ({ stream, isTTY: Object.getOwnPropertyDescriptor(stream, 'isTTY') }));
      for (const { stream } of terminals) Object.defineProperty(stream, 'isTTY', { configurable: true, value: true });
      const written = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      try {
        const command = runWithTypedCommandHomeTransport(async () => 'done', { waitingLine: true });
        await vi.waitFor(() => expect(connections.size).toBe(1), { timeout: 5_000 });
        await vi.waitFor(() => expect(written.mock.calls.flat().join('')).toContain('Connecting to'), { timeout: 5_000 });
        patience.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
        expect(await command).toBe('done');
        expect(boundary.openedTunnels()).toBe(1);
        await vi.waitFor(() => expect(connections.size).toBe(0));
      } finally {
        patience.abort();
        written.mockRestore();
        timeLimit.mockRestore();
        for (const { stream, isTTY } of terminals) {
          if (isTTY) Object.defineProperty(stream, 'isTTY', isTTY);
          else Reflect.deleteProperty(stream, 'isTTY');
        }
        for (const socket of connections) socket.destroy();
        await new Promise<void>(resolve => silent.close(() => resolve()));
      }
    }, 30_000);

    it('tells the person at once that the Home is off when they list Sessions', async () => {
      const listener = await listenAsHome('srv_other_home');
      await listener.close();
      await saveHomeAt(listener.origin);
      await writeCredentialsTokenOnlyForServerId(SERVER_ID, { token: 'fixture-typed-command' });
      boundary.failWith(new IrohError('home_unreachable', 'Home is off'));
      const { dispatchCli } = await import('@/cli/dispatch');
      const exitCode = process.exitCode;
      const output = captureStdoutJsonOutput<{ ok: boolean; error: { code: string } }>();
      try {
        await dispatchCli({ args: ['session', 'list', '--json'], rawArgv: ['happier', 'session', 'list', '--json'], terminalRuntime: null });
        // Not `timeout`: the command doesn't keep asking a Home that already failed to answer.
        expect(output.json()).toMatchObject({ ok: false, error: { code: 'server_unreachable' } });
      } finally {
        output.restore();
      }
      const written = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        await dispatchCli({ args: ['session', 'list'], rawArgv: ['happier', 'session', 'list'], terminalRuntime: null });
        expect(written.mock.calls.flat().join('\n')).toContain(`Home ${new URL(listener.origin).host} could not be reached`);
      } finally {
        written.mockRestore();
        process.exitCode = exitCode;
      }
    }, 150_000);

    it('ends instead of serving other programs without a connection when the Home is off', async () => {
      const listener = await listenAsHome('srv_other_home');
      await listener.close();
      await saveHomeAt(listener.origin);
      await writeCredentialsTokenOnlyForServerId(SERVER_ID, { token: 'fixture-typed-command' });
      const { runMcpServeCommand } = await import('@/cli/commands/mcp/serve');
      const { resolveMcpCommandDeps } = await import('@/cli/commands/mcp/deps');
      const { disableMcpStdioConsolePatch } = await import('@/mcp/server/mcpStdioConsolePatch');
      const connectMcpStdio = vi.fn(async () => undefined);
      const serve = async () => await runMcpServeCommand(['serve'], resolveMcpCommandDeps({
        bootstrapAccountSettingsContext: vi.fn(async () => ({ settings: {} }) as any),
        ensureMachineIdForCredentials: async () => ({ machineId: 'machine-1' }),
        connectMcpStdio,
      }));
      try {
        boundary.failWith(new IrohError('home_unreachable', 'Home is off'));
        await expect(serve()).rejects.toMatchObject({ code: 'home_unreachable' });
        // A refusal is not an outage: its own cause stays.
        boundary.failWith(new IrohError('identity_mismatch', 'Not this Home'));
        await expect(serve()).rejects.toMatchObject({ code: 'identity_mismatch' });
      } finally {
        disableMcpStdioConsolePatch();
      }
      expect(connectMcpStdio).not.toHaveBeenCalled();
      expect(boundary.endpoints.size).toBe(0);
    }, 60_000);

    it('checks the stored sign-in for the status report over the private connection', async () => {
      const listener = await listenAsHome('srv_other_home');
      await listener.close();
      await saveHomeAt(listener.origin);
      await writeCredentialsTokenOnlyForServerId(SERVER_ID, { token: 'fixture-typed-command' });
      boundary.serveAccountRoutes((request, response) => {
        const signedIn = request.headers.authorization === 'Bearer fixture-typed-command';
        response.writeHead(signedIn ? 200 : 401, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'account-a' }));
      });
      const { resolveDoctorRepairAuthContext } = await import('@/diagnostics/doctorRepair/resolveDoctorRepairAuthContext');
      for (const targetServerId of [null, SERVER_ID]) {
        const { authSignals } = await runWithTypedCommandHomeTransport(() => resolveDoctorRepairAuthContext({ targetServerId }));
        expect(authSignals.find(signal => signal.serverId === SERVER_ID)).toMatchObject({ isActive: true, credentialState: 'valid' });
      }
    }, 60_000);

    it('stays at the Home’s own address on the Home’s own computer', async () => {
      const listener = await listenAsHome(DESCRIPTOR.homeServerIdentityId);
      await saveHomeAt(listener.origin);
      try {
        expect(await runWithTypedCommandHomeTransport(async () => resolveServerHttpBaseUrl())).toBe(listener.origin);
        expect(boundary.openedTunnels()).toBe(0);
      } finally {
        await listener.close();
      }
    });

    it('still runs, and reports the outage itself, when the private connection fails too', async () => {
      const listener = await listenAsHome('srv_other_home');
      await listener.close();
      await saveHomeAt(listener.origin);
      boundary.failWith(new IrohError('home_unreachable', 'Home is off'));

      expect(await runWithTypedCommandHomeTransport(async () => resolveServerHttpBaseUrl())).toBe(listener.origin);
      expect(boundary.endpoints.size).toBe(0);
    });
  });

  it.each(['private connection', 'private connection beside an unreachable address', 'saved local address', 'native cleanup failure'] as const)(
    'approves a saved Home sign-in with a %s',
    async (scenario) => {
      const { writeFile } = await import('node:fs/promises');
      const { join } = await import('node:path');
      const { randomBytes } = await import('node:crypto');
      const { default: tweetnacl } = await import('tweetnacl');
      const { openTerminalProvisioningV3Response } = await import('@happier-dev/protocol');
      const { createAccountEncryptionCurrentnessFixture } = await import('@/testkit/backends/sessionFixtures');
      const { writeCredentialsTokenOnlyForServerId } = await import('@/persistence');
      const { captureStdoutJsonOutput } = await import('@/testkit/logger/captureOutput');
      const descriptor = scenario === 'private connection beside an unreachable address'
        ? HomeConnectionDescriptorV1Schema.parse({ ...DESCRIPTOR,
          endpoints: [{ kind: 'https', url: DESCRIPTOR.canonicalServerUrl }, ...DESCRIPTOR.endpoints] })
        : DESCRIPTOR;
      await updateSettings(settings => ({ ...settings, servers: { ...settings.servers,
        [SERVER_ID]: { ...settings.servers![SERVER_ID], homeConnectionDescriptor: descriptor } } }));
      reloadConfiguration();
      const token = 'fixture-approval-controller';
      await writeCredentialsTokenOnlyForServerId(SERVER_ID, { token });
      const requester = tweetnacl.box.keyPair();
      const publicKey = Buffer.from(requester.publicKey).toString('base64');
      const pairingSecret = randomBytes(32);
      const createdAtMs = Date.now();
      const expiresAtMs = createdAtMs + 60_000;
      const pairing = { secretB64Url: pairingSecret.toString('base64url'), createdAtMs, expiresAtMs };
      const path = join(homeDir, 'request.json');
      await writeFile(path, JSON.stringify({ publicKey, supportsTokenOnly: true, pairing }), { mode: 0o600 });

      let receivedProvisioning = false;
      const serveApproval: import('node:http').RequestListener = (request, response) => {
        response.setHeader('content-type', 'application/json');
        const features = { features: {}, capabilities: {
          ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: DESCRIPTOR.homeServerIdentityId },
        } };
        if (request.url === '/v1/features') {
          response.end(JSON.stringify(features));
          return;
        }
        if (request.headers.authorization !== `Bearer ${token}`) {
          response.writeHead(401).end('{}');
          return;
        }
        if (request.url === '/v1/features/authenticated' && scenario !== 'saved local address') {
          response.end(JSON.stringify({ ...features, homeConnectionDescriptor: descriptor }));
        } else if (request.url === '/v1/account/encryption/currentness') {
          response.end(JSON.stringify(createAccountEncryptionCurrentnessFixture({ mode: 'plain' })));
        } else if (request.url === '/v1/auth/response' && request.method === 'POST') {
          const chunks: Buffer[] = [];
          request.on('data', chunk => chunks.push(chunk));
          request.on('end', () => {
            const approval = JSON.parse(Buffer.concat(chunks).toString());
            const provisioning = openTerminalProvisioningV3Response({
              recipientSecretKey: requester.secretKey, terminalEphemeralPublicKey: requester.publicKey,
              pairingSecret, createdAtMs, expiresAtMs, nowMs: Date.now(), payload: Buffer.from(approval.response, 'base64'),
            });
            receivedProvisioning = approval.publicKey === publicKey && provisioning?.type === 'tokenOnly';
            response.end(JSON.stringify({ success: true }));
          });
        } else {
          response.writeHead(404).end('{}');
        }
      };
      const local = scenario === 'saved local address' ? createServer(serveApproval) : undefined;
      const ensureHomeTunnel = boundary.native.ensureHomeTunnel;
      const tunnel = vi.spyOn(boundary.native, 'ensureHomeTunnel').mockImplementation(async (input) => {
        const lease = await ensureHomeTunnel(input);
        const server = boundary.listeners.get(lease.tunnelId)!.server;
        server.removeAllListeners('request');
        server.on('request', serveApproval);
        return lease;
      });
      const shutdownEndpoint = boundary.native.shutdownEndpoint;
      const shutdown = scenario === 'native cleanup failure'
        ? vi.spyOn(boundary.native, 'shutdownEndpoint').mockImplementation(async (input) => {
          await shutdownEndpoint(input);
          throw new Error('Fixture reports a failed endpoint shutdown');
        })
        : undefined;
      const output = captureStdoutJsonOutput();
      const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
      const processExit = vi.spyOn(process, 'exit').mockImplementation((code): never => { throw new Error(`process.exit:${code}`); });
      try {
        if (local) {
          await new Promise<void>((resolve, reject) => {
            local.once('error', reject);
            local.listen(0, '127.0.0.1', resolve);
          });
          const address = local.address();
          if (!address || typeof address === 'string') throw new Error('Expected HTTP fixture TCP address');
          const origin = `http://127.0.0.1:${address.port}`;
          await seedTestServerProfile({ id: SERVER_ID, homeId: DESCRIPTOR.homeServerIdentityId,
            serverUrl: DESCRIPTOR.canonicalServerUrl, localServerUrl: origin, endpoints: DESCRIPTOR.endpoints });
          reloadConfiguration();
          expect(resolveServerHttpBaseUrl()).toBe(origin);
        } else {
          expect(resolveServerHttpBaseUrl()).toBe(DESCRIPTOR.canonicalServerUrl);
        }

        if (shutdown) {
          // Existing descriptor-based callers reach the approval owner even before
          // ordinary request-file approval learns to acquire its own connection.
          const { approveTerminalAuthRequest } = await import('@/auth/terminalAuthApproval');
          const { resolveCurrentCliHomeTarget } = await import('@/server/homeTarget');
          const outcome = await approveTerminalAuthRequest({
            publicKey, pairing, supportsTokenOnly: true, target: await resolveCurrentCliHomeTarget(),
          }).then(() => 'approved', () => 'failed');
          expect(receivedProvisioning).toBe(true);
          expect(outcome).toBe('approved');
          expect(stderr).toHaveBeenCalledWith(expect.anything(), 'Failed to release the Home connection after terminal approval.');
        } else {
          const { handleAuthApprove } = await import('@/cli/commands/auth/approve');
          const outcome = await handleAuthApprove([
            '--json', ...(local ? [] : ['--server', SERVER_ID]), '--public-key', publicKey, '--request-json-file', path,
          ]).then(() => 'approved', () => 'failed');
          expect(outcome).toBe('approved');
          expect(output.json()).toEqual({ success: true });
          expect(receivedProvisioning).toBe(true);
        }
        expect(tunnel).toHaveBeenCalledTimes(local ? 0 : 1);
        expect(boundary.listeners.size).toBe(0);
        expect(boundary.endpoints.size).toBe(0);
      } finally {
        if (local) {
          local.closeAllConnections();
          await new Promise<void>(resolve => { local.close(() => resolve()); });
        }
        shutdown?.mockRestore();
        tunnel.mockRestore();
        processExit.mockRestore();
        stderr.mockRestore();
        output.restore();
      }
    },
  );

  it('keeps the runner Home reachable after the daemon tunnel closes and a replacement daemon acquires its own tunnel', async () => {
    // Separate sessions model the process-local native ownership. This proves
    // tunnel lifetime isolation; it does not claim a real daemon/session resume.
    const daemon = await createNodeIrohHomeTunnelSession({ keylessEndpoint: 'fixture', native: boundary.native });
    let replacement: Awaited<ReturnType<typeof createNodeIrohHomeTunnelSession>> | undefined;
    const daemonLease = await daemon.ensureHomeTunnel({ descriptor: DESCRIPTOR });
    try {
      const result = await runWithRunnerHomeTransport(async () => {
        const runnerOrigin = resolveServerHttpBaseUrl();
        expect(runnerOrigin).not.toBe(daemonLease.runtimeOrigin);
        expect(resolveServerSocketIoTransports()).toEqual(['websocket']);
        expect(configuration.serverUrl).toBe(DESCRIPTOR.canonicalServerUrl);
        const readHome = async () => await (await fetchWithConfiguredHomeTransport(`${resolveServerHttpBaseUrl()}/v1/features`)).json();
        expect(await readHome()).toHaveProperty('capabilities.serverIdentity.serverIdentityId', DESCRIPTOR.homeServerIdentityId);
        await daemon.shutdown();
        expect(await readHome()).toHaveProperty('capabilities.serverIdentity.serverIdentityId', DESCRIPTOR.homeServerIdentityId);
        replacement = await createNodeIrohHomeTunnelSession({ keylessEndpoint: 'fixture', native: boundary.native });
        const replacementLease = await replacement.ensureHomeTunnel({ descriptor: DESCRIPTOR });
        expect(replacementLease.runtimeOrigin).not.toBe(runnerOrigin);
        expect(resolveServerHttpBaseUrl()).toBe(runnerOrigin);
        expect(await readHome()).toHaveProperty('capabilities.serverIdentity.serverIdentityId', DESCRIPTOR.homeServerIdentityId);
        return 'runner-finished';
      });
      expect(result).toBe('runner-finished');
      expect(resolveServerHttpBaseUrl()).toBe(DESCRIPTOR.canonicalServerUrl);
    } finally {
      await daemon.shutdown();
      await replacement?.shutdown();
    }
    expect(boundary.listeners.size).toBe(0);
    expect(boundary.endpoints.size).toBe(0);
  });

  it.each(['socket reconnect', 'new Session', 'new Session with unreadable native state'] as const)('recovers the Session Host bridge when %s reaches it first after Home returns', async (first) => {
    let serving = false;
    const web = createServer((request, response) => {
      response.setHeader('content-type', 'application/json');
      if (!serving) { response.writeHead(503).end('{}'); return; }
      if (request.url === '/v1/auth/ping') { response.writeHead(200).end('{}'); return; }
      response.end(JSON.stringify({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES,
        serverIdentity: { serverIdentityId: DESCRIPTOR.homeServerIdentityId },
      } }));
  });
    await new Promise<void>((resolve, reject) => {
      web.once('error', reject);
      web.listen(0, '127.0.0.1', resolve);
    });
    try {
      const address = web.address();
      if (!address || typeof address === 'string') throw new Error('Expected HTTP test address');
      const homeUrl = `http://127.0.0.1:${address.port}`;
      const descriptor = HomeConnectionDescriptorV1Schema.parse({ ...DESCRIPTOR, canonicalServerUrl: homeUrl,
        endpoints: [...DESCRIPTOR.endpoints, { kind: 'https', url: homeUrl }] });
      await updateSettings(settings => ({ ...settings, servers: { ...settings.servers, [SERVER_ID]: {
        ...settings.servers![SERVER_ID], serverUrl: homeUrl, homeConnectionDescriptor: descriptor,
      } } }));
      const probe = (serverUrl: string) => createLoopbackReadinessProbe({ serverUrl, token: 'fixture-session-token' });
      await runWithRunnerHomeTransport(async () => {
        const runningSession = createAccountSessionClientTransport('fixture-session-token');
        const readiness = probe(runningSession.serverUrl);
        expect(await readiness()).toEqual({ status: 'ready' });
        boundary.disconnectHome();
        expect(await readiness()).toMatchObject({ status: 'server_unreachable' });
        serving = true;
        const statusRead = first === 'new Session with unreadable native state'
          ? vi.spyOn(boundary.native, 'getTunnelStatus').mockRejectedValue(new Error('Cannot read tunnel status'))
          : null;
        if (first === 'socket reconnect') expect(await readiness()).toEqual({ status: 'ready' });

        const startSession = () => runAddedHostedSession({ environment: {}, workingDirectory: homeDir, end: () => undefined }, async () => {
          await runWithRunnerHomeTransport(async () => {
            const nextSession = createAccountSessionClientTransport('fixture-session-token');
            expect(nextSession.serverUrl).toBe(runningSession.serverUrl);
            expect((await fetchWithConfiguredHomeTransport(`${nextSession.serverUrl}/v1/features`)).status).toBe(200);
          });
        });
        try {
          await startSession();
          expect(boundary.listeners.size).toBe(0);
          await startSession();
          if (statusRead) expect(statusRead).toHaveBeenCalledOnce();
          expect(await readiness()).toEqual({ status: 'ready' });
        } finally {
          statusRead?.mockRestore();
        }
      });
      await runWithRunnerHomeTransport(async () => {
        expect(resolveServerHttpBaseUrl()).toBe(`http://127.0.0.1:${address.port}`);
        expect(boundary.endpoints.size).toBe(0);
      });
    } finally {
      web.closeAllConnections();
      await new Promise<void>(resolve => { web.close(() => resolve()); });
    }
    });

  it.each(['plain', 'e2ee'] as const)('admits %s requester MCP on an added Session with an independent Home carrier', async mode => {
    const sessionId = 'crunnerhomesession01';
    const machineId = 'runner-machine';
    const token = 'runner-requester-token';
    const daemon = await createNodeIrohHomeTunnelSession({ keylessEndpoint: 'fixture', native: boundary.native });
    try {
      const daemonLease = await daemon.ensureHomeTunnel({ descriptor: DESCRIPTOR });
      await runWithRunnerHomeTransport(async () => {
        const custody = await createRequesterSessionCredentialCustody({ happyHomeDir: homeDir, sessionId,
          attribution: { serverId: SERVER_ID, accountId: 'runner-requester', machineId, installationId: 'runner-installation' },
          machineAdmission: { custodianAccountId: 'runner-requester' },
          credentials: { token, encryption: mode === 'e2ee' ? { type: 'legacy', secret: new Uint8Array(32).fill(23) } : null },
          homeServerIdentityId: DESCRIPTOR.homeServerIdentityId,
        });
        try {
          await runAddedHostedSession({ environment: { [REQUESTER_SESSION_ID_ENV]: sessionId },
            workingDirectory: homeDir, end: () => undefined }, async () => {
            const credentials = await readRequesterSessionCredentialsForChild(custody.path);
            if (!credentials?.requesterSessionCredentialScope?.requesterSession) throw new Error('Requester custody did not open');

            await runWithRunnerHomeTransport(async () => {
              const transport = createAccountSessionClientTransport(token);
              expect(credentials.encryption?.type ?? null).toBe(mode === 'e2ee' ? 'dataKey' : null);
              expect(transport.serverUrl).not.toBe(daemonLease.runtimeOrigin);
              const input = { credentials, catalogCredentials: credentials, sessionId, machineId, serverHttpBaseUrl: transport.serverUrl };
              const daemonHome = { kind: 'session_home' as const, homeServerIdentityId: DESCRIPTOR.homeServerIdentityId,
                serverHttpBaseUrl: daemonLease.runtimeOrigin };
              // The authenticated daemon service is the process boundary. Both carriers and private custody above are real.
              await expect(readMcpExecutionSource({ ...input, readAdmittedSessionHome: async () => ({
                ...daemonHome, serverHttpBaseUrl: transport.serverUrl,
              }) })).resolves.toMatchObject({ kind: 'requester' });
              await expect(readMcpExecutionSource({ ...input, readAdmittedSessionHome: async () => daemonHome }))
                .resolves.toMatchObject({ kind: 'requester', hostHomeServerIdentityId: DESCRIPTOR.homeServerIdentityId });
              await expect(readMcpExecutionSource({ ...input, readAdmittedSessionHome: async () => ({
                ...daemonHome, homeServerIdentityId: 'srv_other_home',
              }) })).rejects.toMatchObject({ details: { reason: 'session_requester_unavailable' } });
              await expect(readMcpExecutionSource({ ...input, serverHttpBaseUrl: daemonLease.runtimeOrigin,
                readAdmittedSessionHome: async () => daemonHome }))
                .rejects.toMatchObject({ details: { reason: 'session_requester_unavailable' } });
            });
            expect(resolveServerHttpBaseUrl()).toBe(credentials.requesterSessionCredentialScope.serverHttpBaseUrl);
          });
        } finally {
          await custody.cleanup();
        }
      });
    } finally {
      await daemon.shutdown();
    }
    expect(boundary.listeners.size).toBe(0);
    expect(boundary.endpoints.size).toBe(0);
  });

  it.each(['Home', 'EndpointId'] as const)('rejects a native tunnel for a different %s before running credential-bearing work', async identity => {
    if (identity === 'Home') boundary.reportHomeId('srv_other_home');
    else boundary.reportEndpointId('f'.repeat(64));
    const run = vi.fn(async () => 'must-not-run');
    await expect(runWithRunnerHomeTransport(run)).rejects.toMatchObject({ code: 'identity_mismatch' });
    expect(run).not.toHaveBeenCalled();
    expect(resolveServerHttpBaseUrl()).toBe(DESCRIPTOR.canonicalServerUrl);
    expect(boundary.listeners.size).toBe(0);
    expect(boundary.endpoints.size).toBe(0);
  });

  it.each(['missing', 'expired', 'key_mismatch', 'rejected'] as const)(
    'stops a fresh Session Host on a protected certificate failure (%s) before dialing', async reason => {
      const descriptor = HomeConnectionDescriptorV1Schema.parse({ ...DESCRIPTOR, endpoints: [
        { kind: 'https', url: DESCRIPTOR.canonicalServerUrl }, ...DESCRIPTOR.endpoints,
      ] });
      await updateSettings(settings => ({ ...settings, servers: { ...settings.servers, [SERVER_ID]: {
        ...settings.servers![SERVER_ID], homeConnectionDescriptor: descriptor,
      } } }));
      reloadConfiguration();
      vi.stubGlobal('fetch', vi.fn(async input => {
        if (String(input) === DESCRIPTOR.canonicalServerUrl + '/v1/features') {
          throw new HomeClientCertificateUnavailableError(reason);
        }
        return new Response(JSON.stringify({ features: {}, capabilities: {
          serverIdentity: { serverIdentityId: DESCRIPTOR.homeServerIdentityId },
        } }));
      }));
      const run = vi.fn(async () => 'must-not-run');

      await expect(runWithRunnerHomeTransport(run)).rejects.toMatchObject({
        probe: { failure: { code: 'client_certificate_unavailable', reason } },
      });
      expect(run).not.toHaveBeenCalled();
      expect(boundary.openedTunnels()).toBe(0);
    },
  );

  it('settles an unavailable Iroh-only Home with its typed error and releases the endpoint', async () => {
    const unavailable = new IrohError('home_unreachable', 'Home unavailable at native boundary');
    boundary.failWith(unavailable);
    const run = vi.fn(async () => 'must-not-run');
    await expect(runWithRunnerHomeTransport(run)).rejects.toBe(unavailable);
    expect(run).not.toHaveBeenCalled();
    expect(boundary.endpoints.size).toBe(0);
    expect(boundary.listeners.size).toBe(0);
  });

  it('unpublishes and closes the runner tunnel when the command throws', async () => {
    const commandError = new Error('Command failed');
    await expect(runWithRunnerHomeTransport(async () => {
      expect(resolveServerHttpBaseUrl()).not.toBe(DESCRIPTOR.canonicalServerUrl);
      throw commandError;
    })).rejects.toBe(commandError);
    expect(resolveServerHttpBaseUrl()).toBe(DESCRIPTOR.canonicalServerUrl);
    expect(boundary.listeners.size).toBe(0);
    expect(boundary.endpoints.size).toBe(0);
  });

  it('proves the selected Home on the configured application route before using it', async () => {
    const observations: string[] = [];
    const listen = async (label: string, homeId: string) => {
      const server = createServer((request, response) => {
        observations.push(`${label} ${request.url}`);
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: homeId } } }));
      });
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected HTTP test address');
      return { server, origin: `http://127.0.0.1:${address.port}` };
    };
    const advertised = await listen('advertised', 'srv_other_home');
    const configured = await listen('configured', DESCRIPTOR.homeServerIdentityId);
    const wrong = await listen('wrong', 'srv_other_home');
    try {
      const descriptor = HomeConnectionDescriptorV1Schema.parse({ ...DESCRIPTOR,
        canonicalServerUrl: advertised.origin, endpoints: [{ kind: 'https', url: advertised.origin }] });
      await updateSettings(settings => ({ ...settings, servers: { ...settings.servers, [SERVER_ID]: {
        ...settings.servers![SERVER_ID], serverUrl: advertised.origin, homeConnectionDescriptor: descriptor,
      } } }));
      const select = (origin: string) => {
        env.patch({ HAPPIER_SERVER_URL: advertised.origin, HAPPIER_PUBLIC_SERVER_URL: advertised.origin,
          HAPPIER_LOCAL_SERVER_URL: origin });
        reloadConfiguration();
      };
      select(configured.origin);
      await expect(runWithRunnerHomeTransport(async () => resolveServerHttpBaseUrl())).resolves.toBe(configured.origin);
      select(wrong.origin);
      const run = vi.fn(async () => 'must-not-run');
      await expect(runWithRunnerHomeTransport(run)).rejects.toMatchObject({ code: 'identity_mismatch' });
      expect(run).not.toHaveBeenCalled();
      expect(observations).toEqual(['configured /v1/features', 'wrong /v1/features']);
    } finally {
      for (const { server } of [advertised, configured, wrong]) {
        server.closeAllConnections();
        await new Promise<void>(resolve => { server.close(() => resolve()); });
      }
    }
  });

  it('renews a saved sign-in inside the cold private Home connection used by auth status', async () => {
    const { ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1 } = await import('@happier-dev/protocol/auth/refreshCredential');
    const { handleAuthStatus } = await import('@/cli/commands/auth/status');
    const accountId = 'fixture-account';
    const bearer = (exp: number) => `fixture.${Buffer.from(JSON.stringify({
      sub: accountId,
      sid: 'fixture-sign-in',
      exp,
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
    })).toString('base64url')}.fixture`;
    const expired = bearer(1);
    const renewed = bearer(Math.floor(Date.now() / 1000) + 3600);
    const oldRefresh = `hpr1.fixture.${'a'.repeat(43)}`;
    const newRefresh = `hpr1.fixture.${'b'.repeat(43)}`;
    await writeCredentialsTokenOnlyForServerId(SERVER_ID, { token: expired, refreshCredential: oldRefresh });
    const observed: string[] = [];
    boundary.serveAccountRoutes((request, response) => {
      response.setHeader('content-type', 'application/json');
      if (request.url === ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1) {
        const chunks: Buffer[] = [];
        request.on('data', chunk => chunks.push(chunk));
        request.on('end', () => {
          if (Buffer.concat(chunks).toString() !== JSON.stringify({ refreshCredential: oldRefresh })) {
            response.writeHead(401).end('{}');
            return;
          }
          observed.push('renewal');
          response.end(JSON.stringify({ token: renewed, refreshCredential: newRefresh }));
        });
        return;
      }
      if (request.headers.authorization !== `Bearer ${renewed}`) {
        response.writeHead(401).end('{}');
        return;
      }
      if (request.url === '/v1/features/authenticated') {
        observed.push('authenticated features');
        response.end(JSON.stringify({ features: {}, homeConnectionDescriptor: DESCRIPTOR, capabilities: {
          ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: DESCRIPTOR.homeServerIdentityId },
        } }));
      } else if (request.url?.startsWith('/v1/account/profile')) {
        observed.push('profile');
        response.end(JSON.stringify({ id: accountId }));
      } else {
        response.writeHead(404).end('{}');
      }
    });
    const output = captureStdoutJsonOutput();
    try {
      await handleAuthStatus(['--json']);
      expect(observed).toEqual(['renewal', 'authenticated features', 'profile']);
      expect(output.json()).toMatchObject({ ok: true, data: { authenticated: true, accountId } });
      const saved = await readStoredCredentialsForServerId(SERVER_ID);
      expect(saved?.token === renewed && saved.refreshCredential === newRefresh).toBe(true);
      expect(boundary.openedTunnels()).toBe(1);
      expect(boundary.listeners.size).toBe(0);
    } finally {
      output.restore();
    }
  });

  it('validates stored sign-in and requests enrollment through the configured authorized application route', async () => {
    const authenticatedRoutes: string[] = [];
    const enrollmentRoutes: string[] = [];
    let descriptor: ReturnType<typeof HomeConnectionDescriptorV1Schema.parse>;
    const listen = async (label: string, homeId: string) => {
      const server = createServer((request, response) => {
        if (request.headers.authorization) authenticatedRoutes.push(label);
        response.setHeader('content-type', 'application/json');
        if (request.method === 'POST' && request.url === '/v1/auth/request') {
          enrollmentRoutes.push(label);
          request.resume();
          response.end('{}');
          return;
        }
        if (request.url?.startsWith('/v1/account/profile')) {
          response.end(JSON.stringify({ id: 'configured-account' }));
          return;
        }
        response.end(JSON.stringify({ features: {}, homeConnectionDescriptor: descriptor,
          capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: homeId } } }));
      });
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected HTTP test address');
      return { server, origin: `http://127.0.0.1:${address.port}` };
    };
    const advertised = await listen('advertised', 'srv_other_home');
    const configured = await listen('configured', DESCRIPTOR.homeServerIdentityId);
    try {
      descriptor = HomeConnectionDescriptorV1Schema.parse({ ...DESCRIPTOR, canonicalServerUrl: advertised.origin,
        endpoints: [{ kind: 'https', url: advertised.origin }, { kind: 'https', url: configured.origin }] });
      await updateSettings(settings => ({ ...settings, servers: { ...settings.servers, [SERVER_ID]: {
        ...settings.servers![SERVER_ID], serverUrl: advertised.origin, homeConnectionDescriptor: descriptor,
      } } }));
      env.patch({ HAPPIER_SERVER_URL: advertised.origin, HAPPIER_PUBLIC_SERVER_URL: advertised.origin,
        HAPPIER_LOCAL_SERVER_URL: configured.origin });
      reloadConfiguration();
      await expect(validateStoredAuthTokenAgainstActiveServer('fixture-sign-in')).resolves.toMatchObject({
        state: 'valid', accountId: 'configured-account',
      });
      expect(authenticatedRoutes).toEqual(['configured', 'configured']);

      const { handleAuthRequest } = await import('@/cli/commands/auth/request');
      const output = vi.spyOn(process.stdout, 'write').mockImplementation((
        _chunk: string | Uint8Array,
        encoding?: BufferEncoding | ((error?: Error | null) => void),
        callback?: (error?: Error | null) => void,
      ) => {
        const written = typeof encoding === 'function' ? encoding : callback;
        queueMicrotask(() => written?.());
        return true;
      });
      try {
        await handleAuthRequest(['--json']);
      } finally {
        output.mockRestore();
      }
      expect(enrollmentRoutes).toEqual(['configured']);
    } finally {
      for (const { server } of [advertised, configured]) {
        server.closeAllConnections();
        await new Promise<void>(resolve => { server.close(() => resolve()); });
      }
    }
  });

  it('preserves a released URL-only profile without acquiring a native endpoint or probing features', async () => {
    await updateSettings(settings => {
      const { homeConnectionDescriptor: _descriptor, homeConnectionDescriptorAuthority: _authority,
        ...profile } = settings.servers![SERVER_ID];
      return { ...settings, servers: { ...settings.servers, [SERVER_ID]: profile } };
    });
    const fetchBoundary = vi.fn<typeof fetch>(async () => { throw new Error('Unexpected URL-only Home probe'); });
    vi.stubGlobal('fetch', fetchBoundary);
    expect(await runWithRunnerHomeTransport(async () => resolveServerHttpBaseUrl())).toBe(DESCRIPTOR.canonicalServerUrl);
    expect(fetchBoundary).not.toHaveBeenCalled();
    expect(boundary.endpoints.size).toBe(0);
    expect(boundary.listeners.size).toBe(0);
  });
});
