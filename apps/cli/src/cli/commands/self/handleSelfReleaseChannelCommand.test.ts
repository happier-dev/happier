import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderSystemdServiceUnit } from '@happier-dev/cli-common/service';
import {
  readDefaultManagedReleaseChannel,
  resolveInstalledFirstPartyComponentPaths,
} from '@happier-dev/cli-common/firstPartyRuntime';

import { withTempDir } from '@/testkit/fs/tempDir';
import { createEnvKeyScope } from '@/testkit/env/envScope';

const { runDefaultFollowingBackgroundServiceRestartFollowUpMock } = vi.hoisted(() => ({
  runDefaultFollowingBackgroundServiceRestartFollowUpMock: vi.fn(async () => false),
}));

vi.mock('../backgroundServiceFollowUp.js', async () => {
  const actual = await vi.importActual<typeof import('../backgroundServiceFollowUp.js')>('../backgroundServiceFollowUp.js');
  return {
    ...actual,
    runDefaultFollowingBackgroundServiceRestartFollowUp: runDefaultFollowingBackgroundServiceRestartFollowUpMock,
  };
});

describe('handleSelfReleaseChannelCommand use', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.resetModules();
  });

  it('does not prompt to restart for invalid default-following service files', async () => {
    await withTempDir('happier-self-release-channel-invalid-service-', async (homeDir) => {
      const envScope = createEnvKeyScope([
        'HAPPIER_HOME_DIR',
        'HAPPIER_FIRST_PARTY_INSTALL_HOME',
        'HAPPIER_DAEMON_SERVICE_PLATFORM',
        'HAPPIER_DAEMON_SERVICE_USER_HOME_DIR',
        'HAPPIER_DAEMON_SERVICE_HAPPIER_HOME_DIR',
        'HAPPIER_DAEMON_SERVICE_TARGET_MODE',
        'HAPPIER_DAEMON_SERVICE_CHANNEL',
        'HAPPIER_DAEMON_SERVICE_INSTANCE_ID',
      ]);
      envScope.patch({
        HAPPIER_HOME_DIR: join(homeDir, '.happier'),
        HAPPIER_FIRST_PARTY_INSTALL_HOME: join(homeDir, '.happier'),
        HAPPIER_DAEMON_SERVICE_PLATFORM: 'linux',
        HAPPIER_DAEMON_SERVICE_USER_HOME_DIR: homeDir,
        HAPPIER_DAEMON_SERVICE_HAPPIER_HOME_DIR: join(homeDir, '.happier'),
        HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'default-following',
        HAPPIER_DAEMON_SERVICE_CHANNEL: 'stable',
        HAPPIER_DAEMON_SERVICE_INSTANCE_ID: 'default',
      });

      try {
        const { binaryPath, shimPaths } = resolveInstalledFirstPartyComponentPaths({
          componentId: 'happier-cli',
          channel: 'preview',
          processEnv: process.env,
        });
        mkdirSync(dirname(binaryPath), { recursive: true });
        writeFileSync(binaryPath, '#!/bin/sh\n', 'utf-8');

        const servicesDir = join(homeDir, '.config', 'systemd', 'user');
        mkdirSync(servicesDir, { recursive: true });
        writeFileSync(
          join(servicesDir, 'happier-daemon.default.service'),
          renderSystemdServiceUnit({
            description: 'Happier Daemon',
            execStart: ['/usr/bin/env', 'bash', '-lc', 'echo not-happier'],
            env: {
              HAPPIER_DAEMON_STARTUP_SOURCE: 'background-service',
              HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
            },
            wantedBy: 'default.target',
          }),
          'utf-8',
        );

        const { handleSelfReleaseChannelCommand } = await import('./handleSelfReleaseChannelCommand.js');
        await handleSelfReleaseChannelCommand(['use', 'preview']);

        const { shimPaths: [defaultShim] } = resolveInstalledFirstPartyComponentPaths({
          componentId: 'happier-cli',
          channel: 'stable',
          processEnv: process.env,
        });
        expect(await readDefaultManagedReleaseChannel()).toBe('preview');
        expect(readFileSync(defaultShim, 'utf8')).toBe('#!/bin/sh\n');
        expect(readFileSync(shimPaths[0], 'utf8')).toBe('#!/bin/sh\n');
        expect(runDefaultFollowingBackgroundServiceRestartFollowUpMock).not.toHaveBeenCalled();
      } finally {
        envScope.restore();
      }
    });
  });
});
