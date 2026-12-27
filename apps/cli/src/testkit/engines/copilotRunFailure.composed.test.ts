import { describe, expect, it, vi } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import { registerTranscriptSecret, TRANSCRIPT_SECRET_REDACTED } from '@/api/session/client/transport/transcriptSecretRedaction';

import {
  presentExecutionRunFailure,
  presentExecutionRunFailureSummary,
  presentExecutionRunResultFailure,
} from '../../../../ui/sources/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { withRecordedCopilotEngine } from './acp';
import { createRunParentSession, startRun } from './host';

const refusal = 'Error: Could not connect to local model provider at http://127.0.0.1:48862/v1. Check that the service is running and the port is correct.';
const secret = 'fixture-provider-credential';
const unreadable = presentExecutionRunFailure({ code: 'invalid_output' })?.message;
const brokenJson = '{ "deliverables": ["' + 'unfinished JSON '.repeat(600);

describe('the reason a bounded Copilot Run failed', () => {
  it.each([
    { title: 'redacts and shows a provider refusal', reply: `${refusal} ${secret}`, reason: `${refusal} ${TRANSCRIPT_SECRET_REDACTED}` },
    { title: 'uses the unreadable-output message for long broken JSON', reply: brokenJson, reason: unreadable },
    { title: 'uses the unreadable-output message for an empty answer', reply: '', reason: unreadable },
  ])('$title', async ({ reply, reason }) => {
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
          delegatedByParent: true, notifyParentOnCompletion: false,
        });
        try {
          await run.waitForRunTerminal();
          expect(engine.vendor.prompts).toHaveLength(2);

          const response = await run.readAppRun();
          if (!('run' in response)) throw new Error(JSON.stringify(response));
          expect(response.run).toMatchObject({ status: 'failed', error: { code: 'invalid_output' } });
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
