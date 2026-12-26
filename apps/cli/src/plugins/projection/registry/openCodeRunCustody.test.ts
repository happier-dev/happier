import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, symlink } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveExecutableCommand } from '@happier-dev/cli-common/process';
import { expect, it, vi } from 'vitest';
import { createHappierLinuxScopeName, formatProcessOwnerTag } from '@/processes/ownerTag';
import { withTempDir } from '@/testkit/fs/tempDir';
import { readTestProcessPid, spawnTestProcess, waitForProcessExit } from '@/testkit/process/spawn';
import { writeOpenCodeCustodyVendor } from './openCodeRunCustody.testkit';

type ProcessIdentity = { pid: number; birth: string };
const readBirth = async (pid: number) => (await readFile(`/proc/${pid}/stat`, 'utf8'))
  .split(') ').at(-1)?.split(' ')[19];

for (const [reason, signal, expectedExit] of [
  ['SIGKILL', 'SIGKILL', [null, 'SIGKILL']],
  ['shutdown watchdog', 'SIGTERM', [0, null]],
] as const) it.skipIf(process.platform !== 'linux')(`reopens detached OpenCode Runs and keeps a Session-owned Run on daemon ${reason}`, async context => {
  const systemdRun = resolveExecutableCommand('systemd-run', { env: {} });
  const systemctl = resolveExecutableCommand('systemctl', { env: {} });
  if (!systemdRun || !systemctl) context.skip();
  try {
    execFileSync(systemctl!, ['--user', 'show', '-p', 'Version'], { stdio: 'ignore' });
  } catch {
    context.skip();
  }
  await withTempDir('happier-opencode-custody-', async home => {
    await symlink(systemdRun!, join(home, 'systemd-run'));
    await symlink(systemctl!, join(home, 'systemctl'));
    const executable = await writeOpenCodeCustodyVendor(home);
    const roots = { idle: join(home, 'idle'), working: join(home, 'working'), session: join(home, 'session') };
    await Promise.all(Object.values(roots).map(root => mkdir(root)));
    const daemonOwner = { kind: 'happier' } as const;
    const sessionOwner = { kind: 'session', sessionId: 'custody-session' } as const;
    const daemonTag = formatProcessOwnerTag({ happierHomeDir: home, owner: daemonOwner });
    const daemonUnit = createHappierLinuxScopeName(daemonTag)!;
    const fixture = pathToFileURL(join(process.cwd(), 'src/plugins/projection/registry/openCodeRunCustody.testkit.ts')).href;
    const sourceRuntime = pathToFileURL(join(process.cwd(), '../../packages/cli-common/registerSourceRuntime.mjs')).href;
    type Checkpoints = { idle: string; working: string };
    const children: { process: ReturnType<typeof spawnTestProcess>; exit: Promise<unknown[]> }[] = [];
    const startHost = async (owner: typeof daemonOwner | typeof sessionOwner, checkpoints?: Checkpoints) => {
      const ownerTag = formatProcessOwnerTag({ happierHomeDir: home, owner });
      const sessionId = owner.kind === 'session' ? owner.sessionId : undefined;
      const unit = sessionId ? createHappierLinuxScopeName(ownerTag)! : daemonUnit;
      const checkpointFile = join(home, `${owner.kind}.json`);
      const source = `
        import { writeFile } from 'node:fs/promises';
        import { hostOpenCodeCustodyFixture } from ${JSON.stringify(fixture)};
        const checkpoints = await hostOpenCodeCustodyFixture(${JSON.stringify({ executable, roots, checkpoints, sessionId })});
        await writeFile(${JSON.stringify(checkpointFile)}, JSON.stringify(checkpoints));
        console.log(process.pid);
      `;
      const child = spawnTestProcess(systemdRun!, ['--user', '--scope', '--quiet', '--collect', `--unit=${unit}`, '--',
        process.execPath, '--conditions=happier-source', '--import', sourceRuntime, '--input-type=module', '-e', source], {
        stdio: ['ignore', 'pipe', 'inherit'],
        env: {
          ...process.env, PATH: [home, process.env.PATH].filter(Boolean).join(delimiter),
          HAPPIER_HOME_DIR: home, TMPDIR: home, HAPPIER_PROCESS_OWNER: ownerTag,
        },
      });
      const exit = once(child, 'exit');
      children.push({ process: child, exit });
      // systemd-run execs the fixture in place. Only signal its verified exact PID.
      const description = sessionId ? 'Session host' : checkpoints ? 'successor daemon' : 'first daemon';
      const readyPid = await readTestProcessPid(child, { timeoutMs: 120_000 }).catch(cause => {
        throw new Error(`OpenCode custody fixture did not start its ${description}`, { cause });
      });
      expect(readyPid).toBe(child.pid);
      return { child, exit, result: JSON.parse(await readFile(checkpointFile, 'utf8')) as Checkpoints | { session: string } };
    };
    const identity = async (root: string): Promise<ProcessIdentity> => JSON.parse(await readFile(join(root, 'process'), 'utf8'));
    const history = async (root: string, conversation: string): Promise<unknown> => JSON.parse(await readFile(join(root, conversation), 'utf8'));
    try {
      const sessionHost = await startHost(sessionOwner);
      const sessionHostPid = sessionHost.child.pid!;
      const sessionHostBirth = await readBirth(sessionHostPid);
      expect(sessionHostBirth).toBeTruthy();
      if (!('session' in sessionHost.result)) throw new Error('Session host did not open its Run');
      const sessionConversation = sessionHost.result.session;
      const first = await startHost(daemonOwner);
      if (!('idle' in first.result)) throw new Error('Daemon did not open the detached Runs');
      const checkpoints = first.result;
      const [idle, working, session] = await Promise.all([identity(roots.idle), identity(roots.working), identity(roots.session)]);
      const userText = (text: string) => expect.objectContaining({ parts: [expect.objectContaining({ text })] });
      await vi.waitFor(async () => {
        expect(await history(roots.idle, checkpoints.idle)).toEqual([]);
        expect(await history(roots.working, checkpoints.working)).toEqual([userText('Start working')]);
        expect(await history(roots.session, sessionConversation)).toEqual([userText('Keep working')]);
      });
      for (const service of [idle, working, session]) {
        expect(await readBirth(service.pid)).toBe(service.birth);
      }
      first.child.kill(signal);
      expect(await first.exit).toEqual(expectedExit);
      expect(await waitForProcessExit(idle.pid, { timeoutMs: 6_000 })).toBe(true);
      expect(await waitForProcessExit(working.pid, { timeoutMs: 6_000 })).toBe(true);
      expect(await readBirth(session.pid)).toBe(session.birth);
      expect(await readBirth(sessionHostPid)).toBe(sessionHostBirth);
      const next = await startHost(daemonOwner, checkpoints);
      expect(next.result).toEqual(checkpoints);
      for (const [root, previous] of [[roots.idle, idle], [roots.working, working]] as const) {
        const current = await identity(root);
        expect(current).not.toEqual(previous);
        expect(await readBirth(current.pid)).toBe(current.birth);
      }
      await vi.waitFor(async () => {
        expect(await history(roots.working, checkpoints.working)).toEqual([userText('Start working'), userText('Continue working')]);
      });
      expect(await readBirth(session.pid)).toBe(session.birth);
      expect(await readBirth(sessionHostPid)).toBe(sessionHostBirth);
    } finally {
      for (const child of children) {
        if (child.process.exitCode === null && child.process.signalCode === null) child.process.kill('SIGKILL');
        await child.exit;
      }
      for (const root of Object.values(roots)) {
        const service = await identity(root).catch(() => undefined);
        if (!service || await readBirth(service.pid).catch(() => undefined) !== service.birth) continue;
        try { process.kill(service.pid, 'SIGKILL'); } catch { /* The exact child may have just exited. */ }
        await waitForProcessExit(service.pid);
      }
    }
  });
}, 300_000);
