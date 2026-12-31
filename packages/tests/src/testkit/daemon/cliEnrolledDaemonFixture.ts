import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { EnvOverrides } from '../env';
import { redactHarnessLogText } from '../process/harnessLogRedaction';

import { resolveCliTestLaunchSpec } from '../process/cliLaunchSpec';
import { spawnLoggedProcess } from '../process/spawnProcess';
import { fetchSessionsV2 } from '../sessions';
import { waitForApi } from '../timing';
import { startProjectDaemonFixture } from './projectDaemon';

// Same startup budget as the enrolled OpenCode stop-request journey.
export const ENROLLED_DAEMON_SETUP_TIMEOUT_MS = 420_000;

export type CliEnrolledDaemonFixture = Awaited<ReturnType<typeof startCliEnrolledDaemonFixture>>;

/** A foreground CLI test uses a signed-in computer with Machine control ready. */
export async function startCliEnrolledDaemonFixture(params: Readonly<{
  testDir: string;
  accountName: string;
  daemonEnv?: EnvOverrides;
}>) {
  const fixture = await startProjectDaemonFixture({
    testDir: params.testDir,
    dbProvider: 'sqlite',
  });
  try {
    const account = await fixture.createAccount(params.accountName);
    const machine = await fixture.enrollDaemon(account, {
      env: params.daemonEnv,
    });
    return { fixture, account, machine, server: fixture.server, stop: fixture.stop };
  } catch (error) {
    try { await fixture.stop(); }
    catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Enrolled CLI fixture setup and cleanup failed');
    }
    throw error;
  }
}

export async function startFixtureForegroundSession(params: Readonly<{
  enrolled: CliEnrolledDaemonFixture;
  testDir: string;
  args: string[];
}>) {
  const { enrolled: { account, machine, server }, testDir, args } = params;
  const cliEnv = machine.cliEnv;
  const launch = await resolveCliTestLaunchSpec({ testDir, env: cliEnv }, {
    preferSourceEntrypoint: true,
    skipSharedDepsBuild: true,
  });
  const proc = spawnLoggedProcess({
    command: launch.command,
    args: [...launch.args, ...args, '--started-by', 'terminal'],
    cwd: machine.workspaceDir,
    env: { ...cliEnv, ...launch.env },
    cleanup: launch.cleanup,
    mapOutputLine: redactHarnessLogText,
    stdoutPath: join(testDir, 'cli.stdout.log'),
    stderrPath: join(testDir, 'cli.stderr.log'),
  });
  return {
    stop: proc.stop,
    async reportFailureLogs() {
      for (const path of [proc.stdoutPath, proc.stderrPath]) {
        const contents = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') console.error(`Could not read foreground CLI log (${error.code}): ${path}`);
          return '';
        });
        const tail = redactHarnessLogText(contents).trim().split('\n').slice(-25).join('\n').slice(-8_000);
        console.error(`Foreground CLI log (${path}):\n${tail || '<empty>'}`);
      }
    },
    async waitForSession(timeoutMs: number) {
      let sessionId: string | undefined;
      await waitForApi(async () => {
        if (proc.child.exitCode !== null || proc.child.signalCode !== null) {
          throw new Error(`Foreground CLI ended before creating its Session (${proc.child.exitCode ?? proc.child.signalCode})`);
        }
        const { sessions } = await fetchSessionsV2(server.baseUrl, account.auth.token);
        if (sessions.length > 1) throw new Error('Expected only the foreground Session on this Account');
        sessionId = sessions[0]?.id;
        return sessionId !== undefined;
      }, { timeoutMs, context: 'foreground CLI creates its Session', failFast: true });
      if (!sessionId) throw new Error('Foreground CLI did not create its Session');
      return sessionId;
    },
  };
}
