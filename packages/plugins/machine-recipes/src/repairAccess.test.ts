import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';

import { REPAIR_COMMAND_PATH, readRepairService, renderRepairCommand } from './repairAccess.js';

async function startFixture(serviceUser = 'happier') {
  const directory = await mkdtemp(join(tmpdir(), 'happier-repair-command-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const command = join(directory, 'repair');
  const systemctl = join(directory, 'systemctl');
  const runuser = join(directory, 'runuser');
  const sudo = join(directory, 'sudo');
  const id = join(directory, 'id');
  const state = join(directory, 'state');
  const effects = join(directory, 'effects');
  const behavior = join(directory, 'behavior');
  const unit = 'happier-daemon.fixture.service';
  const original = renderRepairCommand({ unit, uid: 1001, username: serviceUser });
  await writeFile(command, original
    .replaceAll(REPAIR_COMMAND_PATH, command)
    .replaceAll('/usr/bin/systemctl', systemctl)
    .replaceAll('/usr/sbin/runuser', runuser)
    .replaceAll('/usr/bin/sudo', sudo)
    .replaceAll('/usr/bin/id', id), { mode: 0o755 });
  // Only process adapters are substituted. The real shell executes the production command.
  await writeFile(id, `#!/bin/sh
case "$*" in
  '-u') printf '0\\n' ;;
  '-u -- ${serviceUser}') printf '1001\\n' ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  await writeFile(sudo, `#!/bin/sh
[ "$#" -eq 4 ] && [ "$1" = -n ] && [ "$2" = -- ] && [ "$3" = "${command}" ] || exit 1
[ "$(cat "${behavior}")" != deny ] || exit 1
exec "$3" "$4"
`, { mode: 0o755 });
  await writeFile(runuser, `#!/bin/sh
[ "$1 $2 $3" = '-u ${serviceUser} --' ] || exit 1
shift 3
exec "$@"
`, { mode: 0o755 });
  await writeFile(systemctl, `#!/bin/sh
[ "${'${SYSTEMD_PAGER-}'}" = "" ] || exit 1
if [ "$*" = '--system --no-ask-password reboot' ]; then
  printf "reboot\\n" >> "${effects}"
  exit 0
fi
[ "$1" = --user ] && [ "$2" = --no-ask-password ] || exit 1
[ "$XDG_RUNTIME_DIR" = /run/user/1001 ] || exit 1
[ "$DBUS_SESSION_BUS_ADDRESS" = unix:path=/run/user/1001/bus ] || exit 1
shift 2
case "$1" in
  show)
    [ "$(cat "${behavior}")" != disconnected ] || exit 1
    [ "$2 $3 $4 $5" = '--no-pager --property=LoadState,ActiveState,InvocationID -- ${unit}' ] || exit 1
    cat "${state}" ;;
  restart) [ "$2 $3" = '-- ${unit}' ] || exit 1
    printf "restart\\n" >> "${effects}"
    case "$(cat "${behavior}")" in
      failed)
        printf 'ActiveState=failed\\nInvocationID=22222222222222222222222222222222\\nLoadState=loaded\\n' > "${state}"
        exit 1 ;;
      refused) exit 1 ;;
      *) printf 'LoadState=loaded\\nActiveState=active\\nInvocationID=22222222222222222222222222222222\\n' > "${state}" ;;
    esac ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  const seed = async (activeState: 'active' | 'inactive' | 'failed', mode: string) => {
    await writeFile(state, `LoadState=loaded\nActiveState=${activeState}\nInvocationID=11111111111111111111111111111111\n`);
    await writeFile(behavior, mode);
    await writeFile(effects, '');
  };
  const invoke = (requested: string) => {
    const result = spawnSync(command, ['-c', command], {
      env: { SSH_ORIGINAL_COMMAND: requested, SYSTEMD_PAGER: 'client-provided' },
      encoding: 'utf8',
    });
    if (result.error) throw result.error;
    return result;
  };
  return { seed, run: (requested: string) => invoke(requested).status, invoke, effects };
}

it('dispatches the three exact words through the fixed shell and ignores inherited values', async () => {
  const { seed, run, invoke } = await startFixture();
  await seed('active', 'ready');
  expect(run('status')).toBe(0);
  const restarted = invoke('restart');
  expect(restarted.status).toBe(0);
  expect(restarted.stdout).toMatch(/^BOOTED_AT=[1-9]\d+000\n$/);
  const rebooted = invoke('reboot');
  expect(rebooted.status).toBe(0);
  expect(rebooted.stdout).toBe(restarted.stdout);
});

it('uses the Ubuntu installer account for both user-service verbs', async () => {
  const { seed, run } = await startFixture('ubuntu');
  await seed('active', 'ready');
  expect(run('status')).toBe(0);
  expect(run('restart')).toBe(0);
  expect(run('reboot')).toBe(0);
});

it('refuses a shell, extra words, whitespace, and shell metacharacters without native effects', async () => {
  const { seed, run, effects } = await startFixture();
  await seed('active', 'ready');
  for (const command of ['', 'status now', 'restart\n', ' reboot', 'reboot; status', 'sh']) {
    expect(run(command)).toBe(126);
  }
  expect(await readFile(effects, 'utf8')).toBe('');
});

it('distinguishes a stopped service and an unavailable manager without changing the service', async () => {
  const { seed, run, effects } = await startFixture();
  await seed('inactive', 'ready');
  expect(run('status')).toBe(43);
  expect(await readFile(effects, 'utf8')).toBe('');
  await seed('inactive', 'disconnected');
  expect(run('status')).toBe(1);
});

it('reserves the failed-start result for a new failed invocation of the loaded unit', async () => {
  const { seed, run, invoke } = await startFixture();
  await seed('inactive', 'failed');
  const failed = invoke('restart');
  expect(failed.status).toBe(40);
  expect(failed.stdout).toMatch(/^BOOTED_AT=[1-9]\d+000\n$/);
  expect(run('status')).toBe(42);
  for (const mode of ['deny', 'refused', 'disconnected']) {
    await seed('failed', mode);
    const uncertain = invoke('restart');
    expect(uncertain.status).toBe(1);
    expect(uncertain.stdout).toBe('');
  }
});

it('refuses to render a system service token with an argument or line break', () => {
  for (const unit of ['sshd.service --no-block', 'happier.service\nother.service', '--daemon.service', 'happier.timer']) {
    expect(() => renderRepairCommand({ unit, uid: 1001, username: 'ubuntu' })).toThrow();
  }
});

it.each([
  { uid: 1001, username: 'ubuntu' },
  { uid: 998, username: 'happier' },
])('binds the $username service across a nested administrator session', async ({ uid, username }) => {
  const files: Record<string, string> = {
    '/proc/400/status': 'PPid:\t300\nUid:\t0\t0\t0\t0\n',
    '/proc/300/status': 'PPid:\t200\nUid:\t1002\t1002\t1002\t1002\n',
    '/proc/300/cgroup': '0::/user.slice/user-1002.slice/session-47.scope\n',
    '/proc/200/status': `PPid:\t1\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\n`,
    '/proc/200/cgroup': `0::/user.slice/user-${uid}.slice/user@${uid}.service/app.slice/happier-daemon.fixture.service\n`,
  };
  const entry = async (accountUid: string) => accountUid === String(uid) ? [username, 'x', accountUid] : null;
  await expect(readRepairService(400, async path => files[path], entry))
    .resolves.toEqual({ unit: 'happier-daemon.fixture.service', uid, username });
  await expect(readRepairService(400, async path => files[path], async () => ['other', 'x', '0']))
    .resolves.toBeNull();
});

it('refuses a root service', async () => {
  const uid = 0;
  const files: Record<string, string> = {
    '/proc/200/status': `PPid:\t1\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\n`,
    '/proc/200/cgroup': `0::/user.slice/user-${uid}.slice/user@${uid}.service/app.slice/happier-daemon.fixture.service\n`,
  };
  await expect(readRepairService(200, async path => files[path], async () => ['other', 'x', String(uid)]))
    .resolves.toBeNull();
});
