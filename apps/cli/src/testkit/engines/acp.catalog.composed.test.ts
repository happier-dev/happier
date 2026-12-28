import { withKimiEngine, withQwenEngine, withKiroEngine, withAuggieEngine, withCodeBuddyEngine, withQuietAntigravityEngine, withQuietKimiEngine } from './acp';
import { appendFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { describeEngine } from './engineContract';
import { openSession, startRun, type EngineConversation } from './host';
import type { SimulatedEngine } from './types';
import { withAcpTestTargetWorkspace } from '@/agent/acp/testkit/subprocessHarness';

describeEngine('Kimi', withKimiEngine);
describeEngine('Qwen', withQwenEngine);
describeEngine('Kiro', withKiroEngine);
describeEngine('Auggie', withAuggieEngine);

it.each([
  // CodeBuddy replies from the ACP runtime audit and its vendor error classifier.
  ['CodeBuddy busy session', withCodeBuddyEngine, { code: -32000, message: 'Session is busy' },
    { source: 'agent_session_error' }, 'Session is busy'],
  ['CodeBuddy signed out', withCodeBuddyEngine, { code: -32000, message: 'Authentication required', data: { category: 'auth' } },
    { source: 'auth_error', code: 'provider_endpoint_auth_required', failureCause: { failureReason: 'authentication_required' } }, 'Sign in to CodeBuddy'],
  // Recorded reply of Kiro 2.27.0 to session/prompt.
  ['Kiro invalid model', withKiroEngine, { code: -32000,
    message: "The model 'not-a-kiro-model' is not available. Please select a different model and try again. (Request ID: 00000000-0000-4000-9000-000000000003)",
    data: { errorType: 'InvalidModelError', retryErrorType: 'CLIENT_ERROR', requestId: '00000000-0000-4000-9000-000000000003' } },
    { source: 'agent_status_error', failureCause: { failureReason: 'model_selection_invalid', providerErrorCode: 'InvalidModelError' } },
    "The model 'not-a-kiro-model' is not available"],
] as const)('shows the vendor refusal for %s', async (_case, withEngine, error, issue, reason) => {
  await withEngine(async engine => {
    const conversation = await openSession(engine, 'First message');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
      engine.vendor.refuseTurn!(error);
      expect(await conversation.outcome()).toMatchObject({ status: 'failed', reason: expect.stringContaining(reason) });
      const rows: unknown[] = JSON.parse(conversation.shown());
      const failure = rows.find(row => Array.isArray(row) && row[1]?.type === 'turn_failed');
      expect(failure?.[2]?.meta?.runtimeIssueV1).toMatchObject(issue);
    } finally {
      await conversation.dispose();
    }
  });
});

it.each([
  ['Kimi', 'Session', withQuietKimiEngine, openSession], ['Kimi', 'background Run', withQuietKimiEngine, startRun],
  ['Antigravity', 'Session', withQuietAntigravityEngine, openSession], ['Antigravity', 'background Run', withQuietAntigravityEngine, startRun],
] as const)('%s, %s: a turn stopped before the Agent shows anything ends as stopped, and the next message is answered', async (_agent, _surface, withEngine, start) => {
  await withEngine(async engine => {
    const { vendor } = engine;
    const conversation = await start(engine, 'First message');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
      await conversation.stop();
      expect(await conversation.outcome()).toEqual({ status: 'cancelled', reason: '' });
      await conversation.send('Second message');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2), { timeout: 5_000 });
      await vendor.say('The second answer.');
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual({ status: 'completed', reason: '' });
    } finally {
      await conversation.dispose();
    }
  });
});

async function beginKimiTask(engine: SimulatedEngine, conversation: EngineConversation) {
  const { vendor } = engine;
  await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
  // Kimi records the detached task and the turn it starts when the task ends in its journal.
  const path = join(engine.env!.KIMI_CODE_HOME!, 'sessions', 'workspace', vendor.prompts[0]!.conversation,
    'agents', 'main', 'wire.jsonl');
  const record = (value: object) => appendFileSync(path, `${JSON.stringify({ agentId: 'main', ...value })}\n`);
  record({ type: 'context.append_loop_event', event: { type: 'tool.call', uuid: 'call', turnId: '0', step: 1, stepUuid: 'step', toolCallId: 'tool-1', name: 'Bash', args: {} } });
  const allowed = vendor.askForTool({ name: 'Bash', input: { command: 'sleep 1' } });
  await conversation.answer('approved');
  expect(await allowed).toBe('allowed');
  record({ type: 'task.started', info: { taskId: 'task', kind: 'process', detached: true, parentToolCallId: 'tool-1', status: 'running' } });
  return () => {
    record({ type: 'turn.prompt', turnId: 1, origin: { kind: 'task', taskId: 'task', status: 'completed' } });
    record({ type: 'context.append_loop_event', event: { type: 'content.part', turnId: '1', part: { type: 'text', text: 'The command is done' } } });
    record({ type: 'turn.ended', turnId: 1, reason: 'completed' });
  };
}

it.each(['Session', 'background Run'] as const)('Kimi, %s: accepts the answer the Agent goes on with by itself after its turn, and the next message is answered', async surface => {
  await withKimiEngine(async engine => {
    const { vendor } = engine;
    const runOutput: string[] = [];
    const conversation = surface === 'Session'
      ? await openSession(engine, 'First message')
      : await startRun(engine, 'First message', { observeMessage(message) {
          if (message.type === 'model-output') runOutput.push(message.textDelta ?? message.fullText ?? '');
        } });
    try {
      const finishTask = await beginKimiTask(engine, conversation);
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual({ status: 'completed', reason: '' });

      finishTask();
      // A detached request-response Run has no caller waiting for this turn.
      // Observe the Run host's admitted output alongside the Session's transcript.
      await vi.waitFor(() => expect(surface === 'Session' ? conversation.shown() : runOutput.join('')).toContain('The command is done'),
        { timeout: 5_000 });
      await conversation.send('Second message');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2), { timeout: 5_000 });
      await vendor.say('Second answer');
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual({ status: 'completed', reason: '' });
      expect(conversation.shown()).toContain('Second answer');
    } finally {
      await conversation.dispose();
    }
  });
});

it('Kimi, bounded Run: keeps its completed answer when the Agent finishes a background task', async () => {
  await withKimiEngine(async engine => {
    const { vendor } = engine;
    const conversation = await startRun(engine, 'First message', { bounded: true });
    try {
      const finishTask = await beginKimiTask(engine, conversation);
      await vendor.say('First answer');
      await vendor.finishTurn();
      const completed = await vi.waitFor(() => {
        const run = conversation.readRun();
        expect(run?.status).toBe('succeeded');
        return run;
      }, { timeout: 5_000 });
      expect(conversation.shown()).toContain('First answer');

      finishTask();
      await vi.waitFor(() => expect(vendor.running).toBe(0), { timeout: 5_000 });
      expect(conversation.readRun()).toMatchObject({
        status: 'succeeded',
        inputTurns: completed?.inputTurns,
        finishedAtMs: completed?.finishedAtMs,
      });
      expect(conversation.shown()).toContain('First answer');
      expect(conversation.shown()).not.toContain('The command is done');
      expect(vendor.prompts).toHaveLength(1);
    } finally {
      await conversation.dispose();
    }
  });
});

it.each(['Session', 'background Run'] as const)('Kimi, %s: points to the plan when it lacks the model and takes the next message, though Kimi logs it as a sign-in error', async surface => {
  await withKimiEngine(async engine => {
    const { vendor } = engine;
    const conversation = await (surface === 'Session' ? openSession : startRun)(engine, 'First message');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
      await vendor.refusePlan!('Your current subscription does not have access to this model. Upgrade to a higher plan.');
      expect(await conversation.outcome()).toEqual({ status: 'failed', reason: expect.stringContaining('your provider plan') });
      await conversation.send('Second message');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2), { timeout: 5_000 });
      await vendor.say('Second answer');
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual({ status: 'completed', reason: '' });
      expect(conversation.shown()).toContain('Second answer');
    } finally {
      await conversation.dispose();
    }
  });
});

it.each(['local', 'target'] as const)('Kimi reads and writes through the selected filesystem on a %s workspace', kind =>
  withKimiEngine(async engine => {
    const cwd = join(engine.cwd, 'workspace');
    await mkdir(cwd);
    const planDir = join(engine.env!.KIMI_CODE_HOME!, 'plans');
    const plan = '# Plan\n\n1. Write made.txt SAYPLAN\n';
    const { vendor } = engine;

    const exercise = async () => {
      const session = await openSession({ ...engine, cwd }, kind === 'local' ? 'Plan the change.' : 'Write made.txt when approved.');
      try {
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
        if (kind === 'local') {
          // Kimi routes even private plan files through ACP when the client advertises write support.
          const planPath = join(planDir, 'plan.md');
          await mkdir(planDir, { recursive: true });
          if (vendor.fsCapabilities.writeTextFile) {
            await vendor.requestAcpExtension!('fs/write_text_file', { path: planPath, content: plan });
          } else {
            await writeFile(planPath, plan);
          }
          await expect(readFile(planPath, 'utf8')).resolves.toBe(plan);
          expect(vendor.fsCapabilities).toEqual({ readTextFile: false, writeTextFile: false });
          await expect(vendor.requestAcpExtension!('fs/read_text_file', { path: planPath }))
            .rejects.toMatchObject({ code: -32601 });
          await vendor.say(await readFile(planPath, 'utf8'));
          await vendor.finishTurn();
          expect(await session.outcome()).toMatchObject({ status: 'completed' });
          await vi.waitFor(() => expect(session.shown()).toContain('Write made.txt SAYPLAN'));
          await session.send('Write made.txt.');
          await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2), { timeout: 5_000 });
          // The same Session still routes Kimi's tool approval through Happier.
          const path = join(engine.cwd, 'made.txt');
          const approval = vendor.askForFileEdit({ path, oldText: '', newText: 'SAYPLAN' });
          await session.answer('approved');
          expect(await approval).toBe('allowed');
          await writeFile(path, 'SAYPLAN');
          await expect(readFile(path, 'utf8')).resolves.toBe('SAYPLAN');
        } else {
          expect(vendor.fsCapabilities).toEqual({ readTextFile: true, writeTextFile: true });
          const path = join(cwd, 'made.txt');
          await writeFile(path, 'before');
          const writing = vendor.requestAcpExtension!('fs/write_text_file', { path, content: 'SAYPLAN' });
          void writing.catch(() => undefined);
          await Promise.race([session.answer('approved'), writing]);
          await expect(writing).resolves.toEqual({});
          await expect(vendor.requestAcpExtension!('fs/read_text_file', { path })).resolves.toEqual({ content: 'SAYPLAN' });
        }
        await vendor.say('SAYPLAN');
        await vendor.finishTurn();
        expect(await session.outcome()).toMatchObject({ status: 'completed' });
      } finally {
        await session.dispose();
      }
    };
    if (kind === 'target') await withAcpTestTargetWorkspace(cwd, exercise);
    else await exercise();
  }));
