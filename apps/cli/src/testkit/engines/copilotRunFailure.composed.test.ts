import { describe, expect, it, vi } from 'vitest';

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

describe('the reason a bounded Copilot Run failed', () => {
  it.each([
    { title: 'redacts and shows a provider refusal', reply: `${refusal} ${secret}`, reason: `${refusal} ${TRANSCRIPT_SECRET_REDACTED}`,
      code: 'invalid_output', promptCount: 2 },
    { title: 'uses the unreadable-output message for long broken JSON', reply: brokenJson, reason: unreadable,
      code: 'invalid_output', promptCount: 2 },
    { title: 'shows the native failure for an empty answer', reply: '', reason: 'The agent finished without returning an answer.',
      code: 'acp_empty_provider_response', promptCount: 1 },
  ])('$title', async ({ reply, reason, code, promptCount }) => {
    // The local peer emits only the recorded answer and its successful ACP stop reason.
    await withRecordedCopilotEngine(() => [
      ...(reply ? [{ update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } } }] : []),
      { stopReason: 'end_turn' },
    ])(async engine => {
      vi.stubEnv('HAPPIER_HOME_DIR', engine.cwd);
      reloadConfiguration();
      const unregister = registerTranscriptSecret(secret);
      try {
        const run = await startRun(engine, 'Inspect the workspace and report back.', {
          bounded: true, attached: createRunParentSession(engine),
          delegatedByParent: true,
        });
        try {
          await run.waitForRunTerminal();
          expect(engine.vendor.prompts).toHaveLength(promptCount);

          const response = await run.readAppRun();
          if (!('run' in response)) throw new Error(JSON.stringify(response));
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
            expect.soft(JSON.stringify(response)).not.toContain(secret);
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
  const chunk = (text: string, messageId?: string) => ({
    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text },
      ...(messageId === undefined ? {} : { messageId }) },
  });

  it.each([
    { title: 'authentication refusal', chunks: [chunk(retry), chunk(retry), chunk(authentication)], kind: 'failed' },
    { title: 'exhausted rate limit', chunks: [chunk(retry), chunk(throttled)], kind: 'failed' },
    { title: 'recovered retry', chunks: [chunk(retry), chunk('SAYBACK.', 'native-model-answer')], kind: 'completed' },
    { title: 'model quoting the refusal', chunks: [chunk(authentication, 'native-model-answer')], kind: 'completed', answer: authentication },
    { title: 'ordinary text without a message id', chunks: [chunk('Error: a typo in the example.')], kind: 'completed' },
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
      { title: 'HTTP 401', text: authentication, code: 'provider_endpoint_auth_required' },
      { title: 'exhausted HTTP 429', text: throttled, code: 'provider_endpoint_rate_limited' },
    ])('stores $title as a single failure outside the answer', ({ text, code }) =>
      withRecordedCopilotEngine(() => [chunk(retry), chunk(retry), chunk(text), { stopReason: 'end_turn' }])(async engine => {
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
          }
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
