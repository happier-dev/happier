import { harness } from './builtins.composed.testkit';
import { describe, expect, it, vi } from 'vitest';
import { type ActionExecutorDeps } from '@happier-dev/protocol';
import { getWorkflowStarterExamplesV1 } from '@happier-dev/protocol/workflows';


const socket = vi.hoisted(() => ({ io: vi.fn() }));

vi.mock('socket.io-client', () => ({ io: socket.io }));


describe('built-ins through accepted materialization and native leaf adapters', () => {
  it.each(['bug', 'question', 'request'] as const)('preserves the original issue in the %s response after classification', async kind => {
    const issue = 'Write exactly FIXED_224 to the scoped issue file; preserve this instruction verbatim.';
    const h = harness({ agentResult: { kind, summary: 'A deliberately lossy summary' } });
    const definition = getWorkflowStarterExamplesV1().find(example => example.key === 'triage-an-issue')!.definition;
    await h.run(definition, { issue }, false);
    const response = h.store.list().find(row => row.blockId === (kind === 'bug' ? 'fix' : 'reply'));
    expect(response?.input?.input).toContain(issue);
    expect(response?.input?.input).toContainEqual({ kind, summary: 'A deliberately lossy summary' });
  });
  it('leaves a pending question with its person when starting the triage Workflow by hand', async () => {
    const submit = vi.fn<NonNullable<ActionExecutorDeps['sessionUserActionAnswer']>>().mockResolvedValue({ ok: true });
    const h = harness({
      triggeringPendingRequest: { requestId: 'native-question', kind: 'user_action', tool: 'question',
        arguments: { questions: [{ id: 'choice', question: 'Continue?', options: [{ id: 'yes', label: 'Yes' }] }] } },
      sessionUserActionAnswer: submit,
    });
    const { definition } = getWorkflowStarterExamplesV1().find(example => example.key === 'triage-session-questions')!;
    const outcome = await h.run(definition, { sourceSessionId: 'origin' });
    expect(outcome).toMatchObject({ state: 'skipped', skippedReason: 'no_work', skippedSummary: 'no_triggering_question' });
    expect(submit).not.toHaveBeenCalled();
  });
});
