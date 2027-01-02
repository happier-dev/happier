import { describe, expect, it } from 'vitest';
import {
  ApprovalProfileV1Schema,
  AutomationRunCauseSchema,
  createActionExecutor,
  projectSessionSummaryV1,
} from '@happier-dev/protocol';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import { projectWorkflowSessionAttentionEventOccurrenceV1, sealWorkflowTriggerEventValuesV1, workflowSessionAttentionFieldV1 } from '@happier-dev/protocol/workflows/workflowTriggerEventReferenceV1';
import { WORKFLOW_STARTER_EXAMPLES_V1 } from '@happier-dev/protocol/workflows/builtins/examples';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator, withoutWorkflowStepRole } from './workflowCoordinator.testkit';
import { buildWorkflowActionContext } from './workflowActionContext';

const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } as const;

const attentionEvidence = {
  event: 'userActionRequired',
  sourceSessionId: 'sess-1',
  sourceTurnId: 'turn-1',
  requestId: 'req-1',
  requestKind: 'user_action',
  attentionKind: 'decision',
  policy: { kind: 'everyMatch' },
} as const;

const attentionOccurredAt = 1000;
const attentionCause = AutomationRunCauseSchema.parse({
  kind: 'trigger',
  triggerId: 'trig-att-1',
  triggerRevision: 1,
  triggerKind: 'sessionLifecycle',
  occurrenceKey: 'A'.repeat(43),
  occurredAt: attentionOccurredAt,
  evidence: attentionEvidence,
});

describe('coordinator session-attention settlement (D3-C1 / D3-R003)', () => {
  it('FD3-1: skips a human-first reply to the bound Session when the answer omits sessionId', async () => {
    const submitted: string[] = [];
    const profile = ApprovalProfileV1Schema.parse({ id: 'safe-questions', name: 'Safe questions', actions: {
      'session.user_action.answer': { sessionAttention: { allowedAttentionKinds: ['decision'], allowDanger: false } },
    } });
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      sessionUserActionAnswer: async ({ sessionId }) => {
        submitted.push(sessionId);
        return { ok: false, errorCode: 'permission_request_not_found' };
      },
    });
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({ ok: true, workspace: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } }),
      executeStep: async () => { throw new Error('unexpected agent step'); },
      action: {
        executor,
        observeRun: async () => { throw new Error('unexpected child Run'); },
        buildContext: async (execution) => ({
          ...buildWorkflowActionContext(execution),
          defaultSessionId: execution.originSessionId ?? null,
          runtimeAccountId: 'requester', expectedAccountId: 'requester',
          approvalProfileId: profile.id, approvalProfile: { profile, resolution: { status: 'available', requestedId: profile.id } },
        }),
      },
    });
    const outcome = await coordinator.run({
      runId: 'd3-stale-bound-question',
      inputs: {},
      automationCause: attentionCause,
      executionTarget: { kind: 'session' },
      originSessionId: 'sess-1',
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
      definition: {
        version: 1,
        inputs: [],
        defaults: { agentTarget },
        blocks: [{
          kind: 'action',
          id: 'answer',
          actionId: 'session.user_action.answer',
          input: {
            requestId: { kind: 'literal', value: 'req-1' },
            turnId: { kind: 'literal', value: 'turn-1' },
            answers: { kind: 'literal', value: [{ question: 'Continue?', values: ['Yes'] }] },
          },
        }],
      },
    });

    expect(submitted).toEqual(['sess-1']);
    expect(outcome).toMatchObject({ state: 'skipped', reason: 'stale', skippedReason: 'stale' });
    expect(store.list()).toContainEqual(expect.objectContaining({ blockId: 'answer', lifecycle: 'skipped', reason: 'stale' }));
  });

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

  it.each([
    { decision: 'answer', expected: { state: 'succeeded' } },
    { decision: 'missingAnswers', expected: { state: 'interrupted', reason: 'invalid_result_contract' } },
    { decision: 'questionOnly', expected: { state: 'interrupted', reason: 'invalid_result_contract' } },
    { decision: 'blankReason', expected: { state: 'interrupted', reason: 'invalid_result_contract' } },
    { decision: 'abstain', expected: { state: 'skipped', skippedReason: 'abstain', skippedSummary: 'checked' } },
    { decision: 'timeout', expected: { state: 'interrupted', reason: 'workflow_step_timeout' } },
    { decision: 'error', expected: null },
    { decision: 'wrongProject', expected: { state: 'skipped', skippedReason: 'no_work', skippedSummary: 'project_not_allowed' } },
    { decision: 'missingProject', expected: { state: 'skipped', skippedReason: 'no_work', skippedSummary: 'project_not_allowed' } },
    { decision: 'missingProjectBounds', expected: { state: 'skipped', skippedReason: 'no_work', skippedSummary: 'project_not_allowed' } },
    { decision: 'dangerApproval', expected: { state: 'failed', reason: 'approvals_not_supported' } },
    { decision: 'unknownKind', expected: { state: 'skipped', skippedReason: 'no_work', skippedSummary: 'question_kind_unknown' } },
    { decision: 'wrongKind', expected: { state: 'skipped', skippedReason: 'no_work', skippedSummary: 'question_kind_not_allowed' } },
    { decision: 'money', expected: { state: 'skipped', skippedReason: 'no_work', skippedSummary: 'question_money' } },
    { decision: 'customerMessage', expected: { state: 'skipped', skippedReason: 'no_work', skippedSummary: 'question_customer_message' } },
    { decision: 'lasting', expected: { state: 'skipped', skippedReason: 'no_work', skippedSummary: 'question_lasting' } },
    { decision: 'permission', expected: { state: 'skipped', skippedReason: 'no_work', skippedSummary: 'permission_requires_person' } },
    { decision: 'off', expected: { state: 'skipped', skippedReason: 'no_work', skippedSummary: 'action_disabled' } },
  ] as const)('FD3-2: uses the triggering question in the gallery starter ($decision)', async ({ decision, expected }) => {
    const starter = WORKFLOW_STARTER_EXAMPLES_V1.find(example => example.key === 'triage-session-questions')!;
    const configured = withoutWorkflowStepRole(
      { ...starter.definition, defaults: { ...starter.definition.defaults, agentTarget } }, 'triage',
    );
    const definition: WorkflowDefinitionV1 = decision === 'dangerApproval' ? {
      ...configured,
      blocks: configured.blocks.map(block => block.kind === 'if' && block.id === 'act' ? {
        ...block, otherwise: block.otherwise?.map(child => child.kind === 'action' ? {
          ...child, input: { ...child.input, decision: { kind: 'literal', value: 'approve' } },
        } : child),
      } : block),
    } : configured;
    const questionKind = decision === 'unknownKind' ? undefined : decision === 'wrongKind' ? 'pictures'
      : decision === 'money' ? 'money' : decision === 'customerMessage' ? 'customer_message' : 'wording';
    const triggeringRequest = {
      requestId: 'req-1', turnId: 'turn-1',
      kind: decision === 'permission' ? 'permission' as const : 'user_action' as const,
      tool: 'AskUserQuestion', arguments: { question: 'Continue?' },
    };
    const cause = decision === 'permission' ? AutomationRunCauseSchema.parse({
      ...attentionCause, evidence: { ...attentionEvidence, requestKind: 'permission', attentionKind: 'approval' },
    }) : attentionCause;
    const answers: unknown[] = [];
    const classifierInputs: unknown[] = [];
    const notifications: unknown[] = [];
    let statusReads = 0;
    const profile = ApprovalProfileV1Schema.parse({ id: 'safe-questions', name: 'Safe questions', actions: {
      'session.user_action.answer': { enabled: decision !== 'off', sessionAttention: {
        allowedAttentionKinds: ['decision'], allowDanger: false, allowedQuestionKinds: ['wording'],
        ...(decision === 'missingProjectBounds' ? {} : { allowedProjectIds: ['shop'] }),
      } },
    } });
    const session = projectSessionSummaryV1({ row: { id: 'sess-1', active: true, activeAt: 2000, createdAt: 1000, updatedAt: 2000 }, metadata: null, encryption: null });
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      sessionStatusGet: async () => {
        statusReads += 1;
        return { session, triggeringPendingRequest: triggeringRequest,
          triggeringQuestion: { questionKind, lasting: decision === 'lasting' },
          pendingRequests: [{ ...triggeringRequest, requestId: 'unrelated', arguments: { question: 'Another question' } }, triggeringRequest] };
      },
      sessionUserActionAnswer: async (request) => {
        answers.push({ answers: request.answers, reason: request.reason, requestCreatedAt: request.requestCreatedAt });
        return { ok: true };
      },
      notificationsNotifyMe: async (request) => {
        notifications.push(request);
        return { attemptedChannels: 1, deliveredChannels: 1 };
      },
    });
    const coordinator = createTestWorkflowCoordinator({
      store: createInMemoryWorkflowCoordinatorStore(),
      resolveWorkspace: async () => ({ ok: true, workspace: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } }),
      executeStep: async (invocation) => {
        await invocation.beforeInputAdmission();
        classifierInputs.push(invocation.input.values);
        if (decision === 'timeout') return { kind: 'failed', code: 'workflow_step_timeout' };
        if (decision === 'error') throw new Error('classifier failed');
        const question = triggeringRequest.arguments.question;
        const answer = { question, values: ['Yes'] };
        const result: import('@happier-dev/protocol/json/strictJsonValue').JsonValue = decision === 'missingAnswers' ? { decision: 'answer', reason: 'checked' }
          : decision === 'questionOnly' ? { decision: 'answer', reason: 'checked', answers: [{ question }] }
          : decision === 'blankReason' ? { decision: 'answer', reason: '  ', answers: [answer] }
          : { decision: decision === 'dangerApproval' || decision === 'missingProject' || decision === 'missingProjectBounds' ? 'answer' : decision, reason: 'checked', answers: [answer] };
        return { kind: 'completed', resultEncoding: 'typed', result };
      },
      action: {
        executor,
        observeRun: async () => { throw new Error('unused'); },
        buildContext: async (execution) => ({
          ...buildWorkflowActionContext(execution),
          runtimeAccountId: 'requester', expectedAccountId: 'requester',
          approvalProfileId: profile.id, approvalProfile: { profile, resolution: { status: 'available', requestedId: profile.id } },
          sessionAttentionProjectId: decision === 'wrongProject' ? 'studio' : decision === 'missingProject' ? null : 'shop',
        }),
      },
    });
    const outcome = coordinator.run({ runId: `d3-gallery-${decision}`, definition, automationCause: cause,
      inputs: { sourceSessionId: 'sess-1' }, executionTarget: { kind: 'session' },
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
    });
    if (expected) await expect(outcome).resolves.toMatchObject(expected);
    else await expect(outcome).rejects.toThrow('classifier failed');
    expect(statusReads).toBe(1);
    expect(classifierInputs).toEqual(expected && 'skippedReason' in expected && expected.skippedReason === 'no_work' ? [] : [[triggeringRequest]]);
    expect(notifications).toEqual([]);
    expect(answers).toEqual(decision === 'answer' ? [{
      answers: [{ question: 'Continue?', values: ['Yes'] }], reason: 'checked', requestCreatedAt: attentionOccurredAt,
    }] : []);
  });

  it.each([
    { name: 'allows a safe deny', request: 'pending', use: 'classifier', decision: 'deny', skipReason: null },
    { name: 'pauses for a danger allow', request: 'pending', use: 'classifier', decision: 'allow', skipReason: null },
    { name: 'skips a settled permission before classification', request: 'settled', use: 'classifier', decision: 'deny', skipReason: 'stale' },
    { name: 'skips a settled permission with a direct response', request: 'other', use: 'direct', decision: 'deny', skipReason: 'stale' },
    { name: 'skips when the permission source is unavailable', request: 'unavailable', use: 'classifier', decision: 'deny', skipReason: 'source_unavailable' },
    { name: 'passes ordinary status output to the next step', request: 'other', use: 'ordinary', decision: 'deny', skipReason: null },
    { name: 'completes with an optional original request input', request: 'other', use: 'optional', decision: 'deny', skipReason: null },
    { name: 'completes after only reading status', request: 'settled', use: 'statusOnly', decision: 'deny', skipReason: null },
    { name: 'completes with a response in an untaken branch', request: 'other', use: 'untaken', decision: 'deny', skipReason: null },
    { name: 'keeps a missing field on another Session as an input error', request: 'other', use: 'anotherSession', decision: 'deny', skipReason: null },
    { name: 'keeps an unrelated missing status field as an input error', request: 'other', use: 'unrelated', decision: 'deny', skipReason: null },
  ] as const)('permission-triggered Workflow $name', async ({ name, request, use, decision, skipReason }) => {
    const cause = AutomationRunCauseSchema.parse({
      ...attentionCause, evidence: { ...attentionEvidence, requestKind: 'permission', attentionKind: 'approval' },
    });
    const pendingPermission = { requestId: 'req-1', turnId: 'turn-1', kind: 'permission' as const, tool: 'Bash', arguments: { command: 'echo hello' } };
    const otherPermission = { ...pendingPermission, requestId: 'other-req' };
    const sourceSession = { kind: 'input', name: 'sourceSessionId' } as const;
    const output = (blockId: string, ...path: string[]) => ({ kind: 'result', producer: { blockId, scope: { kind: 'current' } }, path } as const);
    const originalField = (field: string) => ({
      ...output('status', 'triggeringPendingRequest', field),
      producer: { blockId: 'status', scope: use === 'untaken' ? { kind: 'outer', levels: 1 } : { kind: 'current' } },
    } satisfies ReturnType<typeof output> | { kind: 'result'; producer: { blockId: string; scope: { kind: 'outer'; levels: number } }; path: string[] });
    const reply = {
      kind: 'action', id: 'respond', actionId: 'session.permission.respond', input: {
        sessionId: sourceSession,
        requestId: use === 'classifier' ? workflowSessionAttentionFieldV1('requestId') : originalField('requestId'),
        turnId: use === 'classifier' ? workflowSessionAttentionFieldV1('sourceTurnId') : originalField('turnId'),
        decision: use === 'classifier' ? output('classify', 'decision') : { kind: 'literal', value: decision },
      },
    } satisfies WorkflowDefinitionV1['blocks'][number];
    const definition: WorkflowDefinitionV1 = {
      version: 1, inputs: [{ name: 'sourceSessionId', valueType: 'string', required: true }], defaults: { agentTarget },
      blocks: [
        { kind: 'action', id: 'status', actionId: 'session.status.get', input: {
          sessionId: use === 'anotherSession' ? { kind: 'literal', value: 'sess-2' } : sourceSession,
          live: { kind: 'literal', value: true },
        } },
        ...(use !== 'direct' && use !== 'untaken' && use !== 'statusOnly' ? [{
          kind: 'step', id: 'classify', execution: { conversation: { kind: 'fresh' } },
          document: { text: 'Inspect Session status.', references: [], attachments: [] },
          input: [use === 'optional' ? { ...output('status', 'triggeringPendingRequest'), optional: true }
            : output('status', use === 'ordinary' ? 'pendingRequests' : use === 'unrelated' ? 'triggeringQuestionDecision' : 'triggeringPendingRequest')],
          result: { kind: 'json', schema: { type: 'object', additionalProperties: false, required: ['decision'], properties: { decision: { enum: ['deny', 'allow'] } } } },
        } satisfies WorkflowDefinitionV1['blocks'][number]] : []),
        ...(use === 'classifier' || use === 'direct' ? [reply] : []),
        ...(use === 'untaken' ? [{
          kind: 'if', id: 'gate', when: { kind: 'exists', value: output('status', 'triggeringPendingRequest') }, then: [reply], otherwise: [],
        } satisfies WorkflowDefinitionV1['blocks'][number]] : []),
      ],
    };
    const profile = ApprovalProfileV1Schema.parse({ id: 'safe-permissions', name: 'Safe permissions', actions: {
      'session.permission.respond': { sessionAttention: { allowedAttentionKinds: ['approval'], allowDanger: false } },
    } });
    const session = projectSessionSummaryV1({
      row: { id: use === 'anotherSession' ? 'sess-2' : 'sess-1', active: true, activeAt: 2000, createdAt: 1000, updatedAt: 2000 },
      metadata: null, encryption: null,
    });
    const responses: unknown[] = [];
    const classifierInputs: unknown[] = [];
    const pendingRequests = {
      pending: [pendingPermission], settled: [], other: [otherPermission], unavailable: null,
    }[request];
    let approval: ApprovalRequestV2 | null = null;
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      sessionStatusGet: async () => ({
        session, pendingRequests, ...(request === 'pending' ? { triggeringPendingRequest: pendingPermission } : {}),
      }),
      sessionPermissionRespond: async (request) => { responses.push(request.decision); return { ok: true }; },
      approvalsCreate: async ({ request }) => {
        approval = ApprovalRequestV2Schema.parse(request);
        return { artifactId: 'permission-approval' };
      },
      approvalsGet: async () => approval,
    });
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({ ok: true, workspace: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } }),
      executeStep: async (invocation) => {
        await invocation.beforeInputAdmission();
        classifierInputs.push(invocation.input.values);
        return { kind: 'completed', resultEncoding: 'typed', result: { decision } };
      },
      action: {
        executor,
        observeRun: async () => { throw new Error('unused'); },
        buildContext: async (execution) => ({
          ...buildWorkflowActionContext(execution), serverId: 'home', serverIdentityId: 'home',
          runtimeAccountId: 'requester', expectedAccountId: 'requester',
          defaultSessionId: 'sess-1', defaultSessionMachineId: 'machine-1',
          approvalProfileId: profile.id, approvalProfile: { profile, resolution: { status: 'available', requestedId: profile.id } },
        }),
      },
    });
    const outcome = await coordinator.run({ runId: `d3-permission-${name}`, definition, automationCause: cause,
      triggerEventValues: sealWorkflowTriggerEventValuesV1([definition], projectWorkflowSessionAttentionEventOccurrenceV1(cause)),
      inputs: { sourceSessionId: 'sess-1' }, executionTarget: { kind: 'session' },
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
      origin: { kind: 'direct', originSessionId: 'sess-1', actionRequestAttributionV1: {
        requestRef: 'permission-trigger', requester: { serverId: 'home', accountId: 'requester' },
        persona: { serverId: 'home', sessionId: 'sess-1' }, origin: null,
      } },
    });
    if (skipReason !== null) {
      expect(responses).toEqual([]);
      expect(approval).toBeNull();
      expect(classifierInputs).toEqual([]);
      expect(outcome).toMatchObject({ state: 'skipped', reason: skipReason, skippedReason: skipReason });
      expect(store.list()).toContainEqual(expect.objectContaining({ blockId: 'status', lifecycle: 'completed' }));
      expect(store.list()).toContainEqual(expect.objectContaining({
        blockId: use === 'direct' ? 'respond' : 'classify', lifecycle: 'skipped', reason: skipReason,
      }));
      expect(store.list().map(row => row.blockId)).not.toContain(use === 'direct' ? 'classify' : 'respond');
      return;
    }
    if (use === 'ordinary' || use === 'optional' || use === 'untaken' || use === 'statusOnly' || use === 'anotherSession' || use === 'unrelated') {
      const expected = use === 'anotherSession' || use === 'unrelated'
        ? { state: 'failed', reason: 'invalid_reference_scope' }
        : { state: 'succeeded' };
      expect(outcome).toMatchObject(expected);
      expect(classifierInputs).toEqual(use === 'ordinary' ? [[[otherPermission]]] : use === 'optional' ? [[]] : []);
      expect(responses).toEqual([]);
      return;
    }

    expect(classifierInputs).toEqual([[pendingPermission]]);
    if (decision === 'deny') {
      expect(outcome).toMatchObject({ state: 'succeeded' });
      expect(responses).toEqual(['deny']);
      expect(approval).toBeNull();
    } else {
      expect(outcome).toMatchObject({ state: 'paused', reason: 'approval_required' });
      expect(responses).toEqual([]);
      expect(approval).toMatchObject({ status: 'open', actionArgs: { sessionId: 'sess-1', requestId: 'req-1', turnId: 'turn-1', decision } });
      expect(store.list()).toContainEqual(expect.objectContaining({ blockId: 'respond', lifecycle: 'waiting_for_approval' }));
    }
  });

  it.each([
    { pendingRequests: [], reason: 'stale' },
    { pendingRequests: null, reason: 'source_unavailable' },
  ] as const)('W4: settles $reason without entering the classifier when status has no triggering request', async ({ pendingRequests, reason }) => {
    const starter = WORKFLOW_STARTER_EXAMPLES_V1.find(example => example.key === 'triage-session-questions')!;
    const definition = withoutWorkflowStepRole(
      { ...starter.definition, defaults: { ...starter.definition.defaults, agentTarget } }, 'triage',
    );
    const session = projectSessionSummaryV1({ row: { id: 'sess-1', active: true, activeAt: 2000, createdAt: 1000, updatedAt: 2000 }, metadata: null, encryption: null });
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({ ok: true, workspace: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } }),
      executeStep: async () => { throw new Error('Unexpected classifier'); },
      action: {
        buildContext: async execution => buildWorkflowActionContext(execution),
        observeRun: async () => { throw new Error('Unexpected Run'); },
        executor: createActionExecutor({
          ...createUnavailableActionTransportDeps(),
          sessionStatusGet: async () => ({ session, pendingRequests: pendingRequests === null ? null : [] }),
        }),
      },
    });
    const runInput = {
      runId: `w4-precheck-${reason}`, definition, inputs: { sourceSessionId: 'sess-1' }, automationCause: attentionCause,
      executionTarget: { kind: 'session' as const },
      authorization: { admittedPermissionCeiling: 'default' as const, principal: { kind: 'host' as const } },
    };
    const outcome = await coordinator.run(runInput);
    expect(outcome).toMatchObject({ state: 'skipped', reason, skippedReason: reason });
    expect(store.readCurrent({ runId: runInput.runId, blockId: 'status', scope: [], memberOrdinal: '0' })).toMatchObject({
      lifecycle: 'skipped', reason,
    });
    expect(await coordinator.run(runInput)).toEqual(outcome);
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
    const session = projectSessionSummaryV1({ row: { id: 'sess-1', active: true, activeAt: 3000, createdAt: 1000, updatedAt: 3000 }, metadata: null, encryption: null });
    const triggeringPendingRequest = {
      requestId: 'req-1', turnId: 'turn-1', kind: 'user_action' as const, tool: 'AskUserQuestion',
      arguments: { questions: [{ id: 'proceed', question: 'Proceed?', selection: 'single', options: [{ id: 'yes', label: 'Yes' }] }] },
    };
    const executor = createActionExecutor({
      sessionStatusGet: async () => ({ session, pendingRequests: [triggeringPendingRequest], triggeringPendingRequest }),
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
