import { describe, expect, it } from 'vitest';
import { isAcceptedCommandExitCodeV1 } from '@happier-dev/protocol/workflows/stepActionsV1';
import { runWorkflowCodeStep } from '@/codeMode/runWorkflowCodeStep';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from './workflowCoordinator.testkit';
import {
  checkSessionAttentionRequestCurrentnessV1,
  planSessionAttentionResolutionV1,
} from './sessionAttentionResolution';

const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } as const;

describe('PLAN-D1 Daemon Coordinator Composed Wiring (finish(no_work), code step, successExitCodes, sessionAttentionResolution)', () => {
  it('accepts command exit code 1 only when successExitCodes opts in', () => {
    expect(isAcceptedCommandExitCodeV1(0)).toBe(true);
    expect(isAcceptedCommandExitCodeV1(1)).toBe(false);
    expect(isAcceptedCommandExitCodeV1(1, [0, 1])).toBe(true);
    expect(isAcceptedCommandExitCodeV1(2, [0, 1])).toBe(false);
  });

  it('refuses kind: code on shared_server placement with a typed refusal', async () => {
    const result = await runWorkflowCodeStep({
      code: 'return { outcome: "no_work" };',
      placement: 'shared_server',
      connection: {
        search: async () => ({ tools: [] }),
        describe: async () => ({}),
        call: async () => ({ ok: true, result: null }),
      },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errorCode).toBe('code_step_shared_server_unsupported');
    }
  });

  it('settles stale session attention requests as skipped/stale and abstained decisions as skipped/abstain', () => {
    const stale = checkSessionAttentionRequestCurrentnessV1({
      requestId: 'req-1',
      sourceTurnId: 'turn-1',
      pendingRequests: [{ requestId: 'req-other', turnId: 'turn-2' }],
    });
    expect(stale).toEqual({
      current: false,
      settlement: { state: 'skipped', reason: 'stale', leaveRequestOpen: false },
    });

    const abstained = planSessionAttentionResolutionV1({
      stepOutcome: { kind: 'decision', decision: { decision: 'abstain', reason: 'Needs human review' } },
      requestKind: 'permission',
      attentionKind: 'permission',
      requesterAccountId: 'acct-1',
      sessionOwnerAccountId: 'acct-1',
      approvalProfile: null,
    });
    expect(abstained).toEqual({
      kind: 'settle',
      settlement: {
        state: 'skipped',
        reason: 'abstain',
        leaveRequestOpen: true,
        detail: 'Needs human review',
      },
    });
  });

  it('D1-01: executes a kind: code block through the canonical store.ensureIntent owner and feeds downstream steps', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const receivedInputs: unknown[] = [];
    const coordinator = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' },
      }),
      executeStep: async (params) => {
        receivedInputs.push(params.input.values);
        await params.beforeInputAdmission();
        return { kind: 'completed', result: 'investigated' };
      },
    });

    const outcome = await coordinator.run({
      runId: 'd1-01-code-step-run',
      inputs: { repo: 'happier' },
      definition: {
        version: 1,
        inputs: [{ name: 'repo', valueType: 'string', required: true }],
        defaults: { agentTarget },
        blocks: [
          {
            kind: 'code',
            id: 'check',
            name: 'Inspect repo input',
            code: 'return { outcome: "continue", summary: "Repo " + String(input), detail: String(input) };',
            timeoutMs: 10_000,
            input: [{ kind: 'input', name: 'repo' }],
            output: {
              kind: 'json',
              schema: {
                type: 'object',
                required: ['outcome', 'summary', 'detail'],
                additionalProperties: false,
                properties: {
                  outcome: { type: 'string' },
                  summary: { type: 'string' },
                  detail: { type: 'string' },
                },
              },
            },
          },
          {
            kind: 'step',
            id: 'follow-up',
            document: { text: 'Inspect the finding.', references: [], attachments: [] },
            input: [{ kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: ['summary'] }],
            result: { kind: 'text' },
            execution: { conversation: { kind: 'fresh' } },
          },
        ],
        finalOutput: { kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: [] },
      },
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });

    expect(outcome.state).toBe('succeeded');
    expect(receivedInputs).toEqual([['Repo happier']]);
    if (outcome.state === 'succeeded') {
      expect(outcome.finalOutput).toEqual({ outcome: 'continue', summary: 'Repo happier', detail: 'happier' });
    }
  });

  it('D1-03: persists finish(no_work) disposition and summary so a worker restart replays no_work instead of running subsequent steps', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const executedSteps: string[] = [];
    const definition = {
      version: 1 as const,
      inputs: [],
      defaults: { agentTarget },
      blocks: [
        {
          kind: 'code' as const,
          id: 'check',
          name: 'Check status',
          code: 'return { outcome: "no_work", summary: "All checks green" };',
          timeoutMs: 10_000,
          input: [],
        },
        {
          kind: 'finish' as const,
          id: 'done-quiet',
          name: 'Nothing to do',
          outcome: 'no_work' as const,
          summary: { kind: 'result' as const, producer: { blockId: 'check', scope: { kind: 'current' as const } }, path: ['summary'] },
        },
        {
          kind: 'step' as const,
          id: 'should-not-run',
          document: { text: 'Must never execute after finish(no_work).', references: [], attachments: [] },
          input: [],
          result: { kind: 'text' as const },
          execution: { conversation: { kind: 'fresh' as const } },
        },
      ],
    };

    const firstWorker = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' },
      }),
      executeStep: async (params) => {
        executedSteps.push(params.step.id);
        await params.beforeInputAdmission();
        return { kind: 'completed', result: 'unexpected' };
      },
    });

    const firstOutcome = await firstWorker.run({
      runId: 'd1-03-finish-restart-run',
      inputs: {},
      definition,
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });
    expect(firstOutcome).toMatchObject({
      state: 'skipped',
      skippedReason: 'no_work',
      skippedSummary: 'All checks green',
    });
    expect(executedSteps).toEqual([]);

    // Simulate a worker restart before final run settlement: replay against the same durable store.
    const secondWorker = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' },
      }),
      executeStep: async (params) => {
        executedSteps.push(params.step.id);
        await params.beforeInputAdmission();
        return { kind: 'completed', result: 'unexpected' };
      },
    });

    const replayedOutcome = await secondWorker.run({
      runId: 'd1-03-finish-restart-run',
      inputs: {},
      definition,
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });
    expect(replayedOutcome).toMatchObject({
      state: 'skipped',
      skippedReason: 'no_work',
      skippedSummary: 'All checks green',
    });
    expect(executedSteps).toEqual([]);
  });
});
