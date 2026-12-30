import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTempDirSync, removeTempDirSync } from '@/testkit/fs/tempDir';
import { join, resolve } from 'node:path';
import { chmodSync, mkdirSync, statSync, writeFileSync } from 'node:fs';

import { createEnvKeyScope } from '@/testkit/env/envScope';

const envScope = createEnvKeyScope(['HOME', 'HAPPIER_HOME_DIR', 'HAPPIER_RELEASE_RING', 'SUDO_USER', 'SUDO_UID']);

const argvSnapshot = [...process.argv];

describe('first-run release ring endpoints', () => {
  const cloud = 'https://api.happier.dev';
  const cloudWebapp = 'https://cloud.happier.dev';

  afterEach(() => {
    vi.unstubAllEnvs();
    process.argv = [...argvSnapshot];
    vi.resetModules();
  });

  it.each([
    // Happier Cloud takes no new Accounts in the alpha yet: nothing is chosen for the person.
    ['halpha', undefined, '', ''],
    ['happier', 'alpha', '', ''],
    ['happier', 'stable', cloud, cloudWebapp],
    ['hprev', 'preview', cloud, cloudWebapp],
    ['hdev', 'dev', cloud, cloudWebapp],
  ] as const)('selects the correct fresh Home when invoked as %s with release channel %s', async (invoker, channel, serverUrl, webappUrl) => {
    const homeDir = createTempDirSync('happier-release-home-');
    try {
      for (const key of ['HAPPIER_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL',
        'HAPPIER_WEBAPP_URL', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_RELEASE_RING', 'HAPPIER_RELEASE_CHANNEL',
        'EXPO_PUBLIC_HAPPIER_BUILD_DEFAULT_PROFILE_JSON']) {
        vi.stubEnv(key, undefined);
      }
      vi.stubEnv('HAPPIER_BUILD_DEFAULT_PROFILE_JSON', JSON.stringify({ home: { url: cloud, webappUrl: cloudWebapp } }));
      vi.stubEnv('HAPPIER_HOME_DIR', homeDir);
      vi.stubEnv('HAPPIER_PUBLIC_RELEASE_CHANNEL', channel);
      process.argv = ['node', join(homeDir, invoker), 'status'];

      const cliConfiguration = await import('./configuration');
      expect(cliConfiguration.configuration).toMatchObject({ serverUrl, apiServerUrl: serverUrl, webappUrl });
      const { readSettings, writeSettings } = await import('./persistence');
      const settings = await readSettings();
      if (serverUrl) expect(settings.servers?.[settings.activeServerId ?? '']).toMatchObject({ serverUrl, webappUrl });
      else expect(Object.keys(settings.servers ?? {})).toEqual([]);
      await writeSettings(settings);
      cliConfiguration.reloadConfiguration();
      expect(cliConfiguration.configuration).toMatchObject({ serverUrl, webappUrl });
      if (!serverUrl) {
        vi.stubEnv('HAPPIER_SERVER_URL', 'https://another-home.example.test');
        vi.stubEnv('HAPPIER_WEBAPP_URL', 'https://another-app.example.test');
        cliConfiguration.reloadConfiguration();
        expect(cliConfiguration.configuration).toMatchObject({
          serverUrl: 'https://another-home.example.test',
          webappUrl: 'https://another-app.example.test',
        });
      }
    } finally {
      removeTempDirSync(homeDir);
    }
  });
});

describe('configuration daemon ownership paths', () => {
  afterEach(() => {
    envScope.restore();
    process.argv = [...argvSnapshot];
    vi.resetModules();
  });

  it.skipIf(process.platform === 'win32')('preserves reviewed home traversal across CLI configuration reload without exposing private state', async () => {
    const homeDir = createTempDirSync('happier-config-home-traversal-');
    try {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir });
      process.argv = ['node', '/repo/apps/cli/src/index.ts', 'daemon', 'status'];
      const config = await import('./configuration');
      // The POSIX ACL execute mask is visible as the group execute mode bit.
      // Native provisioning separately owns the named-user --x grant.
      chmodSync(homeDir, 0o710);
      mkdirSync(config.configuration.logsDir, { recursive: true });
      chmodSync(config.configuration.logsDir, 0o755);
      writeFileSync(config.configuration.settingsFile, '{}', { mode: 0o644 });

      config.reloadConfiguration();

      expect(statSync(homeDir).mode & 0o777).toBe(0o710);
      expect(statSync(config.configuration.logsDir).mode & 0o777).toBe(0o700);
      expect(statSync(config.configuration.settingsFile).mode & 0o777).toBe(0o600);
    } finally { removeTempDirSync(homeDir); }
  });

  it.skipIf(process.platform === 'win32')('preserves reviewed home traversal when publishing CLI settings', async () => {
    const homeDir = createTempDirSync('happier-settings-home-traversal-');
    try {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir });
      const { configuration } = await import('./configuration');
      const { readSettings, writeSettings } = await import('./persistence');
      chmodSync(homeDir, 0o710);

      await writeSettings(await readSettings());

      expect(statSync(homeDir).mode & 0o777).toBe(0o710);
      expect(statSync(configuration.settingsFile).mode & 0o777).toBe(0o600);
    } finally { removeTempDirSync(homeDir); }
  });

  it('uses the canonical daemon state and lock file when invoked via the public dev shim name', async () => {
    process.env.HAPPIER_HOME_DIR = '/tmp/happier-test-home';
    delete process.env.HAPPIER_RELEASE_RING;
    process.argv = ['node', '/Users/alice/.happier/bin/hdev', 'daemon', 'status'];

    const { configuration } = await import('./configuration');
    const base = `/tmp/happier-test-home/servers/${configuration.activeServerId}`;
    expect(configuration.daemonStateFile).toBe(`${base}/daemon.state.json`);
    expect(configuration.daemonLockFile).toBe(`${base}/daemon.state.json.lock`);
  });

  it('uses the canonical daemon state and lock file when invoked via the preview shim name', async () => {
    process.env.HAPPIER_HOME_DIR = '/tmp/happier-test-home';
    delete process.env.HAPPIER_RELEASE_RING;
    process.argv = ['node', '/Users/alice/.happier/bin/hprev', 'daemon', 'status'];

    const { configuration } = await import('./configuration');
    const base = `/tmp/happier-test-home/servers/${configuration.activeServerId}`;
    expect(configuration.daemonStateFile).toBe(`${base}/daemon.state.json`);
    expect(configuration.daemonLockFile).toBe(`${base}/daemon.state.json.lock`);
  });

  it('uses the same canonical daemon state filename when invoked via the stable shim name', async () => {
    process.env.HAPPIER_HOME_DIR = '/tmp/happier-test-home';
    delete process.env.HAPPIER_RELEASE_RING;
    process.argv = ['node', '/Users/alice/.happier/bin/happier', 'daemon', 'status'];

    const { configuration } = await import('./configuration');
    const base = `/tmp/happier-test-home/servers/${configuration.activeServerId}`;
    expect(configuration.daemonStateFile).toBe(`${base}/daemon.state.json`);
    expect(configuration.daemonLockFile).toBe(`${base}/daemon.state.json.lock`);
  });

  it('expands a home-relative HAPPIER_HOME_DIR with either slash style', async () => {
    const homeDir = createTempDirSync('happier-config-home-dir-');
    try {
      process.env.HOME = homeDir;
      process.env.HAPPIER_HOME_DIR = '~\\custom-happier';
      delete process.env.HAPPIER_RELEASE_RING;
      process.argv = ['node', '/usr/local/bin/node', 'daemon', 'status'];

      const { configuration } = await import('./configuration');
      expect(configuration.happyHomeDir).toBe(join(homeDir, 'custom-happier'));
    } finally {
      removeTempDirSync(homeDir);
    }
  });

  it('resolves a relative HAPPIER_HOME_DIR to an absolute path', async () => {
    process.env.HAPPIER_HOME_DIR = 'relative-happier-home';
    delete process.env.HAPPIER_RELEASE_RING;
    process.argv = ['node', '/usr/local/bin/node', 'daemon', 'status'];

    const { configuration } = await import('./configuration');
    expect(configuration.happyHomeDir).toBe(resolve('relative-happier-home'));
  });

  it('rejects a Windows-shaped HAPPIER_HOME_DIR on non-Windows hosts', async () => {
    process.env.HAPPIER_HOME_DIR = 'C:\\Users\\tester\\.happier';
    delete process.env.HAPPIER_RELEASE_RING;
    process.argv = ['node', '/usr/local/bin/node', 'daemon', 'status'];

    await expect(import('./configuration')).rejects.toThrow(/windows/i);
  });

  it('keeps daemon ownership paths server-scoped even when HAPPIER_RELEASE_RING=dev is set', async () => {
    process.env.HAPPIER_HOME_DIR = '/tmp/happier-test-home';
    process.env.HAPPIER_RELEASE_RING = 'dev';
    process.argv = ['node', '/usr/local/bin/node', 'daemon', 'status'];

    const { configuration } = await import('./configuration');
    const base = `/tmp/happier-test-home/servers/${configuration.activeServerId}`;
    expect(configuration.daemonStateFile).toBe(`${base}/daemon.state.json`);
  });

  it('prefers the sudo invoker home over root when invoked under sudo and no explicit home override is set', async () => {
    const rootHomeDir = createTempDirSync('happier-config-root-home-');
    const sudoHomeDir = createTempDirSync('happier-config-sudo-home-');
    const originalGetuid = typeof process.getuid === 'function' ? process.getuid : undefined;
    try {
      delete process.env.HAPPIER_HOME_DIR;
      delete process.env.HAPPIER_RELEASE_RING;
      process.env.SUDO_USER = 'developer';
      process.env.SUDO_UID = '1000';
      process.argv = ['node', '/usr/local/bin/node', 'service', 'list'];

      Object.defineProperty(process, 'getuid', { value: () => 0 });

      vi.resetModules();
      vi.doMock('node:os', async () => {
        const actual = await vi.importActual<typeof import('node:os')>('node:os');
        return {
          ...actual,
          homedir: () => rootHomeDir,
        };
      });
      vi.doMock('node:fs', async () => {
        const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
        return {
          ...actual,
          readFileSync: (path: unknown, options: unknown) => {
            if (String(path) === '/etc/passwd') {
              return `developer:x:1000:1000::${sudoHomeDir}:/bin/bash\n`;
            }
            // @ts-expect-error - pass-through to the real fs implementation for all other paths
            return actual.readFileSync(path, options);
          },
        };
      });

      const { configuration } = await import('./configuration');
      expect(configuration.happyHomeDir).toBe(`${sudoHomeDir}/.happier`);
    } finally {
      if (originalGetuid) {
        Object.defineProperty(process, 'getuid', { value: originalGetuid });
      }
      vi.doUnmock('node:os');
      vi.doUnmock('node:fs');
      vi.resetModules();
      removeTempDirSync(rootHomeDir);
      removeTempDirSync(sudoHomeDir);
    }
  });
});
