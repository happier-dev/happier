import type { AgentSessionProviderBinding } from '@happier-dev/plugin-sdk/agents/runtime';
import { describe, expect, it } from 'vitest';

import { observeWorkflowDetachedExecutionRunInput } from '@/daemon/workflows/stepExecution';
import { presentSessionRuntimeIssue } from '../../../../ui/sources/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { readRuntimeIssueMessageMeta } from '../../../../ui/sources/components/sessions/transcript/events/runtimeIssueMessage';
import { withRecordedCopilotEngine } from './acp';
import { openSession, startRun } from './host';
import type { SimulatedEngine } from './types';

const authentication = 'Error: Authentication failed with provider at http://127.0.0.1:43507/v1 (HTTP 401).\n'
  + '  Check your COPILOT_PROVIDER_API_KEY, COPILOT_PROVIDER_API_KEY_COMMAND, or COPILOT_PROVIDER_BEARER_TOKEN.';
const withRefusal = withRecordedCopilotEngine(() => [
  { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: authentication } } },
  { stopReason: 'end_turn' },
]);

function withAdmittedProvider(engine: SimulatedEngine): SimulatedEngine {
  const sessions = engine.runtime.sessions;
  if (!sessions) throw new Error('The Copilot runtime must open Sessions and Runs');
  const providerBinding = {
    connectionId: 'pc_my_provider',
    upstream: { protocol: 'openai-chat', normalizedUrl: 'http://127.0.0.1:43507/v1', credential: 'apiKey' },
    model: { id: engine.model, name: engine.model },
    materialization: { v: 1, kind: 'spawnEnv' },
  } satisfies AgentSessionProviderBinding;
  return { ...engine, runtime: { ...engine.runtime, sessions: { ...sessions, open: new Proxy(sessions.open, {
    // The test double supplies the admitted launch input from the Provider materialization boundary.
    apply(open, receiver, [request, context]) {
      return Reflect.apply(open, receiver, [{ ...request, providerBinding }, context]);
    },
  }) } } };
}

describe('Copilot 401 recovery', () => {
  it.each([
    { title: 'the chosen Provider', bind: withAdmittedProvider, code: 'provider_endpoint_unauthorized', summary: 'API key rejected' },
    { title: 'the Copilot account', bind: (engine: SimulatedEngine) => engine, code: 'provider_endpoint_auth_required', summary: 'Sign in to GitHub Copilot' },
  ])('names the refused credential for $title in a Session', ({ bind, code, summary }) =>
    withRefusal(async engine => {
      const session = await openSession(bind(engine), 'Reply briefly.');
      try {
        expect(await session.outcome()).toMatchObject({ status: 'failed' });
        const notice = session.readAppTranscriptSources().rows.map(row => readRuntimeIssueMessageMeta(row.meta)).find(Boolean);
        expect(notice?.code).toBe(code);
        const presentation = presentSessionRuntimeIssue(notice);
        expect(code === 'provider_endpoint_unauthorized' ? presentation.transcriptSummary : presentation.summary).toContain(summary);
      } finally { await session.dispose(); }
    }));

  it('carries Provider credential rejection to the Workflow failure reader', () =>
    withRefusal(async engine => {
      const run = await startRun(withAdmittedProvider(engine), 'Reply briefly.', { workflowRunId: 'workflow-copilot-provider-refusal' });
      try {
        expect(await run.outcome()).toMatchObject({ status: 'failed' });
        const publicRun = run.readRun()!;
        const result = await observeWorkflowDetachedExecutionRunInput({
          runId: publicRun.runId, localInputId: publicRun.inputTurns!.last!.inputIds[0]!, get: run.readRunResponse,
        });
        expect(result).toMatchObject({
          kind: 'failed', code: 'provider_endpoint_unauthorized',
          runtimeIssueV1: { code: 'provider_endpoint_unauthorized' },
        });
        if (result.kind !== 'failed') throw new Error('The Workflow reader did not report failure');
        expect(presentSessionRuntimeIssue(result.runtimeIssueV1).summary).toContain('API key rejected');
      } finally { await run.dispose(); }
    }));
});
