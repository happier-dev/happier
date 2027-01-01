import { resolve } from 'node:path';

import { writeCliSessionAttachFile } from './cliAttachFile.js';
import { startTestDaemon } from './daemon/daemon.js';
import { repoRootDir } from './paths.js';
import { resolveCliTestLaunchSpec } from './process/cliLaunchSpec.js';
import { spawnLoggedProcess } from './process/spawnProcess.js';

/** Give the daemon and terminal the same Home, but only the terminal consumes the attach file. */
export async function startAttachedCli(params: Readonly<{
  testDir: string;
  cliHome: string;
  env: NodeJS.ProcessEnv;
  agent: string;
  sessionId: string;
  secret: Uint8Array;
  workspaceDir: string;
  resumeId?: string;
}>) {
  const { testDir, cliHome, env, sessionId, secret } = params;
  const launch = await resolveCliTestLaunchSpec({ testDir, env }, { preferSourceEntrypoint: true });
  const daemon = await startTestDaemon({
    testDir, happyHomeDir: cliHome, env, cliLaunchSpec: launch, requireMachineControlReady: true,
  });
  try {
    const attachFile = await writeCliSessionAttachFile({ cliHome, sessionId, secret });
    const proc = spawnLoggedProcess({
      command: launch.command,
      args: [
        ...launch.args, params.agent, '--existing-session', sessionId, `--cd=${params.workspaceDir}`,
        ...(params.resumeId ? ['--resume', params.resumeId] : []),
        '--started-by', 'terminal', '--happy-starting-mode', 'remote',
      ],
      cwd: launch.cwd ?? repoRootDir(),
      env: { ...env, ...launch.env, HAPPIER_SESSION_ATTACH_FILE: attachFile },
      stdoutPath: resolve(testDir, 'cli.stdout.log'),
      stderrPath: resolve(testDir, 'cli.stderr.log'),
    });
    return { proc, daemon };
  } catch (error) {
    await daemon.stop();
    throw error;
  }
}
