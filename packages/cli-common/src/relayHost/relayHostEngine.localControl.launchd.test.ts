import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import * as nodeOs from 'node:os';
import { delimiter, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

async function mockLaunchdLocalControlModules(params: Readonly<{
  calls: Array<{ cmd: string; args: readonly string[] }>;
  spawnSync?: (cmd: string, args: readonly string[]) => Readonly<{ status: number; stdout: string; stderr: string }>;
}>): Promise<void> {
  vi.doMock('node:child_process', async () => {
    const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
    return {
      ...actual,
      spawnSync: (cmd: string, args?: readonly string[]) => {
        const normalizedArgs = Array.isArray(args) ? args : [];
        params.calls.push({ cmd, args: normalizedArgs });
        return params.spawnSync?.(cmd, normalizedArgs) ?? { status: 0, stdout: '', stderr: '' };
      },
    };
  });

  vi.doMock('../firstPartyRuntime/relayRuntime.js', async () => {
    const actual = await vi.importActual<typeof import('../firstPartyRuntime/relayRuntime.js')>('../firstPartyRuntime/relayRuntime.js');
    return {
      ...actual,
      checkRelayRuntimeHealth: async ({ host, port, path }: Readonly<{ host: string; port: number; path: string }>) => ({
        reachable: true,
        portOpen: true,
        pingOk: true,
        url: `http://${host}:${port}${path}`,
        statusCode: 200,
        version: 'test-version',
      }),
    };
  });
}

describe('RelayHostEngine (local launchd control)', () => {
  let testHomeDir = '';

  beforeEach(async () => {
    testHomeDir = await mkdtemp(join(nodeOs.tmpdir(), 'relay-host-launchd-control-'));
    await writeFile(join(testHomeDir, 'launchctl'), '', { mode: 0o755 });
    vi.stubEnv('PATH', [testHomeDir, process.env.PATH].join(delimiter));
    vi.doMock('node:os', () => ({ ...nodeOs, homedir: () => testHomeDir }));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.doUnmock('node:os');
    await rm(testHomeDir, { recursive: true, force: true });
  });

  it.each([
    { name: 'retained disabled plist', retained: true, override: 'disabled', enabled: false, active: false, succeeds: true },
    { name: 'retained plist without an override', retained: true, override: '', enabled: true, active: false, succeeds: false },
    { name: 'deregistered service', retained: false, override: '', enabled: null, active: null, succeeds: true },
    { name: 'unreadable login override', retained: true, override: null, enabled: null, active: false, succeeds: false },
    { name: 'unreadable service registration', retained: true, registrationUnreadable: true, override: '', enabled: null, active: null, succeeds: false },
  ])('checks quarantine with $name', { timeout: 30_000 }, async ({ registrationUnreadable, retained, override, enabled, active, succeeds }) => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    const getuid = Object.getOwnPropertyDescriptor(process, 'getuid');
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    Object.defineProperty(process, 'getuid', { value: () => 501, configurable: true });

    try {
      const { resolveRelayRuntimeDefaults } = await import('../firstPartyRuntime/relayRuntime.js');
      const defaults = resolveRelayRuntimeDefaults({ platform: 'darwin', mode: 'user', channel: 'stable', homeDir: testHomeDir });
      await mkdir(defaults.installRoot, { recursive: true });
      await writeFile(join(defaults.installRoot, 'self-host-state.json'), JSON.stringify({ version: 'test-version' }));
      const launchAgents = join(testHomeDir, 'Library', 'LaunchAgents');
      const plist = join(launchAgents, 'happier-server.plist');
      if (retained) {
        await mkdir(launchAgents, { recursive: true });
        await writeFile(plist, '<plist/>');
      }

      vi.doMock('node:child_process', async (importOriginal) => ({
        ...await importOriginal<typeof import('node:child_process')>(),
        execFile: () => { throw new Error('Unexpected asynchronous service command'); },
        spawnSync: (cmd: string, args: readonly string[]) => {
          expect(cmd).toBe('launchctl');
          if (args[0] === 'list') {
            return registrationUnreadable
              ? { status: 1, stdout: '', stderr: 'Operation not permitted' }
              : { status: 113, stdout: '', stderr: 'Could not find specified service' };
          }
          if (args[0] === 'print-disabled') {
            return override === null
              ? { status: 1, stdout: '', stderr: 'Operation not permitted' }
              : { status: 0, stdout: `disabled services = {\n${override ? `"happier-server" => ${override}\n` : ''}}\n`, stderr: '' };
          }
          return { status: 0, stdout: '', stderr: '' };
        },
      }));
      vi.doMock('node:net', async (importOriginal) => ({
        ...await importOriginal<typeof import('node:net')>(),
        createConnection: () => {
          const socket = Object.assign(new EventEmitter(), { setTimeout() {}, destroy() {} });
          queueMicrotask(() => socket.emit('error', new Error('No relay listener')));
          return socket;
        },
      }));

      const { createRelayHostEngine } = await import('./relayHostEngine.js');
      const engine = createRelayHostEngine({
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async () => { throw new Error('Unexpected remote command'); },
        copyLocalDirectoryToRemote: async () => { throw new Error('Unexpected remote copy'); },
        installRemoteComponent: async () => { throw new Error('Unexpected remote install'); },
      });
      const target = { target: { kind: 'local' }, mode: 'user', channel: 'stable' } as const;
      const quarantine = engine.control({ ...target, action: 'quarantine' });
      if (succeeds) await expect(quarantine).resolves.toBeUndefined();
      else await expect(quarantine).rejects.toThrow(/Failed to quarantine the Home/);

      await expect(engine.readStatus(target)).resolves.toMatchObject({ service: { enabled, active } });
      if (retained) await expect(readFile(plist, 'utf8')).resolves.toBe('<plist/>');
    } finally {
      Object.defineProperty(process, 'platform', platform);
      if (getuid) Object.defineProperty(process, 'getuid', getuid);
      else Reflect.deleteProperty(process, 'getuid');
      vi.doUnmock('node:child_process');
      vi.doUnmock('node:net');
      vi.resetModules();
    }
  });

  it('waits for the launchd service PID to exit before checking the stop postcondition', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    const getuid = Object.getOwnPropertyDescriptor(process, 'getuid');
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    Object.defineProperty(process, 'getuid', { value: () => 501, configurable: true });
    const target = 'gui/501/happier-server';
    const pid = 123;
    let recordBootout!: () => void;
    const bootout = new Promise<void>((resolve) => { recordBootout = resolve; });
    let recordProcessExit!: () => void;
    const processExit = new Promise<void>((resolve) => { recordProcessExit = resolve; });
    let alive = true;
    let probedWhileAlive = false;
    const stopCalls: string[] = [];

    vi.doMock('node:child_process', async (importOriginal) => {
      const actual = await importOriginal<typeof import('node:child_process')>();
      return {
        ...actual,
        spawnSync: (cmd: string, args: readonly string[]) => {
          if (cmd === 'launchctl' && (args[0] === 'print' || args[0] === 'bootout')) {
            stopCalls.push([cmd, ...args].join(' '));
          }
          if (cmd === 'launchctl' && args[0] === 'bootout') recordBootout();
          if (cmd === 'launchctl' && (args[0] === 'list' || (args[0] === 'print' && args[1] === target))) {
            if (!alive) return { status: 113, stdout: '', stderr: 'Could not find service "happier-server"' };
            if (args[0] === 'list') {
              probedWhileAlive = true;
              return { status: 0, stdout: `${pid}\t0\thappier-server`, stderr: '' };
            }
            return { status: 0, stdout: `state = running\npid = ${pid}\n`, stderr: '' };
          }
          return { status: 0, stdout: '', stderr: '' };
        },
        execFile: (cmd: string, args: readonly string[], _options: unknown, callback: (error: null, stdout: string, stderr: string) => void) => {
          stopCalls.push([cmd, ...args].join(' '));
          const child = new EventEmitter();
          void processExit.then(() => {
            callback(null, '', '');
            child.emit('close', 0);
          });
          return child;
        },
      };
    });

    try {
      const { createRelayHostEngine } = await import('./relayHostEngine.js');
      const engine = createRelayHostEngine({
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async () => ({ status: 0, stdout: '', stderr: '' }),
        copyLocalDirectoryToRemote: async () => {},
        installRemoteComponent: async () => ({ binaryPath: '/tmp/happier-server', versionId: 'test' }),
      });
      const stopping = engine.control({ target: { kind: 'local' }, mode: 'user', channel: 'stable', action: 'stop' });
      const outcome = stopping.then(() => 'resolved' as const, (error: unknown) => error);
      await Promise.race([bootout, outcome]);
      const beforeExit = await Promise.race([
        outcome,
        new Promise<'pending'>((resolve) => setImmediate(() => resolve('pending'))),
      ]);
      alive = false;
      recordProcessExit();
      expect(beforeExit).toBe('pending');
      await expect(stopping).resolves.toBeUndefined();
      expect(probedWhileAlive).toBe(false);
      expect(stopCalls).toEqual([`launchctl print ${target}`, `launchctl bootout ${target}`, `/usr/bin/caffeinate -w ${pid}`]);
    } finally {
      Object.defineProperty(process, 'platform', platform);
      if (getuid) Object.defineProperty(process, 'getuid', getuid);
      else Reflect.deleteProperty(process, 'getuid');
      vi.doUnmock('node:child_process');
      vi.resetModules();
    }
  });

  it('bootstraps the launchd service when starting the local relay runtime', async () => {
    const originalPlatform = process.platform;
    const originalGetuid = (process as unknown as { getuid?: (() => number) | undefined }).getuid;

    Object.defineProperty(process, 'platform', { value: 'darwin' });
    (process as unknown as { getuid?: (() => number) | undefined }).getuid = () => 501;

    const calls: Array<{ cmd: string; args: readonly string[] }> = [];

    try {
      await mockLaunchdLocalControlModules({ calls });

      const { createRelayHostEngine } = await import('./relayHostEngine.js');

      const engine = createRelayHostEngine({
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async () => ({ status: 0, stdout: '', stderr: '' }),
        copyLocalDirectoryToRemote: async () => {},
        installRemoteComponent: async () => ({ binaryPath: '$HOME/.happier/happier-server/current/happier-server', versionId: 'publicdev-1' }),
      });

      await engine.control({
        target: { kind: 'local' },
        mode: 'user',
        channel: 'stable',
        action: 'start',
      });

      const launchctlCalls = calls.filter((call) => call.cmd === 'launchctl').map((call) => call.args.join(' '));
      expect(launchctlCalls).toContain(`bootstrap gui/501 ${join(testHomeDir, 'Library', 'LaunchAgents', 'happier-server.plist')}`);
      expect(launchctlCalls).toContain('enable gui/501/happier-server');
      expect(launchctlCalls).toContain('kickstart -k gui/501/happier-server');
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform });
      if (originalGetuid) (process as unknown as { getuid?: (() => number) | undefined }).getuid = originalGetuid;
      else delete (process as unknown as { getuid?: (() => number) | undefined }).getuid;
      vi.doUnmock('node:child_process');
      vi.doUnmock('../firstPartyRuntime/relayRuntime.js');
      vi.resetModules();
      vi.clearAllMocks();
    }
  });

  it('bootstraps the launchd service when restarting the local relay runtime', async () => {
    const originalPlatform = process.platform;
    const originalGetuid = (process as unknown as { getuid?: (() => number) | undefined }).getuid;

    Object.defineProperty(process, 'platform', { value: 'darwin' });
    (process as unknown as { getuid?: (() => number) | undefined }).getuid = () => 501;

    const calls: Array<{ cmd: string; args: readonly string[] }> = [];

    try {
      await mockLaunchdLocalControlModules({ calls });

      const { createRelayHostEngine } = await import('./relayHostEngine.js');

      const engine = createRelayHostEngine({
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async () => ({ status: 0, stdout: '', stderr: '' }),
        copyLocalDirectoryToRemote: async () => {},
        installRemoteComponent: async () => ({ binaryPath: '$HOME/.happier/happier-server/current/happier-server', versionId: 'publicdev-1' }),
      });

      await engine.control({
        target: { kind: 'local' },
        mode: 'user',
        channel: 'stable',
        action: 'restart',
      });

      const launchctlCalls = calls.filter((call) => call.cmd === 'launchctl').map((call) => call.args.join(' '));
      expect(launchctlCalls).toContain('kickstart -k gui/501/happier-server');
      expect(launchctlCalls).not.toContain(`bootstrap gui/501 ${join(testHomeDir, 'Library', 'LaunchAgents', 'happier-server.plist')}`);
      expect(launchctlCalls).not.toContain(`load -w ${join(testHomeDir, 'Library', 'LaunchAgents', 'happier-server.plist')}`);
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform });
      if (originalGetuid) (process as unknown as { getuid?: (() => number) | undefined }).getuid = originalGetuid;
      else delete (process as unknown as { getuid?: (() => number) | undefined }).getuid;
      vi.doUnmock('node:child_process');
      vi.doUnmock('../firstPartyRuntime/relayRuntime.js');
      vi.resetModules();
      vi.clearAllMocks();
    }
  });

  it('falls back to bootstrapping launchd when restart kickstart fails', async () => {
    const originalPlatform = process.platform;
    const originalGetuid = (process as unknown as { getuid?: (() => number) | undefined }).getuid;

    Object.defineProperty(process, 'platform', { value: 'darwin' });
    (process as unknown as { getuid?: (() => number) | undefined }).getuid = () => 501;

    const calls: Array<{ cmd: string; args: readonly string[] }> = [];
    let kickstartFailedOnce = false;

    try {
      await mockLaunchdLocalControlModules({
        calls,
        spawnSync: (cmd, normalizedArgs) => {
          if (cmd === 'launchctl' && normalizedArgs.join(' ') === 'kickstart -k gui/501/happier-server' && !kickstartFailedOnce) {
            kickstartFailedOnce = true;
            return { status: 5, stdout: '', stderr: 'kickstart failed' };
          }
          return { status: 0, stdout: '', stderr: '' };
        },
      });

      const { createRelayHostEngine } = await import('./relayHostEngine.js');

      const engine = createRelayHostEngine({
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async () => ({ status: 0, stdout: '', stderr: '' }),
        copyLocalDirectoryToRemote: async () => {},
        installRemoteComponent: async () => ({ binaryPath: '$HOME/.happier/happier-server/current/happier-server', versionId: 'publicdev-1' }),
      });

      await engine.control({
        target: { kind: 'local' },
        mode: 'user',
        channel: 'stable',
        action: 'restart',
      });

      const launchctlCalls = calls.filter((call) => call.cmd === 'launchctl').map((call) => call.args.join(' '));
      expect(launchctlCalls).toContain(`bootstrap gui/501 ${join(testHomeDir, 'Library', 'LaunchAgents', 'happier-server.plist')}`);
      expect(launchctlCalls).toContain('enable gui/501/happier-server');
      expect(launchctlCalls).toContain('kickstart -k gui/501/happier-server');
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform });
      if (originalGetuid) (process as unknown as { getuid?: (() => number) | undefined }).getuid = originalGetuid;
      else delete (process as unknown as { getuid?: (() => number) | undefined }).getuid;
      vi.doUnmock('node:child_process');
      vi.doUnmock('../firstPartyRuntime/relayRuntime.js');
      vi.resetModules();
      vi.clearAllMocks();
    }
  });

  it('bootstraps the system launchd service when starting the relay runtime in system mode', async () => {
    const originalPlatform = process.platform;
    const originalGetuid = (process as unknown as { getuid?: (() => number) | undefined }).getuid;

    Object.defineProperty(process, 'platform', { value: 'darwin' });
    (process as unknown as { getuid?: (() => number) | undefined }).getuid = () => 0;

    const calls: Array<{ cmd: string; args: readonly string[] }> = [];

    try {
      await mockLaunchdLocalControlModules({ calls });

      const { createRelayHostEngine } = await import('./relayHostEngine.js');

      const engine = createRelayHostEngine({
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async () => ({ status: 0, stdout: '', stderr: '' }),
        copyLocalDirectoryToRemote: async () => {},
        installRemoteComponent: async () => ({ binaryPath: '$HOME/.happier/happier-server/current/happier-server', versionId: 'publicdev-1' }),
      });

      await engine.control({
        target: { kind: 'local' },
        mode: 'system',
        channel: 'stable',
        action: 'start',
      });

      const launchctlCalls = calls.filter((call) => call.cmd === 'launchctl').map((call) => call.args.join(' '));
      expect(launchctlCalls).toContain('bootstrap system /Library/LaunchDaemons/happier-server.plist');
      expect(launchctlCalls).toContain('enable system/happier-server');
      expect(launchctlCalls).toContain('kickstart -k system/happier-server');
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform });
      if (originalGetuid) (process as unknown as { getuid?: (() => number) | undefined }).getuid = originalGetuid;
      else delete (process as unknown as { getuid?: (() => number) | undefined }).getuid;
      vi.doUnmock('node:child_process');
      vi.doUnmock('../firstPartyRuntime/relayRuntime.js');
      vi.resetModules();
      vi.clearAllMocks();
    }
  });

  it('bootstraps the system launchd service when restarting the relay runtime in system mode', async () => {
    const originalPlatform = process.platform;
    const originalGetuid = (process as unknown as { getuid?: (() => number) | undefined }).getuid;

    Object.defineProperty(process, 'platform', { value: 'darwin' });
    (process as unknown as { getuid?: (() => number) | undefined }).getuid = () => 0;

    const calls: Array<{ cmd: string; args: readonly string[] }> = [];

    try {
      await mockLaunchdLocalControlModules({ calls });

      const { createRelayHostEngine } = await import('./relayHostEngine.js');

      const engine = createRelayHostEngine({
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async () => ({ status: 0, stdout: '', stderr: '' }),
        copyLocalDirectoryToRemote: async () => {},
        installRemoteComponent: async () => ({ binaryPath: '$HOME/.happier/happier-server/current/happier-server', versionId: 'publicdev-1' }),
      });

      await engine.control({
        target: { kind: 'local' },
        mode: 'system',
        channel: 'stable',
        action: 'restart',
      });

      const launchctlCalls = calls.filter((call) => call.cmd === 'launchctl').map((call) => call.args.join(' '));
      expect(launchctlCalls).toContain('kickstart -k system/happier-server');
      expect(launchctlCalls).not.toContain('bootstrap system /Library/LaunchDaemons/happier-server.plist');
      expect(launchctlCalls).not.toContain('load -w /Library/LaunchDaemons/happier-server.plist');
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform });
      if (originalGetuid) (process as unknown as { getuid?: (() => number) | undefined }).getuid = originalGetuid;
      else delete (process as unknown as { getuid?: (() => number) | undefined }).getuid;
      vi.doUnmock('node:child_process');
      vi.doUnmock('../firstPartyRuntime/relayRuntime.js');
      vi.resetModules();
      vi.clearAllMocks();
    }
  });

  it('falls back to system bootstrapping when restart kickstart fails in system mode', async () => {
    const originalPlatform = process.platform;
    const originalGetuid = (process as unknown as { getuid?: (() => number) | undefined }).getuid;

    Object.defineProperty(process, 'platform', { value: 'darwin' });
    (process as unknown as { getuid?: (() => number) | undefined }).getuid = () => 0;

    const calls: Array<{ cmd: string; args: readonly string[] }> = [];
    let kickstartFailedOnce = false;

    try {
      await mockLaunchdLocalControlModules({
        calls,
        spawnSync: (cmd, normalizedArgs) => {
          if (cmd === 'launchctl' && normalizedArgs.join(' ') === 'kickstart -k system/happier-server' && !kickstartFailedOnce) {
            kickstartFailedOnce = true;
            return { status: 5, stdout: '', stderr: 'kickstart failed' };
          }
          return { status: 0, stdout: '', stderr: '' };
        },
      });

      const { createRelayHostEngine } = await import('./relayHostEngine.js');

      const engine = createRelayHostEngine({
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async () => ({ status: 0, stdout: '', stderr: '' }),
        copyLocalDirectoryToRemote: async () => {},
        installRemoteComponent: async () => ({ binaryPath: '$HOME/.happier/happier-server/current/happier-server', versionId: 'publicdev-1' }),
      });

      await engine.control({
        target: { kind: 'local' },
        mode: 'system',
        channel: 'stable',
        action: 'restart',
      });

      const launchctlCalls = calls.filter((call) => call.cmd === 'launchctl').map((call) => call.args.join(' '));
      expect(launchctlCalls).toContain('bootstrap system /Library/LaunchDaemons/happier-server.plist');
      expect(launchctlCalls).toContain('enable system/happier-server');
      expect(launchctlCalls).toContain('kickstart -k system/happier-server');
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform });
      if (originalGetuid) (process as unknown as { getuid?: (() => number) | undefined }).getuid = originalGetuid;
      else delete (process as unknown as { getuid?: (() => number) | undefined }).getuid;
      vi.doUnmock('node:child_process');
      vi.doUnmock('../firstPartyRuntime/relayRuntime.js');
      vi.resetModules();
      vi.clearAllMocks();
    }
  });
});
