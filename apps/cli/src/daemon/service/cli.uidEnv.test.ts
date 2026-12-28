import { afterEach, describe, expect, it, vi } from 'vitest';

import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleText } from '@/testkit/logger/captureOutput';

describe('resolveDaemonServiceCliRuntimeFromEnv', () => {
  const envKeys = [
    'HAPPIER_HOME_DIR',
    'HAPPIER_DAEMON_SERVICE_UID',
    'HAPPIER_DAEMON_SERVICE_CHANNEL',
    'HAPPIER_PUBLIC_RELEASE_CHANNEL',
  ] as const;
  let envScope = createEnvKeyScope(envKeys);

  afterEach(() => {
    envScope.restore();
    envScope = createEnvKeyScope(envKeys);
    vi.resetModules();
  });

  it('allows an explicit UID 0 from HAPPIER_DAEMON_SERVICE_UID', async () => {
    await withTempDir('happier-cli-daemon-service-uid-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_DAEMON_SERVICE_UID: '0',
      });

      const output = captureConsoleText();
      await import('./cli.js')
        .then(({ resolveDaemonServiceCliRuntimeFromEnv }) => {
          const runtime = resolveDaemonServiceCliRuntimeFromEnv();
          expect(runtime.uid).toBe(0);
        })
        .finally(() => {
          output.restore();
        });
    });
  });

  it('keeps the alpha service off the stock stable home inherited by Windows terminals', async () => {
    const { resolveDaemonServiceCliRuntimeFromEnv } = await import('./cli.js');
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    try {
      const resolveHome = (home: string) => resolveDaemonServiceCliRuntimeFromEnv({
        processEnv: {
          ...process.env,
          USERPROFILE: 'C:\\Users\\tester',
          HAPPIER_DAEMON_SERVICE_PLATFORM: 'win32',
          HAPPIER_DAEMON_SERVICE_USER_HOME_DIR: 'C:\\Users\\tester',
          HAPPIER_DAEMON_SERVICE_HAPPIER_HOME_DIR: '',
          HAPPIER_DAEMON_SERVICE_CHANNEL: 'alpha',
          HAPPIER_HOME_DIR: home,
        },
      }).happierHomeDir.replaceAll('\\', '/');
      expect(resolveHome('C:\\Users\\tester\\.happier')).toBe('C:/Users/tester/.happier-alpha');
      expect(resolveHome('C:\\Users\\tester\\own-folder')).toBe('C:/Users/tester/own-folder');
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });

  it('defaults the daemon service channel to stable when env and argv do not provide one', async () => {
    await withTempDir('happier-cli-daemon-service-channel-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_DAEMON_SERVICE_CHANNEL: '',
        HAPPIER_PUBLIC_RELEASE_CHANNEL: '',
      });

      const originalArgv = process.argv;
      process.argv = [originalArgv[0] ?? 'node', 'happier'];

      const output = captureConsoleText();
      await import('./cli.js')
        .then(({ resolveDaemonServiceCliRuntimeFromEnv }) => {
          const runtime = resolveDaemonServiceCliRuntimeFromEnv({
            processEnv: {
              ...process.env,
              HAPPIER_DAEMON_SERVICE_PLATFORM: 'darwin',
              HAPPIER_DAEMON_SERVICE_USER_HOME_DIR: homeDir,
              HAPPIER_DAEMON_SERVICE_HAPPIER_HOME_DIR: `${homeDir}/.happier`,
              HAPPIER_DAEMON_SERVICE_CHANNEL: '',
              HAPPIER_PUBLIC_RELEASE_CHANNEL: '',
            },
          });
          expect(runtime.channel).toBe('stable');
        })
        .finally(() => {
          process.argv = originalArgv;
          output.restore();
        });
    });
  });
});
