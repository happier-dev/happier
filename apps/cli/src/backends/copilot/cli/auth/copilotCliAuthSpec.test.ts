import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { writeExecutableShim } from '@/testkit/fs/executableShim';

import { copilotCliAuthSpec } from './copilotCliAuthSpec';

describe('copilotCliAuthSpec', () => {
  const envKeys = [
    'PATH',
    'HOME',
    'USERPROFILE',
    'GH_TOKEN',
    'GITHUB_TOKEN',
    'COPILOT_GITHUB_TOKEN',
    'COPILOT_HOME',
    'HAPPIER_COPILOT_PATH',
    'COPILOT_GH_HOST',
    'GH_HOST',
    'HAPPIER_HOME_DIR',
  ] as const;
  let envScope = createEnvKeyScope(envKeys);

  afterEach(() => {
    vi.resetModules();
    envScope.restore();
    envScope = createEnvKeyScope(envKeys);
  });

  it('uses the canonical Copilot binary name for auth detection', () => {
    expect(copilotCliAuthSpec.binaryNames).toEqual(['copilot']);
  });

  it('reports logged in when a supported Copilot environment token is configured', async () => {
    process.env.COPILOT_GITHUB_TOKEN = 'copilot-token';
    delete process.env.GH_TOKEN;
    delete process.env.GITHUB_TOKEN;

    const detectAuthStatus = copilotCliAuthSpec.detectAuthStatus;
    expect(detectAuthStatus).toBeTypeOf('function');
    if (!detectAuthStatus) throw new Error('copilotCliAuthSpec.detectAuthStatus must be defined for this test');

    await expect(detectAuthStatus({ resolvedPath: '/usr/local/bin/copilot' })).resolves.toMatchObject({
      state: 'logged_in',
      method: 'api_key_env',
      source: 'env',
    });
  });

  it('reports logged in when gh auth token succeeds', async () => {
    await withTempDir('happier-copilot-auth-spec-', async (dir) => {
      const ghPath = await writeExecutableShim({
        dir,
        fileName: process.platform === 'win32' ? 'gh.cmd' : 'gh',
        contents: process.platform === 'win32'
          ? '@echo off\r\nif "%1"=="auth" if "%2"=="token" (\r\necho gh-token\r\nexit /b 0\r\n)\r\nexit /b 1\r\n'
          : '#!/bin/sh\nif [ "$1" = "auth" ] && [ "$2" = "token" ]; then\n  echo gh-token\n  exit 0\nfi\nexit 1\n',
      });

      envScope.patch({
        PATH: dir,
        HOME: dir,
        USERPROFILE: dir,
        COPILOT_HOME: undefined,
        HAPPIER_HOME_DIR: join(dir, 'happier-home'),
        COPILOT_GITHUB_TOKEN: undefined,
        GH_TOKEN: undefined,
        GITHUB_TOKEN: undefined,
      });

      expect(ghPath).toContain(dir);

      const detectAuthStatus = copilotCliAuthSpec.detectAuthStatus;
      expect(detectAuthStatus).toBeTypeOf('function');
      if (!detectAuthStatus) throw new Error('copilotCliAuthSpec.detectAuthStatus must be defined for this test');

      await expect(detectAuthStatus({ resolvedPath: '/usr/local/bin/copilot' })).resolves.toMatchObject({
        state: 'logged_in',
        method: 'oauth_cli',
        source: 'command',
      });
    });
  });

  it('reports logged out when gh is installed but not authenticated', async () => {
    await withTempDir('happier-copilot-auth-spec-logged-out-', async (dir) => {
      const ghPath = await writeExecutableShim({
        dir,
        fileName: process.platform === 'win32' ? 'gh.cmd' : 'gh',
        contents: process.platform === 'win32'
          ? '@echo off\r\nif "%1"=="auth" if "%2"=="token" (\r\necho not logged in 1>&2\r\nexit /b 1\r\n)\r\nexit /b 1\r\n'
          : '#!/bin/sh\nif [ "$1" = "auth" ] && [ "$2" = "token" ]; then\n  echo not logged in 1>&2\n  exit 1\nfi\nexit 1\n',
      });

      envScope.patch({
        PATH: dir,
        HOME: dir,
        USERPROFILE: dir,
        COPILOT_HOME: undefined,
        HAPPIER_HOME_DIR: join(dir, 'happier-home'),
        COPILOT_GITHUB_TOKEN: undefined,
        GH_TOKEN: undefined,
        GITHUB_TOKEN: undefined,
      });

      expect(ghPath).toContain(dir);

      const detectAuthStatus = copilotCliAuthSpec.detectAuthStatus;
      expect(detectAuthStatus).toBeTypeOf('function');
      if (!detectAuthStatus) throw new Error('copilotCliAuthSpec.detectAuthStatus must be defined for this test');

      await expect(detectAuthStatus({ resolvedPath: '/usr/local/bin/copilot' })).resolves.toMatchObject({
        state: 'logged_out',
        reason: 'missing_credentials',
        source: 'command',
      });
    });
  });

  // Shape written by `copilot login` (observed with GitHub Copilot CLI 1.0.121): JSON
  // with leading comment lines, signed-in accounts under `loggedInUsers`. The token
  // itself lives in the OS credential store, so this file never holds a secret here.
  async function writeCopilotConfig(copilotHome: string, users: ReadonlyArray<Readonly<{ host: string; login: string }>>) {
    await mkdir(copilotHome, { recursive: true });
    await writeFile(join(copilotHome, 'config.json'), [
      '// User settings belong in settings.json.',
      '// This file is managed automatically.',
      JSON.stringify({
        firstLaunchAt: '2026-01-01T00:00:00.000Z',
        ...(users.length > 0 ? { lastLoggedInUser: users[users.length - 1] } : {}),
        loggedInUsers: users,
      }, null, 2),
    ].join('\n'), 'utf8');
  }

  async function detectWithoutGh(dir: string, extraEnv: Readonly<Record<string, string | undefined>> = {}) {
    const emptyBin = join(dir, 'empty-bin');
    await mkdir(emptyBin, { recursive: true });
    envScope.patch({
      PATH: emptyBin,
      HOME: dir,
      USERPROFILE: dir,
      HAPPIER_HOME_DIR: join(dir, 'happier-home'),
      COPILOT_HOME: undefined,
      COPILOT_GITHUB_TOKEN: undefined,
      GH_TOKEN: undefined,
      GITHUB_TOKEN: undefined,
      ...extraEnv,
    });
    const { copilotCliAuthSpec: spec } = await import('./copilotCliAuthSpec');
    const detectAuthStatus = spec.detectAuthStatus;
    if (!detectAuthStatus) throw new Error('copilotCliAuthSpec.detectAuthStatus must be defined for this test');
    return detectAuthStatus({ resolvedPath: '/usr/local/bin/copilot' });
  }

  it('reports logged in from the account recorded by copilot login when gh is not installed', async () => {
    await withTempDir('happier-copilot-auth-spec-login-record-', async (dir) => {
      await writeCopilotConfig(join(dir, '.copilot'), [{ host: 'https://github.com', login: 'octocat' }]);

      await expect(detectWithoutGh(dir)).resolves.toMatchObject({
        state: 'logged_in',
        method: 'oauth_cli',
        source: 'file',
        accountLabel: 'octocat',
      });
    });
  });

  it('reads the copilot login record from COPILOT_HOME when it is set', async () => {
    await withTempDir('happier-copilot-auth-spec-copilot-home-', async (dir) => {
      const copilotHome = join(dir, 'custom-copilot-home');
      await writeCopilotConfig(copilotHome, [{ host: 'https://github.com', login: 'octocat' }]);

      await expect(detectWithoutGh(dir, { COPILOT_HOME: copilotHome })).resolves.toMatchObject({
        state: 'logged_in',
        source: 'file',
        accountLabel: 'octocat',
      });
    });
  });

  it('reports logged out when the copilot login record has no accounts and gh is not installed', async () => {
    await withTempDir('happier-copilot-auth-spec-signed-out-', async (dir) => {
      await writeCopilotConfig(join(dir, '.copilot'), []);

      await expect(detectWithoutGh(dir)).resolves.toMatchObject({
        state: 'logged_out',
        reason: 'missing_credentials',
        source: 'file',
      });
    });
  });

  it.each([
    { firstLaunchAt: '2026-01-01T00:00:00.000Z' },
    { loggedInUsers: 'invalid' },
    { loggedInUsers: [{}] },
  ])('leaves auth unknown when the config has no recognized account list (%j)', async (config) => {
    await withTempDir('happier-copilot-auth-spec-invalid-record-', async (dir) => {
      const copilotHome = join(dir, '.copilot');
      await mkdir(copilotHome, { recursive: true });
      await writeFile(join(copilotHome, 'config.json'), JSON.stringify(config));

      await expect(detectWithoutGh(dir)).resolves.toMatchObject({ state: 'unknown' });
    });
  });

  // The managed install is a real gh.exe on Windows, which a script shim cannot stand in for.
  it.skipIf(process.platform === 'win32').each(['managed', 'system'])(
    'uses the same %s gh for detection and the Copilot subprocess',
    async (source) => {
      await withTempDir('happier-copilot-auth-spec-gh-launch-', async (dir) => {
        const systemBin = join(dir, 'system-bin');
        const host = 'copilot.example.test';
        const shim = (name: string) =>
          `#!/bin/sh\nif [ "$*" = "auth token --hostname ${host}" ]; then printf '%s\\n' '${name}-token'; exit 0; fi\nexit 1\n`;
        await writeExecutableShim({
          dir: join(dir, 'happier-home', 'tools', 'gh', 'current', 'bin'),
          fileName: 'gh',
          contents: shim('managed'),
        });
        if (source === 'system') {
          await writeExecutableShim({ dir: systemBin, fileName: 'gh', contents: shim('system') });
        }
        const copilotPath = await writeExecutableShim({
          dir: join(dir, 'copilot-bin'),
          fileName: 'copilot',
          contents: `#!/bin/sh\nexec gh auth token --hostname ${host}\n`,
        });

        await expect(detectWithoutGh(dir, {
          PATH: systemBin,
          HAPPIER_COPILOT_PATH: copilotPath,
          COPILOT_GH_HOST: `https://${host}`,
          GH_HOST: 'other.example.test',
        })).resolves.toMatchObject({ state: 'logged_in', method: 'oauth_cli', source: 'command' });

        const { buildCopilotAcpBackendOptions } = await import('@/backends/copilot/acp/backend');
        const launch = buildCopilotAcpBackendOptions({ cwd: dir });
        if (!launch.command) throw new Error('Expected the Copilot subprocess command');
        const output = execFileSync(launch.command, launch.args ?? [], {
          env: { ...process.env, ...launch.env },
        });
        expect(output.toString('utf8').trim()).toBe(`${source}-token`);
      });
    },
  );
});
