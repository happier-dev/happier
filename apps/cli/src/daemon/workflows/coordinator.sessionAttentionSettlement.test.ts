import { describe, expect, it } from 'vitest';
import {
  ApprovalProfileV1Schema,
  AutomationRunCauseSchema,
  createActionExecutor,
  projectSessionSummaryV1,
} from '@happier-dev/protocol';
import { WORKFLOW_STARTER_EXAMPLES_V1 } from '@happier-dev/protocol/workflows/builtins/examples';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from './workflowCoordinator.testkit';
import { buildWorkflowActionContext } from './workflowActionContext';

const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } as const;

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

describe('coordinator session-attention settlement (D3-C1 / D3-R003)', () => {
  it.each(['req-1', 'unrelated-request'])('FD3-1: settles a human-first response only for the triggering question (%s)', async (requestId) => {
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
      inputs: { sourceSessionId: 'sess-1', requestId, sourceTurnId: 'turn-1' },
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
        requestId,
        turnId: 'turn-1',
        answers: [{ question: 'Continue?', values: ['Yes'] }],
      },
    }]);
    expect(staleOutcome).toMatchObject(requestId === 'req-1'
      ? { state: 'skipped', reason: 'stale', skippedReason: 'stale' }
      : { state: 'interrupted', reason: 'permission_request_not_found' });
  });

  it('FD3-2: settles a classifier abstention without answering', async () => {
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

  it('W4: pre-classifier currentness check settles resolved or missing-turnId asks as skipped/stale with zero classifier turns', async () => {
    const triage = WORKFLOW_STARTER_EXAMPLES_V1.find((ex) => ex.key === 'triage-session-questions');
    expect(triage).toBeDefined();

    const attentionCause = AutomationRunCauseSchema.parse({
      kind: 'trigger',
      triggerId: 'trig-att-w4',
      triggerRevision: 1,
      triggerKind: 'sessionLifecycle',
        occurrenceKey: 'A'.repeat(43),
        occurredAt: 2000,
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

    for (const scenario of [
      { name: 'human-resolved', pendingRequests: [] },
      { name: 'missing-turnId', pendingRequests: [{ requestId: 'req-1', kind: 'user_action', tool: 'AskUserQuestion' }] },
      { name: 'mismatched-turnId', pendingRequests: [{ requestId: 'req-1', turnId: 'turn-2', kind: 'user_action', tool: 'AskUserQuestion' }] },
    ]) {
      let classifierCalls = 0;
      const store = createInMemoryWorkflowCoordinatorStore();
      const coordinator = createTestWorkflowCoordinator({
        store,
        resolveWorkspace: async () => ({
          ok: true,
          workspace: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' },
        }),
        executeStep: async () => {
          classifierCalls += 1;
          return { kind: 'completed', result: { disposition: 'abstain', reason: 'must not run' } };
        },
        action: {
          buildContext: async (ctx) => ({
            surface: 'agent',
            authority: 'account_automation',
            workflowRunId: ctx.runId,
            workflowAuthorization: ctx.authorization,
          } as never),
          observeRun: async () => { throw new Error('unused'); },
          executor: {
            prepare: async (actionId: string) => {
              if (actionId === 'session.status.get') {
                return {
                  kind: 'ready' as const,
                  invocation: {
                    run: async () => ({
                      ok: true as const,
                      result: {
                        session: projectSessionSummaryV1({
                          row: {
                            id: 'sess-1',
                            active: true,
                            activeAt: 2000,
                            createdAt: 1000,
                            updatedAt: 2000,
                          },
                          metadata: null,
                          encryption: null,
                        }),
                        pendingRequests: scenario.pendingRequests,
                      },
                    }),
                  },
                };
              }
              return {
                kind: 'ready' as const,
                invocation: { run: async () => ({ ok: true as const, result: null }) },
              };
            },
          } as never,
        },
      });

      const triageDefinition = {
        ...triage!.definition,
        defaults: { ...triage!.definition.defaults, agentTarget },
        blocks: triage!.definition.blocks.map((block) =>
          block.kind === 'if' && block.id === 'gate' && block.otherwise
            ? {
                ...block,
                otherwise: block.otherwise.map((inner) =>
                  inner.kind === 'step' && inner.id === 'triage'
                    ? { ...inner, execution: { ...inner.execution, roleId: undefined, agentTarget } }
                    : inner,
                ),
              }
            : block,
        ),
      };
      const runInput = {
        runId: `w4-precheck-${scenario.name}`,
        inputs: { sourceSessionId: 'sess-1', requestId: 'req-1', sourceTurnId: 'turn-1' },
        automationCause: attentionCause,
        definition: triageDefinition,
        executionTarget: { kind: 'session' as const },
        authorization: { admittedPermissionCeiling: 'default' as const, principal: { kind: 'host' as const } },
      };
      const outcome = await coordinator.run(runInput);
      expect(store.readCurrent({ runId: runInput.runId, blockId: 'status', scope: [], memberOrdinal: '0' })).toMatchObject({
        lifecycle: 'skipped', reason: 'stale',
      });
      expect(await coordinator.run(runInput)).toEqual(outcome);

      expect(classifierCalls, scenario.name).toBe(0);
      expect(outcome, `${scenario.name}: ${JSON.stringify(outcome)}`).toMatchObject({
        state: 'skipped',
        reason: 'stale',
        skippedReason: 'stale',
      });
    }

    // Unopenable / unavailable session status (pendingRequests: null) must settle as
    // skipped/source_unavailable (never coerced to empty list -> false stale).
    let unavailableClassifierCalls = 0;
    const unavailableStore = createInMemoryWorkflowCoordinatorStore();
    const unavailableCoordinator = createTestWorkflowCoordinator({
      store: unavailableStore,
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' },
      }),
      executeStep: async () => {
        unavailableClassifierCalls += 1;
        return { kind: 'completed', result: { disposition: 'abstain', reason: 'must not run' } };
      },
      action: {
        buildContext: async (ctx) => ({
          surface: 'agent',
          authority: 'account_automation',
          workflowRunId: ctx.runId,
          workflowAuthorization: ctx.authorization,
        } as never),
        observeRun: async () => { throw new Error('unused'); },
        executor: {
          prepare: async (actionId: string) => {
            if (actionId === 'session.status.get') {
              return {
                kind: 'ready' as const,
                invocation: {
                  run: async () => ({
                    ok: true as const,
                    result: {
                      session: projectSessionSummaryV1({
                        row: {
                          id: 'sess-1',
                          active: true,
                          activeAt: 2000,
                          createdAt: 1000,
                          updatedAt: 2000,
                        },
                        metadata: null,
                        encryption: null,
                      }),
                      pendingRequests: null,
                    },
                  }),
                },
              };
            }
            return {
              kind: 'ready' as const,
              invocation: { run: async () => ({ ok: true as const, result: null }) },
            };
          },
        } as never,
      },
    });
    const unavailableDefinition = {
      ...triage!.definition,
      defaults: { ...triage!.definition.defaults, agentTarget },
      blocks: triage!.definition.blocks.map((block) =>
        block.kind === 'if' && block.id === 'gate' && block.otherwise
          ? {
              ...block,
              otherwise: block.otherwise.map((inner) =>
                inner.kind === 'step' && inner.id === 'triage'
                  ? { ...inner, execution: { ...inner.execution, roleId: undefined, agentTarget } }
                  : inner,
              ),
            }
          : block,
      ),
    };
    const unavailableOutcome = await unavailableCoordinator.run({
      runId: 'w4-precheck-unavailable',
      inputs: { sourceSessionId: 'sess-1', requestId: 'req-1', sourceTurnId: 'turn-1' },
      automationCause: attentionCause,
      definition: unavailableDefinition,
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });
    expect(unavailableClassifierCalls).toBe(0);
    expect(unavailableOutcome).toMatchObject({
      state: 'skipped',
      reason: 'source_unavailable',
      skippedReason: 'source_unavailable',
    });
  });

  it('W4: buildWorkflowActionContext sources sessionAttentionProjectId from source Session cause, never execution workspaceRefId', async () => {
    const buildCause = (sourceProjectId?: string) => AutomationRunCauseSchema.parse({
      kind: 'trigger',
      triggerId: 'trig-att-proj',
      triggerRevision: 1,
      triggerKind: 'sessionLifecycle',
      occurrenceKey: 'A'.repeat(43),
      occurredAt: 3000,
      evidence: {
        event: 'userActionRequired',
        sourceSessionId: 'sess-1',
        sourceTurnId: 'turn-1',
        requestId: 'req-1',
        requestKind: 'user_action',
        attentionKind: 'decision',
        ...(sourceProjectId !== undefined ? { sourceProjectId } : {}),
        policy: { kind: 'everyMatch' },
      },
    });
    const profile = ApprovalProfileV1Schema.parse({
      id: 'prof-proj',
      name: 'Project-scoped attention',
      actions: {
        'session.user_action.answer': {
          sessionAttention: {
            allowedAttentionKinds: ['decision'],
            allowedProjectIds: ['proj-allowed'],
            allowDanger: false,
          },
        },
      },
    });

    let answeredCount = 0;
    let approvalsCreated = 0;
    const executor = createActionExecutor({
      sessionUserActionAnswer: async () => {
        answeredCount += 1;
        return { ok: true };
      },
      approvalsCreate: async ({ request }) => {
        approvalsCreated += 1;
        return { artifactId: `approval-${approvalsCreated}`, request };
      },
    });

    const baseInput = {
      sessionId: 'sess-1',
      requestId: 'req-1',
      turnId: 'turn-1',
      answers: [{ question: 'Proceed?', values: ['Yes'] }],
    };

    const origin = {
      kind: 'direct' as const,
      originSessionId: 'sess-1',
      authenticatedStarterV1: {
        requestRef: 'req-ref-1',
        requester: { serverId: 'server-1', accountId: 'acct-requester' },
      },
    };

    // Matching source Session project even when execution workspaceRefId differs -> auto-executes!
    const allowedContext = {
      ...buildWorkflowActionContext({
        runId: 'run-proj-allowed',
        authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
        origin,
        automationCause: buildCause('proj-allowed'),
        workspace: { machineId: 'machine-1', workspaceRefId: 'workspace-other' },
      }),
      runtimeAccountId: 'acct-requester',
      expectedAccountId: 'acct-requester',
      serverId: 'server-1',
      serverIdentityId: 'server-1',
      approvalProfileId: profile.id,
      approvalProfile: {
        profile,
        resolution: { status: 'available' as const, requestedId: profile.id },
      },
    };
    expect(allowedContext.sessionAttentionProjectId).toBe('proj-allowed');

    const allowedResult = await executor.execute('session.user_action.answer', baseInput, allowedContext);
    expect(allowedResult, JSON.stringify(allowedResult)).toMatchObject({ ok: true });
    expect(answeredCount).toBe(1);
    expect(approvalsCreated).toBe(0);

    // Source Session in proj-other while execution workspaceRefId is proj-allowed -> MUST require approval!
    const otherSourceContext = {
      ...buildWorkflowActionContext({
        runId: 'run-proj-other',
        authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
        origin,
        automationCause: buildCause('proj-other'),
        workspace: { machineId: 'machine-1', workspaceRefId: 'proj-allowed' },
      }),
      runtimeAccountId: 'acct-requester',
      expectedAccountId: 'acct-requester',
      serverId: 'server-1',
      serverIdentityId: 'server-1',
      approvalProfileId: profile.id,
      approvalProfile: {
        profile,
        resolution: { status: 'available' as const, requestedId: profile.id },
      },
    };
    expect(otherSourceContext.sessionAttentionProjectId).toBe('proj-other');

    const otherResult = await executor.execute('session.user_action.answer', baseInput, otherSourceContext);
    expect(otherResult, JSON.stringify(otherResult)).toMatchObject({
      ok: true,
      result: { kind: 'approval_request_created', actionId: 'session.user_action.answer' },
    });
    expect(answeredCount).toBe(1);
    expect(approvalsCreated).toBe(1);

    // Missing sourceProjectId while execution workspaceRefId is proj-allowed -> fails closed to approval!
    const missingSourceContext = {
      ...buildWorkflowActionContext({
        runId: 'run-proj-missing',
        authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
        origin,
        automationCause: buildCause(),
        workspace: { machineId: 'machine-1', workspaceRefId: 'proj-allowed' },
      }),
      runtimeAccountId: 'acct-requester',
      expectedAccountId: 'acct-requester',
      serverId: 'server-1',
      serverIdentityId: 'server-1',
      approvalProfileId: profile.id,
      approvalProfile: {
        profile,
        resolution: { status: 'available' as const, requestedId: profile.id },
      },
    };
    expect(missingSourceContext.sessionAttentionProjectId).toBeUndefined();

    const missingResult = await executor.execute('session.user_action.answer', baseInput, missingSourceContext);
    expect(missingResult, JSON.stringify(missingResult)).toMatchObject({
      ok: true,
      result: { kind: 'approval_request_created', actionId: 'session.user_action.answer' },
    });
    expect(answeredCount).toBe(1);
    expect(approvalsCreated).toBe(2);
  });
});
