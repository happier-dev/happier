import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { getPriority, tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Scheduling priority is an OS boundary; keep real launch policy underneath it.
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, getPriority: vi.fn(() => 0) };
});

import {
  buildSystemdUserScopedLaunchSpec,
  createHappierLinuxScopeName,
  parseHappierLinuxScopeName,
  prepareSystemdUserScopeLaunch,
  isSystemdUserResourceGovernorReady,
  readGuardCeilingCapability,
  setGuardSessionMemoryHigh,
  shouldUseSystemdUserSessionResourceGovernor,
  supportsSystemdRunEnvironmentExpansionOption,
} from './systemdUserResourceGovernor';

describe('systemd user resource governor', () => {
  it('retains a launch-owned exit capture inside an unbounded Session scope that survives a single OOM-killed process', () => {
    const spec = buildSystemdUserScopedLaunchSpec({
      unit: 'owned.scope',
      supportsScopeOomPolicy: true,
      sessionExitCapture: { executable: '/opt/happier/happier-process-custody', evidencePath: '/private/exact-exit.json' },
      launchSpec: { filePath: '/opt/happier/happier', args: ['codex', 'opaque $input'] },
    });
    const target = spec.args.slice(spec.args.indexOf('--') + 1);
    expect(target).toEqual(['/opt/happier/happier-process-custody', 'scope-exec', '--unit=owned.scope',
      '--evidence=/private/exact-exit.json', '--', '/opt/happier/happier', 'codex', 'opaque $input']);
    expect(spec.args).toContain('--collect');
    expect(spec.args).toContain('--property=OOMPolicy=continue');
    expect(spec.args.join(' ')).not.toMatch(/MemoryMax|MemoryHigh/);
  });
  it.runIf(process.platform === 'linux')('probes the current host executable once and retries a failed observation', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-systemd-run-help-'));
    try {
      const systemdRunPath = join(directory, 'systemd-run');
      const counter = systemdRunPath + '.calls';
      const fixture = '#!/bin/sh\nfirst=0\n[ -e "$0.calls" ] || first=1\nprintf x >> "$0.calls"\n';
      await writeFile(systemdRunPath, fixture + '[ "$first" = 0 ] || exit 1\nprintf "%s\\n" --expand-environment=\n', { mode: 0o700 });
      const probeHost = () => supportsSystemdRunEnvironmentExpansionOption({ systemdRunPath, environment: process.env });

      await expect(probeHost()).resolves.toBeNull();
      expect(await Promise.all([probeHost(), probeHost(), probeHost()])).toEqual([true, true, true]);
      await expect(probeHost()).resolves.toBe(true);
      expect(await readFile(counter, 'utf8')).toBe('xx');

      const replacement = systemdRunPath + '.new';
      await writeFile(replacement, fixture + 'printf "%s\\n" "older systemd help"\n', { mode: 0o700 });
      await rename(replacement, systemdRunPath);
      await expect(probeHost()).resolves.toBe(false);
      await expect(probeHost()).resolves.toBe(false);
      expect(await readFile(counter, 'utf8')).toBe('xxx');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.runIf(process.platform === 'linux')('shares only active jobs reads for the same user manager and reads again after the deadline', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-jobs-readiness-'));
    try {
      const systemctl = join(directory, 'systemctl');
      const script = `#!/bin/sh
manager="\${DBUS_SESSION_BUS_ADDRESS##*/}"
counter="$0.$manager.calls"
if [ "$manager" = a ] && [ ! -e "$counter" ]; then
  printf x >> "$counter"
  trap '' TERM
  exec "$HAPPIER_SYSTEMD_TEST_NODE" -e 'process.on("SIGTERM", () => {}); setTimeout(() => require("node:fs").writeFileSync(process.argv[1], "finished"), 3000)' "$0.completed"
fi
printf x >> "$counter"
printf '%s\\n' LoadState=loaded CPUWeight=50 IOWeight=50 MemoryHigh=1
`;
      await writeFile(systemctl, script, { mode: 0o700 });
      vi.stubEnv('PATH', directory);
      vi.stubEnv('HAPPIER_SYSTEMD_TEST_NODE', process.execPath);
      vi.stubEnv('DBUS_SESSION_BUS_ADDRESS', 'unix:path=/fixture/a');
      const stalled = Promise.all(Array.from({ length: 3 }, () => isSystemdUserResourceGovernorReady()));

      vi.stubEnv('DBUS_SESSION_BUS_ADDRESS', 'unix:path=/fixture/b');
      await expect(isSystemdUserResourceGovernorReady()).resolves.toBe(true);
      expect(await readFile(systemctl + '.b.calls', 'utf8')).toBe('x');

      vi.stubEnv('DBUS_SESSION_BUS_ADDRESS', 'unix:path=/fixture/a');
      const outcomes = await stalled;
      await expect(readFile(systemctl + '.completed', 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
      expect(outcomes).toEqual([false, false, false]);
      expect(await readFile(systemctl + '.a.calls', 'utf8')).toBe('x');
      await expect(isSystemdUserResourceGovernorReady()).resolves.toBe(true);
      await expect(isSystemdUserResourceGovernorReady()).resolves.toBe(true);
      expect(await readFile(systemctl + '.a.calls', 'utf8')).toBe('xxx');
    } finally {
      vi.unstubAllEnvs();
      await rm(directory, { recursive: true, force: true });
    }
  }, 10_000);

  it.runIf(process.platform === 'linux')('starts no manager query for a launch while the same user manager runs, and asks again for a new one', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-scope-manager-'));
    const managers: ChildProcess[] = [];
    try {
      const queries = join(directory, 'systemctl.calls');
      const version = join(directory, 'version');
      const socket = join(directory, 'systemd', 'private');
      // A manager is a process listening on its control socket; one killed outright leaves the socket file behind.
      const bindManager = async () => {
        await rm(socket, { force: true });
        const manager = spawn(process.execPath, ['-e',
          `require('node:net').createServer().listen(${JSON.stringify(socket)}, () => console.log('ready'))`]);
        managers.push(manager);
        await new Promise(ready => manager.stdout.once('data', ready));
        return manager;
      };
      await mkdir(join(directory, 'systemd'));
      await writeFile(join(directory, 'systemctl'), `#!/bin/sh
printf x >> "$0.calls"
[ -e "$XDG_RUNTIME_DIR/version" ] || exit 1
printf 'ControlGroup=/user.slice/fixture\nVersion='; /bin/cat "$XDG_RUNTIME_DIR/version"
`, { mode: 0o700 });
      await writeFile(join(directory, 'systemd-run'), '#!/bin/sh\nprintf "%s\\n" --expand-environment=\n', { mode: 0o700 });
      vi.stubEnv('PATH', directory);
      vi.stubEnv('XDG_RUNTIME_DIR', directory);
      const prepare = () => prepareSystemdUserScopeLaunch({ environment: process.env });

      const first = await bindManager();
      // A failed observation never decides a later launch.
      await expect(prepare()).resolves.toBeNull();
      await writeFile(version, '252\n');
      await expect(prepare()).resolves.toMatchObject({ supportsScopeOomPolicy: false });
      await rm(queries);
      for (const scope of await Promise.all(Array.from({ length: 12 }, prepare))) expect(scope).toMatchObject({ kind: 'systemd' });
      await expect(readFile(queries, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });

      first.kill('SIGKILL');
      await writeFile(version, '255\n');
      const second = await bindManager();
      await expect(prepare()).resolves.toMatchObject({ supportsScopeOomPolicy: true });
      expect(await readFile(queries, 'utf8')).toBe('x');

      // A manager that died without removing its socket leaves the same file; launches go direct, not through it.
      second.kill('SIGKILL');
      await new Promise(exited => second.once('exit', exited));
      await rm(version);
      await expect(prepare()).resolves.toBeNull();

      // Copied launch environments (e.g. plugin exec linuxUserSessionEnvironment) with identical
      // user-manager coordinates must reuse the cached live manager instead of spawning systemctl again.
      const third = await bindManager();
      await writeFile(version, '255\n');
      await rm(queries, { force: true });
      await expect(prepareSystemdUserScopeLaunch({ environment: { ...process.env } })).resolves.toMatchObject({ supportsScopeOomPolicy: true });
      expect(await readFile(queries, 'utf8')).toBe('x');
      await rm(queries, { force: true });
      for (const scope of await Promise.all(Array.from({ length: 6 }, () => prepareSystemdUserScopeLaunch({ environment: { ...process.env } })))) {
        expect(scope).toMatchObject({ kind: 'systemd', supportsScopeOomPolicy: true });
      }
      await expect(readFile(queries, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
      third.kill('SIGKILL');
      await new Promise(exited => third.once('exit', exited));

      // No socket and no D-Bus session address means no reachable user manager; skip spawning systemctl.
      await rm(socket, { force: true });
      await rm(queries, { force: true });
      await expect(prepareSystemdUserScopeLaunch({ environment: { PATH: directory, XDG_RUNTIME_DIR: directory } })).resolves.toBeNull();
      await expect(readFile(queries, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      for (const manager of managers) manager.kill('SIGKILL');
      vi.unstubAllEnvs();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('reports a ceiling only after the user manager and its actual memory controller are observed', async () => {
    const execFile = vi.fn(async () => ({ stdout: 'ControlGroup=/user.slice/user-1000.slice/user@1000.service\n', stderr: '' }));
    const readFile = vi.fn(async () => 'cpu io memory pids\n');
    await expect(readGuardCeilingCapability({ platform: 'linux', environment: {}, execFile, readFile }))
      .resolves.toEqual({ status: 'available' });
    expect(readFile).toHaveBeenCalledWith('/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/cgroup.controllers', 'utf8');
    readFile.mockResolvedValue('cpu io pids\n');
    await expect(readGuardCeilingCapability({ platform: 'linux', execFile, readFile }))
      .resolves.toEqual({ status: 'unavailable', reason: 'no_memory_controller' });
    readFile.mockRejectedValue(new Error('unreadable delegated controllers'));
    await expect(readGuardCeilingCapability({ platform: 'linux', execFile, readFile }))
      .resolves.toEqual({ status: 'unavailable', reason: 'no_memory_controller' });
    // systemd's Manager API represents a cgroup-namespace root as the empty string.
    execFile.mockResolvedValue({ stdout: 'ControlGroup=\n', stderr: '' }); readFile.mockResolvedValue('memory\n');
    await expect(readGuardCeilingCapability({ platform: 'linux', execFile, readFile })).resolves.toEqual({ status: 'available' });
    expect(readFile).toHaveBeenLastCalledWith('/sys/fs/cgroup/cgroup.controllers', 'utf8');
  });

  it('does not trust a platform or bus hint when the real user manager is unavailable', async () => {
    const execFile = vi.fn(async () => { throw new Error('Failed to connect to bus'); });
    const readFile = vi.fn(async () => 'memory\n');
    await expect(readGuardCeilingCapability({ platform: 'darwin', execFile, readFile }))
      .resolves.toEqual({ status: 'unavailable', reason: 'not_linux' });
    await expect(readGuardCeilingCapability({ platform: 'win32', execFile, readFile }))
      .resolves.toEqual({ status: 'unavailable', reason: 'not_linux' });
    expect(execFile).not.toHaveBeenCalled();
    await expect(readGuardCeilingCapability({ platform: 'linux', environment: { DBUS_SESSION_BUS_ADDRESS: 'hint' }, execFile, readFile }))
      .resolves.toEqual({ status: 'unavailable', reason: 'no_user_manager' });
    expect(readFile).not.toHaveBeenCalled();
  });
  it('round trips home-scoped opaque owner ids through canonical systemd byte escaping', () => {
    const name = createHappierLinuxScopeName('v1.0123456789ab.service..a-b/é\\@:_');
    expect(name).toMatch(/^happier-service-0123456789ab\.\\x2ea\\x2db-\\xc3\\xa9\\x5c\\x40:_-[0-9a-f]{32}\.scope$/);
    expect(parseHappierLinuxScopeName(name!)).toMatchObject({ daemonScopeKey: '0123456789ab', owner: { kind: 'service', serviceId: '.a-b/é\\@:_' } });
    expect(parseHappierLinuxScopeName(`/foreign/${name}`)).toBeNull();
    expect(parseHappierLinuxScopeName(name!.replace('\\x2d', '-'))?.owner).not.toEqual({ kind: 'service', serviceId: '.a-b/é\\@:_' });
    expect(parseHappierLinuxScopeName(name!.replace('\\xc3\\xa9', '\\xff'))).toBeNull();
    expect(createHappierLinuxScopeName('foreign')).toBeUndefined();
    expect(createHappierLinuxScopeName('v1.0123456789ab.service..a-b/é\\@:_')).not.toBe(name);
  });
  beforeEach(() => {
    vi.mocked(getPriority).mockReturnValue(0);
  });

  it.each([
    ['linux background service', 'linux', 'background-service', true],
    ['linux self-restart', 'linux', 'self-restart', true],
    ['linux manual daemon', 'linux', 'manual', true],
    ['non-linux self-restart', 'darwin', 'self-restart', false],
    ['Windows manual daemon', 'win32', 'manual', false],
  ] as const)('selects the session governor for %s', (_label, platform, startupSource, expected) => {
    expect(shouldUseSystemdUserSessionResourceGovernor({ platform, startupSource })).toBe(expected);
  });

  it('wraps a finite job in the lower-weight jobs slice without imposing a per-scope cap', () => {
    const spec = buildSystemdUserScopedLaunchSpec({
      supportsScopeOomPolicy: true,
      unit: 'happier-session-0123456789ab.session-123-nonce.scope',
      launchSpec: {
        filePath: '/opt/happier/runtime/bin/happier-js-runtime',
        args: [
          '--no-warnings',
          '/opt/happier/.runner-snapshots/immutable/index.mjs',
          'codex',
          '--happy-starting-mode',
          'remote',
        ],
        env: { HAPPIER_TEST_ADMITTED_CLOSURE: 'immutable' },
      },
    });

    expect(spec).toEqual({
      filePath: 'systemd-run',
      args: [
        '--user',
        '--scope',
        '--quiet',
        '--collect',
        '--unit=happier-session-0123456789ab.session-123-nonce.scope',
        '--slice=happier-jobs.slice',
        '--property=CPUWeight=100',
        '--nice=10',
        '--property=OOMPolicy=continue',
        '--',
        '/opt/happier/runtime/bin/happier-js-runtime',
        '--no-warnings',
        '/opt/happier/.runner-snapshots/immutable/index.mjs',
        'codex',
        '--happy-starting-mode',
        'remote',
      ],
      env: { HAPPIER_TEST_ADMITTED_CLOSURE: 'immutable' },
    });
    expect(spec.args.join(' ')).not.toMatch(/CPUQuota|MemoryMax|MemoryHigh|TasksMax/u);
  });

  it('preserves an inherited lower scheduling priority instead of requiring permission to raise it', () => {
    vi.mocked(getPriority).mockReturnValue(19);
    const spec = buildSystemdUserScopedLaunchSpec({
      launchSpec: { filePath: '/opt/happier/runtime/bin/happier-js-runtime', args: ['claude'] },
    });

    expect(spec.args).toContain('--nice=19');
    expect(spec.args).not.toContain('--nice=10');
  });

  it('applies a selected Session soft ceiling to the admitted scope without a hard-kill limit', async () => {
    const spec = buildSystemdUserScopedLaunchSpec({
      unit: 'happier-session-0123456789ab.session-123-nonce.scope',
      properties: ['MemoryAccounting=yes', 'MemoryHigh=1048576'],
      launchSpec: { filePath: '/opt/happier/happier', args: ['claude'] },
    });
    expect(spec.args).toEqual(expect.arrayContaining(['-p', 'MemoryAccounting=yes', 'MemoryHigh=1048576']));
    expect(spec.args.indexOf('MemoryHigh=1048576')).toBeLessThan(spec.args.indexOf('--'));
    expect(spec.args.join(' ')).not.toContain('MemoryMax');
    const execFile = vi.fn(async () => ({ stdout: '', stderr: '' }));
    await setGuardSessionMemoryHigh({ unit: 'owned.scope', bytes: 1048576, execFile });
    await setGuardSessionMemoryHigh({ unit: 'owned.scope', bytes: null, execFile });
    expect(execFile.mock.calls.map(call => call.slice(0, 2))).toEqual([
      ['systemctl', ['--user', 'set-property', '--runtime', 'owned.scope', 'MemoryHigh=1048576']],
      ['systemctl', ['--user', 'set-property', '--runtime', 'owned.scope', 'MemoryHigh=infinity']],
    ]);
  });

  it('only enables the Linux wrapper when the provisioned jobs slice has its expected shares and finite soft memory boundary', async () => {
    const execFile = vi.fn(async () => ({
      stdout: 'LoadState=loaded\nCPUWeight=50\nIOWeight=50\nMemoryHigh=60129542144\n',
      stderr: '',
    }));

    await expect(isSystemdUserResourceGovernorReady({
      platform: 'linux',
      environment: { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/501/bus' },
      execFile,
    })).resolves.toBe(true);

    expect(execFile).toHaveBeenCalledWith(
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
        timeout: 1_000,
        env: { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/501/bus' },
      }),
    );
  });

  it.each([
    ['a non-Linux platform', { platform: 'darwin' as const, environment: { DBUS_SESSION_BUS_ADDRESS: 'x' }, stdout: '' }],
    ['no user-systemd bus', { platform: 'linux' as const, environment: {}, stdout: '' }],
    ['a jobs slice without its configured shares', {
      platform: 'linux' as const,
      environment: { DBUS_SESSION_BUS_ADDRESS: 'x' },
      stdout: 'LoadState=loaded\nCPUWeight=100\nIOWeight=100\n',
    }],
    ['a jobs slice without a finite soft memory boundary', {
      platform: 'linux' as const,
      environment: { DBUS_SESSION_BUS_ADDRESS: 'x' },
      stdout: 'LoadState=loaded\nCPUWeight=50\nIOWeight=50\nMemoryHigh=infinity\n',
    }],
  ])('fails closed for %s', async (_label, fixture) => {
    const execFile = vi.fn(async () => ({ stdout: fixture.stdout ?? '', stderr: '' }));

    await expect(isSystemdUserResourceGovernorReady({
      platform: fixture.platform,
      environment: fixture.environment,
      execFile,
    })).resolves.toBe(false);
  });
});
