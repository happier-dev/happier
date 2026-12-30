import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { ExecutionRunGetResponseSchema, ExecutionRunStartResponseSchema, ExecutionRunWaitResultSchema } from '@happier-dev/protocol';

import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { fakeClaudeFixturePath, readFakeClaudeLogEvents, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });
let projectFixture: ProjectDaemonFixture | undefined;

afterEach(async () => {
  await projectFixture?.stop();
}, 0);

it.each(['long_lived', 'bounded'] as const)('answers only the named native request on a reopened %s detached Run', async (runClass) => {
  const testDir = run.testDir(`execution-runs-detached-${runClass}-permission`);
  projectFixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite',
    personActionSurface: 'coreAction' });
  const account = await projectFixture.createAccount('standalone-detached-run-owner');
  const fakeClaudeLog = resolve(testDir, 'fake-claude.jsonl');
  const workspaceDir = resolve(testDir, 'workspace');
  const approvedWritePath = resolve(workspaceDir, 'approved-write.txt');
  const secondQuestionRelease = resolve(testDir, 'second-native-question');
  const machine = await projectFixture.enrollDaemon(account, {
    workspaceDir,
    env: {
      HAPPIER_CLAUDE_PATH: fakeClaudeFixturePath(),
      HAPPIER_E2E_FAKE_CLAUDE_LOG: fakeClaudeLog,
      HAPPIER_E2E_FAKE_CLAUDE_SCENARIO: 'permission-prompt-write',
      HAPPIER_E2E_FAKE_CLAUDE_PERMISSION_PATH: approvedWritePath,
      HAPPIER_E2E_FAKE_CLAUDE_RUNTIME_CONTINUITY_RELEASE_FILE: secondQuestionRelease,
    },
  });
  const machineId = machine.target.machineId;
  const target = { executionRunTargetMachineId: machineId,
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: workspaceDir } } } as const;

  await account.withPersonActionClient(async execute => {
    const firstInputId = randomUUID();
    const initial = await execute('execution.run.start', {
      sessionId: null, cwd: workspaceDir, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      instructions: 'Request permission to write the first fixture note.', localInputId: firstInputId,
      modelSelection: null, connectedServices: null, permissionMode: 'default',
      retentionPolicy: 'resumable', runClass, ioMode: 'request_response',
    }, target);
    if (!initial.ok) throw new Error(`Standalone Run Start refused (${initial.errorCode})`);
    const { runId } = ExecutionRunStartResponseSchema.parse(initial.result);
    const runAddress = { sessionId: null, runId };

    async function waitForApproval(localInputId: string | null, decision: 'approved' | 'denied') {
      const observed = await execute('execution.run.wait', {
        ...runAddress, condition: 'needs_attention', timeoutSeconds: 30,
      }, target);
      if (!observed.ok) throw new Error(`Standalone Run Wait refused (${observed.errorCode})`);
      const result = ExecutionRunWaitResultSchema.parse(observed.result);
      expect(result).toMatchObject({ ok: true, status: 'running', disposition: 'needs_attention',
        result: { run: { attention: { kind: 'permission_required' } } } });
      if (!result.ok || !('disposition' in result) || result.disposition !== 'needs_attention') {
        throw new Error(`Input ${localInputId} did not require a public permission response`);
      }
      const current = result.result.run.inputTurns?.current;
      if (localInputId) expect(current).toMatchObject({ inputIds: [localInputId] });
      else expect(current).toBeUndefined();
      const requests = result.result.run.attention?.requests ?? [];
      expect(requests).toHaveLength(1);
      const [request] = requests;
      const offer = request?.nativeChoices;
      const choice = offer?.choices.find(candidate => candidate.decision === decision && candidate.scope === 'once');
      if (!request || !offer || !choice) throw new Error('Claude did not offer the requested native permission decision');
      return { runId, requestId: request.requestId,
        nativeChoice: { requirementId: offer.requirementId, choiceId: choice.id } };
    }

    async function waitForInput(localInputId: string, state: 'completed' | 'cancelled' | 'failed' = 'completed'): Promise<void> {
      const observed = await execute('execution.run.get', { ...runAddress, waitForInputId: localInputId }, target);
      if (!observed.ok) throw new Error(`Standalone Run Get refused (${observed.errorCode})`);
      expect(ExecutionRunGetResponseSchema.parse(observed.result).run.inputTurns?.last)
        .toMatchObject({ state, inputIds: [localInputId] });
    }

    const firstAnswer = await waitForApproval(firstInputId, 'denied');
    const respond = (answer: Awaited<ReturnType<typeof waitForApproval>>) =>
      execute('execution.run.permission.respond', answer, target);
    const firstResponse = await respond(firstAnswer);
    if (!firstResponse.ok) throw new Error(`Opening permission response refused (${firstResponse.errorCode})`);
    expect(firstResponse.result).toEqual({ ok: true });
    await waitForInput(firstInputId, runClass === 'long_lived' ? 'cancelled' : 'failed');

    if (runClass === 'bounded') {
      expect(await execute('execution.run.wait', { ...runAddress, timeoutSeconds: 30 }, target))
        .toMatchObject({
          ok: true,
          result: {
            ok: true,
            status: 'failed',
            result: { run: { error: { code: 'execution_run_tool_refused', refusedTool: { name: 'Write' } } } },
          },
        });
      const previousClaude = (await readFakeClaudeLogEvents(fakeClaudeLog))
        .find(event => event.type === 'permission_write_answer')?.invocationId;
      expect(typeof previousClaude).toBe('string');
      await machine.restart();
      const resumedInputId = randomUUID();
      const resumedMessage = 'Request permission to write after restarting the bounded Run.';
      expect(await execute('execution.run.send', { ...runAddress, resume: true, delivery: 'prompt',
        message: resumedMessage, localInputId: resumedInputId }, target))
        .toMatchObject({ ok: true, result: { ok: true } });
      await waitForFakeClaudeUserText(fakeClaudeLog, text => text.includes(resumedMessage));
      const resumedAnswer = await waitForApproval(resumedInputId, 'approved');
      expect(resumedAnswer.requestId).not.toBe(firstAnswer.requestId);
      expect(await respond(firstAnswer)).toMatchObject({ ok: false, errorCode: 'permission_request_not_found' });
      expect(await respond(resumedAnswer)).toMatchObject({ ok: true, result: { ok: true } });
      await waitForInput(resumedInputId);
      expect(await execute('execution.run.wait', { ...runAddress, timeoutSeconds: 30 }, target))
        .toMatchObject({ ok: true, result: { ok: true, status: 'succeeded' } });
      const answers = (await readFakeClaudeLogEvents(fakeClaudeLog))
        .filter(event => event.type === 'permission_write_answer');
      expect(answers).toMatchObject([{ behavior: 'deny', invocationId: previousClaude }, { behavior: 'allow' }]);
      expect(answers[1]?.invocationId).not.toBe(previousClaude);
      await expect(readFile(approvedWritePath, 'utf8')).resolves.toBe('hello from ui e2e 1');
      return;
    }

    const secondInputId = randomUUID();
    const secondMessage = 'Request permission to write the second fixture note.';
    expect(await execute('execution.run.send', {
      ...runAddress, message: secondMessage, localInputId: secondInputId, delivery: 'prompt',
    }, target)).toMatchObject({ ok: true, result: { ok: true } });
    await waitForFakeClaudeUserText(fakeClaudeLog, text => text.includes(secondMessage));
    const secondAnswer = await waitForApproval(secondInputId, 'approved');
    expect(secondAnswer.requestId).not.toBe(firstAnswer.requestId);
    expect(await respond(firstAnswer)).toMatchObject({ ok: false, errorCode: 'permission_request_not_found' });
    expect(await respond(secondAnswer)).toMatchObject({ ok: true, result: { ok: true } });
    await waitForInput(secondInputId);
    expect(await readFile(approvedWritePath, 'utf8')).toBe('hello from ui e2e 2');

    expect(await execute('execution.run.send', { ...runAddress, delivery: 'prompt',
      message: 'Request another write without a public input id.' }, target))
      .toMatchObject({ ok: true, result: { ok: true } });
    const thirdAnswer = await waitForApproval(null, 'denied');
    expect(await respond(secondAnswer)).toMatchObject({ ok: false, errorCode: 'permission_request_not_found' });
    expect(await respond(thirdAnswer)).toMatchObject({ ok: true, result: { ok: true } });
    await waitFor(async () => {
      const observed = await execute('execution.run.get', runAddress, target);
      if (!observed.ok) throw new Error(`Standalone Run Get refused (${observed.errorCode})`);
      return ExecutionRunGetResponseSchema.parse(observed.result).run.turnInFlight === false;
    }, { timeoutMs: 30_000, failFast: true });
    expect((await readFakeClaudeLogEvents(fakeClaudeLog)).filter(event => event.type === 'permission_write_answer'))
      .toMatchObject([{ behavior: 'deny' }, { behavior: 'allow' }, { behavior: 'deny' }]);

    const previousClaude = (await readFakeClaudeLogEvents(fakeClaudeLog))
      .find(event => event.type === 'permission_write_answer')?.invocationId;
    expect(typeof previousClaude).toBe('string');
    await machine.restart();
    const questionInputId = randomUUID();
    expect(await execute('execution.run.send', { ...runAddress, delivery: 'prompt', resume: true,
      message: 'Ask two independent native questions.', localInputId: questionInputId }, target))
      .toMatchObject({ ok: true, result: { ok: true } });
    async function readQuestions(): Promise<readonly string[]> {
      const observed = await execute('execution.run.get', runAddress, target);
      if (!observed.ok) throw new Error(`Standalone Run Get refused (${observed.errorCode})`);
      const { attention } = ExecutionRunGetResponseSchema.parse(observed.result).run;
      return attention?.kind === 'user_action_required' ? attention.requestIds : [];
    }
    await waitFor(async () => (await readQuestions()).length === 1,
      { timeoutMs: 30_000, failFast: true, context: 'first native Run question' });
    const [answered] = await readQuestions();
    if (!answered) throw new Error('Missing first native question');
    await writeFile(secondQuestionRelease, 'release');
    await waitFor(async () => (await readQuestions()).length === 2,
      { timeoutMs: 30_000, failFast: true, context: 'two simultaneous native Run questions' });
    const remaining = (await readQuestions()).find(requestId => requestId !== answered);
    if (!remaining) throw new Error('Missing distinct second native question');
    const answerQuestion = (requestId: string, choice: 'choice-1' | 'choice-2') => execute('execution.run.permission.respond',
      { runId, requestId, answers: { path: [choice] } }, target);
    const nativeAnswers = async () => (await readFakeClaudeLogEvents(fakeClaudeLog))
      .filter(event => event.type === 'parallel_run_question_answer');
    expect(await answerQuestion(answered, 'choice-1')).toMatchObject({ ok: true, result: { ok: true } });
    await waitFor(async () => (await nativeAnswers()).length === 1,
      { timeoutMs: 30_000, failFast: true, context: 'only the answered native request settles' });
    expect(await readQuestions()).toEqual([remaining]);
    expect(await answerQuestion(answered, 'choice-1')).toMatchObject({ ok: false, errorCode: 'permission_request_not_found' });
    expect(await answerQuestion(remaining, 'choice-2')).toMatchObject({ ok: true, result: { ok: true } });
    await waitForInput(questionInputId);
    const answers = await nativeAnswers();
    expect(answers).toMatchObject([
      { nativeQuestion: 1, behavior: 'allow', answer: 'Direct' },
      { nativeQuestion: 2, behavior: 'allow', answer: 'Scenic' },
    ]);
    expect(answers[0]?.requestId).not.toBe(answers[1]?.requestId);
    expect(answers[0]?.invocationId).not.toBe(previousClaude);
    expect(answers[1]?.invocationId).toBe(answers[0]?.invocationId);
    expect(await execute('execution.run.stop', runAddress, target))
      .toMatchObject({ ok: true, result: { ok: true, status: 'cancelled' } });
  });
});
