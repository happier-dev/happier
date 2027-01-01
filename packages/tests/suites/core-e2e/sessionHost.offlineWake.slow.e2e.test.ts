import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';
import { installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';
import {
  SESSION_SPAWN_NEW_ACTION_ID_V1,
  SESSION_STOP_ACTION_ID_V1,
  SESSION_TRANSCRIPT_GET_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIds';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';

import { readSessionRunnerLockStatus } from '../../../../apps/cli/src/daemon/sessionRunnerLock';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import {
  createIsolatedFakeClaudeControlShim,
  fakeClaudeEchoResponseText,
  waitForFakeClaudeUserText,
} from '../../src/testkit/fakeClaude';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { writeOpenCodeResponsesBoundary } from '../../src/testkit/openCodeNativeBoundary';
import { listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { waitFor } from '../../src/testkit/timing';

const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } } as const;
const nativeRecord = z.object({ event: z.string(), port: z.number(), pid: z.number().int().positive(), sessionId: z.string().optional(), text: z.string().optional() });
const transcriptItem = z.object({ semanticRole: z.string(), text: z.string().optional() });

it('drains waiting turns after one Session ends while the computer service is away', async () => {
  const testDir = createRunDirs({ runLabel: 'hosted-session-offline-wake' }).testDir('managed-agent-exit');
  const bin = join(testDir, 'opencode');
  await mkdir(bin, { recursive: true });
  await writeOpenCodeResponsesBoundary(bin, { echo: true, stopOpenRequest: true });
  const claude = await createIsolatedFakeClaudeControlShim({
    testDir: join(testDir, 'claude'), captureEnvironmentKeys: [], scenario: 'echo-user-text', logFullStdin: true,
  });
  onTestFinished(installPersonFirstUseAnswerBoundary());
  const home = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite' });
  onTestFinished(() => home.stop());
  const owner = await home.createAccount('owner');
  const machine = await home.enrollDaemon(owner, { preserveRuntimeOnRestart: true, env: {
    HAPPIER_OPENCODE_BACKEND_MODE: 'server',
    HAPPIER_OPENCODE_PATH: join(bin, process.platform === 'win32' ? 'opencode.cmd' : 'opencode'),
  } });
  const otherMachine = await home.enrollDaemon(owner, { env: { HAPPIER_CLAUDE_PATH: claude.executablePath } });
  const until = (context: string, ready: () => boolean | Promise<boolean>) => waitFor(ready, { timeoutMs: 65_000, context });
  const nativeHistory = async () => (await readFile(join(bin, 'native-opencode-stop.log'), 'utf8'))
    .trim().split('\n').map(line => nativeRecord.parse(JSON.parse(line)));

  async function start(directory: string) {
    const start = await joinSessionStart(owner, machine.target.serverId, await owner.executeAsPerson(SESSION_SPAWN_NEW_ACTION_ID_V1, {
      executionTarget: machine.target, directory: { kind: 'path', path: directory },
      agentTarget, permissionMode: 'default', approvalProfileId: null,
      connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' },
    }));
    if (!start.ok) throw new Error('OpenCode Session start was refused');
    const result = SessionSpawnNewActionResultV1Schema.parse(start.result);
    if (result.type !== 'success') throw new Error(`OpenCode Session start did not succeed (${result.type})`);
    return result.sessionId;
  }
  const siblingDirectory = join(machine.workspaceDir, 'sibling');
  await mkdir(siblingDirectory);
  const target = await start(machine.workspaceDir);
  const sibling = await start(siblingDirectory);
  const separate = await home.assertKnownGoodSessionControl(owner, otherMachine);
  const readSession = (sessionId: string) => fetchSessionV2(home.server.baseUrl, owner.auth.token, sessionId);
  const sharedHost = (await owner.readSessionMetadata(target)).hostPid;
  expect(typeof sharedHost).toBe('number');
  expect((await owner.readSessionMetadata(sibling)).hostPid).toBe(sharedHost);
  expect(separate.metadata.hostPid).not.toBe(sharedHost);
  const targetTurns = ['wake-initial', 'wake-queued-one', 'wake-queued-two', 'wake-after-service', 'wake-next', 'wake-reopened'];
  const siblingTurn = 'sibling-turn-survived';

  await owner.withPersonActionClient(async (execute, compose, openSession) => {
    const send = async (sessionId: string, words: string) => {
      const result = await compose(sessionId, words, undefined);
      expect(result).toMatchObject({ type: 'success' });
      if (!result.localId) throw new Error('Send did not return its Pending identity');
      return result.localId;
    };
    const transcript = async (sessionId: string) => {
      const response = await execute(SESSION_TRANSCRIPT_GET_ACTION_ID_V1, { sessionId, scope: 'all', includeEvents: true });
      if (!response.ok) throw new Error('Could not read the conversation');
      return z.object({ items: z.array(transcriptItem) }).parse(response.result).items;
    };
    const answerMarkers = async (sessionId: string, markers: readonly string[]) =>
      (await transcript(sessionId)).filter(item => item.semanticRole === 'assistant')
        .flatMap(item => markers.filter(marker => item.text?.includes(marker)));
    const expectAnswers = async (sessionId: string, markers: readonly string[]) => {
      await until(`assistant answers in order: ${markers.join(', ')}`, async () => {
        expect(await answerMarkers(sessionId, markers)).toEqual(markers);
        return true;
      });
    };
    const expectSeparateAnswer = async (promptMarker: string) => {
      await send(separate.sessionId, promptMarker);
      const vendorPrompt = await waitForFakeClaudeUserText(claude.logPath, text => text.includes(promptMarker));
      const answer = fakeClaudeEchoResponseText(vendorPrompt);
      await until(`separate host answers ${promptMarker}`, async () =>
        (await answerMarkers(separate.sessionId, [answer])).length === 1);
    };
    await expectSeparateAnswer('separate-before-outage');
    const page = await openSession(target);
    let nativeSiblingPid: number;
    try {
      await send(target, targetTurns[0]!);
      await send(sibling, 'sibling-initial');
      await expectAnswers(target, targetTurns.slice(0, 1));
      await expectAnswers(sibling, ['sibling-initial']);
      const history = await nativeHistory();
      const nativeTarget = history.find(row => row.event === 'prompt' && row.text?.includes(targetTurns[0]!));
      const nativeSibling = history.find(row => row.event === 'prompt' && row.text?.includes('sibling-initial'));
      if (!nativeTarget || !nativeSibling) throw new Error('Both real managed OpenCode processes must receive their first turn');
      nativeSiblingPid = nativeSibling.pid;
      expect(nativeTarget.pid).not.toBe(nativeSiblingPid);

      await send(sibling, `${siblingTurn} next reply`);
      await until('sibling has an in-flight turn at the native boundary', async () =>
        (await nativeHistory()).some(row => row.event === 'prompt' && row.text?.includes(siblingTurn)));
      await machine.restart(async () => {
        process.kill(nativeTarget.pid, 'SIGKILL');
        await until('the ended hosted command released its runner lock while the service was away', async () => {
          const lock = await readSessionRunnerLockStatus({ sessionId: target, happyHomeDir: machine.homeDir });
          return !lock.ok && lock.reason === 'not_found';
        });
        expect(await readSessionRunnerLockStatus({ sessionId: sibling, happyHomeDir: machine.homeDir })).toMatchObject({ ok: true });
        const first = await send(target, targetTurns[1]!);
        const second = await send(target, targetTurns[2]!);
        const pending = await listPendingQueueV2({ baseUrl: home.server.baseUrl, token: owner.auth.token, sessionId: target });
        expect(pending.status).toBe(200);
        expect(pending.data.pending?.map(row => [row.localId, row.status])).toEqual([[first, 'queued'], [second, 'queued']]);
      });
      expect((await owner.readSessionMetadata(sibling)).hostPid).toBe(sharedHost);
      expect((await fetch(`http://127.0.0.1:${nativeSibling.port}/fixture/answer`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: nativeSibling.sessionId }),
      })).ok).toBe(true);
      await expectAnswers(sibling, ['sibling-initial', siblingTurn]);
      await send(target, targetTurns[3]!);
      await expectAnswers(target, targetTurns.slice(0, 4));
      await send(target, targetTurns[4]!);
      await expectAnswers(target, targetTurns.slice(0, 5));
      expect(await execute(SESSION_STOP_ACTION_ID_V1, { sessionId: target })).toMatchObject({ ok: true });
      await until('explicit Stop settles the runner', async () => !(await readSession(target)).active);
    } finally { page.close(); }

    const reopened = await openSession(target);
    try {
      await send(target, targetTurns[5]!);
      await expectAnswers(target, targetTurns);
    } finally { reopened.close(); }

    const nativePrompts = (await nativeHistory()).filter(row => row.event === 'prompt').flatMap(row =>
      targetTurns.filter(marker => row.text?.includes(marker)));
    expect(nativePrompts).toEqual(targetTurns);
    expect((await nativeHistory()).filter(row => row.event === 'prompt' && row.text?.includes(siblingTurn)).map(row => row.pid))
      .toEqual([nativeSiblingPid]);
    await expectSeparateAnswer('separate-after-outage');
    expect((await owner.readSessionMetadata(separate.sessionId)).hostPid).toBe(separate.metadata.hostPid);
    for (const sessionId of [target, sibling, separate.sessionId]) {
      expect(await execute(SESSION_STOP_ACTION_ID_V1, { sessionId })).toMatchObject({ ok: true });
    }
  });
});
