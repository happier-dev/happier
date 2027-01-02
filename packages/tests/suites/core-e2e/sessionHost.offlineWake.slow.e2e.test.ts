import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';
import { installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';
import {
  EXECUTION_RUN_GET_ACTION_ID_V1,
  EXECUTION_RUN_START_ACTION_ID_V1,
  EXECUTION_RUN_STOP_ACTION_ID_V1,
  SESSION_SPAWN_NEW_ACTION_ID_V1,
  SESSION_STOP_ACTION_ID_V1,
  SESSION_TRANSCRIPT_GET_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIds';
import { ExecutionRunGetResponseSchema, ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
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
import { waitFor, waitForApi } from '../../src/testkit/timing';

const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } } as const;
const connectedServices = { v: 2, bindingsByServiceId: {} } as const;
const nativeRecord = z.object({ event: z.string(), port: z.number(), pid: z.number().int().positive(), sessionId: z.string().optional(), text: z.string().optional() });
const transcriptItem = z.object({ semanticRole: z.string(), text: z.string().optional() });

it('drains waiting turns after one Session ends while the computer service is away', async () => {
  const testDir = createRunDirs({ runLabel: 'hosted-session-offline-wake' }).testDir('managed-agent-exit');
  const bin = join(testDir, 'opencode');
  await mkdir(bin, { recursive: true });
  await writeOpenCodeResponsesBoundary(bin, { echo: { advertiseModel: true }, stopOpenRequest: true });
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
      connectedServices, terminal: { mode: 'plain' },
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
  const targetTurns = ['wake-initial', 'wake-queued-one', 'wake-queued-two', 'wake-after-service', 'wake-next', 'wake-reopened', 'wake-again'];
  const stoppedTurn = 'target-in-flight next reply';
  const siblingTurn = 'sibling-turn-survived';
  const runTurn = 'sibling-run-turn next reply';
  const runContext = { executionRunTargetMachineId: machine.target.machineId, defaultSessionId: sibling };

  await owner.withPersonActionClient(async (execute, compose, openSession) => {
    const send = async (sessionId: string, words: string) => {
      const result = await compose(sessionId, words, undefined);
      expect(result).toMatchObject({ type: 'success' });
      if (!result.localId) throw new Error('Send did not return its Pending identity');
      return result.localId;
    };
    const releaseNativeGate = async (native: z.infer<typeof nativeRecord>, gate: 'answer' | 'abort') => {
      expect((await fetch(`http://127.0.0.1:${native.port}/fixture/${gate}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: native.sessionId }),
      })).ok).toBe(true);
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
      await releaseNativeGate(nativeSibling, 'answer');
      await expectAnswers(sibling, ['sibling-initial', siblingTurn]);
      await send(target, targetTurns[3]!);
      const queuedAcrossRestart = targetTurns.slice(1, 3);
      await until('the Agent answers both waiting messages after the service returns', async () => {
        const nativeAnswers = (await nativeHistory()).filter(row => row.event === 'answer')
          .flatMap(row => queuedAcrossRestart.filter(marker => row.text?.includes(marker)));
        return nativeAnswers.length === queuedAcrossRestart.length
          && nativeAnswers.every((answer, index) => answer === queuedAcrossRestart[index]);
      });
      // Read the stored assistant messages as the person who sent the waiting inputs.
      await expectAnswers(target, targetTurns.slice(0, 4));
      expect((await owner.readSessionMetadata(target)).hostPid).toBe(sharedHost);
      await send(target, targetTurns[4]!);
      await expectAnswers(target, targetTurns.slice(0, 5));
      expect(await execute(SESSION_STOP_ACTION_ID_V1, { sessionId: target })).toMatchObject({ ok: true });
      await until('explicit Stop settles the runner', async () => !(await readSession(target)).active);
    } finally { page.close(); }

    const reopened = await openSession(target);
    try {
      await send(target, targetTurns[5]!);
      await expectAnswers(target, targetTurns.slice(0, 6));
      expect((await owner.readSessionMetadata(target)).hostPid).toBe(sharedHost);
    } finally { reopened.close(); }

    const launchOrigin = { kind: 'session', sessionId: sibling, draftCorrelationId: randomUUID() } as const;
    const runInputId = randomUUID();
    const runStarted = await execute(EXECUTION_RUN_START_ACTION_ID_V1, {
      sessionId: sibling, intent: 'delegate', backendTarget: agentTarget, modelId: 'fixture/echo',
      connectedServices, permissionMode: 'default',
      retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming', launchOrigin,
      instructions: runTurn, localInputId: runInputId,
    }, { ...runContext, executionRunLaunchOrigin: launchOrigin });
    if (!runStarted.ok) throw new Error(`Could not start the sibling Session Run: ${runStarted.errorCode}`);
    const { runId } = ExecutionRunStartResponseSchema.parse(runStarted.result);
    const readRun = async () => {
      const response = await execute(EXECUTION_RUN_GET_ACTION_ID_V1, { sessionId: sibling, runId }, runContext);
      if (!response.ok) throw new Error(`Could not read the sibling Session Run: ${response.errorCode}`);
      return ExecutionRunGetResponseSchema.parse(response.result).run;
    };
    const readNativePrompt = async (marker: string) =>
      (await nativeHistory()).find(row => row.event === 'prompt' && row.text?.includes(marker));
    try {
      await send(target, stoppedTurn);
      await until('the target turn reaches its Agent', async () => !!await readNativePrompt(stoppedTurn));
      const targetPrompt = await readNativePrompt(stoppedTurn);
      if (!targetPrompt) throw new Error('The target Session has no native prompt');

      let runPrompt: z.infer<typeof nativeRecord> | undefined;
      await waitForApi(async () => {
        runPrompt = await readNativePrompt(runTurn);
        if (runPrompt) return true;
        const run = await readRun();
        if (run.status === 'failed') {
          throw new Error(`Sibling Run failed after the target reached its Agent (${run.error?.code ?? 'no error code'}): ${run.error?.message ?? 'no message'}`);
        }
        return false;
      }, { timeoutMs: 65_000, failFast: true, context: 'the sibling Run reaches its Agent' });
      if (!runPrompt) throw new Error('The sibling Run has no native prompt');

      const stop = execute(SESSION_STOP_ACTION_ID_V1, { sessionId: target });
      let stopResponded = false;
      void stop.then(() => { stopResponded = true; }, () => { stopResponded = true; });
      await until('Stop reaches the target Agent or completes', async () => stopResponded
        || (await nativeHistory()).some(row => row.event === 'abort' && row.sessionId === targetPrompt.sessionId));
      if (!stopResponded) await releaseNativeGate(targetPrompt, 'abort');
      expect(await stop).toMatchObject({ ok: true });
      await until('Stop settles the target while its turn is in flight', async () => !(await readSession(target)).active);

      await send(target, targetTurns[6]!);
      const reopenedAgain = await openSession(target);
      try {
        await expectAnswers(target, targetTurns);
        expect((await owner.readSessionMetadata(target)).hostPid).toBe(sharedHost);
        expect((await owner.readSessionMetadata(sibling)).hostPid).toBe(sharedHost);
      } finally { reopenedAgain.close(); }

      expect((await readRun()).status).toBe('running');
      await releaseNativeGate(runPrompt, 'answer');
      await until('the sibling Run completes its original turn', async () => {
        const last = (await readRun()).inputTurns?.last;
        return last?.state === 'completed' && last.inputIds.includes(runInputId);
      });
    } finally {
      await execute(EXECUTION_RUN_STOP_ACTION_ID_V1, { sessionId: sibling, runId }, runContext);
    }

    const expectedPrompts = [...targetTurns.slice(0, 6), stoppedTurn, targetTurns[6]!];
    const nativePrompts = (await nativeHistory()).filter(row => row.event === 'prompt').flatMap(row =>
      expectedPrompts.filter(marker => row.text?.includes(marker)));
    expect(nativePrompts).toEqual(expectedPrompts);
    expect((await nativeHistory()).filter(row => row.event === 'prompt' && row.text?.includes(siblingTurn)).map(row => row.pid))
      .toEqual([nativeSiblingPid]);
    await expectSeparateAnswer('separate-after-outage');
    expect((await owner.readSessionMetadata(separate.sessionId)).hostPid).toBe(separate.metadata.hostPid);
    for (const sessionId of [target, sibling, separate.sessionId]) {
      expect(await execute(SESSION_STOP_ACTION_ID_V1, { sessionId })).toMatchObject({ ok: true });
    }
  });
});
