import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { access, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { WebSocketServer } from 'ws';
import type { ExecService, PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import { PluginError } from '@happier-dev/plugin-sdk';

import {
  createCodexSharedAppServer,
  CodexSharedAppServerStartupError,
  readCodexNativeTransportStartupFailure,
  readCodexSharedAppServerStartupFailure,
} from './sharedServer.js';
import { createCodexNativeAppServerClient } from './client';
import { connectManagedJsonRpcTestClient } from '../../../../../../../apps/cli/src/testkit/process/managedJsonRpc';
import { prepareTestNativeSocketDirectory, admitTestExecSpawn, createCodexControlSocketFixture } from './client.test-support';
import { createCodexAppServerTurnFailure, formatCodexAppServerErrorForUi } from './turns/failure';
import { buildCodexAppServerConfigOverrides } from './config/overrides';

type AgentNativeLaunchQualifier = NonNullable<NonNullable<Parameters<ExecService['spawn']>[1]>['nativeLaunch']>;

function connectFixtureClient(request: { endpoint: { socketPath: string }; maxFrameBytes?: number; requestTimeoutMs?: number }, options?: { signal?: AbortSignal }) {
  return connectManagedJsonRpcTestClient({ cwd: tmpdir(), socketPath: request.endpoint.socketPath,
    maxFrameBytes: request.maxFrameBytes, requestTimeoutMs: request.requestTimeoutMs, signal: options?.signal });
}

function versionResult(version: string): PluginProcessResult {
  return {
    termination: { requestedBy: { kind: 'none' }, observed: { kind: 'exit', exitCode: 0 } },
    stdout: new TextEncoder().encode(version), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false,
  };
}

const osBoundary = vi.hoisted(() => ({ home: '' }));
vi.mock('node:os', async importOriginal => {
  const os = await importOriginal<typeof import('node:os')>();
  return { ...os, userInfo: () => ({ ...os.userInfo(), homedir: osBoundary.home }) };
});

describe('createCodexSharedAppServer', () => {
  it('retains a sanitized native exit preview through the shared-server startup failure', () => {
    const error = new CodexSharedAppServerStartupError('process_exited', {
      termination: { observed: { kind: 'exit', exitCode: 1 }, requestedBy: { kind: 'none' } },
      stdout: new Uint8Array(), stderr: new TextEncoder().encode('CODEX_HOME does not exist; Bearer private-native-token'),
      stdoutTruncated: false, stderrTruncated: false,
    });
    const failure = createCodexAppServerTurnFailure({ phase: 'client_start', value: error });
    expect(failure).toMatchObject({ code: 'agent_startup_transport_failed', details: { failureCause: {
      providerErrorMessage: 'CODEX_HOME does not exist; Bearer [REDACTED]',
    } } });
    expect(JSON.stringify(failure)).not.toContain('private-native-token');
  });

  beforeEach(async () => { osBoundary.home = await mkdtemp(join(tmpdir(), 'codex-startup-home-')); });
  afterEach(async () => { await rm(osBoundary.home, { recursive: true, force: true }); });
  it.skipIf(process.platform === 'win32').each(['absent', 'file'] as const)('settles Unix app-server startup when the default Codex home is %s', async initialHome => {
    const processEnv = { HOME: osBoundary.home };
    const codexHome = join(processEnv.HOME, '.codex');
    let peer: Awaited<ReturnType<typeof createCodexControlSocketFixture>> | undefined;
    const exec = {
      withSpawnAdmission: admitTestExecSpawn,
      prepareNativeSocketDirectory: prepareTestNativeSocketDirectory,
      systemTools: { resolve: async () => ({ executable: { kind: 'systemTool', id: 'codex-cli' } }) },
      run: async (request: Parameters<ExecService['run']>[0]) => versionResult(request.args.includes('--version') ? 'codex-cli 0.162.1' : ''),
      clients: { connectJsonRpc: connectFixtureClient },
      spawn: async (request: Parameters<ExecService['spawn']>[0]) => {
        // Codex 0.162.1 creates this directory non-recursively before it publishes its socket.
        await mkdir(join(codexHome, 'app-server-control'), { mode: 0o700 });
        const listenUrl = request.args[request.args.indexOf('--listen') + 1]!;
        peer = await createCodexControlSocketFixture(listenUrl.slice('unix://'.length), message =>
          message.id === undefined ? undefined : message.method === 'initialize' ? { userAgent: 'codex/0.162.1' } : {});
        const result = Promise.withResolvers<PluginProcessResult>();
        return {
          wait: () => result.promise,
          waitForExit: async () => (await result.promise).termination,
          dispose: async () => { await peer?.close(); result.resolve(versionResult('')); },
        };
      },
    } as unknown as ExecService;
    if (initialHome === 'file') await writeFile(codexHome, '');
    else await expect(access(codexHome)).rejects.toMatchObject({ code: 'ENOENT' });
    const server = await createCodexSharedAppServer({ exec, processEnv, platform: 'linux' });
    if (!server) throw new Error('Expected shared server');
    try {
      const opening = server.createClient({ cwd: osBoundary.home, processEnv, configOverrides: [],
        disableUserMcpServers: false });
      if (initialHome === 'file') {
        const error: unknown = await opening.catch(error => error);
        const failure = createCodexAppServerTurnFailure({ phase: 'client_start', value: error });
        expect(failure).toMatchObject({ code: 'agent_startup_invalid_state', details: { failureCause: {
          phase: 'client_start', failureReason: 'session_configuration_invalid',
        } } });
        expect(JSON.stringify(failure)).not.toContain(codexHome);
        return;
      }
      const client = await opening;
      try {
        expect(await client.request('thread/list', {})).toEqual({});
      } finally { await client.dispose(); }
    } finally { await server.dispose(); }
  });
  it('refuses an exclusive tool list before spawning an unqualified shared runtime', async () => {
    // Exec is the native process boundary. An unsupported binary must never
    // receive the confinement configuration before eligibility is decided.
    const spawn = vi.fn(async () => { throw new Error('Native launch cannot accept this configuration'); });
    const exec = {
      withSpawnAdmission: admitTestExecSpawn,
      systemTools: { resolve: async () => ({ executable: { kind: 'systemTool', id: 'codex-cli' } }) },
      run: async (request: Parameters<ExecService['run']>[0]): Promise<PluginProcessResult> => ({
        termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
        stdout: new TextEncoder().encode(request.args.includes('--version') ? 'codex-cli 0.167.0' : ''),
        stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false,
      }),
      spawn,
    } as unknown as ExecService;
    const server = await createCodexSharedAppServer({ exec, processEnv: {}, platform: 'linux', dependencies: {
      createRuntimeDirectory: async () => await mkdtemp(join(osBoundary.home, 'runtime-')),
      removeRuntimeDirectory: async directory => { await rm(directory, { recursive: true, force: true }); },
    } });
    if (!server) throw new Error('Expected shared server');
    try {
      await expect(server.createClient({ cwd: osBoundary.home, processEnv: {},
        configOverrides: buildCodexAppServerConfigOverrides({}, { unlistedTools: 'deny', allowedTools: ['mcp__context7__*'] }).processOverrides,
        disableUserMcpServers: true, toolRestrictionRequired: true,
      })).rejects.toMatchObject({ code: 'codex_tool_restriction_unsupported_runtime',
        message: expect.stringContaining('machines.agents.install') });
      expect(spawn).not.toHaveBeenCalled();
    } finally { await server.dispose(); }
  });
  it.skipIf(process.platform === 'win32').each(['spawn', 'verification'] as const)(
    'retains %s startup failure when runtime-directory cleanup also fails', async stage => {
      const refusal = new PluginError({ code: 'agent_isolation_unavailable', message: 'PRIVATE_MEMBER' });
      let peer: Awaited<ReturnType<typeof createCodexControlSocketFixture>> | undefined;
      const result = (stdout = ''): PluginProcessResult => ({
        termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
        stdout: new TextEncoder().encode(stdout), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false,
      });
      const exec = { withSpawnAdmission: admitTestExecSpawn,
        systemTools: { resolve: async () => ({ executable: { kind: 'systemTool', id: 'codex-cli' } }) },
        run: async (request: Parameters<ExecService['run']>[0]) => result(request.args.includes('--version') ? 'codex-cli 0.162.1' : ''),
        clients: { connectJsonRpc: connectFixtureClient },
        spawn: async (request: Parameters<ExecService['spawn']>[0]) => {
          if (stage === 'spawn') throw refusal;
          peer = await createCodexControlSocketFixture(request.args[request.args.indexOf('--listen') + 1]!.slice('unix://'.length), message => {
            if (message.method === 'initialize') return { userAgent: 'happier_cli/0.162.1 (fixture)' };
            return message.id === undefined ? undefined : {};
          });
          return { async waitForExit() { return (await this.wait()).termination; }, wait: async () => await new Promise<PluginProcessResult>(() => undefined), dispose: async () => { await peer?.close(); } };
        },
      } as unknown as ExecService;
      const server = await createCodexSharedAppServer({ exec, processEnv: {}, platform: 'linux', dependencies: {
        createRuntimeDirectory: async () => await mkdtemp('/tmp/c-'),
        removeRuntimeDirectory: async directory => {
          await rm(directory, { recursive: true, force: true });
          throw Object.assign(new Error('PRIVATE_DIRECTORY'), { code: 'EACCES' });
        },
      } });
      if (!server) throw new Error('Expected shared server');
      try {
        const error: unknown = await server.createClient({ cwd: osBoundary.home, processEnv: {}, configOverrides: [],
          disableUserMcpServers: false, toolRestrictionRequired: stage === 'verification' }).catch(error => error);
        const failure = createCodexAppServerTurnFailure({ phase: 'client_start', value: error });
        expect(failure).toMatchObject({ code: stage === 'spawn' ? 'agent_isolation_unavailable' : 'codex_tool_restriction_unsupported_runtime' });
        expect(JSON.stringify(failure)).not.toContain('PRIVATE_');
      } finally { await server.dispose().catch(() => undefined); }
    });
  it.skipIf(process.platform !== 'linux').each(
    (['shared-version', 'stdio-feature', 'stdio-version'] as const).flatMap(stage =>
      (['plugin', 'reconstructed', 'aggregate'] as const).map(shape => ({ stage, shape }))),
  )('preserves isolation refusal from the $stage probe in $shape form', async ({ stage, shape }) => {
      const original = shape === 'plugin'
        ? new PluginError({ code: 'agent_isolation_unavailable', retryable: false,
          message: 'PRIVATE_MACHINE_DETAILS', details: { reason: 'member_setup_required' } })
        : Object.assign(new Error('PRIVATE_MACHINE_DETAILS'), { code: 'agent_isolation_unavailable' });
      const refusal = shape === 'aggregate' ? new AggregateError([original, new Error('PRIVATE_CLEANUP')]) : original;
      const probes: string[] = [];
      // Exec is the external process/daemon boundary; the probes, fallback,
      // startup lock and failure projection run their real implementations.
      const exec = {
        systemTools: { resolve: async () => ({ executable: { kind: 'systemTool', id: 'codex-cli' } }) },
        run: async (request: Parameters<ExecService['run']>[0]): Promise<PluginProcessResult> => {
          probes.push(request.args.join(' '));
          if (stage !== 'stdio-version' || request.args.includes('--version')) throw refusal;
          return { termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
            stdout: new Uint8Array(), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false };
        },
        clients: { spawn: async () => { throw new Error('Unexpected process launch after isolation refusal'); } },
      } as unknown as ExecService;
      const opening = stage === 'shared-version'
        ? createCodexSharedAppServer({ exec, processEnv: {}, platform: 'linux' })
        : createCodexNativeAppServerClient({ exec, cwd: osBoundary.home,
          processEnv: { CODEX_HOME: join(osBoundary.home, 'auth-home'), CODEX_SQLITE_HOME: osBoundary.home } });
      const result: unknown = await opening.catch(error => error);
      expect(probes).toContain(stage === 'stdio-feature' ? 'features list' : '--version');
      const failure = createCodexAppServerTurnFailure({ phase: 'client_start', value: result });
      expect(failure).toMatchObject({ code: 'agent_isolation_unavailable' });
      expect(formatCodexAppServerErrorForUi(failure)).toContain('machine owner');
      expect(JSON.stringify(failure)).not.toContain('PRIVATE_');
    });
  it.skipIf(process.platform === 'win32')('releases admission on shared process exit while a connected initializer never responds', async () => {
    let entered!: () => void;
    let release!: () => void;
    let finish!: (value: PluginProcessResult) => void;
    const initializing = new Promise<void>(resolve => { entered = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    const exited = new Promise<PluginProcessResult>(resolve => { finish = resolve; });
    const result = (stdout = ''): PluginProcessResult => ({ termination: { observed: { kind: 'exit', exitCode: 1 }, requestedBy: { kind: 'none' } },
      stdout: new TextEncoder().encode(stdout), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false });
    let peer: Awaited<ReturnType<typeof createCodexControlSocketFixture>> | undefined;
    const exec = { withSpawnAdmission: admitTestExecSpawn, prepareNativeSocketDirectory: prepareTestNativeSocketDirectory,
      systemTools: { resolve: async () => ({ executable: { kind: 'systemTool', id: 'codex-cli' } }) },
      clients: { connectJsonRpc: connectFixtureClient },
      run: async (request: Parameters<ExecService['run']>[0]) => ({ ...result(request.args.includes('--version') ? 'codex-cli 0.162.1' : ''),
        termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } } }),
      spawn: async (request: Parameters<ExecService['spawn']>[0]) => {
        const args = request.args;
        peer = await createCodexControlSocketFixture(args[args.indexOf('--listen') + 1]!.slice('unix://'.length), async message => {
          if (message.method === 'initialize') { entered(); await held; }
          return message.id === undefined ? undefined : {};
        });
        return { async waitForExit() { return (await this.wait()).termination; }, wait: () => exited, dispose: async () => { await peer?.close(); } };
      },
    } as unknown as ExecService; // A process can exit while a descendant retains the transport.
    const processEnv = { CODEX_HOME: osBoundary.home };
    const server = await createCodexSharedAppServer({ exec, processEnv, platform: 'linux' });
    if (!server) throw new Error('Expected shared native server');
    const opening = server.createClient({ cwd: osBoundary.home, processEnv, configOverrides: [], disableUserMcpServers: false });
    const outcome = opening.then(client => ({ client }), error => ({ error }));
    let settled = false;
    void outcome.then(() => { settled = true; });
    try {
      await initializing;
      await expect(access(join(osBoundary.home, '.happier-codex-native-startup.lock'))).resolves.toBeUndefined();
      finish(result());
      await vi.waitFor(() => expect(settled).toBe(true));
      await expect(outcome).resolves.toMatchObject({ error: { code: 'agent_startup_transport_failed', startupFailure: { reason: 'process_exited', nativeExitCode: 1 } } });
      await expect(access(join(osBoundary.home, '.happier-codex-native-startup.lock'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      release();
      const value = await outcome;
      if ('client' in value) await value.client.dispose();
      await server.dispose();
    }
  });

  it.skipIf(process.platform === 'win32').each(['config/read', 'auth', 'models'] as const)(
    'releases shared admission before pending %s without a first turn', async stage => {
      let release!: () => void;
      let enter!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      const entered = new Promise<void>(resolve => { enter = resolve; });
      const pause = async (point: typeof stage) => { if (stage === point) { enter(); await held; } };
      const result = (stdout = ''): PluginProcessResult => ({ termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
        stdout: new TextEncoder().encode(stdout), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false });
      const peers: Awaited<ReturnType<typeof createCodexControlSocketFixture>>[] = [];
      const exec = { withSpawnAdmission: admitTestExecSpawn, prepareNativeSocketDirectory: prepareTestNativeSocketDirectory,
        systemTools: { resolve: async () => ({ executable: { kind: 'systemTool', id: 'codex-cli' } }) },
        clients: { connectJsonRpc: connectFixtureClient },
        run: async (request: Parameters<ExecService['run']>[0]) => {
          if (request.args.includes('--version')) return result('codex-cli 0.162.1');
          if (request.args.includes('models')) { await pause('models'); return result('{"models":[]}'); }
          return result();
        },
        spawn: async (request: Parameters<ExecService['spawn']>[0]) => {
          const args = request.args;
          const peer = await createCodexControlSocketFixture(args[args.indexOf('--listen') + 1]!.slice('unix://'.length), async message => {
            if (message.method === 'initialize') return { userAgent: 'happier_cli/0.162.1 (fixture)' };
            if (message.method === 'config/read') { await pause('config/read'); return { config: { mcp_servers: {}, features: { code_mode: { excluded_tool_namespaces: ['functions'] } } } }; }
            return message.id === undefined ? undefined : { pong: true };
          });
          peers.push(peer);
          let finish!: (value: PluginProcessResult) => void;
          const exited = new Promise<PluginProcessResult>(resolve => { finish = resolve; });
          return { async waitForExit() { return (await this.wait()).termination; }, wait: () => exited, dispose: async () => { await peer.close(); finish(result()); } };
        },
      } as unknown as ExecService; // Substitute the native process; retain real socket/client and lock owners.
      const servers: NonNullable<Awaited<ReturnType<typeof createCodexSharedAppServer>>>[] = [];
      const clients: Awaited<ReturnType<(typeof servers)[number]['createClient']>>[] = [];
      const start = async (restricted: boolean) => {
        const server = await createCodexSharedAppServer({ exec, processEnv: {}, platform: 'linux' });
        if (!server) throw new Error('Expected shared native server');
        servers.push(server);
        const client = await server.createClient({ cwd: osBoundary.home, processEnv: {}, configOverrides: [], disableUserMcpServers: false,
          toolRestrictionRequired: restricted, nativeHome: { readFiles: async () => { await pause('auth'); return {}; } } });
        clients.push(client);
        return client;
      };
      const opening = start(true);
      try {
        await entered;
        await expect(access(join(osBoundary.home, '.happier-codex-native-startup.lock'))).rejects.toMatchObject({ code: 'ENOENT' });
        await expect((await start(false)).request('test/ping')).resolves.toEqual({ pong: true });
        expect(peers[0]?.requests.some(request => request.method === 'turn/start')).toBe(false);
      } finally {
        release();
        await opening;
        await Promise.all(clients.map(client => client.dispose()));
        await Promise.all(servers.map(server => server.dispose()));
      }
    });

  it.skipIf(process.platform === 'win32')('leaves cold socket admission available during a pending feature probe and after native readiness', async () => {
    let releaseProbe!: () => void;
    let probeEntered!: () => void;
    const held = new Promise<void>(resolve => { releaseProbe = resolve; });
    const entered = new Promise<void>(resolve => { probeEntered = resolve; });
    let probes = 0;
    const result: PluginProcessResult = { termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
      stdout: new Uint8Array(), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false };
    // Only the native executable boundary is substituted. Real sockets, client
    // initialization and the filesystem admission owner remain composed.
    const exec = { withSpawnAdmission: admitTestExecSpawn, prepareNativeSocketDirectory: prepareTestNativeSocketDirectory,
      systemTools: { resolve: async () => ({ executable: { kind: 'systemTool', id: 'codex-cli' } }) },
      clients: { connectJsonRpc: connectFixtureClient },
      run: async (request: Parameters<ExecService['run']>[0]) => {
        if (!request.args?.includes('--version') && ++probes === 1) { probeEntered(); await held; }
        return { ...result, stdout: new TextEncoder().encode(request.args?.includes('--version')
          ? 'codex-cli 0.162.1' : 'realtime_conversation under development false') };
      },
      spawn: async (request: Parameters<ExecService['spawn']>[0]) => {
        const args = request.args!;
        const peer = await createCodexControlSocketFixture(args[args.indexOf('--listen') + 1]!.slice('unix://'.length), message =>
          message.method === 'initialize' ? {} : message.id === undefined ? undefined : { pong: true });
        let finish!: (value: PluginProcessResult) => void;
        const ended = new Promise<PluginProcessResult>(resolve => { finish = resolve; });
        return { async waitForExit() { return (await this.wait()).termination; }, wait: () => ended, dispose: async () => { await peer.close(); finish(result); } };
      },
    } as unknown as ExecService;
    const servers: NonNullable<Awaited<ReturnType<typeof createCodexSharedAppServer>>>[] = [];
    const clients: Awaited<ReturnType<(typeof servers)[number]['createClient']>>[] = [];
    const start = async () => {
      const server = await createCodexSharedAppServer({ exec, processEnv: {}, platform: 'linux' });
      if (!server) throw new Error('Expected shared native server');
      servers.push(server);
      const client = await server.createClient({ cwd: osBoundary.home, processEnv: {}, configOverrides: [], disableUserMcpServers: false });
      clients.push(client);
      return client;
    };
    const first = start();
    try {
      await entered;
      await expect(access(join(osBoundary.home, '.happier-codex-native-startup.lock'))).rejects.toMatchObject({ code: 'ENOENT' });
      await expect((await start()).request('test/ping')).resolves.toEqual({ pong: true });
      releaseProbe();
      await first;
      await expect((await start()).request('test/ping')).resolves.toEqual({ pong: true });
      expect(probes).toBe(3);
    } finally {
      releaseProbe();
      await first;
      await Promise.all(clients.map(client => client.dispose()));
      await Promise.all(servers.map(server => server.dispose()));
    }
  });

  it.skipIf(!['darwin', 'linux'].includes(process.platform)).each(['within_limit', 'exceeds_limit'] as const)(
    'retains the actual OS errno and syscall through startup sanitization: %s', async lengthClass => {
      const directory = await mkdtemp('/tmp/codex-connect-failure-');
      try {
        // Multibyte names distinguish the OS's UTF-8 byte capacity from JS length.
        const socketPath = join(directory, lengthClass === 'exceeds_limit' ? `${'é'.repeat(60)}.sock` : 'missing.sock');
        const exec = { withSpawnAdmission: admitTestExecSpawn, prepareNativeSocketDirectory: prepareTestNativeSocketDirectory, systemTools: { resolve: async () => ({ executable: { kind: 'systemTool', id: 'codex-cli' } }) },
          clients: { connectJsonRpc: connectFixtureClient } } as unknown as ExecService;
        const error: unknown = await createCodexNativeAppServerClient({ exec, processEnv: {},
          transport: { kind: 'unixWebSocket', socketPath, realtimeConversationAdvertised: false },
        }).then(() => { throw new Error('Expected native endpoint refusal'); }, error => error);
        const failure = readCodexNativeTransportStartupFailure(error);
        expect(failure).toEqual({
          phase: 'native_system_error', reason: 'system_error',
          errnoCode: expect.stringMatching(/^(ENOENT|ENAMETOOLONG|EINVAL)$/), syscall: 'connect',
          transport: 'unixWebSocket', socketPathLengthClass: lengthClass,
        });
        expect(readCodexSharedAppServerStartupFailure(failure)).toEqual(failure);
        expect(readCodexSharedAppServerStartupFailure({
          ...failure, transport: 'unixWebSocket', syscall: 'unavailable', socketPathLengthClass: 'PRIVATE_LENGTH_SENTINEL', path: directory,
        })).toEqual({
          phase: 'native_system_error', reason: 'system_error', errnoCode: failure?.errnoCode,
          syscall: 'unavailable', transport: 'unixWebSocket',
        });
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
  });

  it.skipIf(process.platform === 'win32')('retries a real refused managed connection while the native server remains alive', async () => {
    let nativePeer: Awaited<ReturnType<typeof createCodexControlSocketFixture>> | undefined;
    let nativeSpawns = 0;
    let connected = 0;
    const failures: unknown[] = [];
    let finish!: (result: PluginProcessResult) => void;
    const exited = new Promise<PluginProcessResult>(resolve => { finish = resolve; });
    const result: PluginProcessResult = { termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
      stdout: new Uint8Array(), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false };
    const exec = { withSpawnAdmission: admitTestExecSpawn, prepareNativeSocketDirectory: prepareTestNativeSocketDirectory,
      systemTools: { resolve: async () => ({ executable: { kind: 'systemTool', id: 'codex-cli' } }) },
      run: async () => ({ ...result, stdout: new TextEncoder().encode('codex-cli 0.162.1') }),
      spawn: async (request: Parameters<ExecService['spawn']>[0]) => {
        nativeSpawns += 1;
        const endpoint = request.args![request.args!.indexOf('--listen') + 1]!.slice('unix://'.length);
        await mkdir(dirname(endpoint), { recursive: true });
        // Native publishes an alias before its target can accept connections.
        await writeFile(endpoint + '.unbound', '');
        await symlink(endpoint + '.unbound', endpoint);
        return { async waitForExit() { return (await this.wait()).termination; }, wait: () => exited, dispose: async () => { await nativePeer?.close(); nativePeer = undefined; finish(result); } };
      },
      clients: { connectJsonRpc: async (request: Parameters<typeof connectFixtureClient>[0], options?: { signal?: AbortSignal }) => {
        connected += 1;
        try { return await connectFixtureClient(request, options); }
        catch (error) {
          failures.push(readCodexNativeTransportStartupFailure(error));
          if (failures.length === 1) {
            await rm(request.endpoint.socketPath);
            nativePeer = await createCodexControlSocketFixture(request.endpoint.socketPath, message =>
              message.method === 'initialize' ? {} : message.id === undefined ? undefined : { pong: true });
          }
          throw error;
        }
      } },
    } as unknown as ExecService;
    const server = await createCodexSharedAppServer({ exec, processEnv: {}, platform: 'linux' });
    if (!server) throw new Error('Expected shared native server');
    let client: Awaited<ReturnType<typeof server.createClient>> | undefined;
    try {
      client = await server.createClient({ cwd: osBoundary.home, processEnv: {}, configOverrides: [], disableUserMcpServers: false });
      await expect(client.request('test/ping')).resolves.toEqual({ pong: true });
      expect(failures).toEqual([expect.objectContaining({ errnoCode: 'ECONNREFUSED', syscall: 'connect' })]);
      expect(connected).toBe(2);
      expect(nativeSpawns).toBe(1);
    } finally { await client?.dispose(); await server.dispose(); }
  });

  it.skipIf(process.platform === 'win32')('keeps native startup diagnostics and SQLite scope across shared clients', async () => {
    const logger = { debug: vi.fn() };
    const processEnv = { CODEX_HOME: osBoundary.home };
    const laterDirectory = join(osBoundary.home, 'later');
    const runtimeRoot = join(osBoundary.home, 'native-sqlite');
    const otherRoot = join(osBoundary.home, 'other-sqlite');
    await mkdir(laterDirectory);
    await writeFile(join(osBoundary.home, 'config.toml'), 'profile = "fixture"\n');
    const result: PluginProcessResult = { termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
      stdout: new TextEncoder().encode('codex-cli 0.162.1'), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false };
    let peer: Awaited<ReturnType<typeof createCodexControlSocketFixture>> | undefined;
    let finish!: (value: PluginProcessResult) => void;
    const exited = new Promise<PluginProcessResult>(resolve => { finish = resolve; });
    // Substitute only the executable boundary; shared startup and both native
    // client initializations use real sockets and the production logger path.
    const spawn = vi.fn(async (request: Parameters<ExecService['spawn']>[0]) => {
      peer = await createCodexControlSocketFixture(request.args[request.args.indexOf('--listen') + 1]!.slice('unix://'.length), message => {
        if (message.method === 'initialize') return {};
        if (message.method === 'configRequirements/read') return { requirements: null };
        if (message.method === 'config/read') {
          const cwd = (message.params as { cwd: string }).cwd;
          return { config: { sqlite_home: cwd === osBoundary.home ? runtimeRoot : otherRoot } };
        }
        return message.id === undefined ? undefined : { pong: true };
      });
      return { async waitForExit() { return (await this.wait()).termination; }, wait: () => exited,
        dispose: async () => { await peer?.close(); finish(result); } };
    });
    const resolveCodex = vi.fn(async () => ({ executable: { kind: 'systemTool', id: 'codex-cli' } }));
    const exec = { withSpawnAdmission: admitTestExecSpawn, prepareNativeSocketDirectory: prepareTestNativeSocketDirectory,
      systemTools: { resolve: resolveCodex },
      clients: { connectJsonRpc: connectFixtureClient }, run: async () => result, spawn,
    } as unknown as ExecService;
    const server = await createCodexSharedAppServer({ exec, logger, processEnv, platform: 'linux' });
    if (!server) throw new Error('Expected shared native server');
    const clients: Awaited<ReturnType<typeof server.createClient>>[] = [];
    try {
      for (let index = 0; index < 2; index++) {
        const cwd = index === 0 ? osBoundary.home : laterDirectory;
        const client = await server.createClient({ cwd, processEnv, configOverrides: [], disableUserMcpServers: false });
        clients.push(client);
        await expect(client.request('test/ping')).resolves.toEqual({ pong: true });
        await expect(client.readRuntimeSqliteHome?.()).resolves.toBe(runtimeRoot);
        const phases = logger.debug.mock.calls.flatMap(([message, fields]) =>
          message === 'Codex startup phase' && (fields?.phase === 'initialize_reply' || fields?.phase === 'initialize')
            ? [fields.phase] : []);
        expect(phases).toEqual(Array.from({ length: index + 1 }, () => ['initialize_reply', 'initialize']).flat());
      }
      expect(resolveCodex).toHaveBeenCalledTimes(1);
      expect(spawn).toHaveBeenCalledTimes(1);
      const launchPhases = logger.debug.mock.calls.flatMap(([message, fields]) =>
        message === 'Codex startup phase' && (fields?.phase === 'config_env_materialization' || fields?.phase === 'app_server_spawn')
          ? [fields.phase] : []);
      expect(launchPhases).toEqual(['config_env_materialization', 'app_server_spawn']);
    } finally {
      await Promise.all(clients.map(client => client.dispose()));
      await server.dispose();
    }
  });

  it.skipIf(process.platform === 'win32')('publishes distinct bindable Unix paths even with a long native home and TMPDIR', async () => {
    const home = osBoundary.home;
    const longHome = join(home, 'long-home-'.repeat(18));
    await mkdir(longHome, { recursive: true });
    osBoundary.home = longHome;
    vi.stubEnv('TMPDIR', longHome);
    const servers: NonNullable<Awaited<ReturnType<typeof createCodexSharedAppServer>>>[] = [];
    const listener = createServer();
    const result: PluginProcessResult = {
      termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
      stdout: new TextEncoder().encode('codex-cli 0.162.1'), stderr: new Uint8Array(),
      stdoutTruncated: false, stderrTruncated: false,
    };
    // Only the executable/version OS boundary is replaced; directory ownership,
    // endpoint construction, actual OS bind and cleanup use production logic.
    const exec = { withSpawnAdmission: admitTestExecSpawn, prepareNativeSocketDirectory: prepareTestNativeSocketDirectory,
      clients: { connectJsonRpc: connectFixtureClient },
      systemTools: { resolve: async () => ({ executable: { kind: 'systemTool', id: 'codex-cli' } }) },
      run: async () => result,
    } as unknown as ExecService;
    try {
      for (let index = 0; index < 2; index++) {
        const server = await createCodexSharedAppServer({ exec, processEnv: { CODEX_HOME: longHome } });
        if (!server) throw new Error('Expected Unix shared control');
        servers.push(server);
      }
      expect(servers[0]!.endpoint).not.toBe(servers[1]!.endpoint);
      const socketPath = servers[0]!.endpoint.slice('unix://'.length);
      // Darwin sun_path has 104 bytes including its terminating NUL; Linux has 108.
      expect(Buffer.byteLength(socketPath)).toBeLessThanOrEqual(process.platform === 'darwin' ? 103 : 107);
      await mkdir(dirname(socketPath), { mode: 0o700 });
      await new Promise<void>((resolve, reject) => {
        listener.once('error', reject);
        listener.listen(socketPath, resolve);
      });
      expect(listener.listening).toBe(true);
    } finally {
      if (listener.listening) await new Promise<void>(resolve => listener.close(() => resolve()));
      await Promise.all(servers.map(server => server.dispose()));
      vi.unstubAllEnvs();
      osBoundary.home = home;
    }
  });

  it.skipIf(process.platform === 'win32').each(['ready', 'abort', 'exit'] as const)(
    'observes native startup %s without imposing the RPC budget on backfill', async outcome => {
    const directory = await mkdtemp(join('/tmp', 'codex-backfill-'));
    const http = createServer();
    const sockets = new WebSocketServer({ server: http });
    sockets.on('connection', socket => socket.on('message', data => {
      const message = JSON.parse(String(data)) as { id?: number; method?: string };
      if (message.id !== undefined) socket.send(JSON.stringify({ id: message.id, result: {} }));
    }));
    const nativeResult: PluginProcessResult = {
      termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'dispose', reason: 'caller' } },
      stdout: new Uint8Array(), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false,
    };
    let settleExit: ((result: PluginProcessResult) => void) | undefined;
    const exited = new Promise<PluginProcessResult>(resolve => { settleExit = resolve; });
    let clockOffset = 0;
    const realNow = Date.now.bind(Date);
    const now = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + clockOffset);
    const controller = new AbortController();
    const dispose = vi.fn(async () => {
      for (const socket of sockets.clients) socket.terminate();
      if (http.listening) await new Promise<void>((resolve, reject) => http.close(error => error ? reject(error) : resolve()));
      settleExit?.(nativeResult);
    });
    const exec = { withSpawnAdmission: admitTestExecSpawn, prepareNativeSocketDirectory: prepareTestNativeSocketDirectory,
      clients: { connectJsonRpc: connectFixtureClient },
      systemTools: { resolve: async () => ({ executable: { kind: 'systemTool', id: 'codex-cli' } }) },
      run: async (request: Parameters<ExecService['run']>[0]) => ({
        ...nativeResult,
        termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
        stdout: new TextEncoder().encode(request.args?.includes('--version') ? 'codex-cli 0.162.1' : ''),
      }),
      spawn: async (request: Parameters<ExecService['spawn']>[0]) => {
        const args = request.args ?? [];
        const socketPath = args[args.indexOf('--listen') + 1]!.slice('unix://'.length);
        await mkdir(dirname(socketPath), { recursive: true });
        setTimeout(() => {
          if (outcome === 'exit') settleExit?.({ ...nativeResult,
            termination: { observed: { kind: 'exit', exitCode: 1 }, requestedBy: { kind: 'none' } },
          });
          else {
            // Simulate a native history backfill outlasting the RPC budget.
            clockOffset += 120_000;
            if (outcome === 'abort') controller.abort();
            else http.listen(socketPath);
          }
        }, 10);
        return { write: async () => undefined, closeStdin: async () => undefined,
          onOutput: () => ({ dispose: () => undefined }), async waitForExit() { return (await this.wait()).termination; },
          wait: () => exited, dispose };
      },
    } as unknown as ExecService; // Only the native process boundary is substituted.
    let server: Awaited<ReturnType<typeof createCodexSharedAppServer>> = null;
    try {
        server = await createCodexSharedAppServer({
          exec, processEnv: {}, platform: 'linux', signal: controller.signal,
        });
        if (!server) throw new Error('Expected supported shared control');
        const opening = server.createClient({ cwd: directory, processEnv: {}, configOverrides: [], disableUserMcpServers: false });
        if (outcome === 'abort') {
          await expect(opening).rejects.toMatchObject({ name: 'AbortError' });
          expect(dispose).toHaveBeenCalledTimes(1);
        } else if (outcome === 'exit') {
          await expect(opening).rejects.toMatchObject({ code: 'agent_startup_transport_failed',
            startupFailure: { reason: 'process_exited', nativeExitCode: 1 },
          });
        } else {
          const client = await opening;
          await client.dispose();
        }
    } finally {
      now.mockRestore();
      await server?.dispose();
      sockets.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32').each([
    ['serializes native socket startup until the first real initialize completes', false, false],
    ['keeps failed native socket startup exclusive through process shutdown', true, false],
    ['preserves native initialization failure alongside failed process cleanup', true, true],
  ] as const)('%s', async (_name, firstInitializeFails, firstCleanupFails) => {
    const directory = await mkdtemp(join(tmpdir(), 'codex-shared-startup-'));
    const guard = join(directory, 'native-startup');
    const sqliteHome = join(directory, 'sqlite');
    const processEnv = { CODEX_HOME: join(directory, 'auth'), CODEX_SQLITE_HOME: sqliteHome };
    const nativeStartupLock = join(userInfo().homedir, '.happier-codex-native-startup.lock');
    const cleanupWasExclusive: boolean[] = [];
    let spawnCount = 0;
    let releaseInitialization: () => void = () => undefined;
    const initializationReady = new Promise<void>(resolve => { releaseInitialization = resolve; });
    const nativeLaunch = Object.freeze({}) as AgentNativeLaunchQualifier;
    const spawnOptions: Parameters<ExecService['spawn']>[1][] = [];
    const probeOptions: Parameters<ExecService['run']>[1][] = [];
    const result = (stdout = ''): PluginProcessResult => ({
      termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
      stdout: new TextEncoder().encode(stdout), stderr: new Uint8Array(),
      stdoutTruncated: false, stderrTruncated: false,
    });
    // Exec is the OS/host process boundary. The actual socket and real plugin
    // client perform the handshake; no provider orchestration is replaced.
    const exec = { withSpawnAdmission: admitTestExecSpawn, prepareNativeSocketDirectory: prepareTestNativeSocketDirectory,
      clients: { connectJsonRpc: connectFixtureClient },
      systemTools: { resolve: async () => ({ executable: { kind: 'systemTool', id: 'codex-cli' } }) },
      run: async (request: Parameters<ExecService['run']>[0], options: Parameters<ExecService['run']>[1]) => {
        probeOptions.push(options);
        return result(request.args?.includes('--version') ? 'codex-cli 0.162.1' : 'realtime_conversation under development false');
      },
      spawn: async (request: Parameters<ExecService['spawn']>[0], options: Parameters<ExecService['spawn']>[1]) => {
        spawnOptions.push(options);
        const shouldFailInitialize = firstInitializeFails && spawnCount++ === 0;
        const startupOwner = readFileSync(nativeStartupLock, 'utf8');
        await mkdir(guard);
        const args = request.args ?? [];
        expect(args).not.toContainEqual(expect.stringMatching(/^sqlite_home=/u));
        expect(request.env?.CODEX_SQLITE_HOME).toBe(sqliteHome);
        const endpoint = args[args.indexOf('--listen') + 1];
        if (!endpoint?.startsWith('unix://')) throw new Error('Expected native Unix endpoint');
        const socketPath = endpoint.slice('unix://'.length);
        await mkdir(dirname(socketPath), { recursive: true });
        const http = createServer();
        const sockets = new WebSocketServer({ server: http });
        sockets.on('connection', socket => socket.on('message', async data => {
          const message = JSON.parse(String(data)) as { id?: number; method?: string };
          if (message.method === 'initialize') {
            await initializationReady;
            if (shouldFailInitialize) {
              socket.send(JSON.stringify({ id: message.id, error: { code: -32000, message: 'fixture initialize failed' } }));
              return;
            }
            await rm(guard, { recursive: true });
            socket.send(JSON.stringify({ id: message.id, result: {} }));
          } else if (message.id !== undefined) {
            socket.send(JSON.stringify({ id: message.id, result: { pong: true } }));
          }
        }));
        await new Promise<void>(resolve => http.listen(socketPath, resolve));
        let settleExit: ((exit: PluginProcessResult) => void) | undefined;
        const exited = new Promise<PluginProcessResult>(resolve => { settleExit = resolve; });
        return {
          pid: process.pid, write: async () => undefined, closeStdin: async () => undefined,
          onOutput: () => ({ dispose: () => undefined }), async waitForExit() { return (await this.wait()).termination; },
          wait: async () => await exited,
          dispose: async () => {
            if (shouldFailInitialize) {
              let observedOwner: string | null = null;
              try { observedOwner = readFileSync(nativeStartupLock, 'utf8'); } catch { /* An absent owner means unlocked cleanup. */ }
              cleanupWasExclusive.push(observedOwner === startupOwner);
            }
            for (const socket of sockets.clients) socket.terminate();
            await new Promise<void>((resolve, reject) => http.close(error => error ? reject(error) : resolve()));
            sockets.close();
            await rm(guard, { recursive: true, force: true });
            settleExit?.(result());
            if (shouldFailInitialize && firstCleanupFails) throw new Error('fixture native disposal failed');
          },
        };
      },
    } as unknown as ExecService; // A deliberately narrow fixture for the host-owned process boundary.
    const servers: NonNullable<Awaited<ReturnType<typeof createCodexSharedAppServer>>>[] = [];
    const clients: Awaited<ReturnType<(typeof servers)[number]['createClient']>>[] = [];
    const debug = vi.fn();
    const opening = Promise.allSettled([0, 1].map(async index => {
        const server = await createCodexSharedAppServer({
          exec, processEnv, platform: 'linux', nativeLaunch, logger: { debug },
          dependencies: {
            createRuntimeDirectory: async () => await mkdtemp(join('/tmp', `c-${index}-`)),
            removeRuntimeDirectory: async path => await rm(path, { recursive: true, force: true }),
          },
        });
        if (!server) throw new Error('Expected supported shared control');
        servers.push(server);
        const client = await server.createClient({ cwd: directory, processEnv, configOverrides: [], disableUserMcpServers: false });
        clients.push(client);
        return await client.request('test/ping');
    }));
    try {
      await vi.waitFor(() => expect(debug.mock.calls.filter(([message]) => message === 'Codex native startup is waiting for another start')).toHaveLength(1));
      releaseInitialization();
      const outcomes = await opening;
      expect(outcomes).toEqual(expect.arrayContaining([
        firstInitializeFails ? { status: 'rejected', reason: firstCleanupFails
          ? expect.objectContaining({ name: 'AggregateError', errors: [expect.objectContaining({ code: -32000 }), expect.objectContaining({ message: 'fixture native disposal failed' })] })
          : expect.any(Error) } : { status: 'fulfilled', value: { pong: true } },
        { status: 'fulfilled', value: { pong: true } },
      ]));
      if (firstInitializeFails && firstCleanupFails) {
        expect(outcomes).toContainEqual(expect.objectContaining({ status: 'rejected', reason: expect.objectContaining({
          cause: expect.objectContaining({ code: -32000 }), failureCause: expect.objectContaining({ phase: 'client_start',
            actionCause: expect.objectContaining({ errorCode: '-32000' }) }),
        }) }));
      }
      if (firstInitializeFails) expect(cleanupWasExclusive[0]).toBe(true);
      expect(spawnOptions).toEqual([{ nativeLaunch }, { nativeLaunch }]);
      expect(probeOptions.every(options => options === undefined)).toBe(true);
      expect(debug.mock.calls.filter(([message]) => message === 'Codex native startup is waiting for another start')).toHaveLength(1);
      // withExclusiveFileLock can observe the occupied path before its owner
      // record is readable (jsonOwnerFileLock.ts#createWaitReporter).
      const observation = debug.mock.calls.find(([message]) => message === 'Codex native startup is waiting for another start')?.[1];
      expect(debug).toHaveBeenCalledWith(expect.any(String), {
        pid: observation?.pid === null ? null : process.pid,
        heldForMs: observation?.pid === null ? null : expect.any(Number),
        waitedForMs: expect.any(Number),
      });
    } finally {
      releaseInitialization();
      await opening;
      await Promise.all(clients.map(client => client.dispose()));
      await Promise.all(servers.map(server => server.dispose()));
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('uses the canonical app-server startup budget for the shared-control version probe', async () => {
    const run = vi.fn(async () => ({
      stdout: new TextEncoder().encode('codex-cli 0.131.0'),
      stderr: new Uint8Array(),
      exitCode: 0,
    }));
    const server = await createCodexSharedAppServer({
      exec: {
        withSpawnAdmission: admitTestExecSpawn, prepareNativeSocketDirectory: prepareTestNativeSocketDirectory,
        systemTools: { resolve: vi.fn(async () => ({ executable: { kind: 'systemTool', id: 'codex-cli' } })) },
        run,
      } as never,
      processEnv: {},
      platform: 'linux',
      dependencies: {
        createRuntimeDirectory: async () => '/tmp/happier-codex-version-probe',
        removeRuntimeDirectory: async () => undefined,
      },
    });

    expect(run).toHaveBeenCalledWith(expect.objectContaining({
      args: ['--version'],
      timeoutMs: 60_000,
    }), undefined);
    await server?.dispose();
  });

  it('keeps one private socket server while its published socket becomes connectable', async () => {
    const processHandle = {
      dispose: vi.fn(async () => undefined),
      async waitForExit() { return (await this.wait()).termination; },
      wait: vi.fn(async () => await new Promise<PluginProcessResult>(() => undefined)),
    };
    const spawn = vi.fn(async () => processHandle);
    const privatePath = '/private/native/app-server.sock';
    const createClient = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('PRIVATE_CONNECT_SENTINEL'), {
        code: 'ECONNREFUSED', syscall: 'connect', path: privatePath,
      }))
      .mockImplementationOnce(async (params: unknown) => ({ params }));
    const removeRuntimeDirectory = vi.fn(async () => undefined);
    const waitForSocket = vi.fn(async () => undefined);
    const server = await createCodexSharedAppServer({
      exec: {
        withSpawnAdmission: admitTestExecSpawn, prepareNativeSocketDirectory: prepareTestNativeSocketDirectory,
        systemTools: { resolve: vi.fn(async () => ({ executable: { kind: 'systemTool', id: 'codex-cli' } })) },
        run: async () => versionResult('codex-cli 0.131.0'),
        spawn,
      } as never,
      processEnv: { HOME: osBoundary.home },
      platform: 'linux',
      dependencies: {
        createRuntimeDirectory: async () => '/tmp/happier-codex-private',
        waitForSocket,
        removeRuntimeDirectory,
        createClient: createClient as never,
        probeRealtime: async () => true,
      },
    });

    expect(server?.endpoint).toBe('unix:///tmp/happier-codex-private/private/app-server.sock');
    await server?.createClient({
      cwd: '/repo',
      processEnv: {
        HOME: osBoundary.home,
        HAPPIER_CODEX_APP_SERVER_STARTUP_RPC_TIMEOUT_MS: '90000',
      },
      configOverrides: ['model="gpt-5"'],
      disableUserMcpServers: false,
    });
    expect(spawn).toHaveBeenCalledWith(expect.objectContaining({
      args: [
        'app-server', '--listen', 'unix:///tmp/happier-codex-private/private/app-server.sock',
        '--enable', 'realtime_conversation',
        '-c', 'model="gpt-5"',
      ],
    }), undefined);
    expect(waitForSocket).toHaveBeenCalledWith(
      '/tmp/happier-codex-private/private/app-server.sock',
      processHandle,
      undefined,
    );
    expect(createClient).toHaveBeenCalledWith(expect.objectContaining({
      transport: {
        kind: 'unixWebSocket',
        socketPath: '/tmp/happier-codex-private/private/app-server.sock',
        realtimeConversationAdvertised: true,
      },
    }));
    expect(createClient).toHaveBeenCalledTimes(2);
    expect(spawn).toHaveBeenCalledTimes(1);
    await server?.dispose();
    expect(processHandle.dispose).toHaveBeenCalledTimes(1);
    expect(removeRuntimeDirectory).toHaveBeenCalledWith('/tmp/happier-codex-private');
  });

  it.each([
    ['linux', 'codex-cli 0.130.0', false],
    ['win32', 'codex-cli 0.153.0', false],
    ['win32', 'codex-cli 0.154.0', false],
    ['win32', 'codex-cli 0.999.0', false],
  ] as const)('uses the first safe shared app-server release on %s: %s', async (platform, version, expected) => {
    const spawn = vi.fn();
    const server = await createCodexSharedAppServer({
      exec: { withSpawnAdmission: admitTestExecSpawn, prepareNativeSocketDirectory: prepareTestNativeSocketDirectory, systemTools: { resolve: async () => ({ executable: { kind: 'systemTool', id: 'codex-cli' } }) },
        run: async () => versionResult(version), spawn } as never,
      processEnv: {},
      platform,
      dependencies: {
        createRuntimeDirectory: async () => '/tmp/happier-codex-version-gate',
        removeRuntimeDirectory: async () => undefined,
      },
    });
    expect(Boolean(server)).toBe(expected);
    expect(spawn).not.toHaveBeenCalled();
    await server?.dispose();
  });

  it('declines placed native-socket opens before discovering or probing codex-cli', async () => {
    const resolve = vi.fn(async () => ({ executable: { kind: 'systemTool', id: 'codex-cli' } }));
    const run = vi.fn(async () => versionResult('codex-cli 0.162.1'));
    const server = await createCodexSharedAppServer({
      exec: {
        withSpawnAdmission: admitTestExecSpawn,
        prepareNativeSocketDirectory: async () => {
          throw new PluginError({ code: 'plugin_exec_native_socket_unavailable', message: 'Placed Session' });
        },
        systemTools: { resolve },
        run,
        spawn: vi.fn(),
      } as never,
      processEnv: {},
      platform: 'linux',
    });
    expect(server).toBeNull();
    expect(resolve).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform !== 'linux')('skips host-local version probe on stdio fallback when CODEX_SQLITE_HOME is a placed guest path', async () => {
    const probes: string[] = [];
    const exec = {
      withSpawnAdmission: admitTestExecSpawn,
      systemTools: { resolve: async () => ({ executable: { kind: 'systemTool', id: 'codex-cli' }, executablePath: '/guest/codex' }) },
      run: async (request: Parameters<ExecService['run']>[0]) => {
        probes.push(request.args.join(' '));
        return versionResult(request.args.includes('--version') ? 'codex-cli 0.162.1' : '');
      },
      clients: {
        spawn: async () => ({
          client: {
            request: async () => ({ userAgent: 'happier_cli/0.162.1 (fixture)' }),
            notify: async () => undefined,
            onRequest: () => ({ dispose() {} }),
            onNotification: () => ({ dispose() {} }),
          },
          process: {
            wait: async () => new Promise<PluginProcessResult>(() => undefined),
            waitForExit: async () => new Promise(() => undefined),
            dispose: async () => undefined,
          },
          dispose: async () => undefined,
        }),
      },
    } as unknown as ExecService;
    const guestHome = join(osBoundary.home, 'nonexistent-guest-home');
    const client = await createCodexNativeAppServerClient({
      exec,
      cwd: osBoundary.home,
      processEnv: { CODEX_HOME: guestHome, CODEX_SQLITE_HOME: guestHome },
    });
    try {
      expect(probes).toEqual(['features list']);
    } finally {
      await client.dispose();
    }
  });

  it('runs version and realtime feature probes in one parallel wave for confined stdio launches', async () => {
    const started = new Set<string>();
    const bothStarted = Promise.withResolvers<void>();
    const exec = {
      withSpawnAdmission: admitTestExecSpawn,
      systemTools: { resolve: async () => ({ executable: { kind: 'systemTool', id: 'codex-cli' }, executablePath: '/guest/codex' }) },
      run: async (request: Parameters<ExecService['run']>[0]) => {
        const key = request.args.join(' ');
        started.add(key);
        if (started.has('--version') && started.has('features list')) bothStarted.resolve();
        await Promise.race([
          bothStarted.promise,
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`Probes ran sequentially: ${[...started].join(', ')}`)), 250)),
        ]);
        return versionResult(key === '--version' ? 'codex-cli 0.167.0' : '');
      },
      clients: { spawn: vi.fn() },
    } as unknown as ExecService;
    await expect(createCodexNativeAppServerClient({
      exec,
      cwd: osBoundary.home,
      processEnv: { CODEX_HOME: join(osBoundary.home, 'nonexistent-guest-home') },
      toolRestrictionRequired: true,
    })).rejects.toMatchObject({ code: 'codex_tool_restriction_unsupported_runtime' });
    expect([...started].sort()).toEqual(['--version', 'features list']);
  });

  it('overlaps version and realtime feature probes in one wave for shared app-server cold start', async () => {
    const started: string[] = [];
    const bothStarted = Promise.withResolvers<void>();
    const exec = {
      withSpawnAdmission: admitTestExecSpawn,
      prepareNativeSocketDirectory: prepareTestNativeSocketDirectory,
      systemTools: { resolve: async () => ({ executable: { kind: 'systemTool', id: 'codex-cli' }, executablePath: '/usr/local/bin/codex' }) },
      run: async (request: Parameters<ExecService['run']>[0]) => {
        const key = request.args.join(' ');
        started.push(key);
        if (started.includes('--version') && started.includes('features list')) bothStarted.resolve();
        await Promise.race([
          bothStarted.promise,
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`Probes ran sequentially: ${started.join(', ')}`)), 250)),
        ]);
        return versionResult(key === '--version' ? 'codex-cli 0.162.1' : 'realtime_conversation under development true');
      },
      spawn: vi.fn(async () => ({
        dispose: async () => undefined,
        waitForExit: async () => ({ observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } }),
        wait: async () => await new Promise<PluginProcessResult>(() => undefined),
      })),
    } as unknown as ExecService;
    const createClient = vi.fn(async () => ({ dispose: async () => undefined }));
    const server = await createCodexSharedAppServer({
      exec,
      processEnv: {},
      platform: 'linux',
      dependencies: {
        createRuntimeDirectory: async () => '/tmp/happier-codex-parallel-shared',
        removeRuntimeDirectory: async () => undefined,
        waitForSocket: async () => undefined,
        createClient: createClient as never,
      },
    });
    expect(server).not.toBeNull();
    await server?.createClient({ cwd: '/repo', processEnv: {}, configOverrides: [], disableUserMcpServers: false });
    expect(started.sort()).toEqual(['--version', 'features list']);
    expect(createClient).toHaveBeenCalledWith(expect.objectContaining({
      transport: expect.objectContaining({ realtimeConversationAdvertised: true }),
    }));
    await server?.dispose();
  });
});
