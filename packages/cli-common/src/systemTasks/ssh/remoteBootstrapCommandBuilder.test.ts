import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildDedicatedDaemonAccountCommand, buildDedicatedDaemonInvocationCommand, buildInstalledHappierInvocationCommand } from './remoteBootstrapCommandBuilder.js';

describe('dedicated daemon command identity', () => {
  it.skipIf(process.platform === 'win32').each([
    { uid: '1000', trace: '', channel: 'stable', stateFolder: '.happier' },
    { uid: '1000', trace: '', channel: 'alpha', stateFolder: '.happier-alpha' },
    { uid: '0', trace: 'runuser\n', channel: 'alpha', stateFolder: '.happier-alpha' },
    { uid: '2000', trace: 'sudo\nrunuser\n', channel: 'stable', stateFolder: '.happier' },
  ])('runs ordinary CLI work as happier from carrier UID $uid', async ({ uid, trace, channel, stateFolder }) => {
    const root = await mkdtemp(join(tmpdir(), 'dedicated-daemon-command-'));
    try {
      const bin = join(root, 'bin'), home = join(root, 'dedicated home'), tracePath = join(root, 'trace');
      await mkdir(bin);
      await mkdir(home);
      await writeFile(tracePath, '');
      // Only OS identity, passwd lookup and privilege-switch executables are
      // substituted. The actual generated command runs in a real POSIX shell.
      const boundaries = {
        id: 'if [ "$#" -eq 2 ]; then echo 1000; else echo "$FIXTURE_UID"; fi',
        getent: 'printf "happier:x:1000:1000::%s:/bin/bash\\n" "$FIXTURE_HOME"',
        sudo: 'printf "sudo\\n" >> "$FIXTURE_TRACE"; if [ "$FIXTURE_UID" = 1000 ]; then echo "sudo: a password is required" >&2; exit 1; fi; shift; shift; FIXTURE_UID=0 exec "$@"',
        runuser: 'printf "runuser\\n" >> "$FIXTURE_TRACE"; shift; shift; shift; exec "$@"',
      };
      for (const [name, body] of Object.entries(boundaries)) {
        const path = join(bin, name);
        await writeFile(path, `#!/bin/sh\n${body}\n`);
        await chmod(path, 0o755);
      }
      const command = buildDedicatedDaemonInvocationCommand(
        'if ! test . -ef "$HOME"; then echo "wrong bootstrap working directory" >&2; exit 1; fi; '
        + 'printf "%s\\n" "$USER" "$HOME" "$HAPPIER_HOME_DIR" "$XDG_RUNTIME_DIR" "$DBUS_SESSION_BUS_ADDRESS" "${FIXTURE_UID-unset}"; cat', channel);
      const result = spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8', input: 'fake stdin\n',
        cwd: root,
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FIXTURE_UID: uid,
          FIXTURE_HOME: home, FIXTURE_TRACE: tracePath } });
      expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' });
      expect(result.stdout).toBe(`happier\n${home}\n${home}/${stateFolder}\n/run/user/1000\nunix:path=/run/user/1000/bus\nunset\nfake stdin\n`);
      expect(await readFile(tracePath, 'utf8')).toBe(trace);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

it.skipIf(process.platform === 'win32')('discovers the selected system-wide shim with stable and alpha both installed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dedicated-daemon-line-'));
  try {
    const installHome = join(root, 'system');
    await mkdir(join(installHome, 'bin'), { recursive: true });
    for (const [command, label] of [['happier', 'stable'], ['halpha', 'alpha']]) {
      await writeFile(join(installHome, 'bin', command), `#!/bin/sh\nprintf '%s %s\n' '${label}' "$*"`, { mode: 0o755 });
    }
    const run = (channel: string, args: string[]) => spawnSync('/bin/sh', ['-c',
      buildInstalledHappierInvocationCommand({ channel, args }).replaceAll('/opt/happier', installHome),
    ], { encoding: 'utf8', env: { ...process.env, HOME: root, HAPPIER_HOME_DIR: join(root, '.fixture') } });
    expect(run('alpha', ['service', 'stop']).stdout.trim()).toBe('alpha service stop');
    expect(run('stable', ['service', 'stop']).stdout.trim()).toBe('stable service stop');
    await rm(join(installHome, 'bin', 'halpha'));
    expect(run('alpha', ['service', 'start']).status).toBe(127);
  } finally { await rm(root, { recursive: true, force: true }); }
});

describe('dedicated daemon account runtime prerequisites', () => {
  it.skipIf(process.platform === 'win32').each([
    { hasLibatomic: false, expectedApt: 'update -qq\ninstall -y --no-install-recommends libatomic1\n' },
    { hasLibatomic: true, expectedApt: '' },
  ])('installs libatomic1 on the bootstrap root principal only when absent (present=$hasLibatomic)', async ({ hasLibatomic, expectedApt }) => {
    const root = await mkdtemp(join(tmpdir(), 'dedicated-daemon-libatomic-'));
    try {
      const bin = join(root, 'bin');
      const happierHome = join(root, 'happier-home');
      const aptLog = join(root, 'apt.log');
      const sudoLog = join(root, 'sudo.log');
      await mkdir(bin);
      await mkdir(happierHome);
      await writeFile(aptLog, '');
      await writeFile(sudoLog, '');
      const boundaries: Record<string, string> = {
        uname: 'echo Linux',
        id: 'if [ "$1" = "-u" ] && [ "$2" = "happier" ]; then echo 1000; elif [ "$1" = "-gn" ]; then echo happier; elif [ "$1" = "happier" ]; then echo "uid=1000(happier)"; else echo 2000; fi',
        sudo: 'printf "sudo\n" >> "$FIXTURE_SUDO_LOG"; shift; shift; exec "$@"',
        systemctl: 'exit 0',
        loginctl: 'exit 0',
        runuser: 'exit 0',
        passwd: 'echo "happier L 01/01/2026"',
        getent: 'printf "happier:x:1000:1000::%s:/bin/bash\n" "$FIXTURE_HOME"',
        stat: 'echo 1000',
        install: 'exit 0',
        ldconfig: hasLibatomic
          ? 'echo "libatomic.so.1 (libc6,x86-64) => /lib/x86_64-linux-gnu/libatomic.so.1"'
          : 'echo "libc.so.6 (libc6,x86-64) => /lib/x86_64-linux-gnu/libc.so.6"',
        'apt-get': 'printf "%s\n" "$*" >> "$FIXTURE_APT_LOG"',
      };
      for (const [name, body] of Object.entries(boundaries)) {
        const path = join(bin, name);
        await writeFile(path, `#!/bin/sh\n${body}\n`);
        await chmod(path, 0o755);
      }
      const command = buildDedicatedDaemonAccountCommand()
        .replaceAll('/run/systemd/system', root)
        .replaceAll('/opt/happier', join(root, 'opt-happier'));
      const result = spawnSync('/bin/sh', ['-c', command], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          FIXTURE_HOME: happierHome,
          FIXTURE_APT_LOG: aptLog,
          FIXTURE_SUDO_LOG: sudoLog,
        },
      });
      expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' });
      expect(await readFile(sudoLog, 'utf8')).toBe('sudo\n');
      expect(await readFile(aptLog, 'utf8')).toBe(expectedApt);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
