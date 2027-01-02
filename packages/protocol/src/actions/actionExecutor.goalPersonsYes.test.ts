import { describe, expect, it } from 'vitest';

import { ApprovalRequestV2Schema, type ApprovalRequest } from '../approvals/approvalRequestV1.js';
import { decideApprovalRequestTransition } from '../approvals/approvalRequestTransition.js';
import { writeSessionGoalConditionFieldsV1 } from '../sessions/work/state/sessionWorkStateMerge.js';
import { SessionWorkStateV1Schema, readSessionWorkStateV1FromMetadata } from '../sessions/work/state/sessionWorkStateV1.js';
import { SessionInputAdmissionResultV1Schema } from '../sessions/messages/sessionInputAdmission.js';
import { createActionExecutorWithEmptyAutomationPort as createActionExecutor } from './executor/actionAutomationAdmission.testkit.js';
import { materializeActionRequestAttributionV1 } from './actionRequestAttributionV1.js';
import { createEmptyWorkflowActionHost } from './executor/emptyWorkflowActionHost.testkit.js';
import type { ActionExecutorContext, ActionExecutorDeps } from './executor/types.js';

const personCondition = { id: 'review', kind: 'qualitative', name: 'Owner review', mustStay: false, words: 'Review the result', proof: 'person' } as const;
const independentCondition = { ...personCondition, id: 'check', proof: 'self' } as const;
const sessionId = 'goal-session';
const revision = 'revision-1';

function createGoalState(conditions: readonly unknown[], patch: object = {}) {
  return SessionWorkStateV1Schema.parse({
    v: 1, backendId: 'fixture', updatedAt: 1, items: [{
      id: 'goal-1', revision, kind: 'goal', origin: 'happier', title: 'Ship the change', status: 'active', updatedAt: 1,
      conditions, ...patch,
    }],
  });
}

describe('reading the current Goal before an Agent changes its scope', () => {
  it.each([
    ['no answer', 'active', undefined, 'revision-1', ['review']],
    ['no', 'active', 'no', 'revision-1', ['review']],
    ['yes', 'active', 'yes', 'revision-1', []],
    ['yes for an older revision', 'active', 'yes', 'revision-old', ['review']],
    ['completed', 'complete', undefined, 'revision-1', []],
    ['cancelled', 'cancelled', undefined, 'revision-1', []],
  ] as const)('reports conditions still waiting for a person with %s', async (_label, status, answer, revision, expected) => {
    const workState = createGoalState([personCondition, independentCondition], {
      status,
      ...(answer === undefined ? {} : { conditionAnswers: [{
        conditionId: personCondition.id, revision,
        person: { accountId: 'requester', answer, answeredAt: 1 }, verdict: answer === 'yes' ? 'met' : 'not_met',
        condition: { kind: personCondition.kind, name: personCondition.name, words: personCondition.words },
      }] }),
    });
    const executor = createActionExecutor({
      resolveSessionReference: async () => ({ kind: 'unique', address: { serverId: 'home', sessionId } }),
      sessionGoalGet: async () => ({ workState, nativeGoalOwner: false }),
    });
    const result = await executor.execute('session.goal.get', { sessionId: 'goal-session' }, {
      surface: 'agent', defaultSessionId: 'goal-session', serverId: 'home',
      actionCaller: { kind: 'session', sessionId: 'goal-session', starterDepth: 0, turnDepth: 0 },
    });
    expect(result, JSON.stringify(result)).toMatchObject({
      ok: true, result: { workState, pendingPersonConditionIds: expected },
    });
  });
});

const person: ActionExecutorContext = {
  surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
  serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'requester', defaultSessionMachineId: 'machine',
};
const agent: ActionExecutorContext = {
  ...person, surface: 'agent', authority: 'account_automation', actionRequestId: 'agent-request', defaultSessionId: sessionId,
  actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
  actionRequestAttributionV1: materializeActionRequestAttributionV1({
    requestRef: 'person-input', requester: { serverId: 'home', accountId: 'requester' },
    persona: { serverId: 'home', sessionId }, origin: null,
  }),
};

function goalActionHost(initial = createGoalState([personCondition, independentCondition])) {
  let metadata: Record<string, unknown> = { sessionWorkStateV1: initial };
  let stored: ApprovalRequest | null = null;
  let mutations = 0;
  let requests = 0;
  const read = () => readSessionWorkStateV1FromMetadata(metadata);
  const connect = (approvalRequestApprovedReplay?: ActionExecutorDeps['approvalRequestApprovedReplay']) => createActionExecutor({
    approvalRequestApprovedReplay,
    resolveSessionReference: async () => ({ kind: 'unique', address: { serverId: 'home', sessionId } }),
    isApprovalExecutionOriginCurrent: async () => true,
    approvalsGet: async () => stored,
    approvalsCreate: async ({ request, prepareNewRequest }) => {
      requests++;
      const artifactId = 'goal-review';
      stored = ApprovalRequestV2Schema.parse(await prepareNewRequest?.(artifactId) ?? request);
      return { artifactId, request: stored };
    },
    approvalsUpdate: async ({ request, expectedStatus }) => {
      if (!stored) throw new Error('Missing approval');
      const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
      if (!transition.ok) return transition;
      stored = ApprovalRequestV2Schema.parse(request);
      return { ok: true };
    },
    workflowAction: createEmptyWorkflowActionHost(),
    sessionSendMessage: async ({ localId }) => SessionInputAdmissionResultV1Schema.parse({ status: 'accepted', localId }),
    sessionGoalGet: async () => ({ workState: read() }),
    sessionGoalSet: async input => {
      const result = writeSessionGoalConditionFieldsV1(metadata, {
        conditions: input.conditions, expectedRevision: input.expectedRevision,
      }, 2);
      if (!result.ok) return result;
      mutations++;
      metadata = result.metadata;
      return { workState: result.workState };
    },
    sessionGoalClear: async () => {
      mutations++;
      metadata = {};
      return { workState: null };
    },
  });
  const decide = (decision: 'reject' | 'approve') => connect(async args => {
    args.onReplayDispatched?.();
    const origin = connect();
    if (args.decision) {
      return origin.execute('approval.request.decide', { artifactId: args.artifactId, decision: args.decision }, person);
    }
    return origin.replayApprovedApprovalRequest({ artifactId: args.artifactId, callerAuthority: 'present_user' });
  }).execute('approval.request.decide', { artifactId: 'goal-review', decision }, {
    ...person, defaultSessionMachineId: 'controller-machine',
  });
  return { connect, decide, read, initial, receipt: () => stored, mutations: () => mutations, requests: () => requests };
}

describe('asking for approval of the exact Goal Action', () => {
  it.each([
    { title: 'clear', actionId: 'session.goal.clear', input: { sessionId, expectedRevision: revision } },
    { title: 'remove one condition', actionId: 'session.goal.set', input: { sessionId, expectedRevision: revision, conditions: [independentCondition] } },
    { title: 'empty the conditions', actionId: 'session.goal.set', input: { sessionId, expectedRevision: revision, conditions: [] } },
    { title: 'replace a condition', actionId: 'session.goal.set', input: { sessionId, expectedRevision: revision,
      conditions: [{ ...personCondition, words: 'Review a different result' }, independentCondition] } },
    { title: 'change its proof', actionId: 'session.goal.set', input: { sessionId, expectedRevision: revision,
      conditions: [{ ...personCondition, proof: 'self' }, independentCondition] } },
  ] as const)('leaves the Goal intact while asking to $title', async ({ actionId, input }) => {
    for (const decision of ['reject', 'approve'] as const) {
      const host = goalActionHost();
      const executor = host.connect();
      const opened = await executor.execute('approval.request.create', {
        actionId, actionArgs: input, summary: actionId, createdBy: { surface: 'agent' },
      }, agent);
      expect(opened, JSON.stringify(opened)).toMatchObject({
        ok: true, result: { artifactId: 'goal-review' },
      });
      expect(host.receipt()).toMatchObject({ status: 'open', actionArgs: input,
        executionOriginV1: {
          caller: { kind: 'session', sessionId },
          actionRequestAttributionV1: { requester: { accountId: 'requester' } },
        },
      });
      expect(host.read()).toEqual(host.initial);
      const decide = () => host.decide(decision);
      const decided = await decide();
      expect(decided, JSON.stringify(decided)).toMatchObject({
        ok: true, result: { status: decision === 'approve' ? 'executed' : 'rejected' },
      });
      if (decision === 'approve') {
        if ('conditions' in input) {
          expect(host.read()?.items[0]?.conditions).toEqual(input.conditions);
        } else {
          expect(host.read()).toBeNull();
        }
        expect(await decide()).toMatchObject({ ok: true, result: { status: 'executed' } });
        expect(host.mutations()).toBe(1);
      } else {
        expect(host.read()).toEqual(host.initial);
        expect(host.mutations()).toBe(0);
      }
      expect(host.requests()).toBe(1);
    }
  });

  it('keeps a revised Goal when an earlier Clear is approved', async () => {
    const host = goalActionHost();
    const executor = host.connect();
    expect(await executor.execute('approval.request.create', {
      actionId: 'session.goal.clear', actionArgs: { sessionId, expectedRevision: revision },
      summary: 'Clear Session goal', createdBy: { surface: 'agent' },
    }, agent)).toMatchObject({ ok: true, result: { artifactId: 'goal-review' } });
    expect(await executor.execute('session.goal.set', {
      sessionId, expectedRevision: revision, conditions: [{ ...personCondition, words: 'Review the revised result' }],
    }, person)).toMatchObject({ ok: true });
    const revised = host.read();
    expect(revised?.items[0]?.revision).not.toEqual(revision);

    const decided = await host.decide('approve');
    expect(decided, JSON.stringify(decided)).toMatchObject({
      ok: true, result: { status: 'failed', execution: { ok: false, errorCode: 'goal_revision_conflict' } },
    });
    expect(host.read()).toEqual(revised);
    expect(host.mutations()).toBe(1);
    expect(host.requests()).toBe(1);
  });

  it.each([
    ['the person', person, createGoalState([personCondition])],
    ['an Agent following a direct instruction', agent, createGoalState([personCondition])],
    ['an Agent with no person-only condition', agent, createGoalState([independentCondition])],
    ['an Agent after the person met the condition', agent, createGoalState([personCondition], { conditionAnswers: [{
      conditionId: personCondition.id, revision,
      person: { accountId: 'requester', answer: 'yes', answeredAt: 1 }, verdict: 'met',
      condition: { kind: personCondition.kind, name: personCondition.name, words: personCondition.words },
    }] })],
  ] as const)(
    'allows a direct clear from %s without creating a Goal approval', async (_title, context, initial) => {
      const host = goalActionHost(initial);
      const result = await host.connect().execute('session.goal.clear', { sessionId }, context);
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
      expect(host.read()).toBeNull();
      expect(host.requests()).toBe(0);
    },
  );
});
