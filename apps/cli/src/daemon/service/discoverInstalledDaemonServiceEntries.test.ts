import * as fs from 'node:fs';
import { mkdirSync, writeFileSync } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildLaunchdPlistXml, renderSystemdServiceUnit, renderWindowsScheduledTaskWrapperPs1, resolveInstalledWindowsServiceLauncherPaths } from '@happier-dev/cli-common/service';

import { withTempDir } from '@/testkit/fs/tempDir';
import { createWindowsServiceLauncherPeFixture } from '../../../../../scripts/testing/windowsServiceLauncherPeFixture.mjs';
import { resolveDaemonWindowsServiceLauncherInstallSpec } from './windowsServiceLauncher';

import {
  discoverInstalledDaemonServiceEntries,
  readInstalledDaemonServiceInstallOptions,
  resolveInstalledDaemonServiceDefinitionPath,
} from './discoverInstalledDaemonServiceEntries';
import { planDaemonServiceInstall } from './plan';
import { resolveDaemonServiceInstallConflictPlan } from './daemonInstallConflict';
import { buildBackgroundServiceRepairPlan } from '@/diagnostics/backgroundServiceRepair/buildBackgroundServiceRepairPlan';
import { describeDaemonServiceInstallConflict } from './installer';
import { resolveDaemonServiceCliRuntimeFromEnv, resolveDaemonServiceInventoryEntries } from './cli';

const { spawnSyncMock } = vi.hoisted(() => ({
  spawnSyncMock: vi.fn<typeof import('node:child_process').spawnSync>(),
}));

vi.mock('node:child_process', () => ({
  spawnSync: spawnSyncMock,
}));

// Filesystem read denial is an OS boundary; the shared parser and discovery remain real.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, readFileSync: vi.fn(actual.readFileSync) };
});

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, readFile: vi.fn(actual.readFile) };
});

function isHappierTaskFolderListing(command: string, args: readonly string[] = []): boolean {
  return command === 'powershell.exe' && args.some((arg) => arg.includes('.GetFolder("\\Happier")'));
}

function happierTaskFolderListing(taskPaths: readonly string[]) {
  return { status: 0, stdout: JSON.stringify(taskPaths), stderr: '' } as never;
}

describe('discoverInstalledDaemonServiceEntries', () => {
  afterEach(() => vi.unstubAllEnvs());

  beforeEach(() => {
    spawnSyncMock.mockReset();
    spawnSyncMock.mockImplementation((command, args) => isHappierTaskFolderListing(command, args)
      ? happierTaskFolderListing([])
      : { status: 0, stdout: '', stderr: '' } as never);
  });

  it('bounds registered Windows wrapper lookup by the containing deadline, including fallback inventory', () => {
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    const nativeBudgets: number[] = [];
    spawnSyncMock.mockImplementation((_command, _args, options) => {
      nativeBudgets.push(options?.timeout ?? 0);
      clock.mockReturnValue(now + 75);
      return { status: 1, stdout: '', stderr: '' } as never;
    });
    try {
      expect(() => resolveInstalledDaemonServiceDefinitionPath({ platform: 'win32', path: 'missing.ps1',
        taskName: 'Happier\\happier-daemon.default', deadlineMs: now + 75 })).toThrowError(expect.objectContaining({ code: 'service_inventory_unavailable' }));
      expect(nativeBudgets).toEqual([75]);
    } finally { clock.mockRestore(); }
  });

  it('bounds system-user lookup by the containing service preflight deadline', () => {
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    const nativeBudgets: number[] = [];
    spawnSyncMock.mockImplementation((_command, _args, options) => {
      nativeBudgets.push(options?.timeout ?? 0);
      return { status: 0, stdout: 'deadline-user:x:123:123::/home/deadline-user:/bin/sh', stderr: '' } as never;
    });
    const input = { mode: 'system' as const, systemUser: 'deadline-user', deadlineMs: now + 75,
      processEnv: { NODE_ENV: 'test' as const, HAPPIER_DAEMON_SERVICE_PLATFORM: 'linux', HAPPIER_DAEMON_SERVICE_UID: '123' } };
    try {
      expect(resolveDaemonServiceCliRuntimeFromEnv(input).userHomeDir).toBe('/home/deadline-user');
      expect(nativeBudgets).toEqual([75]);
      clock.mockReturnValue(now + 75);
      expect(() => resolveDaemonServiceCliRuntimeFromEnv(input)).toThrow();
      expect(nativeBudgets).toEqual([75]);
    } finally { clock.mockRestore(); }
  });

  it.each(['linux', 'darwin', 'win32'] as const)('bounds %s inventory native queries by the containing deadline', async (platform) => {
    await withTempDir('happier-discover-deadline-', async (homeDir) => {
      const plan = planDaemonServiceInstall({ platform, channel: 'stable', targetMode: 'pinned', instanceId: 'company', activeServerId: 'company', uid: 501,
        userHomeDir: homeDir, happierHomeDir: homeDir, serverUrl: 'https://relay.test', publicServerUrl: 'https://relay.test', webappUrl: 'https://relay.test',
        nodePath: '/usr/local/bin/happier', entryPath: '' });
      const file = plan.files[0]!;
      mkdirSync(dirname(file.path), { recursive: true });
      writeFileSync(file.path, file.content);
      const binaryPath = join(platform === 'win32' ? homeDir : join(homeDir, '.happier'), 'cli', 'current', platform === 'win32' ? 'happier.exe' : 'happier');
      mkdirSync(dirname(binaryPath), { recursive: true });
      writeFileSync(binaryPath, 'installed CLI fixture');
      const now = Date.now();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
      const nativeBudgets: number[] = [];
      spawnSyncMock.mockImplementation((command, args, options) => {
        nativeBudgets.push(options?.timeout ?? 0);
        clock.mockReturnValue(now + 75);
        return isHappierTaskFolderListing(command, args) ? happierTaskFolderListing([]) : { status: 0, stdout: '', stderr: '' } as never;
      });
      try {
        const entries = await resolveDaemonServiceInventoryEntries({ runtime: { platform, channel: 'stable', targetMode: 'pinned', instanceId: 'company', activeServerId: 'company', uid: 501,
          userHomeDir: homeDir, happierHomeDir: homeDir, serverUrl: 'https://relay.test', publicServerUrl: 'https://relay.test', webappUrl: 'https://relay.test', nodePath: '/usr/local/bin/happier', entryPath: '' },
          mode: 'user', deadlineMs: now + 75 });
        expect(entries).toEqual([expect.objectContaining({ path: file.path })]);
        expect(nativeBudgets).toEqual([75]);
      } finally { clock.mockRestore(); }
    });
  });

  it('preserves shared definition read failures instead of independently publishing the service', async () => {
    await withTempDir('happier-discover-shared-reader-', async (homeDir) => {
      const servicesDir = join(homeDir, '.config', 'systemd', 'user');
      mkdirSync(servicesDir, { recursive: true });
      const path = join(servicesDir, 'happier-daemon.company.service');
      writeFileSync(path, renderSystemdServiceUnit({ description: 'Happier daemon', execStart: ['/usr/local/bin/happier', 'daemon', 'start-sync'], env: { HAPPIER_DAEMON_STARTUP_SOURCE: 'background-service' }, wantedBy: 'default.target' }));
      const reader = vi.mocked(fsPromises.readFile).mockRejectedValue(Object.assign(new Error('Access denied'), { code: 'EACCES' }));
      try {
        await expect(discoverInstalledDaemonServiceEntries({ platform: 'linux', userHomeDir: homeDir, happierHomeDir: join(homeDir, '.happier'), mode: 'user', serversById: {} })).rejects.toMatchObject({ code: 'service_inventory_unavailable', message: expect.stringContaining('happier-daemon.company') });
      } finally {
        const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
        reader.mockImplementation(actual.readFile);
      }
    });
  });

  it.each(['linux', 'darwin', 'win32'] as const)('honours the explicit pinned declaration on a default-named %s definition', async (platform) => {
    await withTempDir('happier-discover-pinned-default-', async (homeDir) => {
      const plan = planDaemonServiceInstall({ platform, channel: 'stable', targetMode: 'pinned', instanceId: 'default', activeServerId: 'default', uid: 501, userHomeDir: homeDir, happierHomeDir: join(homeDir, '.happier'), serverUrl: 'https://relay.test', publicServerUrl: 'https://relay.test', webappUrl: 'https://relay.test', nodePath: '/usr/local/bin/happier', entryPath: '' });
      const file = plan.files[0]!;
      mkdirSync(dirname(file.path), { recursive: true });
      writeFileSync(file.path, file.content);
      expect(await discoverInstalledDaemonServiceEntries({ platform, userHomeDir: homeDir, happierHomeDir: join(homeDir, '.happier'), mode: 'user', serversById: {} })).toEqual([expect.objectContaining({ serverId: 'default', targetMode: 'pinned', path: file.path })]);
    });
  });

  it('keeps a stable pinned instance named dev distinct from the dev release ring', async () => {
    await withTempDir('happier-discover-ring-named-instance-', async (homeDir) => {
      const plan = planDaemonServiceInstall({ platform: 'linux', channel: 'stable', targetMode: 'pinned', instanceId: 'dev', activeServerId: 'dev', uid: 501, userHomeDir: homeDir, happierHomeDir: join(homeDir, '.happier'), serverUrl: 'https://relay.test', publicServerUrl: 'https://relay.test', webappUrl: 'https://relay.test', nodePath: '/usr/local/bin/happier', entryPath: '' });
      const file = plan.files[0]!;
      mkdirSync(dirname(file.path), { recursive: true });
      writeFileSync(file.path, file.content);
      await expect(discoverInstalledDaemonServiceEntries({ platform: 'linux', userHomeDir: homeDir, happierHomeDir: join(homeDir, '.happier'), mode: 'user', serversById: {} })).resolves.toEqual([expect.objectContaining({ serverId: 'dev', releaseChannel: 'stable', targetMode: 'pinned', path: file.path })]);
    });
  });

  it.each(['exit', 'error', 'throw'] as const)('preserves top-level Scheduler %s failures', async (failure) => {
    await withTempDir('happier-discover-task-error-', async (homeDir) => {
      if (failure === 'throw') spawnSyncMock.mockImplementationOnce(() => { throw new Error('Scheduler denied'); });
      else spawnSyncMock.mockReturnValueOnce({ status: failure === 'exit' ? 1 : null, error: failure === 'error' ? new Error('Scheduler unavailable') : undefined, stdout: '', stderr: 'Access denied' } as never);
      await expect(discoverInstalledDaemonServiceEntries({ platform: 'win32', userHomeDir: homeDir, happierHomeDir: join(homeDir, '.happier'), mode: 'user', serversById: {} })).rejects.toMatchObject({ code: 'service_inventory_unavailable' });
    });
  });

  it('prefers the embedded active server id over an env-hash filename for pinned linux units', async () => {
    await withTempDir('happier-discover-service-entry-', async (homeDir) => {
      const servicesDir = join(homeDir, '.config', 'systemd', 'user');
      mkdirSync(servicesDir, { recursive: true });
      const path = join(servicesDir, 'happier-daemon.env_9675c02.service');
      writeFileSync(
        path,
        renderSystemdServiceUnit({
          description: 'Happier Daemon',
          execStart: ['/Users/tester/.happier/cli/current/happier', 'daemon', 'start-sync'],
          env: {
            HAPPIER_ACTIVE_SERVER_ID: 'cloud',
            HAPPIER_DAEMON_STARTUP_SOURCE: 'background-service',
            HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
          },
          wantedBy: 'default.target',
        }),
        'utf-8',
      );

      const entries = await discoverInstalledDaemonServiceEntries({
        platform: 'linux',
        userHomeDir: homeDir,
        happierHomeDir: join(homeDir, '.happier'),
        mode: 'user',
        serversById: {
          cloud: {
            name: 'Cloud',
          },
        },
      });

      expect(entries).toEqual([
        expect.objectContaining({
          serverId: 'cloud',
          name: 'Cloud',
          targetMode: 'pinned',
          path,
        }),
      ]);
    });
  });

  it.each([
    { label: 'happier-daemon.service-instance', instanceId: 'service-instance' },
    { label: 'happier-daemon.preview.company.profile', instanceId: 'company.profile' },
  ])('keeps explicit pinned service identity $instanceId separate from the active relay profile id', async ({ label, instanceId }) => {
    await withTempDir('happier-discover-service-entry-pinned-active-profile-', async (homeDir) => {
      const servicesDir = join(homeDir, '.config', 'systemd', 'user');
      mkdirSync(servicesDir, { recursive: true });
      const path = join(servicesDir, `${label}.service`);
      writeFileSync(
        path,
        renderSystemdServiceUnit({
          description: 'Happier Daemon',
          execStart: ['/Users/tester/.happier/cli/current/happier', 'daemon', 'start-sync'],
          env: {
            HAPPIER_ACTIVE_SERVER_ID: 'company-profile',
            HAPPIER_DAEMON_STARTUP_SOURCE: 'background-service',
            HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'pinned',
            HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
          },
          wantedBy: 'default.target',
        }),
        'utf-8',
      );

      const entries = await discoverInstalledDaemonServiceEntries({
        platform: 'linux',
        userHomeDir: homeDir,
        happierHomeDir: join(homeDir, '.happier'),
        mode: 'user',
        serversById: {
          'company-profile': {
            name: 'Company profile',
            serverUrl: 'https://company.example.test',
          },
        },
      });

      expect(entries).toEqual([
        expect.objectContaining({
          serverId: instanceId,
          activeServerId: 'company-profile',
          name: 'Company profile',
          relayUrl: 'https://company.example.test',
          targetMode: 'pinned',
          path,
        }),
      ]);
    });
  });

  it('ignores unparsable darwin launch-agent files that only match by filename', async () => {
    await withTempDir('happier-discover-service-entry-darwin-invalid-', async (homeDir) => {
      const servicesDir = join(homeDir, 'Library', 'LaunchAgents');
      mkdirSync(servicesDir, { recursive: true });
      writeFileSync(
        join(servicesDir, 'com.happier.cli.daemon.default.plist'),
        '# installed background service',
        'utf-8',
      );

      const entries = await discoverInstalledDaemonServiceEntries({
        platform: 'darwin',
        userHomeDir: homeDir,
        happierHomeDir: join(homeDir, '.happier'),
        mode: 'user',
        serversById: {},
      });

      expect(entries).toEqual([]);
    });
  });

  it('accepts legacy darwin launch agents installed by older Happier installers without startup-source metadata', async () => {
    await withTempDir('happier-discover-service-entry-darwin-legacy-', async (homeDir) => {
      const servicesDir = join(homeDir, 'Library', 'LaunchAgents');
      const path = join(servicesDir, 'com.happier.cli.daemon.default.plist');
      mkdirSync(servicesDir, { recursive: true });
      writeFileSync(
        path,
        buildLaunchdPlistXml({
          label: 'com.happier.cli.daemon.default',
          programArgs: [
            '/Users/tester/.happier/cli/current/happier',
            'daemon',
            'start-sync',
          ],
          env: {
            HAPPIER_HOME_DIR: '/Users/tester/.happier',
            HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
            HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'default-following',
          },
          stdoutPath: '/tmp/happier-daemon.log',
          stderrPath: '/tmp/happier-daemon.log',
        }),
        'utf-8',
      );

      const entries = await discoverInstalledDaemonServiceEntries({
        platform: 'darwin',
        userHomeDir: homeDir,
        happierHomeDir: join(homeDir, '.happier'),
        mode: 'user',
        serversById: {},
      });

      expect(entries).toEqual([
        expect.objectContaining({
          serverId: 'default',
          name: 'Default automatic startup',
          happierHomeDir: '/Users/tester/.happier',
          targetMode: 'default-following',
          releaseChannel: 'stable',
          path,
        }),
      ]);
    });
  });

  it('uses the canonical launchd parser for XML-escaped service environment values', async () => {
    await withTempDir('happier-discover-service-entry-darwin-escaped-env-', async (homeDir) => {
      const servicesDir = join(homeDir, 'Library', 'LaunchAgents');
      const path = join(servicesDir, 'com.happier.cli.daemon.default.plist');
      const happierHomeDir = '/Users/tester/Happier & Friends/.happier';
      mkdirSync(servicesDir, { recursive: true });
      writeFileSync(
        path,
        buildLaunchdPlistXml({
          label: 'com.happier.cli.daemon.default',
          programArgs: ['/Users/tester/.happier/cli/current/happier', 'daemon', 'start-sync'],
          env: {
            HAPPIER_DAEMON_STARTUP_SOURCE: 'background-service',
            HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'default-following',
            HAPPIER_HOME_DIR: happierHomeDir,
            HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
          },
          stdoutPath: '/tmp/happier-daemon.log',
          stderrPath: '/tmp/happier-daemon.log',
        }),
        'utf-8',
      );

      const entries = await discoverInstalledDaemonServiceEntries({
        platform: 'darwin',
        userHomeDir: homeDir,
        happierHomeDir: join(homeDir, '.happier'),
        mode: 'user',
        serversById: {},
      });

      expect(entries).toEqual([
        expect.objectContaining({
          happierHomeDir,
          path,
        }),
      ]);
    });
  });

  it.each([
    { execStart: ['/usr/bin/env', 'bash', '-lc', 'echo not-happier'] },
    { execStart: ['/usr/local/bin/happier', 'daemon', 'status', 'start-sync'] },
  ])('retains unverified linux units that do not launch happier daemon start-sync ($execStart)', async ({ execStart }) => {
    await withTempDir('happier-discover-service-entry-linux-invalid-', async (homeDir) => {
      const servicesDir = join(homeDir, '.config', 'systemd', 'user');
      mkdirSync(servicesDir, { recursive: true });
      writeFileSync(
        join(servicesDir, 'happier-daemon.default.service'),
        renderSystemdServiceUnit({
          description: 'Happier Daemon',
          execStart,
          env: {
            HAPPIER_DAEMON_STARTUP_SOURCE: 'background-service',
            HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
          },
          wantedBy: 'default.target',
        }),
        'utf-8',
      );

      const entries = await discoverInstalledDaemonServiceEntries({
        platform: 'linux',
        userHomeDir: homeDir,
        happierHomeDir: join(homeDir, '.happier'),
        mode: 'user',
        serversById: {},
      });

      expect(entries).toEqual([expect.objectContaining({ installed: true, verification: 'candidate' })]);
    });
  });

  it('retains a candidate when a launchd definition label differs from its installed path', async () => {
    await withTempDir('happier-discover-launchd-label-', async (homeDir) => {
      const path = join(homeDir, 'Library', 'LaunchAgents', 'com.happier.cli.daemon.company.plist');
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, buildLaunchdPlistXml({ label: 'com.happier.cli.daemon.other', programArgs: ['/usr/local/bin/happier', 'daemon', 'start-sync'], env: { HAPPIER_DAEMON_STARTUP_SOURCE: 'background-service' }, stdoutPath: '/tmp/daemon.out', stderrPath: '/tmp/daemon.err' }));
      await expect(discoverInstalledDaemonServiceEntries({ platform: 'darwin', userHomeDir: homeDir, happierHomeDir: join(homeDir, '.happier'), mode: 'user', serversById: {} })).resolves.toEqual([expect.objectContaining({ path, installed: true, verification: 'candidate' })]);
    });
  });

  it('accepts linux units that launch daemon start-sync through the package-dist node entrypoint', async () => {
    await withTempDir('happier-discover-service-entry-linux-package-dist-', async (homeDir) => {
      const servicesDir = join(homeDir, '.config', 'systemd', 'user');
      const path = join(servicesDir, 'happier-daemon.default.service');
      mkdirSync(servicesDir, { recursive: true });
      writeFileSync(
        path,
        renderSystemdServiceUnit({
          description: 'Happier Daemon',
          execStart: [
            '/usr/bin/node',
            '/Users/tester/happier/apps/cli/package-dist/index.mjs',
            'daemon',
            'start-sync',
          ],
          env: {
            HAPPIER_DAEMON_STARTUP_SOURCE: 'background-service',
            HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
            HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'default-following',
          },
          wantedBy: 'default.target',
        }),
        'utf-8',
      );

      const entries = await discoverInstalledDaemonServiceEntries({
        platform: 'linux',
        userHomeDir: homeDir,
        happierHomeDir: join(homeDir, '.happier'),
        mode: 'user',
        serversById: {},
      });

      expect(entries).toEqual([
        expect.objectContaining({
          serverId: 'default',
          name: 'Default automatic startup',
          happierHomeDir: null,
          targetMode: 'default-following',
          releaseChannel: 'stable',
          path,
        }),
      ]);
    });
  });

  it('accepts legacy linux units installed by older Happier installers without startup-source metadata', async () => {
    await withTempDir('happier-discover-service-entry-linux-legacy-', async (homeDir) => {
      const servicesDir = join(homeDir, '.config', 'systemd', 'user');
      const path = join(servicesDir, 'happier-daemon.default.service');
      mkdirSync(servicesDir, { recursive: true });
      writeFileSync(
        path,
        renderSystemdServiceUnit({
          description: 'Happier Daemon',
          execStart: [
            '/home/tester/.happier/tools/js-runtime/current/bin/happier-js-runtime',
            '/home/tester/.happier/cli-dev/versions/0.2.3-dev.36.1/package-dist/index.mjs',
            'daemon',
            'start-sync',
          ],
          env: {
            HAPPIER_HOME_DIR: '/home/tester/.happier',
            HAPPIER_PUBLIC_RELEASE_CHANNEL: 'dev',
            HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'default-following',
          },
          wantedBy: 'default.target',
        }),
        'utf-8',
      );

      const entries = await discoverInstalledDaemonServiceEntries({
        platform: 'linux',
        userHomeDir: homeDir,
        happierHomeDir: join(homeDir, '.happier'),
        mode: 'user',
        serversById: {},
      });

      expect(entries).toEqual([
        expect.objectContaining({
          serverId: 'default',
          name: 'Default automatic startup',
          happierHomeDir: '/home/tester/.happier',
          targetMode: 'default-following',
          releaseChannel: 'publicdev',
          path,
        }),
      ]);
    });
  });

  it('accepts raw legacy linux daemon units installed before default-following unit names', async () => {
    await withTempDir('happier-discover-service-entry-linux-raw-legacy-', async (homeDir) => {
      const servicesDir = join(homeDir, '.config', 'systemd', 'user');
      const path = join(servicesDir, 'happier-daemon.service');
      mkdirSync(servicesDir, { recursive: true });
      writeFileSync(
        path,
        renderSystemdServiceUnit({
          description: 'Happier Daemon',
          execStart: [
            '/home/tester/.happier/tools/js-runtime/current/bin/happier-js-runtime',
            '/home/tester/.happier/cli-preview/versions/0.2.2-preview.1/package-dist/index.mjs',
            'daemon',
            'start-sync',
          ],
          env: {
            HAPPIER_HOME_DIR: '/home/tester/.happier',
            HAPPIER_PUBLIC_RELEASE_CHANNEL: 'preview',
            HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'default-following',
          },
          wantedBy: 'default.target',
        }),
        'utf-8',
      );

      const entries = await discoverInstalledDaemonServiceEntries({
        platform: 'linux',
        userHomeDir: homeDir,
        happierHomeDir: join(homeDir, '.happier'),
        mode: 'user',
        serversById: {},
      });

      expect(entries).toEqual([
        expect.objectContaining({
          serverId: 'default',
          name: 'Default automatic startup',
          happierHomeDir: '/home/tester/.happier',
          targetMode: 'default-following',
          releaseChannel: 'preview',
          label: 'happier-daemon',
          path,
        }),
      ]);
    });
  });

  it('unquotes systemd Environment values so discovered metadata does not include surrounding quotes', async () => {
    await withTempDir('happier-discover-service-entry-linux-quoted-env-', async (homeDir) => {
      const servicesDir = join(homeDir, '.config', 'systemd', 'user');
      const path = join(servicesDir, 'happier-daemon.default.service');
      mkdirSync(servicesDir, { recursive: true });

      writeFileSync(
        path,
        renderSystemdServiceUnit({
          description: 'Happier Daemon',
          execStart: [
            '/home/tester/.happier/tools/js-runtime/current/bin/happier-js-runtime',
            '/home/tester/.happier/cli-preview/versions/0.2.2-preview.1/package-dist/index.mjs',
            'daemon',
            'start-sync',
          ],
          env: {
            // Contains a space, so the systemd renderer will quote it.
            HAPPIER_HOME_DIR: '/home/tester/My Happier/.happier',
            HAPPIER_PUBLIC_RELEASE_CHANNEL: 'preview',
            HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'default-following',
          },
          wantedBy: 'default.target',
        }),
        'utf-8',
      );

      const entries = await discoverInstalledDaemonServiceEntries({
        platform: 'linux',
        userHomeDir: homeDir,
        happierHomeDir: join(homeDir, '.happier'),
        mode: 'user',
        serversById: {},
      });

      expect(entries).toEqual([
        expect.objectContaining({
          happierHomeDir: '/home/tester/My Happier/.happier',
          path,
        }),
      ]);
    });
  });

  it('ignores linux units that only declare a release channel without legacy managed home-dir markers', async () => {
    await withTempDir('happier-discover-service-entry-linux-release-only-', async (homeDir) => {
      const servicesDir = join(homeDir, '.config', 'systemd', 'user');
      mkdirSync(servicesDir, { recursive: true });
      writeFileSync(
        join(servicesDir, 'happier-daemon.default.service'),
        renderSystemdServiceUnit({
          description: 'Happier Daemon',
          execStart: ['/Users/tester/.happier/cli/current/happier', 'daemon', 'start-sync'],
          env: {
            HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
          },
          wantedBy: 'default.target',
        }),
        'utf-8',
      );

      const entries = await discoverInstalledDaemonServiceEntries({
        platform: 'linux',
        userHomeDir: homeDir,
        happierHomeDir: join(homeDir, '.happier'),
        mode: 'user',
        serversById: {},
      });

      expect(entries).toEqual([]);
    });
  });

  it('accepts legacy Windows wrappers installed by older Happier installers without startup-source metadata', async () => {
    await withTempDir('happier-discover-service-entry-windows-legacy-', async (homeDir) => {
      const servicesDir = join(homeDir, '.happier', 'services');
      const path = join(servicesDir, 'happier-daemon.default.ps1');
      mkdirSync(servicesDir, { recursive: true });
      writeFileSync(
        path,
        renderWindowsScheduledTaskWrapperPs1({
          workingDirectory: 'C:\\Users\\tester',
          programArgs: [
            'C:\\Users\\tester\\.happier\\cli\\current\\happier.exe',
            'daemon',
            'start-sync',
          ],
          env: {
            HAPPIER_HOME_DIR: 'C:\\Users\\tester\\.happier',
            HAPPIER_PUBLIC_RELEASE_CHANNEL: 'preview',
            HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'default-following',
          },
          stdoutPath: 'C:\\Users\\tester\\.happier\\logs\\daemon-service.out.log',
          stderrPath: 'C:\\Users\\tester\\.happier\\logs\\daemon-service.err.log',
        }),
        'utf-8',
      );

      const entries = await discoverInstalledDaemonServiceEntries({
        platform: 'win32',
        userHomeDir: homeDir,
        happierHomeDir: join(homeDir, '.happier'),
        mode: 'user',
        serversById: {},
      });

      expect(entries).toEqual([
        expect.objectContaining({
          serverId: 'default',
          name: 'Default automatic startup',
          happierHomeDir: 'C:\\Users\\tester\\.happier',
          verification: 'verified',
          targetMode: 'default-following',
          releaseChannel: 'preview',
          path,
        }),
      ]);
    });
  });

  it.each(['conflict', 'repair', 'doctor'] as const)('discovers Windows scheduled tasks even when the wrapper file is missing (%s)', async (consumer) => {
    await withTempDir('happier-discover-service-entry-windows-orphaned-task-', async (homeDir) => {
      const happierHomeDir = join(homeDir, '.happier');
      mkdirSync(join(happierHomeDir, 'services'), { recursive: true });

      spawnSyncMock.mockImplementation((command, args) => {
        if (isHappierTaskFolderListing(command, args)) {
          return happierTaskFolderListing(['\\Happier\\happier-daemon.default']);
        }
        if (command !== 'schtasks') {
          return { status: 1, stdout: '', stderr: '' } as never;
        }
        const normalizedArgs = Array.isArray(args) ? args.map((value) => String(value)) : [];
        if (normalizedArgs.join(' ') === '/Query /TN Happier\\happier-daemon.default /XML') {
          return {
            status: 0,
            stdout: `
              <Task>
                <Actions>
                  <Exec>
                    <Arguments>-NoProfile -ExecutionPolicy Bypass -File "C:\\Users\\tester\\.happier\\services\\happier-daemon.default.ps1"</Arguments>
                  </Exec>
                </Actions>
              </Task>
            `,
            stderr: '',
          } as never;
        }
        return { status: 1, stdout: '', stderr: 'unexpected schtasks call' } as never;
      });

      const entries = await discoverInstalledDaemonServiceEntries({
        platform: 'win32',
        userHomeDir: homeDir,
        happierHomeDir,
        mode: 'user',
        serversById: {},
      });

      expect(entries).toEqual([
        expect.objectContaining({
          serverId: 'default',
          name: 'Default automatic startup',
          happierHomeDir: 'C:\\Users\\tester\\.happier',
          targetMode: 'default-following',
          releaseChannel: 'stable',
          label: 'Happier\\happier-daemon.default',
          verification: 'candidate',
          path: 'C:\\Users\\tester\\.happier\\services\\happier-daemon.default.ps1',
        }),
      ]);
      if (consumer === 'conflict') {
        const conflict = resolveDaemonServiceInstallConflictPlan({ target: { platform: 'win32', mode: 'user', targetMode: 'default-following', ring: 'stable', instanceId: null, happierHomeDir: 'C:\\Users\\tester\\.happier' }, strategy: 'replace-all', services: entries });
        expect(conflict.exactTargetExists).toBe(true);
        expect(conflict.exactTargetIsConverged).toBe(false);
        expect(conflict.servicesToRemove).toEqual([]);
        expect(describeDaemonServiceInstallConflict({ exactTargetExists: conflict.exactTargetExists, strategy: 'replace-all', conflictPlan: conflict })).toMatchObject({ blocking: true });
      } else if (consumer === 'doctor') {
        vi.stubEnv('HAPPIER_DAEMON_SERVICE_PLATFORM', 'win32');
        vi.stubEnv('HAPPIER_DAEMON_SERVICE_USER_HOME_DIR', homeDir);
        vi.stubEnv('HAPPIER_DAEMON_SERVICE_HAPPIER_HOME_DIR', happierHomeDir);
        try {
          const { readDoctorServices } = await import('@/doctor/inv/services');
          expect((await readDoctorServices()).snapshot.services).toEqual([
            expect.objectContaining({ label: 'Happier\\happier-daemon.default', installed: true, verification: 'candidate' }),
          ]);
        } finally {
          vi.unstubAllEnvs();
        }
      } else {
        const repair = buildBackgroundServiceRepairPlan({ currentReleaseChannel: 'stable', currentServerId: 'cloud', preferredMode: 'user', currentHappierHomeDir: 'C:\\Users\\tester\\.happier', services: entries });
        expect(repair.existingServices).toEqual(entries);
        expect(repair.actions).toEqual([]);
        expect(repair.manualWarnings).toEqual([expect.stringContaining('Happier\\happier-daemon.default')]);
      }
    });
  });

  it('discovers Windows scheduled tasks even when the services directory is missing', async () => {
    await withTempDir('happier-discover-service-entry-windows-missing-services-dir-', async (homeDir) => {
      const happierHomeDir = join(homeDir, '.happier');

      spawnSyncMock.mockImplementation((command, args) => {
        if (isHappierTaskFolderListing(command, args)) {
          return happierTaskFolderListing(['\\Happier\\happier-daemon.default']);
        }
        if (command !== 'schtasks') {
          return { status: 1, stdout: '', stderr: '' } as never;
        }
        const normalizedArgs = Array.isArray(args) ? args.map((value) => String(value)) : [];
        if (normalizedArgs.join(' ') === '/Query /TN Happier\\happier-daemon.default /XML') {
          return {
            status: 0,
            stdout: `
              <Task>
                <Actions>
                  <Exec>
                    <Arguments>-NoProfile -ExecutionPolicy Bypass -File "C:\\Users\\tester\\.happier\\services\\happier-daemon.default.ps1"</Arguments>
                  </Exec>
                </Actions>
              </Task>
            `,
            stderr: '',
          } as never;
        }
        return { status: 1, stdout: '', stderr: 'unexpected schtasks call' } as never;
      });

      const entries = await discoverInstalledDaemonServiceEntries({
        platform: 'win32',
        userHomeDir: homeDir,
        happierHomeDir,
        mode: 'user',
        serversById: {},
      });

      expect(entries).toEqual([
        expect.objectContaining({
          serverId: 'default',
          name: 'Default automatic startup',
          label: 'Happier\\happier-daemon.default',
          path: 'C:\\Users\\tester\\.happier\\services\\happier-daemon.default.ps1',
          happierHomeDir: 'C:\\Users\\tester\\.happier',
          targetMode: 'default-following',
        }),
      ]);
    });
  });

  it('uses schtasks LIST fallback wrapper path when XML task export is unavailable', async () => {
    await withTempDir('happier-discover-service-entry-windows-list-fallback-', async (homeDir) => {
      const happierHomeDir = join(homeDir, '.happier');
      mkdirSync(join(happierHomeDir, 'services'), { recursive: true });

      spawnSyncMock.mockImplementation((command, args) => {
        if (isHappierTaskFolderListing(command, args)) {
          return happierTaskFolderListing(['\\Happier\\happier-daemon.default']);
        }
        if (command !== 'schtasks') {
          return { status: 1, stdout: '', stderr: '' } as never;
        }
        const normalizedArgs = Array.isArray(args) ? args.map((value) => String(value)) : [];
        if (normalizedArgs.join(' ') === '/Query /TN Happier\\happier-daemon.default /XML') {
          return {
            status: 1,
            stdout: '',
            stderr: 'xml unavailable',
          } as never;
        }
        if (normalizedArgs.join(' ') === '/Query /TN Happier\\happier-daemon.default /FO LIST /V') {
          return {
            status: 0,
            stdout: [
              'TaskName: Happier\\happier-daemon.default',
              'Task To Run: powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "C:\\Users\\tester\\.happier-l21-alt\\services\\happier-daemon.default.ps1"',
              '',
            ].join('\r\n'),
            stderr: '',
          } as never;
        }
        return { status: 1, stdout: '', stderr: 'unexpected schtasks call' } as never;
      });

      const entries = await discoverInstalledDaemonServiceEntries({
        platform: 'win32',
        userHomeDir: homeDir,
        happierHomeDir,
        mode: 'user',
        serversById: {},
      });

      expect(entries).toEqual([
        expect.objectContaining({
          serverId: 'default',
          name: 'Default automatic startup',
          happierHomeDir: 'C:\\Users\\tester\\.happier-l21-alt',
          targetMode: 'default-following',
          releaseChannel: 'stable',
          label: 'Happier\\happier-daemon.default',
          path: 'C:\\Users\\tester\\.happier-l21-alt\\services\\happier-daemon.default.ps1',
        }),
      ]);
    });
  });

  it('uses the registered Windows definition without querying unused task activity', async () => {
    await withTempDir('happier-discover-installed-task-', async (homeDir) => {
      const label = 'Happier\\happier-daemon.default';
      const wrapper = 'C:\\Users\\tester\\.happier\\services\\happier-daemon.default.ps1';
      const queries: string[] = [];
      spawnSyncMock.mockImplementation((command, args) => {
        if (isHappierTaskFolderListing(command, args)) {
          queries.push('registered names');
          return happierTaskFolderListing(['\\' + label]);
        }
        if (command === 'schtasks' && args?.includes('/XML')) {
          queries.push('registered definition');
          return {
            status: 0,
            stdout: `<Task><Actions><Exec><Command>powershell.exe</Command><Arguments>-File "${wrapper}"</Arguments></Exec></Actions></Task>`,
            stderr: '',
          } as never;
        }
        queries.push('activity');
        return { status: 0, stdout: '[]', stderr: '' } as never;
      });
      const entries = await discoverInstalledDaemonServiceEntries({
        platform: 'win32',
        mode: 'user',
        userHomeDir: homeDir,
        happierHomeDir: join(homeDir, '.happier'),
        serversById: {},
      });
      expect(entries).toEqual([expect.objectContaining({ path: wrapper, label, targetMode: 'default-following' })]);
      expect(queries).toEqual(['registered names', 'registered definition']);
    });
  });

  it('names an unreadable Windows task instead of claiming an empty inventory', async () => {
    await withTempDir('happier-discover-service-entry-windows-unresolved-task-', async (homeDir) => {
      const happierHomeDir = join(homeDir, '.happier');
      mkdirSync(join(happierHomeDir, 'services'), { recursive: true });

      spawnSyncMock.mockImplementation((command, args) => {
        if (isHappierTaskFolderListing(command, args)) {
          return happierTaskFolderListing(['\\Happier\\happier-daemon.default']);
        }
        if (command !== 'schtasks') {
          return { status: 1, stdout: '', stderr: '' } as never;
        }
        const normalizedArgs = Array.isArray(args) ? args.map((value) => String(value)) : [];
        if (normalizedArgs.join(' ') === '/Query /TN Happier\\happier-daemon.default /XML') {
          return {
            status: 1,
            stdout: '',
            stderr: 'xml unavailable',
          } as never;
        }
        if (normalizedArgs.join(' ') === '/Query /TN Happier\\happier-daemon.default /FO LIST /V') {
          return {
            status: 1,
            stdout: '',
            stderr: 'list unavailable',
          } as never;
        }
        return { status: 1, stdout: '', stderr: 'unexpected schtasks call' } as never;
      });

      await expect(discoverInstalledDaemonServiceEntries({
        platform: 'win32',
        userHomeDir: homeDir,
        happierHomeDir,
        mode: 'user',
        serversById: {},
      })).rejects.toMatchObject({ code: 'service_inventory_unavailable', message: expect.stringContaining('happier-daemon.default') });
    });
  });

  it('names the task when its OS inspection throws, and confirms absence only with a successful listing', async () => {
    await withTempDir('happier-discover-task-throw-', async (homeDir) => {
      const params = { platform: 'win32' as const, userHomeDir: homeDir, happierHomeDir: join(homeDir, '.happier'), mode: 'user' as const, serversById: {} };
      const listing = happierTaskFolderListing(['\\Happier\\happier-daemon.company']);
      spawnSyncMock.mockReturnValueOnce(listing as never)
        .mockImplementationOnce(() => { throw new Error('OS process unavailable'); })
        .mockReturnValueOnce({ status: 1, stdout: '', stderr: 'inspection unavailable' } as never)
        .mockReturnValueOnce(listing as never);
      await expect(discoverInstalledDaemonServiceEntries(params)).rejects.toMatchObject({ code: 'service_inventory_unavailable', message: expect.stringContaining('happier-daemon.company') });
      spawnSyncMock.mockReturnValueOnce(listing as never)
        .mockReturnValueOnce({ status: 1, stdout: '', stderr: 'not found' } as never)
        .mockReturnValueOnce({ status: 1, stdout: '', stderr: 'not found' } as never)
        .mockReturnValueOnce(happierTaskFolderListing([]));
      await expect(discoverInstalledDaemonServiceEntries(params)).resolves.toEqual([]);
    });
  });

  it.each([
    { configuredTimeout: undefined, expectedTimeout: 0 },
    { configuredTimeout: '2300', expectedTimeout: 2300 },
  ])('honors only configured Windows discovery deadlines ($configuredTimeout)', async ({ configuredTimeout, expectedTimeout }) => {
    vi.stubEnv('HAPPIER_WINDOWS_SCHTASKS_TIMEOUT_MS', configuredTimeout);
    await withTempDir('happier-discover-service-entry-windows-timeout-', async (homeDir) => {
      const happierHomeDir = join(homeDir, '.happier');
      mkdirSync(join(happierHomeDir, 'services'), { recursive: true });

      const observedTimeouts: number[] = [];
      spawnSyncMock.mockImplementation((command, args, options) => {
        observedTimeouts.push(Number((options as { timeout?: number } | undefined)?.timeout ?? 0));
        if (isHappierTaskFolderListing(command, args)) {
          return happierTaskFolderListing(['\\Happier\\happier-daemon.default']);
        }
        if (command !== 'schtasks') {
          return { status: 1, stdout: '', stderr: '' } as never;
        }
        const normalizedArgs = Array.isArray(args) ? args.map((value) => String(value)) : [];
        if (normalizedArgs.join(' ') === '/Query /TN Happier\\happier-daemon.default /XML') {
          return {
            status: 0,
            stdout: `
              <Task>
                <Actions>
                  <Exec>
                    <Arguments>-NoProfile -ExecutionPolicy Bypass -File "C:\\Users\\tester\\.happier\\services\\happier-daemon.default.ps1"</Arguments>
                  </Exec>
                </Actions>
              </Task>
            `,
            stderr: '',
          } as never;
        }
        return { status: 1, stdout: '', stderr: 'unexpected schtasks call' } as never;
      });

      await discoverInstalledDaemonServiceEntries({
        platform: 'win32',
        userHomeDir: homeDir,
        happierHomeDir,
        mode: 'user',
        serversById: {},
      });

      expect(observedTimeouts.length).toBeGreaterThan(0);
      expect(observedTimeouts.every((timeout) => timeout === expectedTimeout)).toBe(true);
    });
  });
  it('recognizes a validated versioned native launcher action as current', async () => {
    await withTempDir('happier-discover-native-launcher-', async (homeDir) => {
      const happierHomeDir = join(homeDir, '.happier');
      const wrapperPath = join(happierHomeDir, 'services', 'happier-daemon.default.ps1');
      mkdirSync(join(happierHomeDir, 'services'), { recursive: true });
      writeFileSync(wrapperPath, renderWindowsScheduledTaskWrapperPs1({
        workingDirectory: homeDir,
        programArgs: ['node.exe', 'daemon', 'start-sync'],
        env: {
          HAPPIER_HOME_DIR: happierHomeDir,
          HAPPIER_DAEMON_STARTUP_SOURCE: 'background-service',
        },
      }));
      const launcher = resolveInstalledWindowsServiceLauncherPaths({
        definitionPath: wrapperPath,
        label: 'happier-daemon.default',
        version: resolveDaemonWindowsServiceLauncherInstallSpec().version,
      });
      mkdirSync(dirname(launcher.launcherPath), { recursive: true });
      writeFileSync(launcher.launcherPath, createWindowsServiceLauncherPeFixture());

      spawnSyncMock.mockImplementation((command, args) => {
        if (isHappierTaskFolderListing(command, args)) return happierTaskFolderListing(['\\Happier\\happier-daemon.default']);
        if (command === 'schtasks' && args?.includes('/XML')) {
          return {
            status: 0,
            stdout: `<Task><Actions><Exec><Command>${launcher.launcherPath}</Command><Arguments>--wrapper &quot;${wrapperPath}&quot; --diagnostic-log &quot;${launcher.diagnosticLogPath}&quot;</Arguments></Exec></Actions></Task>`,
            stderr: '',
          } as never;
        }
        return { status: 1, stdout: '', stderr: '' } as never;
      });

      const entries = await discoverInstalledDaemonServiceEntries({
        platform: 'win32',
        userHomeDir: homeDir,
        happierHomeDir,
        mode: 'user',
        serversById: {},
      });
      expect(entries).toEqual([expect.objectContaining({
        path: wrapperPath,
        windowsLauncherUpgradeNeeded: false,
      })]);
    });
  });

  it.each([
    ['is missing', () => ''],
    ['names another file', (logPath: string) => ` --diagnostic-log &quot;${logPath}.elsewhere&quot;`],
  ])('reports a launcher upgrade when the native action diagnostic log %s', async (_case, diagnosticLogArgument) => {
    await withTempDir('happier-discover-native-launcher-malformed-', async (homeDir) => {
      const happierHomeDir = join(homeDir, '.happier');
      const wrapperPath = join(happierHomeDir, 'services', 'happier-daemon.default.ps1');
      mkdirSync(join(happierHomeDir, 'services'), { recursive: true });
      writeFileSync(wrapperPath, renderWindowsScheduledTaskWrapperPs1({
        workingDirectory: homeDir,
        programArgs: ['node.exe', 'daemon', 'start-sync'],
        env: {
          HAPPIER_HOME_DIR: happierHomeDir,
          HAPPIER_DAEMON_STARTUP_SOURCE: 'background-service',
        },
      }));
      const launcher = resolveInstalledWindowsServiceLauncherPaths({
        definitionPath: wrapperPath,
        label: 'happier-daemon.default',
        version: resolveDaemonWindowsServiceLauncherInstallSpec().version,
      });
      mkdirSync(dirname(launcher.launcherPath), { recursive: true });
      writeFileSync(launcher.launcherPath, createWindowsServiceLauncherPeFixture());

      spawnSyncMock.mockImplementation((command, args) => {
        if (isHappierTaskFolderListing(command, args)) return happierTaskFolderListing(['\\Happier\\happier-daemon.default']);
        if (command === 'schtasks' && args?.includes('/XML')) {
          return {
            status: 0,
            stdout: `<Task><Actions><Exec><Command>${launcher.launcherPath}</Command><Arguments>--wrapper &quot;${wrapperPath}&quot;${diagnosticLogArgument(launcher.diagnosticLogPath)}</Arguments></Exec></Actions></Task>`,
            stderr: '',
          } as never;
        }
        return { status: 1, stdout: '', stderr: '' } as never;
      });

      const entries = await discoverInstalledDaemonServiceEntries({
        platform: 'win32',
        userHomeDir: homeDir,
        happierHomeDir,
        mode: 'user',
        serversById: {},
      });
      expect(entries).toEqual([expect.objectContaining({
        path: wrapperPath,
        windowsLauncherUpgradeNeeded: true,
      })]);
    });
  });

  it('recognizes a healthy native launcher action from the schtasks LIST fallback', async () => {
    await withTempDir('happier-discover-native-launcher-list-', async (homeDir) => {
      const happierHomeDir = join(homeDir, '.happier');
      const wrapperPath = join(happierHomeDir, 'services', 'happier-daemon.default.ps1');
      mkdirSync(join(happierHomeDir, 'services'), { recursive: true });
      writeFileSync(wrapperPath, renderWindowsScheduledTaskWrapperPs1({
        workingDirectory: homeDir,
        programArgs: ['node.exe', 'daemon', 'start-sync'],
        env: {
          HAPPIER_HOME_DIR: happierHomeDir,
          HAPPIER_DAEMON_STARTUP_SOURCE: 'background-service',
        },
      }));
      const launcher = resolveInstalledWindowsServiceLauncherPaths({
        definitionPath: wrapperPath,
        label: 'happier-daemon.default',
        version: resolveDaemonWindowsServiceLauncherInstallSpec().version,
      });
      mkdirSync(dirname(launcher.launcherPath), { recursive: true });
      writeFileSync(launcher.launcherPath, createWindowsServiceLauncherPeFixture());
      // A full `schtasks /FO LIST /V` report: the action is one field among many (labels are localized).
      const listReport = [
        '',
        'Folder: \\Happier',
        'HostName:                             HOST',
        'TaskName:                             \\Happier\\happier-daemon.default',
        'Status:                               Running',
        `Task To Run:                          ${launcher.launcherPath} --wrapper "${wrapperPath}" --diagnostic-log "${launcher.diagnosticLogPath}"`,
        'Start In:                             N/A',
        'Comment:                              N/A',
        '',
      ].join('\r\n');

      spawnSyncMock.mockImplementation((command, args) => {
        if (isHappierTaskFolderListing(command, args)) return happierTaskFolderListing(['\\Happier\\happier-daemon.default']);
        if (command === 'schtasks' && args?.includes('/XML')) return { status: 1, stdout: '', stderr: 'unavailable' } as never;
        if (command === 'schtasks' && args?.includes('LIST')) return { status: 0, stdout: listReport, stderr: '' } as never;
        return { status: 1, stdout: '', stderr: '' } as never;
      });

      const entries = await discoverInstalledDaemonServiceEntries({
        platform: 'win32',
        userHomeDir: homeDir,
        happierHomeDir,
        mode: 'user',
        serversById: {},
      });
      expect(entries).toEqual([expect.objectContaining({
        path: wrapperPath,
        windowsLauncherUpgradeNeeded: false,
      })]);
    });
  });

  it('reads an installed daemon service unit file once in readInstalledDaemonServiceInstallOptions', async () => {
    await withTempDir('happier-service-install-options-', async (homeDir) => {
      const path = join(homeDir, 'happier-daemon.default.service');
      writeFileSync(
        path,
        renderSystemdServiceUnit({
          description: 'Happier Daemon',
          execStart: ['/Users/tester/.happier/cli/current/happier', 'daemon', 'start-sync'],
          env: {
            HAPPIER_DAEMON_SERVICE_AUTOSTART: 'at-login',
            HAPPIER_DAEMON_SERVICE_BUNDLE_ID: 'dev.happier.daemon',
            HAPPIER_FIRST_PARTY_INSTALL_HOME: '/Users/tester/.happier',
          },
          wantedBy: 'default.target',
        }),
        'utf-8',
      );
      const readSpy = vi.mocked(fs.readFileSync);
      readSpy.mockClear();

      const options = readInstalledDaemonServiceInstallOptions({ platform: 'linux', path });

      expect(options).toEqual({
        bundleId: 'dev.happier.daemon',
        autostart: 'at-login',
        firstPartyInstallHome: '/Users/tester/.happier',
      });
      const unitReads = readSpy.mock.calls.filter(([target]) => String(target) === path);
      expect(unitReads.length, 'install options read the unit file once').toBe(1);
    });
  });
});
