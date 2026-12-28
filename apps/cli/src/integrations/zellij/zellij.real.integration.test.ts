// Terminal integration maintainers run this file on Unix with the pinned Zellij unpacked in apps/cli/tools/unpacked and HAPPIER_CLI_ZELLIJ_INTEGRATION=1.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createTerminalLaunchSpec, type TerminalLaunchSpec } from '@/terminal/host/launchSpec';
import type { TerminalHostHandle } from '@happier-dev/agents';
import { createZellijTerminalHostAdapter } from './adapter';
import { isPidAlive } from '@/testkit/process/spawn';
import { createBundledTerminalLauncher } from '@/testkit/process/terminalLauncher';
import { defaultZellijActions } from './actions';
import { BUNDLED_ZELLIJ_VERSION } from './runtimeBinary';
import { resolveZellijBinary } from './resolveZellijBinary';
import { prepareZellijSocketDir } from './socketDir';
import { inspectZellijSessionSocketPresence } from './socketPresence';

// Opt in because this exercises a real terminal server. Every server and artifact belongs to
// this test's temporary home; no existing user sessions or Zellij configuration are touched.
describe.skipIf(process.env.HAPPIER_CLI_ZELLIJ_INTEGRATION !== '1' || process.platform === 'win32')('Zellij native launch environment', () => {
  it('passes launch-only values through the server and launch-spec runner to each provider child', async () => {
    const zellijBinary = await resolveZellijBinary({
      toolsDir: resolve('tools/unpacked'), expectedVersion: BUNDLED_ZELLIJ_VERSION,
    });
    expect(zellijBinary).not.toBeNull();
    if (!zellijBinary) throw new Error('Bundled Zellij is required for the native integration test');
    // A checkout may have no built launcher, and then the pane would end at once.
    const launcher = await createBundledTerminalLauncher();
    const home = await mkdtemp(join(tmpdir(), 'happier-zj-'));
    const socketDir = join(home, 'sock');
    await prepareZellijSocketDir(socketDir);
    const adapter = createZellijTerminalHostAdapter({ zellijBinary, socketDir });
    const defaultSocketDir = join(home, 'different-sock');
    await prepareZellijSocketDir(defaultSocketDir);
    const controlAdapter = createZellijTerminalHostAdapter({ zellijBinary, socketDir: defaultSocketDir });
    const handles: TerminalHostHandle[] = [];
    const serverEnv = { ZELLIJ_SOCKET_DIR: socketDir };
    // One name for both starts: the second must not bring back the first one's saved command.
    const sessionName = `env-${process.pid}`;
    const specs: TerminalLaunchSpec[] = [];
    try {
      const child = join(home, 'observe-env.cjs');
      await writeFile(child, `
        const { appendFileSync, writeFileSync } = require('node:fs');
        process.stdin.setRawMode(true);
        process.stdin.on('data', data => appendFileSync(process.argv[3], data));
        writeFileSync(process.argv[2], JSON.stringify({ suggestion: process.env.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION, value: process.env.HAPPIER_TEST_LAUNCH_VALUE, pid: process.pid }));
      `);
      for (const value of ['first value with spaces and $literal', 'second value "quoted"']) {
        const result = join(home, `observed-${handles.length}.json`);
        const inputFile = `${result}.input`;
        await writeFile(inputFile, '');
        const spec = await createTerminalLaunchSpec({
          spawnArgv: [process.execPath, child, result, inputFile], workingDirectory: home, spawnEnv: {},
          envPassthroughKeys: ['CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION', 'HAPPIER_TEST_LAUNCH_VALUE'],
        });
        specs.push(spec);
        const handle = await adapter.createOrAttachHost({
          sessionName,
          workingDirectory: home,
          spawnArgv: [spec.argv[0]!, launcher.path, ...spec.argv.slice(2)],
          spawnEnv: {
            TERM: 'dumb', CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: 'false',
            HAPPIER_TEST_LAUNCH_VALUE: value,
            XDG_CONFIG_HOME: home, XDG_DATA_HOME: home, XDG_CACHE_HOME: home,
          },
          isolatedEnv: true,
        });
        handles.push(handle);
        await expect.poll(async () => {
          try { return JSON.parse(await readFile(result, 'utf8')); }
          catch (error) {
            if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return null;
            throw error;
          }
        }).toEqual({ suggestion: 'false', value, pid: expect.any(Number) });
        await expect(controlAdapter.evaluateLiveness(handle)).resolves.toMatchObject({ paneAlive: true, paneDead: false });
        if (handles.length === 1) {
          await expect(controlAdapter.injectUserPrompt(handle, {
            text: 'recorded pane prompt', multiline: false,
            origin: { kind: 'ui_pending', nonce: 'recorded-pane' },
            scheduling: {},
          })).resolves.toMatchObject({ status: 'injected' });
          await expect.poll(() => readFile(inputFile, 'utf8')).toMatch(/recorded pane prompt[\r\n]/);
          const inputBeforeInterrupt = await readFile(inputFile, 'utf8');
          await controlAdapter.interruptTurn(handle);
          await expect.poll(async () => (await readFile(inputFile, 'utf8')).slice(inputBeforeInterrupt.length)).toBe('\x1b');
        }
        const personPane = handles.length === 2;
        if (personPane) {
          // A server that is still starting accepts this and may do nothing, so ask until the pane is there.
          await expect.poll(async () => {
            const list = async () => (await defaultZellijActions.listPanes({ zellijBinary, env: { ...serverEnv, ZELLIJ_SESSION_NAME: sessionName } }))
              .filter(pane => pane.terminal_command?.includes('sleep 600')).length;
            if (await list() === 0) await defaultZellijActions.runCommand({ zellijBinary, env: serverEnv, sessionName, command: ['sleep', '600'] });
            return await list();
          }, { timeout: 30_000, interval: 1_000 }).toBeGreaterThan(0);
        }
        // Stop ends the command, and the session with it unless a person has a pane there. A server
        // with an empty cache is busy with its plugins first and hangs up a good quarter minute later.
        const { pid } = JSON.parse(await readFile(result, 'utf8')) as { pid: number };
        await controlAdapter.dispose(handle);
        // In a session that goes on, Zellij hangs up a closed pane only after it has loaded the other
        // pane's plugins: 48 to over 69 seconds measured on a busy computer, with or without our own close.
        await expect.poll(() => isPidAlive(pid), { timeout: personPane ? 150_000 : 60_000 }).toBe(false);
        await expect.poll(() => inspectZellijSessionSocketPresence({ socketDir, sessionName }), { timeout: 10_000 })
          .toBe(personPane ? 'present' : 'absent');
        if (personPane) {
          const listPanes = () => defaultZellijActions.listPanes({ zellijBinary, env: { ...serverEnv, ZELLIJ_SESSION_NAME: sessionName } });
          const person = (await listPanes()).find(pane => pane.terminal_command?.includes('sleep 600'));
          expect(person).toBeDefined();
          const missing = await createTerminalLaunchSpec({
            spawnArgv: [join(home, 'missing-executable')], workingDirectory: home, spawnEnv: {},
            envPassthroughKeys: [], reportNativeSpawn: true,
          });
          specs.push(missing);
          await expect(adapter.createOrAttachHost({
            sessionName, workingDirectory: home,
            spawnArgv: [missing.argv[0]!, launcher.path, ...missing.argv.slice(2)],
            spawnEnv: {}, preparedLaunch: missing, isolatedEnv: true,
          })).rejects.toMatchObject({ creationDisposition: 'created_and_absent', cleanupIncomplete: false });
          expect((await listPanes()).filter(pane => !pane.is_plugin).map(pane => pane.id)).toEqual([person?.id]);
          const joinedResult = join(home, 'joined.json');
          const joined = await createTerminalLaunchSpec({
            spawnArgv: [process.execPath, child, joinedResult, inputFile], workingDirectory: home, spawnEnv: {},
            envPassthroughKeys: [], reportNativeSpawn: true,
          });
          specs.push(joined);
          const joinedHandle = await adapter.createOrAttachHost({
            sessionName, workingDirectory: home,
            spawnArgv: [joined.argv[0]!, launcher.path, ...joined.argv.slice(2)],
            spawnEnv: {}, preparedLaunch: joined, isolatedEnv: true,
          });
          expect(joinedHandle.attachMetadata.topology).toBe('shared');
          await expect.poll(() => readFile(joinedResult, 'utf8').then(JSON.parse, () => null)).toMatchObject({ pid: expect.any(Number) });
          const { pid: joinedPid } = JSON.parse(await readFile(joinedResult, 'utf8')) as { pid: number };
          await expect(adapter.evaluateLiveness(joinedHandle)).resolves.toMatchObject({ paneAlive: true, panePid: joinedPid });
          await adapter.dispose(joinedHandle);
          await expect.poll(() => isPidAlive(joinedPid), { timeout: 150_000 }).toBe(false);
          expect(await listPanes()).toContainEqual(expect.objectContaining({ id: person?.id, terminal_command: person?.terminal_command }));
        }
      }
    } finally {
      // The person's pane, or a start that failed, keeps the server; it is the test's to end.
      if (await inspectZellijSessionSocketPresence({ socketDir, sessionName }) !== 'absent') {
        const stopped = await defaultZellijActions.killSession({ zellijBinary, env: serverEnv, sessionName });
        expect(stopped.exitCode).toBe(0);
      }
      for (const spec of specs) await spec.discard();
      await rm(home, { recursive: true, force: true });
      await launcher.dispose();
    }
  }, 300_000);
});
