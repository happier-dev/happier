import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { getPriority, tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Scheduling priority is an OS boundary; exercise the real governor and launch composition.
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, getPriority: vi.fn(() => 0) };
});

// The installed native executable is an OS filesystem boundary.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, existsSync: vi.fn(actual.existsSync) };
});

const mocks = vi.hoisted(() => ({
  execFileWithDeadline: vi.fn(async (_command: string, _args: readonly string[]) => ({ stdout: '', stderr: '' })),
  selfCgroup: '0::/user.slice/user-501.slice/session-3.scope\n',
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readFile: (...args: Parameters<typeof actual.readFile>) =>
      args[0] === '/proc/self/cgroup' ? Promise.resolve(mocks.selfCgroup) : actual.readFile(...args),
  };
});

vi.mock('@happier-dev/cli-common/process', async (importOriginal) => ({
  ...await importOriginal<typeof import('@happier-dev/cli-common/process')>(),
  execFileWithDeadline: mocks.execFileWithDeadline,
}));

import { buildCgroupProcessLaunchSpec, buildSystemdScopedHappyCliLaunchSpec, prepareCgroupProcessLaunchScope } from './linuxProcessLaunchScope';

describe('buildSystemdScopedHappyCliLaunchSpec', () => {
  beforeEach(() => {
    vi.mocked(getPriority).mockReturnValue(0);
  });
  let sandboxDir: string | null = null;

  it.each([
    { version: '252', expectedOomPolicy: false },
    { version: '253 (253.1-1)', expectedOomPolicy: true },
  ])('prepares an ordinary scope on systemd $version without a jobs governor or memory controller', async ({ version, expectedOomPolicy }) => {
    sandboxDir = await mkdtemp(join(tmpdir(), 'happier-ordinary-user-scope-'));
    const systemdRunPath = join(sandboxDir, 'systemd-run');
    const managerControlGroup = `/happier-no-memory-controller-${sandboxDir.split('/').at(-1)}`;
    await expect(readFile(`/sys/fs/cgroup${managerControlGroup}/cgroup.controllers`, 'utf8'))
      .rejects.toMatchObject({ code: 'ENOENT' });
    await writeFile(systemdRunPath, '#!/bin/sh\n', { mode: 0o755 });
    const execFile = vi.fn(async (command: string, args: readonly string[]) => ({
      stdout: command === systemdRunPath ? '--expand-environment='
        : args.includes('--property=ControlGroup') ? `ControlGroup=${managerControlGroup}\nVersion=${version}\n`
          : 'LoadState=loaded\nCPUWeight=[not set]\nIOWeight=[not set]\nMemoryHigh=infinity\n',
      stderr: '',
    }));
    const scope = await prepareCgroupProcessLaunchScope({
      environment: { PATH: sandboxDir, DBUS_SESSION_BUS_ADDRESS: 'unix:path=/fixture/bus' },
      systemdUserResourceGovernorExecFile: execFile,
    });
    expect(scope).toMatchObject({ kind: 'systemd', systemdRunPath });
    if (!scope) throw new Error('Ordinary Session scope is required when the user manager is available');
    const result = buildCgroupProcessLaunchSpec({ scope, unit: 'owned.scope', launchSpec: { filePath: '/target', args: [] } });
    expect(result.args).toContain('--unit=owned.scope');
    expect(result.args.includes('--property=OOMPolicy=continue')).toBe(expectedOomPolicy);
    expect(result.args.join(' ')).not.toMatch(/MemoryHigh|MemoryMax|MemoryAccounting/);
    // One launch-time manager observation; no poll or memory-controller requirement.
    expect(execFile.mock.calls.filter(([, args]) => args.includes('--property=ControlGroup'))).toHaveLength(1);
  });

  it.runIf(process.platform === 'linux')('reports a typed no-effect refusal when the Linux Session scope helper is missing', async () => {
    sandboxDir = await mkdtemp(join(tmpdir(), 'happier-scope-missing-helper-'));
    const systemdRunPath = join(sandboxDir, 'systemd-run');
    await writeFile(systemdRunPath, '#!/bin/sh\n', { mode: 0o755 });
    const checkPath = vi.mocked(existsSync);
    const exists = checkPath.getMockImplementation()!;
    checkPath.mockImplementation(path =>
      String(path).endsWith('/happier-process-custody') ? false : exists(path));
    try {
      await expect(buildSystemdScopedHappyCliLaunchSpec({
        launchSpec: { runtime: 'node', filePath: '/unused-target', args: [] },
        environment: { PATH: sandboxDir, DBUS_SESSION_BUS_ADDRESS: 'unix:path=/fixture/bus' },
        systemdUserResourceGovernorExecFile: async (_command, args) => ({
          stdout: args.includes('--property=ControlGroup')
            ? 'ControlGroup=/user.slice/user@501.service\nVersion=253\n' : '',
          stderr: '',
        }),
      })).rejects.toMatchObject({
        code: 'session_scope_exit_helper_unavailable',
        errorCode: 'session_scope_exit_helper_unavailable',
        effectAttempted: false,
        failureCause: {
          phase: 'session_spawn.scope_readiness', errorClass: 'Error',
          errorCode: 'session_scope_exit_helper_unavailable', httpStatus: null,
        },
      });
    } finally {
      checkPath.mockImplementation(exists);
    }
  });

  it('requires a systemd scope for explicit ceilings and permits direct unbounded launches', async () => {
    sandboxDir = await mkdtemp(join(tmpdir(), 'happier-ceiling-no-scope-'));
    const params = {
      environment: { PATH: sandboxDir, DBUS_SESSION_BUS_ADDRESS: 'unix:path=/fixture/bus' },
      systemdUserResourceGovernorExecFile: async () => { throw new Error('No user manager'); },
    };
    const launchSpec = { runtime: 'node' as const, filePath: '/unused-target', args: [] };
    await expect(prepareCgroupProcessLaunchScope({ ...params, memoryHighBytes: 1073741824 }))
      .rejects.toMatchObject({ code: 'SPAWN_VALIDATION_FAILED' });
    await expect(buildSystemdScopedHappyCliLaunchSpec({ ...params, launchSpec, memoryHighBytes: 1073741824 }))
      .rejects.toMatchObject({ code: 'SPAWN_VALIDATION_FAILED' });
    await expect(prepareCgroupProcessLaunchScope(params)).resolves.toBeNull();
    await expect(buildSystemdScopedHappyCliLaunchSpec({ ...params, launchSpec, memoryHighBytes: null }))
      .resolves.toBeNull();
  });

  it.runIf(process.platform === 'linux')('refuses direct Session fallback from a jobs cgroup', async () => {
    mocks.selfCgroup = '0::/user.slice/user-501.slice/user@501.service/happier.slice/happier-jobs.slice/dev-job.scope\n';
    await expect(buildSystemdScopedHappyCliLaunchSpec({
      launchSpec: { runtime: 'node', filePath: '/unused-target', args: [] },
      systemdUserResourceGovernorExecFile: async () => { throw new Error('No user manager'); },
    })).rejects.toMatchObject({ code: 'SPAWN_VALIDATION_FAILED' });
  });

  afterEach(async () => {
    if (!sandboxDir) return;
    await rm(sandboxDir, { recursive: true, force: true });
    sandboxDir = null;
  });

  afterEach(() => {
    mocks.execFileWithDeadline.mockReset();
    mocks.execFileWithDeadline.mockResolvedValue({ stdout: '', stderr: '' });
    mocks.selfCgroup = '0::/user.slice/user-501.slice/session-3.scope\n';
  });

  it('wraps the admitted immutable runner decision without recomputing the child entrypoint', async () => {
    sandboxDir = await mkdtemp(join(tmpdir(), 'happier-cgroup-immutable-launch-spec-'));
    const systemdRunPath = join(sandboxDir, 'systemd-run');
    await writeFile(systemdRunPath, '#!/bin/sh\n', { mode: 0o755 });
    const systemdUserResourceGovernorExecFile = async (command: string, args: readonly string[]) => ({
      stdout: command === systemdRunPath ? '--expand-environment='
        : args.includes('--property=ControlGroup') ? 'ControlGroup=/user.slice/user@501.service\n' : '',
      stderr: '',
    });
    const immutableEntrypoint = '/runtime/.runner-snapshots/0123456789abcdef/index.mjs';

    const result = await buildSystemdScopedHappyCliLaunchSpec({
      args: ['codex', '--happy-terminal-mode', 'plain'],
      environment: { PATH: sandboxDir, DBUS_SESSION_BUS_ADDRESS: 'unix:path=/fixture/bus' },
      systemdUserResourceGovernorExecFile,
      launchOptions: {
        runtimeDecision: {
          runtime: 'node',
          argvPrefix: ['--no-warnings', '--no-deprecation', immutableEntrypoint],
          env: { HAPPIER_TEST_ADMITTED_CLOSURE: '0123456789abcdef' },
        },
      },
    });

    expect(result?.args).toEqual(expect.arrayContaining([
      immutableEntrypoint,
      'codex',
      '--happy-terminal-mode',
      'plain',
    ]));
    expect(result?.env).toMatchObject({
      HAPPIER_TEST_ADMITTED_CLOSURE: '0123456789abcdef',
    });
  });

  it('keeps Agent Sessions outside the finite jobs slice', async () => {
    sandboxDir = await mkdtemp(join(tmpdir(), 'happier-systemd-launch-spec-'));
    const systemdRunPath = join(sandboxDir, 'systemd-run');
    await writeFile(systemdRunPath, '#!/bin/sh\n', { mode: 0o755 });
    vi.mocked(getPriority).mockReturnValue(19);
    const originalPlatform = process.platform;
    Object.defineProperty(process, 'platform', {
      configurable: true,
      value: 'linux',
    });
    mocks.execFileWithDeadline.mockImplementation(async (_command, args) => ({
      stdout: args.includes('--property=Version') ? 'Version=253\n'
        : 'LoadState=loaded\nCPUWeight=50\nIOWeight=50\nMemoryHigh=60129542144\n',
      stderr: '',
    }));

    try {
      const result = await buildSystemdScopedHappyCliLaunchSpec({
        args: ['codex', '--happy-starting-mode', 'remote'],
        environment: {
          ...process.env,
          DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/501/bus',
          PATH: sandboxDir,
        },
      });

      expect(result?.filePath).toBe(systemdRunPath);
      expect(result?.args).toEqual(expect.arrayContaining([
        '--user',
        '--scope',
        '--slice=happier-critical.slice',
        '--nice=19',
        '--',
        'codex',
      ]));
      expect(result?.args).toContain('--property=OOMPolicy=continue');
      expect(result?.args.join(' ')).not.toMatch(/MemoryMax|MemoryHigh|MemoryLimit/u);
      expect(mocks.execFileWithDeadline).toHaveBeenCalledWith(
        'systemctl',
        [
          '--user',
          'show',
          'happier-jobs.slice',
          '--property=LoadState',
          '--property=CPUWeight',
          '--property=IOWeight',
          '--property=MemoryHigh',
        ],
        expect.objectContaining({
          env: expect.objectContaining({
            DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/501/bus',
          }),
        }),
      );
    } finally {
      Object.defineProperty(process, 'platform', {
        configurable: true,
        value: originalPlatform,
      });
    }
  });


});
