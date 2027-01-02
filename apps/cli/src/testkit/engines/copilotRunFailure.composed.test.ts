import { describe, expect, it, vi } from 'vitest';
import { renderWorkerUpdatePromptBlockV1 } from '@happier-dev/protocol';
import { ExecutionRunGetResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { workerDeliverableResultMaxLengthV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';

import { reloadConfiguration } from '@/configuration';
import { observeWorkflowDetachedExecutionRunInput } from '@/daemon/workflows/stepExecution';
import { registerTranscriptSecret, TRANSCRIPT_SECRET_REDACTED } from '@/api/session/client/transport/transcriptSecretRedaction';

import {
  presentExecutionRunFailure,
  presentExecutionRunFailureSummary,
  presentExecutionRunResultFailure,
} from '../../../../ui/sources/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { readRuntimeIssueMessageMeta } from '../../../../ui/sources/components/sessions/transcript/events/runtimeIssueMessage';
import { withRecordedCopilotEngine } from './acp';
import { createRunParentSession, openSession, startRun } from './host';

const refusal = 'Error: Could not connect to local model provider at http://127.0.0.1:48862/v1. Check that the service is running and the port is correct.';
const secret = 'fixture-provider-credential';
const unreadable = presentExecutionRunFailure({ code: 'invalid_output' })?.message;
const brokenJson = '{ "deliverables": ["' + 'unfinished JSON '.repeat(600);

it('completes a plain delegated answer and sends it back to the Session', () => {
  const answer = 'ACP_STUB_COMMAND_DONE';
  return withRecordedCopilotEngine(() => [
    { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: answer }, messageId: 'native-model-answer' } },
    { stopReason: 'end_turn' },
  ])(async engine => {
    const run = await startRun(engine, 'Give a short answer in plain words.', {
      bounded: true, attached: createRunParentSession(engine), delegatedByParent: true,
    });
    try {
      await run.waitForRunTerminal();
      expect(await run.readAppRun()).toMatchObject({ run: { status: 'succeeded' } });
      expect((await run.takeParentWorkerUpdate())?.update).toMatchObject({ result: answer });
    } finally { await run.dispose(); }
  });
});

it('keeps the complete plain Delegate answer in the Run and marks the shorter result for its parent Agent', () => {
  const answer = `${'Walk '.repeat(4_000)}\nLast detail from the Delegate.`;
  return withRecordedCopilotEngine(() => [
    { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: answer }, messageId: 'native-model-answer' } },
    { stopReason: 'end_turn' },
  ])(async engine => {
    const parent = createRunParentSession(engine);
    const run = await startRun(engine, 'Answer in plain words and keep the last detail.', {
      bounded: true, attached: parent, delegatedByParent: true,
    });
    try {
      await run.waitForRunTerminal();
      const response = ExecutionRunGetResponseSchema.parse(await run.readAppRun());
      expect(response.run.status).toBe('succeeded');
      const answerRows = run.readRunTranscriptSources().rows.flatMap(row => row.role === 'agent'
        ? row.content.flatMap(item => item.type === 'text' ? [item.text] : []) : []);
      expect(answerRows.join('')).toContain(answer);
      const update = (await run.takeParentWorkerUpdate())?.update;
      expect(update).toMatchObject({
        truncated: true,
        transcriptPointer: { kind: 'execution_run', runId: response.run.runId },
      });
      expect(update?.result === answer.slice(0, workerDeliverableResultMaxLengthV1())).toBe(true);
      if (!update) throw new Error('The parent Agent did not receive a worker update');
      expect(renderWorkerUpdatePromptBlockV1(update)).toContain('truncated=true');
      const readBack = response.latestToolResult as { truncated?: boolean } | undefined;
      expect(readBack?.truncated).toBe(true);
    } finally { await run.dispose(); }
  });
});

describe('the reason a bounded Copilot Run failed', () => {
  it.each([
    { title: 'redacts and shows a model answer quoting a provider refusal', reply: `${refusal} ${secret}`, reason: `${refusal} ${TRANSCRIPT_SECRET_REDACTED}`,
      code: 'invalid_output', promptCount: 2 },
    { title: 'uses the unreadable-output message for long broken JSON', reply: brokenJson, reason: unreadable,
      code: 'invalid_output', promptCount: 2 },
    { title: 'shows the native failure for an empty answer', reply: '', reason: 'The agent finished without returning an answer.',
      code: 'acp_empty_provider_response', promptCount: 1 },
  ])('$title', async ({ reply, reason, code, promptCount }) => {
    // Replay tagged model text and its successful ACP stop reason.
    await withRecordedCopilotEngine(() => [
      ...(reply ? [{ update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply }, messageId: 'native-model-answer' } }] : []),
      { stopReason: 'end_turn' },
    ])(async engine => {
      vi.stubEnv('HAPPIER_HOME_DIR', engine.cwd);
      reloadConfiguration();
      const unregister = registerTranscriptSecret(secret);
      try {
        const run = await startRun(engine, 'Inspect the workspace and report back.', {
          bounded: true, attached: createRunParentSession(engine),
          delegatedByParent: true,
          ...(reply ? { resultContract: { kind: 'json', schema: { type: 'object' } } } as const : {}),
        });
        try {
          await run.waitForRunTerminal();
          expect(engine.vendor.prompts).toHaveLength(promptCount);

          const rawResponse = await run.readAppRun();
          const response = ExecutionRunGetResponseSchema.parse(rawResponse);
          expect(response.run).toMatchObject({ status: 'failed', error: { code } });
          expect.soft(presentExecutionRunFailure(response.run.error)?.message).toBe(reason);
          expect.soft(presentExecutionRunFailureSummary(response.run.error)?.summary).toBe(reason);
          const marker = run.readRunTranscriptSources().rows.flatMap(row =>
            row.role === 'agent' ? row.content : [])
            .find(item => item.type === 'tool-result' && item.tool_use_id === response.run.callId);
          if (!marker || marker.type !== 'tool-result') throw new Error('The Run did not publish its terminal marker');
          expect.soft(presentExecutionRunResultFailure(marker.content)).toBe(reason);
          const update = (await run.takeParentWorkerUpdate())?.update;
          if (reply === brokenJson) {
            expect.soft(response.run.error?.message ?? '').not.toContain('unfinished JSON');
            expect.soft(JSON.stringify(response.latestToolResult)).not.toContain('unfinished JSON');
          }
          if (reply.includes(secret)) {
            expect.soft(JSON.stringify(rawResponse)).not.toContain(secret);
            expect.soft(update).toMatchObject({
              result: reason, executionRunOutcome: { error: { code: 'invalid_output', message: reason } },
            });
          }
        } finally {
          await run.dispose();
        }
      } finally {
        unregister();
        vi.unstubAllEnvs();
        reloadConfiguration();
      }
    });
  });
});

describe('Copilot terminal provider notices', () => {
  // Copilot 1.0.129 ACP recording copilot-refused and the exhausted 429 probe.
  const retry = 'Info: Request failed due to a transient API error. Retrying...';
  const authentication = 'Error: Authentication failed with provider at http://127.0.0.1:43507/v1 (HTTP 401).\n'
    + '  Check your COPILOT_PROVIDER_API_KEY, COPILOT_PROVIDER_API_KEY_COMMAND, or COPILOT_PROVIDER_BEARER_TOKEN.';
  const throttled = 'Error: Failed to get response from the AI model; retried 5 times (total retry wait time: 56.98 seconds) Last error: 429 Too many requests per minute.';
  // Copilot loopback ACP recordings: copilot-refused-{402,500,529}-session.wire.jsonl.
  // The upstream overload is delivered as HTTP 503. Each notice is a single untagged chunk.
  const modelAnswer = 'Error: this is an ordinary model answer.';
  const failures = [
    { title: 'HTTP 402', text: 'Error: 402 Your credit balance is too low to access the API.', code: 'acp_turn_failed',
      preceding: [] },
    { title: 'HTTP 500', text: 'Error: Failed to get response from the AI model; retried 5 times (total retry wait time: 16.29 seconds) Last error: 500 Internal server error', code: 'acp_turn_failed',
      preceding: [retry, retry, retry, retry, retry] },
    { title: 'HTTP 503', text: 'Error: Failed to get response from the AI model; retried 5 times (total retry wait time: 14.45 seconds) Last error: 503 Overloaded', code: 'acp_turn_failed',
      preceding: [retry, retry, retry, retry, retry] },
  ];
  const chunk = (text: string, messageId?: string) => ({
    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text },
      ...(messageId === undefined ? {} : { messageId }) },
  });

  it.each([
    { title: 'authentication refusal', chunks: [chunk(retry), chunk(retry), chunk(authentication)], kind: 'failed' },
    { title: 'exhausted rate limit', chunks: [chunk(retry), chunk(throttled)], kind: 'failed' },
    { title: 'recovered retry', chunks: [chunk(retry), chunk('SAYBACK.', 'native-model-answer')], kind: 'completed' },
    { title: 'model quoting the refusal', chunks: [chunk(authentication, 'native-model-answer')], kind: 'completed', answer: authentication },
    // Copilot 1.0.129 loopback probe. The successful model reply had a native message ID.
    { title: 'model answer starting with Error:', chunks: [chunk(modelAnswer, 'native-model-answer')], kind: 'completed', answer: modelAnswer },
    ...failures.map(({ title, text, preceding }) => ({
      title, chunks: [...preceding, text].map(line => chunk(line)), kind: 'failed',
    })),
  ])('reports a $title to the Workflow reader', ({ chunks, kind, answer }) =>
    withRecordedCopilotEngine(() => [...chunks, { stopReason: 'end_turn' }])(async engine => {
      const run = await startRun(engine, 'Report what happened.', { workflowRunId: 'workflow-copilot-refusal' });
      try {
        await run.outcome();
        const publicRun = run.readRun()!;
        const input = publicRun.inputTurns!.last!;
        const observation = await observeWorkflowDetachedExecutionRunInput({
          runId: publicRun.runId, localInputId: input.inputIds[0]!, get: run.readRunResponse,
        });
        expect(observation).toMatchObject({ kind });
        if (kind === 'failed') expect(observation).not.toHaveProperty('result');
        if (answer !== undefined) expect(observation).toMatchObject({ result: answer });
      } finally { await run.dispose(); }
    }));

  describe.each([
    { surface: 'Session', open: openSession },
    { surface: 'kept Run', open: (engine: Parameters<typeof startRun>[0], text: string) => startRun(engine, text) },
    { surface: 'one-time Run', open: (engine: Parameters<typeof startRun>[0], text: string) =>
      startRun(engine, text, { bounded: true }) },
  ])('$surface transcript', ({ open }) => {
    it.each([
      { title: 'HTTP 401', text: authentication, preceding: [retry, retry], code: 'provider_endpoint_auth_required' },
      { title: 'exhausted HTTP 429', text: throttled, preceding: [], code: 'provider_endpoint_rate_limited' },
      ...failures,
    ])('stores $title as a single failure outside the answer', ({ text, preceding, code }) =>
      withRecordedCopilotEngine(() => [...[...preceding, text].map(line => chunk(line)), { stopReason: 'end_turn' }])(async engine => {
        const conversation = await open(engine, 'Report what happened.');
        try {
          expect(await conversation.outcome()).toMatchObject({ status: 'failed' });
          const { rows } = conversation.readAppTranscriptSources();
          const textRows = rows.filter(row =>
            row.role === 'agent' && row.content.some(item => item.type === 'text'));
          expect(textRows.filter(row => !readRuntimeIssueMessageMeta(row.meta))).toEqual([]);
          if ('readAppRun' in conversation) {
            const response = await conversation.readAppRun();
            expect(response).toMatchObject({ run: { inputTurns: { last: {
              state: 'failed', error: { runtimeIssueV1: { code } },
            } } } });
            expect(response).not.toHaveProperty('run.inputTurns.last.result');
          } else {
            const notices = textRows.flatMap(row => readRuntimeIssueMessageMeta(row.meta) ?? []);
            expect(notices).toEqual([expect.objectContaining({ code })]);
            if (code === 'acp_turn_failed') {
              const diagnosticTexts = textRows.flatMap(row =>
                row.role === 'agent' ? row.content.flatMap(item => item.type === 'text' ? [item.text] : []) : []);
              expect(diagnosticTexts.filter(line => line.includes(text))).toHaveLength(1);
            }
          }
        } finally { await conversation.dispose(); }
      }));
  });

  describe('after a truncated model stream', () => {
    // Copilot 1.0.129 tags each attempt and leaves the retry and EOF notices untagged.
    const partial = 'Walk29 retained partial';
    const interrupted = 'Info: Response was interrupted due to a server error. Retrying...';
    const reason = 'unexpected EOF during chunk size line';
    const eof = 'Error: Failed to get response from the AI model; retried 5 times (total retry wait time: 5.00 seconds) Last error: Failed native model HTTP request: error decoding response body: error reading a body from connection: unexpected EOF during chunk size line';
    const attempts = Array.from({ length: 5 }, (_, i) => [chunk(partial, `attempt-${i}`), chunk(interrupted)]).flat();

    const surfaces = [
      { surface: 'Session', open: openSession },
      { surface: 'kept Run', open: (engine: Parameters<typeof startRun>[0], text: string) => startRun(engine, text) },
    ];
    const answerText = (conversation: Awaited<ReturnType<typeof openSession>>) =>
      conversation.readAppTranscriptSources().rows.flatMap(row =>
        row.role === 'agent' && !readRuntimeIssueMessageMeta(row.meta)
          ? row.content.flatMap(item => item.type === 'text' ? [item.text] : []) : []).join('');

    it.each([
      ...surfaces.map(surface => ({ ...surface, workflow: false })),
      { surface: 'Workflow step', open: (engine: Parameters<typeof startRun>[0], text: string) =>
        startRun(engine, text, { bounded: true, workflowRunId: 'workflow-copilot-eof' }), workflow: true },
    ])('keeps the partial answer and reports the EOF in a $surface', ({ open, workflow }) =>
      withRecordedCopilotEngine(() => [...attempts, chunk(partial, 'attempt-5'), chunk(eof), { stopReason: 'end_turn' }])(async engine => {
        const conversation = await open(engine, 'Report what happened.');
        try {
          expect(await conversation.outcome()).toMatchObject({ status: 'failed' });
          if ('readAppRun' in conversation) {
            const response = await conversation.readAppRun();
            expect(response).toMatchObject({ run: { inputTurns: { last: {
              state: 'failed', error: { code: 'acp_turn_failed', message: expect.stringContaining(reason) },
              result: { kind: 'text', value: partial },
            } } } });
            expect(response).not.toHaveProperty('run.inputTurns.last.result.value', expect.stringContaining(reason));
            if (workflow) {
              const run = conversation.readRun()!;
              const observation = await observeWorkflowDetachedExecutionRunInput({
                runId: run.runId, localInputId: run.inputTurns!.last!.inputIds[0]!, get: conversation.readRunResponse,
              });
              expect(observation).toMatchObject({ kind: 'failed', code: 'acp_turn_failed', message: expect.stringContaining(reason) });
              expect(observation).not.toHaveProperty('result');
            }
          } else {
            expect(answerText(conversation)).toBe(partial);
            const issues = conversation.readAppTranscriptSources().rows.flatMap(row =>
              row.role === 'agent' && readRuntimeIssueMessageMeta(row.meta)
                ? row.content.flatMap(item => item.type === 'text' ? [item.text] : []) : []);
            expect(issues.filter(line => line.includes(reason))).toHaveLength(1);
          }
        } finally { await conversation.dispose(); }
      }));

    const recoveryAnswer = 'Walk29 whole answer after recovery.';
    const withRecoveredAnswer = withRecordedCopilotEngine(() => [
      ...attempts.slice(0, 2),
      chunk('Walk29 whole ', 'recovered'), chunk('answer after recovery.', 'recovered'),
      { stopReason: 'end_turn' },
    ]);

    it('keeps only the recovered answer in a Session', () => withRecoveredAnswer(async engine => {
      const session = await openSession(engine, 'Report what happened.');
      try {
        expect(await session.outcome()).toMatchObject({ status: 'completed' });
        expect(answerText(session)).toBe(recoveryAnswer);
      } finally { await session.dispose(); }
    }));

    it('keeps the submitted prompt and only the recovered answer in a kept Run', () => withRecoveredAnswer(async engine => {
      const prompt = 'Report what happened.';
      const run = await startRun(engine, prompt, { provedStarter: true });
      try {
        expect(await run.outcome()).toMatchObject({ status: 'completed' });
        // A kept Run settles its result before its transcript row is stored.
        const response = await vi.waitFor(async () => {
          const read = ExecutionRunGetResponseSchema.parse(await run.readAppTranscript());
          expect(read.transcript?.messages.some(row => row.messageRole === 'agent')).toBe(true);
          return read;
        });
        expect(response).toMatchObject({ run: { inputTurns: { last: {
          state: 'completed', result: { kind: 'text', value: recoveryAnswer },
        } } } });
        expect(response.transcript?.messages).toMatchObject([
          { seq: 1, messageRole: 'user', content: { t: 'plain', v: {
            role: 'user', content: { type: 'text', text: prompt },
          } } },
          { seq: 2, messageRole: 'agent', content: { t: 'plain', v: {
            role: 'agent', content: { type: 'acp', data: { type: 'message', message: recoveryAnswer } },
          } } },
        ]);
      } finally { await run.dispose(); }
    }));

    it('streams the draft and keeps it when stopped before the replacement arrives', () =>
      withRecordedCopilotEngine(() => attempts.slice(0, 2))(async engine => {
        const conversation = await openSession(engine, 'Report what happened.');
        try {
          await vi.waitFor(() => {
            expect(answerText(conversation)).toBe(partial);
            expect(conversation.shown()).toContain(interrupted);
          });
          expect(conversation.working).toBe(true);
          await conversation.stop();
          expect(await conversation.outcome()).toMatchObject({ status: 'cancelled' });
          expect(answerText(conversation)).toBe(partial);
        } finally { await conversation.dispose(); }
      }));

    it('keeps tagged model text that quotes the retry notice', () =>
      withRecordedCopilotEngine(() => [
        chunk(interrupted, 'quoted-retry'), chunk(' The text above is a quote.', 'follow-up'),
        { stopReason: 'end_turn' },
      ])(async engine => {
        const conversation = await openSession(engine, 'Quote the notice.');
        try {
          expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
          expect(answerText(conversation)).toBe(interrupted + ' The text above is a quote.');
        } finally { await conversation.dispose(); }
      }));
  });

  const estimate = 'Warning: No token count multiplier is known for Anthropic model "example-model". Token estimates will use the 1.0 fallback.';
  const quoted = `${estimate} That is what it printed.`;

  it.each([
    { title: 'its own warning before the answer', chunks: [chunk(estimate), chunk('SLATE', 'native-model-answer')], answer: 'SLATE' },
    { title: 'a recovered retry', chunks: [chunk(retry), chunk('SLATE', 'native-model-answer')], answer: 'SLATE' },
    { title: 'an answer that quotes the warning', chunks: [chunk(quoted, 'native-model-answer')], answer: quoted },
  ])('returns only the answer of a Run after $title', ({ chunks, answer }) =>
    withRecordedCopilotEngine(() => [...chunks, { stopReason: 'end_turn' }])(async engine => {
      const run = await startRun(engine, 'Name the stone.', { workflowRunId: 'workflow-copilot-notice' });
      try {
        await run.outcome();
        const publicRun = run.readRun()!;
        const observation = await observeWorkflowDetachedExecutionRunInput({
          runId: publicRun.runId, localInputId: publicRun.inputTurns!.last!.inputIds[0]!, get: run.readRunResponse,
        });
        expect(observation).toMatchObject({ kind: 'completed', result: answer });
      } finally { await run.dispose(); }
    }));

  it('keeps the warning beside the answer in a Session', () =>
    withRecordedCopilotEngine(() => [chunk(estimate), chunk('SLATE', 'native-model-answer'), { stopReason: 'end_turn' }])(async engine => {
      const conversation = await openSession(engine, 'Name the stone.');
      try {
        expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
        const texts = conversation.readTranscriptSources().rows.flatMap(row =>
          row.role === 'agent' ? row.content.flatMap(item => item.type === 'text' ? [item.text] : []) : []);
        expect(texts).toContain('SLATE');
        expect(conversation.shown()).toContain(JSON.stringify(estimate).slice(1, -1));
      } finally { await conversation.dispose(); }
    }));
});
