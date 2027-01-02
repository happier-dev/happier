import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { delimiter } from 'node:path';

import { writeFakeBin } from './testkit/core/fake_bin_harness.mjs';
import { createTempFixture } from './testkit/core/temp_fixture.mjs';

import { stopServiceWithCanonicalCleanup } from './service.mjs';

test('service stop, restart-stop, and disable execute OS destruction inside canonical cleanup ownership', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'happier-service-owner-' });
  const { binDir } = writeFakeBin({ root: fixture.path('commands'), name: 'powershell.exe', content: '' });
  const originalPath = process.env.PATH;
  process.env.PATH = [binDir, originalPath].filter(Boolean).join(delimiter);
  t.after(() => {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
  });
  const launcher = t.mock.method(childProcess, 'spawnSync', () => {
    throw new Error('Unplanned service command');
  });
  syncBuiltinESMExports();
  t.after(() => {
    launcher.mock.restore();
    syncBuiltinESMExports();
  });
  for (const scenario of [
    { platform: 'win32', mode: 'user', disable: true, expected: ['disable', 'stop'] },
    { platform: 'darwin', mode: 'user', disable: false, expected: ['launchd'] },
    { platform: 'linux', mode: 'system', disable: true, expected: ['systemctl:disable'] },
    { platform: 'linux', mode: 'user', disable: false, expected: ['systemd-user'] },
  ]) {
    const events = [];
    launcher.mock.mockImplementation((command, args) => {
      assert.equal(command, 'powershell.exe');
      const script = args.at(-1);
      assert.match(script, /[$]taskName = "[^"]+\.service-owner-test"/);
      if (script.includes('Disable-ScheduledTask')) events.push('disable');
      if (script.includes('Stop-ScheduledTask')) events.push('stop');
      return { status: 0, stdout: '', stderr: '' };
    });
    const env = {
      HAPPIER_STACK_STACK: 'service-owner-test',
      HAPPIER_STACK_STORAGE_DIR: '/tmp/happier-service-owner-test',
    };
    await stopServiceWithCanonicalCleanup({
      rootDir: '/repo',
      mode: scenario.mode,
      persistent: scenario.disable,
      requestedBy: 'service test',
      reason: 'verify ownership',
      disable: scenario.disable,
      platform: scenario.platform,
      env,
      stopStackServiceWithEnvImpl: async (input, stopServiceImpl) => {
        events.push('cleanup-owner-enter');
        assert.equal(input.stopAttribution.requestedBy, 'service test');
        await stopServiceImpl();
        events.push('canonical-cleanup');
      },
      runImpl: async (command, args) => { events.push(`${command}:${args[0]}`); },
      stopLaunchAgentImpl: async () => { events.push('launchd'); },
      systemdStopImpl: async () => { events.push('systemd-user'); },
    });
    assert.equal(events[0], 'cleanup-owner-enter');
    assert.deepEqual(events.slice(1, -1), scenario.expected);
    assert.equal(events.at(-1), 'canonical-cleanup');
  }
});
