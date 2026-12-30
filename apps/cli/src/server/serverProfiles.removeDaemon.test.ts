import { unlink, writeFile } from 'node:fs/promises';
import { expect, it, vi } from 'vitest';

import {
  spawnSleepyDaemonProcess,
  withConfiguredDaemonTestHome,
  writeDaemonSettingsFixture,
  writeDaemonStateFixture,
} from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { readStoredCredentialsForServerId, writeStoredCredentialsForServerId } from '@/persistence';

it.each([true, false])('keeps the Home and its sign-in until shutdown is confirmed (exits: %s)', async (exits) => {
  await withConfiguredDaemonTestHome({ prefix: 'happier-remove-home-daemon-', env: {
    HAPPIER_TOKEN: undefined, HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE: undefined,
    HAPPIER_DAEMON_STOP_WAIT_FOR_DEATH_TIMEOUT_MS: exits ? undefined : '0',
  } }, async ({ homeDir }) => {
    await writeDaemonSettingsFixture(homeDir);
    await writeStoredCredentialsForServerId('company', { token: 'local-sign-in', encryption: null });
    const { getServerProfile, removeServerProfile } = await import('./serverProfiles');
    const daemon = spawnSleepyDaemonProcess();
    const realKill = process.kill.bind(process);
    const kill = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (pid === daemon.pid) throw Object.assign(new Error('PID is outside this namespace'), { code: 'ESRCH' });
      return realKill(pid, signal);
    });
    try {
      const statePath = await writeDaemonStateFixture(homeDir, 'company', { pid: daemon.pid, httpPort: 43210, controlToken: 'test-token' });
      await writeFile(`${statePath}.lock`, String(daemon.pid));
      let stopped = false;
      const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const target = new URL(String(input));
        if (target.origin !== 'http://127.0.0.1:43210') throw new Error('Unexpected control target');
        if (target.pathname === '/ping') {
          if (stopped) throw Object.assign(new Error('Control listener closed'), { code: 'ECONNREFUSED' });
          return new Response(null, { status: 503 });
        }
        if (target.pathname !== '/stop') throw new Error('Unexpected control operation');
        expect(new Headers(init?.headers).get('x-happier-daemon-token')).toBe('test-token');
        await expect(getServerProfile('company')).resolves.toMatchObject({ id: 'company' });
        await expect(readStoredCredentialsForServerId('company')).resolves.toMatchObject({ token: 'local-sign-in' });
        if (exits) {
          await daemon.kill();
          await unlink(statePath);
          await unlink(`${statePath}.lock`);
          stopped = true;
        }
        return Response.json({ status: 'stopping' });
      });
      try {
        if (exits) {
          await expect(removeServerProfile('company')).resolves.toMatchObject({ daemonStopped: true, signInRemoved: true });
          await expect(readStoredCredentialsForServerId('company')).resolves.toBeNull();
        } else {
          await expect(removeServerProfile('company')).rejects.toMatchObject({
            cause: { code: 'daemon_stop_incomplete', reason: 'graceful_stop_unconfirmed', pid: daemon.pid },
          });
          await expect(getServerProfile('company')).resolves.toMatchObject({ id: 'company' });
          await expect(readStoredCredentialsForServerId('company')).resolves.toMatchObject({ token: 'local-sign-in' });
          expect(realKill(daemon.pid, 0)).toBe(true);
        }
      } finally {
        fetch.mockRestore();
      }
    } finally {
      kill.mockRestore();
      await daemon.kill();
    }
  });
});
