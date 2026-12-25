import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PROJECT_PREPARE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { DaemonTerminalEnsureResponseSchema } from '@happier-dev/protocol/daemon/terminal';
import { afterEach, expect, it, vi } from 'vitest';
import { discoverLocalServiceRunTargets } from '@/daemon/local/services/launch/runTargets';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { terminateProcessTree } from '@/processes/terminate/terminateProcessTree';
import * as ptyBoundary from '@/terminal/pty/provider';
import { createPythonPtyRelayProvider } from '@/terminal/pty/pythonRelay';
import { isPidAlive } from '@/testkit/process/spawn';
import { withdrawActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import { createHarness, resetFilesystemApprovalSocketBoundary } from './executeExternalAction.filesystemApprovals.testkit';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetFilesystemApprovalSocketBoundary();
  withdrawActiveProjectAccountRowsSnapshot();
});

const open = 'machines.terminal.open';

it.skipIf(process.platform === 'win32').each(['machines.terminal.close', 'machines.terminal.restart'] as const)(
  'ends the package manager, the script and what it started at the press on %s', async action => {
    resetServerFeaturesClientForTests();
    const h = await createHarness(open, 'default', false, undefined, undefined, false, false,
      { authentication: 'account', acceptedProjectSetup: true, allowedActionIds: [PROJECT_PREPARE_ACTION_ID_V1] });
    const native = createPythonPtyRelayProvider({ env: process.env, platform: process.platform });
    if (!native) throw new Error('POSIX PTY relay is unavailable');
    // Only the Project's setup keeps the stand-in process; the script runs for real, with the npm of this computer.
    const provider = ptyBoundary.createNodePtyProvider();
    const standIn = provider.spawn.bind(provider);
    vi.spyOn(provider, 'spawn').mockImplementation(params => params.args.includes('dev')
      ? native.spawn({ ...params, file: 'npm', options: { ...params.options, env: { ...params.options.env, PATH: process.env.PATH } } })
      : standIn(params));
    let requests = 0;
    const press = async (actionId: ActionId, input: Record<string, unknown>) => {
      const send = (digest?: string) => h.run({ serverId: 'srv_n2', machineId: 'machine', ...input },
        'ui', false, 'present_user', actionId, `press-${requests}`, undefined, digest);
      requests += 1;
      const result = await send();
      const digest = !result.ok && typeof result.details === 'object' && result.details && 'reviewDigest' in result.details
        ? result.details.reviewDigest : undefined;
      return typeof digest === 'string' ? await send(digest) : result;
    };
    /** One line for each run: npm, the script's shell, the program it started. */
    const runs = async () => (await readFile(join(h.rootPath, 'runs'), 'utf8').catch(() => ''))
      .split('\n').filter(Boolean).map(line => line.split(' ').map(Number));
    try {
      await writeFile(join(h.rootPath, 'package.json'), JSON.stringify({ name: 'pkg',
        scripts: { dev: 'sleep 300 & echo "$PPID $$ $!" >> runs; wait' } }));
      const { targets: [offered] } = await discoverLocalServiceRunTargets({
        roots: [h.rootPath], acceptedWorkspaceRefs: [{ ...h.ref, rootPath: h.rootPath }] });
      const tab = { terminalKey: 'tab', cwd: h.rootPath, launch: { kind: 'package_script', runTargetId: offered?.id } };
      const opening = press(open, tab);
      (await Promise.race([h.waitForSpawn(0), opening.then(() => null)]))?.exit(0);
      const opened = await opening;
      const terminal = DaemonTerminalEnsureResponseSchema.parse(opened.ok ? opened.result : opened);
      if (!terminal.ok) throw new Error(JSON.stringify(opened));
      await expect.poll(async () => (await runs()).length, { timeout: 20_000 }).toBe(1);
      const [first] = await runs();
      expect(first!.map(isPidAlive)).toEqual([true, true, true]);

      const pressed = await press(action, action === 'machines.terminal.close' ? { terminalId: terminal.terminalId } : tab);
      expect.soft(pressed).toMatchObject({ ok: true, result: { ok: true } });
      await expect.poll(() => first!.map(isPidAlive), { timeout: 5_000 }).toEqual([false, false, false]);
      if (action === 'machines.terminal.restart') {
        await expect.poll(async () => (await runs()).length, { timeout: 20_000 }).toBe(2);
        expect((await runs())[1]!.map(isPidAlive)).toEqual([true, true, true]);
      }
    } finally {
      const left = (await runs()).flat().filter(isPidAlive);
      for (const pid of left) await terminateProcessTree({ pid });
      await h.close();
    }
  }, 90_000);
