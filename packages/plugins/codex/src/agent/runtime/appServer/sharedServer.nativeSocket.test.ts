import { mkdir, mkdtemp, rm, stat, symlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { ExecService, PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import { createCodexSharedAppServer } from './sharedServer';
import { admitTestExecSpawn, CODEX_RAW_PROXY_FIXTURE_SCRIPT, createCodexControlSocketFixture } from './client.test-support';
import { createManagedJsonRpcTestClient } from '../../../../../../../apps/cli/src/testkit/process/managedJsonRpc';

type NativeLaunch = NonNullable<NonNullable<Parameters<ExecService['spawn']>[1]>['nativeLaunch']>;
const osBoundary = vi.hoisted(() => ({ home: '' }));
vi.mock('node:os', async importOriginal => {
  const os = await importOriginal<typeof import('node:os')>();
  return { ...os, userInfo: () => ({ ...os.userInfo(), homedir: osBoundary.home }) };
});
const result = (stdout = ''): PluginProcessResult => ({
  termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
  stdout: new TextEncoder().encode(stdout), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false,
});

// Exec is the native process/filesystem boundary. All socket publication,
// readiness, cancellation, protocol initialization and cleanup owners are real.
it.skipIf(process.platform !== 'linux').each([994, 996])('uses the admitted UID %s native home and proxy without the custodian SQLite path', async uid => {
  const root = await mkdtemp('/tmp/h-cx-');
  osBoundary.home = root;
  const directory = join(root, 'transport');
  const custodianSqliteHome = join(root, 'custodian-sqlite');
  const processEnv = { CODEX_HOME: join(root, 'custodian-auth'), CODEX_SQLITE_HOME: custodianSqliteHome };
  await mkdir(directory, { mode: 0o700 });
  const original = Object.freeze({}) as NativeLaunch;
  const prepared = Object.freeze({}) as NativeLaunch;
  const socketPath = join(directory, 'private', 'app-server.sock');
  const peer = await createCodexControlSocketFixture(join(root, 'peer.sock'), message => message.id === undefined ? undefined : {});
  let proxyConnections = 0;
  let serverSpawns = 0;
  let serverDisposed = false;
  const resolveTool = vi.fn(async () => ({ executable: { kind: 'systemTool', id: 'codex-cli' } }));
  const runProbe = vi.fn(async (request: Parameters<ExecService['run']>[0]) => result(request.args.includes('--version') ? 'codex-cli 0.162.1' : ''));
  const exec = {
    withSpawnAdmission: admitTestExecSpawn,
    systemTools: { resolve: resolveTool },
    run: runProbe,
    prepareNativeSocketDirectory: async (options: { nativeLaunch?: NativeLaunch }) => {
      expect(options.nativeLaunch).toBe(original);
      return { path: directory, nativeLaunch: prepared, nativeProxy: true,
        dispose: async () => { await rm(directory, { recursive: true, force: true }); } };
    },
    spawn: async (request: Parameters<ExecService['spawn']>[0], options: Parameters<ExecService['spawn']>[1]) => {
      serverSpawns++;
      expect(options?.nativeLaunch).toBe(prepared);
      expect(request.args[request.args.indexOf('--listen') + 1]).toBe(`unix://${socketPath}`);
      // The shim supplies this UID's materialized CODEX_HOME. An explicit
      // custodian sqlite_home defeats that projection before native startup.
      expect(request.args.some(arg => arg.startsWith('sqlite_home='))).toBe(false);
      await mkdir(dirname(socketPath), { mode: 0o700 });
      // Mirrors native's alias into /tmp/codex-daemon-UID (0700) and socket0600.
      // A missing target deterministically proves the host never follows it.
      await symlink(`/tmp/codex-daemon-${uid}/not-host-readable.sock`, socketPath);
      const exited = Promise.withResolvers<PluginProcessResult>();
      return {
        wait: () => exited.promise,
        waitForExit: async () => (await exited.promise).termination,
        dispose: async () => { serverDisposed = true; exited.resolve(result()); },
      };
    },
    clients: {
      connectJsonRpc: async () => { throw Object.assign(new Error('Host cannot reach the native socket'), { code: 'EACCES' }); },
      spawn: async (spec: { launch: { args: readonly string[] } }, options: { nativeLaunch?: NativeLaunch }) => {
        expect(options.nativeLaunch).toBe(original);
        expect(spec.launch.args).toEqual(['app-server', 'proxy', '--sock', socketPath]);
        proxyConnections++;
        return await createManagedJsonRpcTestClient({ cwd: root, command: process.execPath,
          args: ['-e', CODEX_RAW_PROXY_FIXTURE_SCRIPT, join(root, 'peer.sock')] });
      },
    },
  } as unknown as ExecService; // Native daemon transport/process adapter fixture.
  const server = await createCodexSharedAppServer({ exec, nativeLaunch: original, processEnv, platform: 'linux' });
  try {
    expect(server).not.toBeNull();
    const client = await server!.createClient({ cwd: root, processEnv, configOverrides: [], disableUserMcpServers: false });
    expect(await client.request('thread/list', {})).toEqual({});
    expect(proxyConnections).toBe(1);
    await expect(stat(custodianSqliteHome)).rejects.toMatchObject({ code: 'ENOENT' });
    await client.dispose();
    resolveTool.mockClear();
    runProbe.mockClear();
    const warmClient = await server!.createClient({ cwd: root, processEnv, configOverrides: [], disableUserMcpServers: false });
    try {
      expect(await warmClient.request('thread/list', {})).toEqual({});
      expect(proxyConnections).toBe(2);
      expect(serverSpawns).toBe(1);
      expect(resolveTool).not.toHaveBeenCalled();
      expect(runProbe).not.toHaveBeenCalled();
    } finally { await warmClient.dispose(); }
  } finally {
    await server?.dispose();
    await peer.close();
    await rm(root, { recursive: true, force: true });
  }
  expect(serverDisposed).toBe(true);
  await expect(stat(directory)).rejects.toMatchObject({ code: 'ENOENT' });
});

it.skipIf(process.platform !== 'linux')('cancels unpublished native socket readiness before launching any proxy and cleans its held directory', async () => {
  const root = await mkdtemp('/tmp/h-cx-');
  osBoundary.home = root;
  const controller = new AbortController();
  let disposed = false;
  let proxyStarted = false;
  const exec = {
    withSpawnAdmission: admitTestExecSpawn,
    systemTools: { resolve: async () => ({ executable: { kind: 'systemTool', id: 'codex-cli' } }) },
    run: async (request: Parameters<ExecService['run']>[0]) => result(request.args.includes('--version') ? 'codex-cli 0.162.1' : ''),
    prepareNativeSocketDirectory: async () => ({ path: root, nativeProxy: true,
      dispose: async () => { await rm(root, { recursive: true, force: true }); } }),
    spawn: async () => { controller.abort(); return { wait: () => new Promise<PluginProcessResult>(() => {}), dispose: async () => { disposed = true; } }; },
    clients: { spawn: async () => { proxyStarted = true; throw new Error('No proxy before publication'); } },
  } as unknown as ExecService;
  const server = await createCodexSharedAppServer({ exec, processEnv: { CODEX_SQLITE_HOME: root }, signal: controller.signal, platform: 'linux' });
  try {
    await expect(server!.createClient({ cwd: root, processEnv: { CODEX_SQLITE_HOME: root }, configOverrides: [], disableUserMcpServers: false })).rejects.toBeDefined();
    expect(proxyStarted).toBe(false);
    expect(disposed).toBe(true);
    await expect(stat(root)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally { await server?.dispose(); await rm(root, { recursive: true, force: true }); }
});
