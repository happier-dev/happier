import { describe, expect, it } from 'vitest';
import { AutomationRunCauseSchema } from '@happier-dev/protocol';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from './workflowCoordinator.testkit';

const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } as const;

describe('coordinator session-attention settlement (D3-C1 / D3-R003)', () => {
  it('settles human-first stale response (permission_request_not_found) as skipped/stale and finish(abstain) as skipped/abstain', async () => {
    const attentionCause = AutomationRunCauseSchema.parse({
      kind: 'trigger',
      triggerId: 'trig-att-1',
      triggerRevision: 1,
      triggerKind: 'sessionLifecycle',
      occurrenceKey: 'A'.repeat(43),
      occurredAt: 1000,
      evidence: {
        event: 'userActionRequired',
        sourceSessionId: 'sess-1',
        sourceTurnId: 'turn-1',
        requestId: 'req-1',
        requestKind: 'user_action',
        attentionKind: 'decision',
        policy: { kind: 'everyMatch' },
      },
    });
    const capturedInputs: unknown[] = [];
    const staleStore = createInMemoryWorkflowCoordinatorStore();
    const staleCoordinator = createTestWorkflowCoordinator({
      store: staleStore,
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' },
      }),
      executeStep: async () => ({ kind: 'completed', result: 'ok' }),
      action: {
        buildContext: async (ctx) => ({
          surface: 'agent',
          authority: 'account_automation',
          workflowRunId: ctx.runId,
          workflowAuthorization: ctx.authorization,
        } as never),
        observeRun: async () => { throw new Error('unused'); },
        executor: {
          prepare: async (actionId: string, input: unknown) => {
            capturedInputs.push({ actionId, input });
            return {
              kind: 'ready' as const,
              invocation: {
                run: async () => ({
                  ok: false as const,
                  errorCode: 'permission_request_not_found',
                  error: 'Request already resolved by human',
                }),
              },
            };
          },
        } as never,
      },
    });

    const staleOutcome = await staleCoordinator.run({
      runId: 'd3-r003-stale-run',
      inputs: { sourceSessionId: 'sess-1', requestId: 'req-1', sourceTurnId: 'turn-1' },
      automationCause: attentionCause,
      definition: {
        version: 1,
        inputs: [
          { name: 'sourceSessionId', valueType: 'string', required: true },
          { name: 'requestId', valueType: 'string', required: true },
          { name: 'sourceTurnId', valueType: 'string', required: false },
        ],
        defaults: { agentTarget },
        blocks: [
          {
            kind: 'action',
            id: 'submit-answer',
            actionId: 'session.user_action.answer',
            input: {
              sessionId: { kind: 'input', name: 'sourceSessionId' },
              requestId: { kind: 'input', name: 'requestId' },
              turnId: { kind: 'input', name: 'sourceTurnId' },
              answers: { kind: 'literal', value: [{ question: 'Continue?', values: ['Yes'] }] },
            },
          },
        ],
      },
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });

    expect(capturedInputs).toEqual([{
      actionId: 'session.user_action.answer',
      input: {
        sessionId: 'sess-1',
        requestId: 'req-1',
        turnId: 'turn-1',
        answers: [{ question: 'Continue?', values: ['Yes'] }],
      },
    }]);
    expect(staleOutcome).toMatchObject({
      state: 'skipped',
      reason: 'stale',
      skippedReason: 'stale',
    });

    const abstainStore = createInMemoryWorkflowCoordinatorStore();
    const abstainCoordinator = createTestWorkflowCoordinator({
      store: abstainStore,
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' },
      }),
      executeStep: async () => ({ kind: 'completed', result: 'ok' }),
    });

    const abstainOutcome = await abstainCoordinator.run({
      runId: 'd3-r003-abstain-run',
      inputs: {},
      automationCause: attentionCause,
      definition: {
        version: 1,
        inputs: [],
        defaults: { agentTarget },
        blocks: [
          {
            kind: 'finish',
            id: 'finish-abstain',
            outcome: 'abstain',
            summary: { kind: 'literal', value: 'Needs human review' },
          },
        ],
      },
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });

    expect(abstainOutcome).toMatchObject({
      state: 'skipped',
      reason: 'abstain',
      skippedReason: 'abstain',
      skippedSummary: 'Needs human review',
    });
  });
});
