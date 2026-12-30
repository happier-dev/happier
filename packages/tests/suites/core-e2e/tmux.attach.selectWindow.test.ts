import { describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';

import { createRunDirs } from '../../src/testkit/runDir';
import { repoRootDir } from '../../src/testkit/paths';
import { waitFor } from '../../src/testkit/timing';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';

function tmuxAvailable(): boolean {
  if (process.platform === 'win32') return false;
  const res = spawnSync('tmux', ['-V'], { stdio: 'ignore' });
  return res.status === 0;
}

function runTmux(args: string[], env: NodeJS.ProcessEnv): { stdout: string; stderr: string } {
  const res = spawnSync('tmux', args, { env, encoding: 'utf8' });
  if (res.status !== 0) {
    throw new Error(`tmux ${args.join(' ')} failed (status=${res.status}): ${(res.stderr || res.stdout || '').trim()}`);
  }
  return { stdout: res.stdout || '', stderr: res.stderr || '' };
}

const run = createRunDirs({ runLabel: 'core' });
const tmuxAttachPrerequisitesMet = tmuxAvailable() && typeof (process as any).getuid === 'function';

describe('core e2e: tmux attach selects the correct window (isolated tmux server)', () => {
  it.skipIf(!tmuxAttachPrerequisitesMet)('switches an attached tmux client to the Session window', async () => {
    const testDir = run.testDir('tmux-attach-select-window');
    const happyHomeDir = resolve(join(testDir, 'happier-home'));
    await mkdir(happyHomeDir, { recursive: true });

    const sessionId = randomUUID();
    // tmux socket paths have a relatively small maximum length. Keep TMUX_TMPDIR short.
    const tmuxTmpDir = await mkdtemp(join(tmpdir(), 'happy-e2e-tmux-'));

    const uid = (process as any).getuid() as number;
    const socketPath = join(tmuxTmpDir, `tmux-${uid}`, 'default');
    const tmuxEnv: NodeJS.ProcessEnv = { ...process.env, TMUX_TMPDIR: tmuxTmpDir };
    delete tmuxEnv.TMUX;
    delete tmuxEnv.TMUX_PANE;

    const tmuxSessionName = `happy-e2e-${randomUUID().slice(0, 8)}`;
    const mainWindow = 'main';
    const otherSession = `${tmuxSessionName}-other`;
    const target = `${tmuxSessionName}:${mainWindow}`;

    const terminalSessionsDir = join(happyHomeDir, 'terminal', 'sessions');
    await mkdir(terminalSessionsDir, { recursive: true });
    const attachmentInfoPath = join(terminalSessionsDir, `${encodeURIComponent(sessionId)}.json`);

    // Minimal structure accepted by `readTerminalAttachmentInfo` + `createTerminalAttachPlan`.
    await writeFile(
      attachmentInfoPath,
      JSON.stringify(
        {
          version: 1,
          sessionId,
          updatedAt: Date.now(),
          terminal: {
            mode: 'tmux',
            tmux: { target },
          },
        },
        null,
        2,
      ),
      'utf8',
    );

    let stopClient: (() => void) | undefined;
    let clientExited: Promise<unknown> | undefined;
    try {
      // Start a completely isolated tmux server via TMUX_TMPDIR.
      runTmux(['new-session', '-d', '-s', tmuxSessionName, '-n', mainWindow], tmuxEnv);
      runTmux(['new-session', '-d', '-s', otherSession, '-n', 'other'], tmuxEnv);

      // Ensure the socket exists so we can emulate "inside tmux" for the isolated server.
      if (!existsSync(socketPath)) {
        throw new Error(`Expected isolated tmux socket to exist at ${socketPath}`);
      }

      // Control mode attaches a real tmux client without needing a terminal device.
      const client = spawn('tmux', ['-S', socketPath, '-C', 'attach-session', '-t', `=${otherSession}`], {
        env: tmuxEnv,
        stdio: ['pipe', 'ignore', 'ignore'],
      });
      stopClient = () => client.stdin.end();
      clientExited = once(client, 'exit').catch(() => undefined);
      const clientSession = () => runTmux([
        '-S', socketPath, 'list-clients', '-F', '#{client_session}',
      ], tmuxEnv).stdout.trim();
      await waitFor(() => clientSession() === otherSession, { context: 'tmux control client attachment' });

      const cliLaunchSpec = await resolveCliTestLaunchSpec(
        { testDir, env: process.env },
        {
          snapshotDir: resolve(join(testDir, 'cli-dist')),
          preferSourceEntrypoint: true,
          skipSourceFreshnessCheck: true,
        },
      );
      const envForAttach: NodeJS.ProcessEnv = {
        ...process.env,
        ...(cliLaunchSpec.env ?? {}),
        CI: '1',
        HAPPIER_VARIANT: 'dev',
        HAPPIER_HOME_DIR: happyHomeDir,
        TMUX_TMPDIR: tmuxTmpDir,
        // Use the owning server of the attached control client.
        TMUX: `${socketPath},0,0`,
      };

      const attachRes = spawnSync(cliLaunchSpec.command, [...cliLaunchSpec.args, 'attach', sessionId], {
        cwd: cliLaunchSpec.cwd ?? repoRootDir(),
        env: envForAttach,
        encoding: 'utf8',
      });
      expect(attachRes.status, attachRes.stderr || attachRes.stdout).toBe(0);

      expect(clientSession()).toBe(tmuxSessionName);
      const windows = runTmux(['list-windows', '-t', tmuxSessionName, '-F', '#{window_active} #{window_name}'], {
        ...tmuxEnv,
        TMUX: `${socketPath},0,0`,
      }).stdout;
      const active = windows
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .find((l) => l.startsWith('1 '));
      expect(active).toBe(`1 ${mainWindow}`);
    } finally {
      stopClient?.();
      for (const name of [otherSession, tmuxSessionName]) {
        try {
          runTmux(['-S', socketPath, 'kill-session', '-t', `=${name}`], tmuxEnv);
        } catch {
          // The session may not have started.
        }
      }
      await clientExited;
      try {
        await rm(tmuxTmpDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }, 180_000);
});
