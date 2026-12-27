import { EventEmitter } from 'node:events';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { projectPath } from '@/projectPath';
import { createEnvKeyScope } from '@/testkit/env/envScope';

const spawnMock = vi.fn((..._args: any[]) => ({ pid: 123, unref() {} }));
const installedEntrypoint = '/opt/happier/package-dist/index.mjs';
const systemdScopeMocks = vi.hoisted(() => ({
  execFileWithDeadline: vi.fn(async () => ({ stdout: '', stderr: '' })),
  selfCgroup: '0::/user.slice/user-501.slice/session-3.scope\n',
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readFile: (...args: Parameters<typeof actual.readFile>) =>
      args[0] === '/proc/self/cgroup'
        ? Promise.resolve(systemdScopeMocks.selfCgroup)
        : actual.readFile(...args),
  };
});

vi.mock('child_process', () => ({
  spawn: (...args: any[]) => spawnMock(...args),
}));

vi.mock('@happier-dev/cli-common/process', async (importOriginal) => ({
  ...await importOriginal<typeof import('@happier-dev/cli-common/process')>(),
  execFileWithDeadline: systemdScopeMocks.execFileWithDeadline,
}));

describe('spawnDetachedDaemonStartSync', () => {
  const envScope = createEnvKeyScope(['HAPPIER_RELEASE_RING', 'HAPPIER_PUBLIC_RELEASE_CHANNEL', 'HAPPIER_HOME_DIR', 'HAPPIER_DAEMON_SERVICE_MANAGED_BY', 'HAPPIER_DAEMON_SERVICE_BUNDLE_ID', 'HAPPIER_DAEMON_SERVICE_AUTOSTART', 'HAPPIER_CLI_SUBPROCESS_PREFER_TSX', 'HAPPIER_STACK_RUNTIME_STATE_PATH', 'HAPPIER_CLI_SUBPROCESS_DAEMON_DIST_CLOSURE_FINGERPRINT']);
  const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  const originalArgv = process.argv;

  beforeEach(() => {
    // The caller is an installed CLI, so the daemon runs from the same entrypoint.
    process.argv = [process.execPath, installedEntrypoint, 'daemon', 'start'];
    envScope.patch({
      HAPPIER_CLI_SUBPROCESS_PREFER_TSX: '0',
      HAPPIER_STACK_RUNTIME_STATE_PATH: undefined,
      HAPPIER_CLI_SUBPROCESS_DAEMON_DIST_CLOSURE_FINGERPRINT: undefined,
    });
  });

  afterEach(() => {
    envScope.restore();
    process.argv = originalArgv;
    spawnMock.mockClear();
    systemdScopeMocks.execFileWithDeadline.mockReset();
    systemdScopeMocks.execFileWithDeadline.mockResolvedValue({ stdout: '', stderr: '' });
    systemdScopeMocks.selfCgroup = '0::/user.slice/user-501.slice/session-3.scope\n';
    vi.resetModules();
    if (originalPlatformDescriptor) {
      Object.defineProperty(process, 'platform', originalPlatformDescriptor);
    }
  });

  it('resolves the launch spec from the requested successor environment', async () => {
    Object.defineProperty(process, 'platform', { ...originalPlatformDescriptor, value: 'linux' });
    const successorEnv: NodeJS.ProcessEnv = {
      ...process.env,
      HAPPIER_CLI_SUBPROCESS_PREFER_TSX: '1',
      HAPPIER_CLI_SUBPROCESS_ENTRYPOINT: undefined,
    };

    const mod = await import('./spawnDetachedDaemonStartSync');
    await mod.spawnDetachedDaemonStartSync({ env: successorEnv });

    const [, args] = spawnMock.mock.calls[0] as any[];
    expect(args).toContain(join(projectPath(), 'src', 'index.ts'));
    expect(args).not.toContain(installedEntrypoint);
  });

  it('launches the Linux daemon in the critical slice before MemoryLow is provisioned', async () => {
    Object.defineProperty(process, 'platform', { ...originalPlatformDescriptor, value: 'linux' });
    const daemonEnv: NodeJS.ProcessEnv = {
      ...process.env,
      XDG_RUNTIME_DIR: '/run/user/501',
      DBUS_SESSION_BUS_ADDRESS: undefined,
    };
    systemdScopeMocks.execFileWithDeadline.mockResolvedValue({
      stdout: 'ControlGroup=/user.slice/user-501.slice/user@501.service\nVersion=253\n',
      stderr: '',
    });

    const mod = await import('./spawnDetachedDaemonStartSync');
    await mod.spawnDetachedDaemonStartSync({ env: daemonEnv });

    expect(spawnMock).toHaveBeenCalledTimes(1);
    const [command, args, options] = spawnMock.mock.calls[0] as any[];
    expect(command).toBe('systemd-run');
    expect(args).toEqual([
      '--user',
      '--scope',
      '--quiet',
      '--slice=happier-critical.slice',
      '--',
      process.execPath,
      installedEntrypoint,
      'daemon',
      'start-sync',
    ]);
    expect(args.join(' ')).not.toMatch(/happier-jobs|--nice|MemoryMax|MemoryHigh|MemoryLimit/u);
    expect(options).toEqual(expect.objectContaining({
      detached: true,
      stdio: ['ignore', 'ignore', expect.any(Number)],
      env: expect.objectContaining({
        DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/501/bus',
      }),
    }));
    expect(systemdScopeMocks.execFileWithDeadline).toHaveBeenCalledWith(
      'systemctl',
      [
        '--user',
        'show',
        '--property=ControlGroup',
        '--property=Version',
      ],
      expect.objectContaining({
        env: expect.objectContaining({
          DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/501/bus',
        }),
      }),
    );
  });

  it('refuses to start a Linux daemon inside the jobs slice when the user manager is unavailable', async () => {
    Object.defineProperty(process, 'platform', { ...originalPlatformDescriptor, value: 'linux' });
    systemdScopeMocks.selfCgroup = '0::/user.slice/user-501.slice/user@501.service/happier.slice/happier-jobs.slice/dev-job.scope\n';
    systemdScopeMocks.execFileWithDeadline.mockRejectedValue(new Error('No user manager'));

    const mod = await import('./spawnDetachedDaemonStartSync');
    await expect(mod.spawnDetachedDaemonStartSync()).rejects.toMatchObject({ code: 'DAEMON_SCOPE_UNAVAILABLE' });
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('retains launcher failure diagnostics delivered after exit', async () => {
    Object.defineProperty(process, 'platform', { ...originalPlatformDescriptor, value: 'win32' });
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();
    const launcherChild = Object.assign(new EventEmitter(), { stdout, stderr, unref() {} });
    spawnMock.mockImplementationOnce(() => {
      queueMicrotask(() => {
        launcherChild.emit('exit', 1);
        stderr.emit('data', 'Start-Process failed');
        launcherChild.emit('close', 1);
      });
      return launcherChild as any;
    });
    const mod = await import('./spawnDetachedDaemonStartSync');
    await expect(mod.spawnDetachedDaemonStartSync()).rejects.toThrow('Start-Process failed');
  });

  it.each(['before', 'after', 'split-after'] as const)('returns the Windows daemon PID delivered %s launcher exit while the daemon retains inherited pipes', async (pidDelivery) => {
    Object.defineProperty(process, 'platform', { ...originalPlatformDescriptor, value: 'win32' });

    const stdout = Object.assign(new EventEmitter(), { destroy() {} });
    const stderr = Object.assign(new EventEmitter(), { destroy() {} });
    const launcherChild = Object.assign(new EventEmitter(), {
      stdout,
      stderr,
      unref() {},
    });
    spawnMock.mockImplementationOnce(() => {
      queueMicrotask(() => {
        if (pidDelivery === 'before') stdout.emit('data', '24680\r\n');
        launcherChild.emit('exit', 0);
        if (pidDelivery === 'after') stdout.emit('data', '24680\r\n');
        if (pidDelivery === 'split-after') {
          stdout.emit('data', '24');
          queueMicrotask(() => stdout.emit('data', '680\r\n'));
        }
      });
      return launcherChild as any;
    });
    process.argv = [process.execPath, "C:\\Happier Tests\\owner's CLI\\package-dist\\index.mjs", 'daemon', 'start'];

    const mod = await import('./spawnDetachedDaemonStartSync');
    let child: Awaited<ReturnType<typeof mod.spawnDetachedDaemonStartSync>> | undefined;
    const launch = mod.spawnDetachedDaemonStartSync().then(result => { child = result; });
    try {
      await expect.poll(() => child).toBeDefined();
    } finally {
      // A descendant closes inherited handles only on exit. The launch itself
      // must already have returned, as observed on real Windows PowerShell.
      launcherChild.emit('close', 0);
      await launch;
    }

    expect(child).toBe(launcherChild);
    expect(child).toHaveProperty('detachedDaemonPid', 24680);
    expect(spawnMock).toHaveBeenCalledTimes(1);
    const [command, args, options] = spawnMock.mock.calls[0] as any[];
    expect(command.toLowerCase()).toContain('powershell');
    expect(args).toEqual(expect.arrayContaining(['-NoProfile', '-NonInteractive', '-Command']));
    const commandIndex = args.indexOf('-Command');
    const script = args[commandIndex + 1] ?? '';
    expect(script).toContain('Start-Process');
    expect(script).toContain('-FilePath');
    expect(script).toContain(
      `-ArgumentList '"C:\\Happier Tests\\owner''s CLI\\package-dist\\index.mjs" daemon start-sync' -WorkingDirectory`,
    );
    expect(script).toContain('-WorkingDirectory');
    expect(script).toContain('-WindowStyle Hidden');
    expect(script).toContain('-PassThru');
    expect(script).toContain('-RedirectStandardError');
    expect(script).toContain('-stderr-daemon.log');
    expect(script).toContain("-RedirectStandardOutput 'NUL'");
    expect(options).toEqual(expect.objectContaining({
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    }));
  });
});
