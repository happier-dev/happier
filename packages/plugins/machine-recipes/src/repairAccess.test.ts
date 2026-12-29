import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';

import { REPAIR_COMMAND_PATH, renderRepairCommand } from './repairAccess.js';

async function startFixture() {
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
  const original = renderRepairCommand(unit, 1001);
  await writeFile(command, original
    .replaceAll(REPAIR_COMMAND_PATH, command)
    .replaceAll('/usr/bin/systemctl', systemctl)
    .replaceAll('/usr/sbin/runuser', runuser)
    .replaceAll('/usr/bin/sudo', sudo)
    .replaceAll('/usr/bin/id', id), { mode: 0o755 });
  // Only process adapters are substituted. The real shell executes the production command.
  await writeFile(id, '#!/bin/sh\nprintf "0\\n"\n', { mode: 0o755 });
  await writeFile(sudo, `#!/bin/sh
[ "$#" -eq 4 ] && [ "$1" = -n ] && [ "$2" = -- ] && [ "$3" = "${command}" ] || exit 1
[ "$(cat "${behavior}")" != deny ] || exit 1
exec "$3" "$4"
`, { mode: 0o755 });
  await writeFile(runuser, `#!/bin/sh
[ "$1 $2 $3" = '-u happier --' ] || exit 1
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
    expect(() => renderRepairCommand(unit, 1001)).toThrow();
  }
});
