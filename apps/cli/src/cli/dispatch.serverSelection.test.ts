import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { once } from 'node:events';
import { createServer } from 'node:http';

import { addServerProfile, getActiveServerProfile } from '@/server/serverProfiles';
import { reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { captureStderr, captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';

import { dispatchCli } from './dispatch';

describe('dispatchCli prefix server selection failures', () => {
  const envKeys = [
    'HAPPIER_HOME_DIR',
    'HAPPIER_ACTIVE_SERVER_ID',
    'HAPPIER_SERVER_URL',
    'HAPPIER_LOCAL_SERVER_URL',
    'HAPPIER_PUBLIC_SERVER_URL',
    'HAPPIER_WEBAPP_URL',
  ] as const;
  let envScope = createEnvKeyScope(envKeys);
  let exitSpy: MockInstance;
  let consoleErrorSpy: MockInstance;
  let previousExitCode: number | string | null | undefined;

  beforeEach(() => {
    envScope = createEnvKeyScope(envKeys);
    previousExitCode = process.exitCode;
    process.exitCode = undefined;
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
    exitSpy.mockRestore();
    envScope.restore();
    reloadConfiguration();
    process.exitCode = previousExitCode;
  });

  it('returns one JSON dispatch error for an invalid prefix server selection', async () => {
    const stdout = captureStdoutJsonOutput<{
      v: number;
      ok: boolean;
      kind: string;
      error?: { code?: string; message?: string };
    }>();
    const stderr = captureStderr();
    try {
      await withTempDir('happier-cli-dispatch-server-selection-', async (homeDir) => {
        envScope.patch({
          HAPPIER_HOME_DIR: homeDir,
          HAPPIER_ACTIVE_SERVER_ID: undefined,
          HAPPIER_SERVER_URL: undefined,
          HAPPIER_LOCAL_SERVER_URL: undefined,
          HAPPIER_PUBLIC_SERVER_URL: undefined,
          HAPPIER_WEBAPP_URL: undefined,
        });
        reloadConfiguration();

        await dispatchCli({
          args: ['--server', 'missing-server-profile', 'capabilities', '--json'],
          rawArgv: ['happier', '--server', 'missing-server-profile', 'capabilities', '--json'],
          terminalRuntime: null,
        });
      });

      expect(stdout.chunks).toHaveLength(1);
      expect(stdout.json()).toMatchObject({
        v: 1,
        ok: false,
        kind: 'cli_dispatch',
        error: {
          code: 'invalid_arguments',
          message: 'Server profile not found: missing-server-profile',
        },
      });
      expect(stderr.text()).toBe('');
      expect(consoleErrorSpy).not.toHaveBeenCalled();
      expect(exitSpy).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(1);
    } finally {
      stderr.restore();
      stdout.restore();
    }
  });

  it('tests the invocation Home and lets a positional profile take precedence', async () => {
    const home = createServer((request, response) => {
      const healthy = request.url === '/saved/health';
      response.writeHead(healthy ? 200 : 503, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ status: healthy ? 'ok' : 'unavailable' }));
    });
    try {
      home.listen(0, '127.0.0.1');
      await once(home, 'listening');
      const address = home.address();
      if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');
      const origin = `http://127.0.0.1:${address.port}`;
      await withTempDir('happier-cli-dispatch-server-test-', async (homeDir) => {
        envScope.patch(Object.fromEntries(envKeys.map(key => [key, undefined])));
        envScope.patch({ HAPPIER_HOME_DIR: homeDir });
        reloadConfiguration();
        const saved = await addServerProfile({
          name: 'Saved', serverUrl: `${origin}/saved`, webappUrl: origin, use: true,
        });
        const override = await addServerProfile({
          name: 'Override', serverUrl: 'https://override.example.test',
          localServerUrl: `${origin}/down`, webappUrl: origin, use: false,
        });
        async function testHome(prefix: string[], positional: string[], expectedUrl: string, status: number) {
          process.exitCode = undefined;
          const stdout = captureStdoutJsonOutput();
          try {
            const args = [...prefix, 'server', 'test', ...positional, '--json'];
            await dispatchCli({ args, rawArgv: ['happier', ...args], terminalRuntime: null });
            expect(stdout.json()).toMatchObject({
              ok: true, kind: 'server_test',
              data: { ok: status === 0, url: `${expectedUrl}/health` },
            });
            expect(process.exitCode).toBe(status);
            expect((await getActiveServerProfile()).id).toBe(saved.id);
          } finally {
            stdout.restore();
          }
        }
        await testHome([], [], `${origin}/saved`, 0);
        await testHome(['--server', override.id], [], `${origin}/down`, 1);
        await testHome(['--server-url', `${origin}/direct`], [], `${origin}/direct`, 1);
        await testHome(['--server', override.id], [saved.id], `${origin}/saved`, 0);
      });
    } finally {
      if (home.listening) await new Promise<void>((resolve, reject) =>
        home.close(error => error ? reject(error) : resolve()));
    }
  });

  it('keeps the human error and exit behavior without --json', async () => {
    const stdout = captureStdoutJsonOutput();
    const stderr = captureStderr();
    try {
      await withTempDir('happier-cli-dispatch-server-selection-', async (homeDir) => {
        envScope.patch({
          HAPPIER_HOME_DIR: homeDir,
          HAPPIER_ACTIVE_SERVER_ID: undefined,
          HAPPIER_SERVER_URL: undefined,
          HAPPIER_LOCAL_SERVER_URL: undefined,
          HAPPIER_PUBLIC_SERVER_URL: undefined,
          HAPPIER_WEBAPP_URL: undefined,
        });
        reloadConfiguration();

        await dispatchCli({
          args: ['--server', 'missing-server-profile', 'capabilities'],
          rawArgv: ['happier', '--server', 'missing-server-profile', 'capabilities'],
          terminalRuntime: null,
        });
      });

      expect(stdout.chunks).toHaveLength(0);
      expect(stderr.text()).toBe('');
      expect(consoleErrorSpy).toHaveBeenCalledWith(expect.stringContaining('Server profile not found: missing-server-profile'));
      expect(exitSpy).toHaveBeenCalledWith(1);
    } finally {
      stderr.restore();
      stdout.restore();
    }
  });
});
