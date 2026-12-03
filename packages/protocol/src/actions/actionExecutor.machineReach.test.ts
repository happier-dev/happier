import { describe, expect, it } from 'vitest';
import { createActionExecutor, type ActionExecutorContext } from './actionExecutor.js';
import { ActionsSettingsV1Schema } from './actionSettings.js';
import { SessionInputAdmissionResultV1Schema } from '../sessions/messages/sessionInputAdmission.js';
import { createInMemoryReviewRecordPortV1 } from '../reviews/reviewArtifactV1.testkit.js';

const source = 'c123456789012345678901234';
const target = 'c123456789012345678901235';
const targetKey = 'agent:happier.agent.codex/codex';
const caller = { kind: 'session' as const, sessionId: source, starterDepth: 0, turnDepth: 0 };
const agent: ActionExecutorContext = {
  surface: 'agent', authority: 'account_automation', actionCaller: caller, defaultSessionId: source,
  callerPermissionMode: 'read_only', causalPermissionAuthority: {
    kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only',
  },
  sessionInputSource: { sourceSessionId: source, sourceTurnId: 'turn', via: 'action' },
  actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
    'session.message.send': ['agent'], 'session.handoff': ['agent'], 'execution.run.start': ['agent'],
    'subagents.delegate.start': ['agent'], 'subagents.plan.start': ['agent'], 'voice_agent.start': ['agent'], 'review.start': ['agent'],
  } }),
  agentStartContext: { caller, baseline: { machineId: 'own', directory: '/workspace' },
    ledSubtreeSessionIds: [], workDepthLimit: 4, roles: {}, callerPermissionCeiling: 'read-only' },
};
const cases = [
  { actionId: 'session.message.send' as const, input: { sessionId: target, message: 'Continue the work' } },
  { actionId: 'session.handoff' as const, input: { sessionId: source, targetMachineId: 'other', workspaceAction: { kind: 'none' } } },
  { actionId: 'execution.run.start' as const, input: { sessionId: target, intent: 'delegate',
    backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, instructions: 'Do the work', permissionMode: 'read_only',
    retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' } },
  { actionId: 'subagents.delegate.start' as const, input: { sessionId: target, backendTargetKeys: [targetKey], instructions: 'Do the work' } },
  { actionId: 'subagents.plan.start' as const, input: { sessionId: target, backendTargetKeys: [targetKey], instructions: 'Plan the work' } },
  { actionId: 'voice_agent.start' as const, input: { sessionId: target, backendTargetKeys: [targetKey], instructions: 'Discuss the work' } },
  { actionId: 'review.start' as const, input: { sessionId: target, scope: 'repository', instructions: 'Review the work',
    reviewers: [{ kind: 'engine', engineId: targetKey }] } },
];

function agentContext(actionId: typeof cases[number]['actionId']): ActionExecutorContext {
  if (actionId === 'session.message.send' || actionId === 'session.handoff') return agent;
  // An admitted originless Workflow Run may target another accessible Session.
  // Its executing Machine remains the caller baseline for the reach decision.
  return { ...agent, defaultSessionId: target, actionCaller: { kind: 'workflowRun', runId: 'workflow', authorization: {
    principal: { kind: 'host' }, admittedPermissionCeiling: 'read-only',
  } }, agentStartContext: { ...agent.agentStartContext!, caller: {
    kind: 'originless', runId: 'workflow', runDepth: 0, runOriginSessionId: source,
  } } };
}

function refusalDetails(actionId: typeof cases[number]['actionId']) {
  const refusal = { code: 'machine_reach_denied', machineId: 'other' };
  return actionId === 'execution.run.start' ? { agentStartRefusal: refusal } : refusal;
}

function fixture(machineId: string, machinesBySessionId: Readonly<Record<string, string>> = {}) {
  const effects: string[] = [];
  const placementReads: string[] = [];
  const reviews = createInMemoryReviewRecordPortV1();
  const executor = createActionExecutor({
    // Session metadata reads and Machine execution are the real process boundaries.
    resolveSessionReference: async ({ sessionId, context }) => ({ kind: 'unique', address: { serverId: context.serverId ?? 'home', sessionId: sessionId! } }),
    sessionStatusGet: async ({ sessionId, includeAcceptedWorkspace }) => {
      // Review dispatch separately requests its accepted workspace; count admission placement reads.
      if (!includeAcceptedWorkspace) placementReads.push(sessionId);
      if (sessionId !== source && sessionId !== target) return { ok: false, errorCode: 'session_not_found', error: 'session_not_found' };
      return { session: { id: sessionId, machineId: machinesBySessionId[sessionId] ?? machineId, createdAt: 1, updatedAt: 1,
        active: true, activeAt: 1, encryption: null, path: '/workspace' } };
    },
    sessionSendMessage: async () => { effects.push('send'); return SessionInputAdmissionResultV1Schema.parse({ status: 'accepted', localId: 'sent' }); },
    sessionHandoffStart: async () => { effects.push('handoff'); return { handoffId: 'moved', status: {
      handoffId: 'moved', status: 'completed', phase: 'finalizing', recoveryActions: [],
    }, workspace: { kind: 'none' } }; },
    executionRunStart: async () => { effects.push('run'); return { runId: 'run', callId: 'call', sidechainId: 'call' }; },
    executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: machineId }),
    reviewEnginesList: async () => ({ items: [{ targetKey, label: 'Codex' }] }),
    reviewRecords: () => reviews,
  });
  return { executor, effects, placementReads };
}

describe('Machine reach through existing Session Action targets', () => {
  it.each([false, true])('resolves each admitted review-round Session reviewer on its own Machine (attached witness: %s)', async attachedWitness => {
    const { executor, effects, placementReads } = fixture('own', { [target]: 'other' });
    const context = agentContext('review.start');
    const result = await executor.execute('review.start', {
      scope: 'repository', instructions: 'Review the work',
      reviewRound: { reviewId: 'review', roundOrdinal: 1 },
      reviewers: [
        { kind: 'session', session: { serverId: 'home', sessionId: source } },
        { kind: 'session', session: { serverId: 'home', sessionId: target } },
      ],
    }, { ...context, defaultSessionId: source,
      agentStartContext: { ...context.agentStartContext!, ledSubtreeSessionIds: [target] },
      sessionAgentSpawnPolicyV1: { machineReach: { kind: 'own_machine' } },
      ...(attachedWitness ? { expectedSessionMachineId: 'own' } : {}),
    });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'machine_reach_denied' });
    expect(placementReads).toContain(target);
    expect(effects).toEqual([]);
  });

  it('admits selector sends per resolved Session instead of coercing the selector to an id', async () => {
    const { executor, effects, placementReads } = fixture('other');
    const result = await executor.execute('session.message.send', {
      sessionId: { selector: 'sessions', addresses: [{ serverId: 'home', sessionId: target }] }, message: 'Continue',
    }, { ...agent, serverId: 'home', sessionAgentSpawnPolicyV1: { machineReach: { kind: 'own_machine' } } });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'fanout', results: [
      { target: { sessionId: target }, result: { ok: false, errorCode: 'machine_reach_denied' } },
    ] } });
    expect(placementReads).not.toContain('[object Object]');
    expect(effects).toEqual([]);
  });

  it('carries attached Run placement even with unrestricted reach', async () => {
    const { executor, placementReads } = fixture('other');
    const item = cases.find(item => item.actionId === 'execution.run.start')!;
    const prepared = await executor.prepare(item.actionId, item.input, { ...agentContext(item.actionId),
      sessionAgentSpawnPolicyV1: { machineReach: { kind: 'any' } } });
    expect(prepared.kind).toBe('ready');
    expect(placementReads).toEqual([target]);
  });

  it.each(cases)('refuses $actionId before its effect with the canonical Machine refusal', async ({ actionId, input }) => {
    const { executor, effects } = fixture('other');
    expect(await executor.execute(actionId, input, { ...agentContext(actionId), sessionAgentSpawnPolicyV1: {
      machineReach: { kind: 'own_machine' },
    } })).toMatchObject({ ok: false, errorCode: 'machine_reach_denied', details: refusalDetails(actionId) });
    expect(effects).toEqual([]);
  });

  it.each(cases)('allows explicitly granted Machine reach through $actionId', async ({ actionId, input }) => {
    const { executor, effects } = fixture('other');
    const result = await executor.execute(actionId, input, { ...agentContext(actionId), sessionAgentSpawnPolicyV1: {
      machineReach: { kind: 'machines', machineIds: ['other'] },
    } });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    expect(effects).toHaveLength(1);
  });

  it.each(cases)('leaves present-user $actionId outside Agent Machine reach policy', async ({ actionId, input }) => {
    const { executor, effects } = fixture('other');
    const result = await executor.execute(actionId, input, { surface: 'ui', authority: 'present_user',
      sessionAgentSpawnPolicyV1: { machineReach: { kind: 'own_machine' } },
    });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    expect(effects).toHaveLength(1);
  });

  it.each(cases)('uses the caller Machine override for $actionId rather than the destination override', async ({ actionId, input }) => {
    const { executor, effects } = fixture('other');
    expect(await executor.execute(actionId, input, { ...agentContext(actionId), sessionAgentSpawnPolicyV1: {
      machineReach: { kind: 'any' }, machineReachByMachineId: {
        own: { kind: 'own_machine' }, other: { kind: 'any' },
      },
    } })).toMatchObject({ ok: false, errorCode: 'machine_reach_denied', details: refusalDetails(actionId) });
    expect(effects).toEqual([]);
  });

  it.each(cases)('keeps own-Machine work allowed through $actionId', async ({ actionId, input }) => {
    const { executor, effects } = fixture('own');
    const ownInput = actionId === 'session.handoff' ? { ...input, targetMachineId: 'own' } : input;
    expect(await executor.execute(actionId, ownInput, { ...agentContext(actionId), sessionAgentSpawnPolicyV1: {
      machineReach: { kind: 'own_machine' },
    } })).toMatchObject({ ok: true });
    expect(effects).toHaveLength(1);
  });

  it.each(cases)('retains target placement once at $actionId admission across reach policies', async ({ actionId, input }) => {
    const { executor, effects, placementReads } = fixture('other');
    const prepared = await executor.prepare(actionId, input, { ...agentContext(actionId), sessionAgentSpawnPolicyV1: {
      machineReach: { kind: 'machines', machineIds: ['other'] },
    } });
    expect(prepared.kind).toBe('ready');
    if (prepared.kind !== 'ready') throw new Error(JSON.stringify(prepared));
    expect(await prepared.invocation.run()).toMatchObject({ ok: true });
    expect(placementReads).toEqual(actionId === 'session.handoff' ? [] : [target]);
    expect(effects).toHaveLength(1);
    placementReads.length = 0;
    expect(await executor.execute(actionId, input, { ...agentContext(actionId), sessionAgentSpawnPolicyV1: {
      machineReach: { kind: 'any' },
    } })).toMatchObject({ ok: true });
    expect(placementReads).toEqual(actionId === 'session.handoff' || actionId === 'session.message.send' ? [] : [target]);
  });
});
