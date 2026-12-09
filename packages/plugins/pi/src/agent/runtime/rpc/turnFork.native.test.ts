import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { expect, it } from 'vitest';

import { preparePiHappierToolsExtension } from '../../tools/assets.js';
import { buildPiRpcLaunch, resolvePiRpcSessionDirectory } from './args.js';
import {
  forkPiNativeTurn,
  PI_TURN_FORK_RESULT_TYPE,
  readPiTurnForkResult,
} from './turnFork.js';
import type { PiRpcCommandWithoutId, PiRpcResponse } from './types.js';

it.each([
  { version: '0.82.1', packageName: 'pi-coding-agent-0821', entrypoint: 'dist/cli.js' },
  { version: '1.8.0', packageName: 'pi-coding-agent-180', entrypoint: 'dist/bundle/cli.js' },
])('retains the selected completed turn in a native Pi $version child beside the parent', async ({ version, packageName, entrypoint }) => {
  const { SessionManager } = await import('pi-coding-agent-0821');
  const root = mkdtempSync(join(tmpdir(), 'happier-pi-historical-fork-'));
  const parent = SessionManager.create(root, join(root, 'sessions'));
  let child: ReturnType<typeof spawn> | undefined;
  let prepared: Awaited<ReturnType<typeof preparePiHappierToolsExtension>> | undefined;
  try {
    function appendTurn(prompt: string, reply: string): string {
      parent.appendMessage({ role: 'user', content: prompt, timestamp: Date.now() });
      return parent.appendMessage({
        role: 'assistant', content: [{ type: 'text', text: reply }], timestamp: Date.now(),
        api: 'anthropic-messages', provider: 'anthropic', model: 'claude-sonnet-4-5',
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: 'stop',
      });
    }

    // A Pi-opened session has already persisted the startup thinking setting.
    parent.appendThinkingLevelChange('off');
    const firstAnswer = appendTurn('selected question', 'selected answer');
    parent.appendLabelChange(firstAnswer, 'selected completed turn');
    appendTurn('later question', 'later answer');
    const parentFile = parent.getSessionFile()!;
    const parentBeforeFork = readFileSync(parentFile, 'utf8');
    prepared = await preparePiHappierToolsExtension({
      directory: root,
      nativeTurnFork: { providerSessionId: parent.getSessionId(), entryId: firstAnswer },
    });
    const env = {
      HOME: root, USERPROFILE: root, PATH: process.env.PATH, PI_CODING_AGENT_DIR: root, PI_OFFLINE: '1',
    };
    const sessionDirectory = await resolvePiRpcSessionDirectory({
      cwd: root, env, resumeSessionId: parentFile,
    });
    const launch = buildPiRpcLaunch({
      nativeVersion: version,
      resumeSessionId: parentFile,
      sessionDirectory,
      happierToolsExtension: prepared,
    });
    if (version === '1.8.0') {
      expect(launch.args.slice(launch.args.indexOf('--tui-mode'), launch.args.indexOf('--tui-mode') + 2))
        .toEqual(['--tui-mode', 'regular']);
      expect(launch.args.slice(launch.args.indexOf('--session-dir'), launch.args.indexOf('--session-dir') + 2))
        .toEqual(['--session-dir', dirname(parentFile)]);
    } else {
      expect(launch.args).not.toContain('--tui-mode');
    }
    child = spawn(process.execPath, [
      fileURLToPath(new URL(`../../../../../../../node_modules/${packageName}/${entrypoint}`, import.meta.url)),
      ...launch.args, '--no-skills', '--no-extensions',
    ], {
      cwd: root,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const lines = createInterface({ input: child.stdout! });
    const replies = new Map<string, PiRpcResponse>();
    let forkResult: ReturnType<typeof readPiTurnForkResult> = null;
    lines.on('line', line => {
      const record = JSON.parse(line);
      if (record.type === PI_TURN_FORK_RESULT_TYPE) forkResult = readPiTurnForkResult(record);
      if (record.type === 'response') replies.set(record.id, record);
    });
    async function send(command: PiRpcCommandWithoutId): Promise<PiRpcResponse> {
      const id = command.type;
      replies.delete(id);
      child!.stdin!.write(JSON.stringify({ id, ...command }) + '\n');
      await expect.poll(() => replies.get(id), { timeout: 10_000 }).toBeDefined();
      const response = replies.get(id)!;
      expect(response).toMatchObject({ success: true });
      return response;
    }

    expect((await send({ type: 'get_state' })).data).toMatchObject({ sessionId: parent.getSessionId() });
    const childId = await forkPiNativeTurn({
      rpc: { send },
      extensionPath: prepared.extensionPath,
      remainingMs: () => 10_000,
      readResult: () => forkResult,
    });
    const state = (await send({ type: 'get_state' })).data as Readonly<{ sessionId: string; sessionFile: string }>;
    expect(state.sessionId).toBe(childId);
    expect(dirname(state.sessionFile)).toBe(dirname(parentFile));
    expect(childId).not.toBe(parent.getSessionId());
    const reopenedChild = SessionManager.open(state.sessionFile);
    expect(reopenedChild.getSessionId()).toBe(childId);
    expect(reopenedChild.getHeader()).toMatchObject({ parentSession: parentFile });
    expect(reopenedChild.getBranch().filter(entry => entry.type === 'message')).toEqual([
      expect.objectContaining({ message: expect.objectContaining({ role: 'user', content: 'selected question' }) }),
      expect.objectContaining({ id: firstAnswer, message: expect.objectContaining({
        role: 'assistant', content: [{ type: 'text', text: 'selected answer' }],
      }) }),
    ]);
    expect(readFileSync(parentFile, 'utf8')).toBe(parentBeforeFork);
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'close');
      child.kill('SIGTERM');
      await closed;
    }
    await prepared?.dispose();
    rmSync(root, { recursive: true, force: true });
  }
}, 40_000);
