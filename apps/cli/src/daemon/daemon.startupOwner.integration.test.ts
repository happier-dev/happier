import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { expect, it } from 'vitest';

import { configuration } from '@/configuration';
import { readDaemonState, writeDaemonState } from '@/persistence';
import { reserveEphemeralPort, waitForHttpReady } from '@/testkit/http/portUtils';
import { spawnHappyCLI } from '@/utils/spawnHappyCLI';
import {
  spawnSleepyDetachedProcess,
  spawnStoppableHttpDaemon,
  withConfiguredDaemonTestHome,
} from './testkit/fakeDaemonLifecycle.testkit';

// Runs the real CLI. The refusal happens before sign-in or any Home request, so this
// needs no server, unlike the suite in daemon.integration.test.ts.
it('refuses to start beside a daemon lock whose owner cannot be verified, and changes nothing', async () => {
  await withConfiguredDaemonTestHome({
    prefix: 'daemon-startup-owner-',
    env: { HAPPIER_CLI_SUBPROCESS_PREFER_TSX: '1', HAPPIER_CLI_SUBPROCESS_ALLOW_TSX_FALLBACK: '1' },
  }, async () => {
    const exited = spawn(process.execPath, ['-e', '']);
    await once(exited, 'exit');
    const unrelated = spawnSleepyDetachedProcess();
    const httpPort = await reserveEphemeralPort();
    const controlToken = randomUUID();
    const unverifiedEndpoint = spawnStoppableHttpDaemon(httpPort, 200, { controlToken, pingStatus: 503 });
    let attempted: ReturnType<typeof spawn> | undefined;
    try {
      expect(await waitForHttpReady(httpPort)).toBe(true);
      await mkdir(dirname(configuration.daemonLockFile), { recursive: true });
      writeDaemonState({ pid: exited.pid!, httpPort, controlToken, startedAt: Date.now(),
        startedWithCliVersion: configuration.currentCliVersion });
      await writeFile(configuration.daemonLockFile, String(unrelated.pid));

      for (const command of [['start-sync'], ['start', '--json']]) {
        attempted = spawnHappyCLI(['daemon', ...command], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
        let output = '';
        attempted.stdout?.on('data', (chunk) => { output += String(chunk); });
        attempted.stderr?.on('data', (chunk) => { output += String(chunk); });
        const [exitCode] = await once(attempted, 'close');
        expect(exitCode, output).toBe(1);
        expect(output).toContain('Unable to verify the existing daemon lock owner');
        if (command.includes('--json')) expect(output).toContain('"owner_unverified"');
        expect(readFileSync(configuration.daemonLockFile, 'utf8')).toBe(String(unrelated.pid));
        expect((await readDaemonState())?.pid).toBe(exited.pid);
      }
    } finally {
      if (attempted?.exitCode === null) attempted.kill('SIGKILL');
      await unverifiedEndpoint.kill();
      await unrelated.kill();
    }
  });
}, 180_000);
