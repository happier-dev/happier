import { join } from 'node:path';
import * as childProcess from 'node:child_process';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { withTempDir } from '@/testkit/fs/tempDir';
import { putSystemctlOnPath } from '@/testkit/process/serviceManagerCommand';
import { applyBackgroundServiceRepairPlan } from '@/diagnostics/backgroundServiceRepair';
import { installDaemonService } from './installer';

// The operating system's commands are the boundary: systemd's manager and logind.
vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(), spawnSync: vi.fn(),
}));

let logindAnswer = 'linger_enabled';
let lingerRequests = 0;

beforeEach(() => {
  logindAnswer = 'linger_enabled';
  lingerRequests = 0;
  vi.mocked(childProcess.spawnSync).mockImplementation(((_command: string, args: readonly string[] = []) => {
    const asksLogind = args.some((arg) => arg.includes('loginctl'));
    if (asksLogind) lingerRequests += 1;
    return { pid: 1, status: asksLogind && logindAnswer === 'linger_refused' ? 1 : 0, signal: null, output: [],
      stdout: Buffer.from(asksLogind ? `${logindAnswer}\n` : ''), stderr: Buffer.from('') };
  }) as unknown as typeof childProcess.spawnSync);
});

async function install(options: Partial<NonNullable<Parameters<typeof installDaemonService>[0]>> = {}) {
  const systemctl = putSystemctlOnPath();
  try {
    return await withTempDir('happier-service-linger-', async (userHomeDir) => await installDaemonService({
      platform: 'linux', mode: 'user', channel: 'stable', targetMode: 'default-following',
      userHomeDir, happierHomeDir: join(userHomeDir, '.happier'),
      nodePath: '/opt/happier/bin/happier', entryPath: '', ...options,
    }));
  } finally {
    systemctl.restore();
  }
}

describe.skipIf(typeof process.getuid !== 'function')('a Linux user service after a restart', () => {
  it('lets the installed service start before anyone logs in', async () => {
    await expect(install()).resolves.toEqual({});
    expect(lingerRequests).toBe(1);
  });

  it('keeps the installation and reports it when the system refuses', async () => {
    logindAnswer = 'linger_refused';
    await expect(install()).resolves.toEqual({ lingerRefused: true });
  });

  it.each([
    ['is started only on demand', { autostart: 'on-demand' }],
    ['was turned off by the person', { enablement: 'disabled' }],
    ['belongs to another account', { uid: 4_242_424 }],
  ] as const)('leaves the account alone when the service %s', async (_reason, options) => {
    await install(options);
    expect(lingerRequests).toBe(0);
  });

  it('reports the refusal through service repair too', async () => {
    logindAnswer = 'linger_refused';
    const systemctl = putSystemctlOnPath();
    try {
      await withTempDir('happier-service-linger-repair-', async (userHomeDir) => {
        await expect(applyBackgroundServiceRepairPlan({
          currentReleaseChannel: 'stable', existingServices: [], manualWarnings: [],
          actions: [{ kind: 'install-default-following-service', releaseChannel: 'stable', mode: 'user' }],
        }, { platform: 'linux', systemUser: '', uid: process.getuid!(), userHomeDir, happierHomeDir: join(userHomeDir, '.happier') }))
          .resolves.toMatchObject({ lingerRefused: true });
      });
    } finally {
      systemctl.restore();
    }
  });
});
