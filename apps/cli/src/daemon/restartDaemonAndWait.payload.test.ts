import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { withTempDir } from '@/testkit/fs/tempDir';
import { withConfiguredDaemonTestHome } from './testkit/fakeDaemonLifecycle.testkit';

const { spawn: actualSpawn } = await vi.importActual<typeof import('child_process')>('child_process');

const { spawnProcess } = vi.hoisted(() => ({ spawnProcess: vi.fn<typeof import('child_process').spawn>() }));
// Only the OS process launch is intercepted; restart, Stack selection and environment projection stay real.
vi.mock('child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('child_process')>(),
  spawn: spawnProcess,
}));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readFile: (path: Parameters<typeof actual.readFile>[0], options?: Parameters<typeof actual.readFile>[1]) =>
      path === '/proc/self/cgroup' ? Promise.resolve('0::/fixture.scope\n') : actual.readFile(path, options),
  };
});

let restartDaemonAndWait: typeof import('./restartDaemonAndWait')['restartDaemonAndWait'];
beforeAll(async () => { ({ restartDaemonAndWait } = await import('./restartDaemonAndWait')); }, 300_000);
afterEach(() => { spawnProcess.mockReset(); });

describe('daemon restart payload selection', () => {
  it.each([true, false])('launches the current Stack payload through the startup resolver (takeover=%s)', async takeover => {
    await withTempDir('daemon-restart-payload-', async root => {
      const cliDir = join(root, 'selected', 'cli');
      const entrypoint = join(cliDir, 'src', 'index.mjs');
      const payloadRoot = join(root, 'selected', 'guest-payload');
      const statePath = join(root, 'stack.runtime.json');
      mkdirSync(dirname(entrypoint), { recursive: true });
      writeFileSync(entrypoint, 'export {};');
      writeFileSync(statePath, JSON.stringify({ sourceRuntimeLaunch: {
        entrypoint, cliDir, env: { HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT: payloadRoot },
      } }));
      await withConfiguredDaemonTestHome({ prefix: 'daemon-restart-payload-home-', env: {
        PATH: root,
        HAPPIER_DAEMON_START_WAIT_TIMEOUT_MS: '1',
        HAPPIER_STACK_STACK: 'payload-regression',
        HAPPIER_STACK_RUNTIME_STATE_PATH: statePath,
        HAPPIER_STACK_CLI_ROOT_DIR: join(root, 'incumbent', 'cli'),
        HAPPIER_CLI_ROOT_DIR: join(root, 'incumbent', 'cli'),
        HAPPIER_CLI_SUBPROCESS_ENTRYPOINT: join(root, 'incumbent', 'cli', 'src', 'index.mjs'),
        HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT: join(root, 'incumbent', 'guest-payload'),
        HAPPIER_CLI_SUBPROCESS_RUNTIME_BACKED: undefined,
        HAPPIER_CLI_SUBPROCESS_DAEMON_DIST_CLOSURE_FINGERPRINT: undefined,
        HAPPIER_CLI_SUBPROCESS_PREFER_TSX: '0',
      } }, async () => {
        const intercepted = new Error('OS launch intercepted');
        const missingExecutable = join(root, 'missing-executable');
        let launched: Readonly<{ selectedEntrypointInArgs: boolean; payloadRoot: string | undefined; entrypoint: string | undefined }> | undefined;
        spawnProcess.mockImplementation((_command, args, options) => {
          launched = {
            selectedEntrypointInArgs: args?.some(arg => arg.includes(entrypoint)) ?? false,
            payloadRoot: options?.env?.HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT,
            entrypoint: options?.env?.HAPPIER_CLI_SUBPROCESS_ENTRYPOINT,
          };
          if (takeover) throw intercepted;
          const child = actualSpawn(missingExecutable, [], options);
          child.on('error', () => {}); // The test observes the returned failure instead of an uncaught event.
          return child;
        });

        await expect(restartDaemonAndWait({ takeover })).resolves.toMatchObject({
          ok: false,
          failedPhase: 'start',
          daemonStatusAfterFailure: 'not-running',
          launchError: takeover ? intercepted.message : expect.stringContaining('ENOENT'),
        });
        // Project only nonsecret launch facts; never print the inherited process environment on failure.
        expect(launched).toEqual({
          selectedEntrypointInArgs: true,
          payloadRoot,
          entrypoint,
        });
      });
    });
  });
});
