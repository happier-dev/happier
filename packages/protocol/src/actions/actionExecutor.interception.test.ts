import { installationKeyPairFixture } from '../machines/identity/installationRecipientV1.testkit.js';
import { signExternalActionApprovalInputV1 } from './externalActionMachineSignature.js';
import { ActionsSettingsV1Schema } from './actionSettings.js';
import { describe, expect, it, vi } from 'vitest';

import { createActionExecutor, buildActionExecuteResultFromRecordedApprovalExecution, type ActionExecutorDeps, type ActionExecutorContext } from './actionExecutor.js';
import { getActionSpec } from './actionSpecs.js';
import * as authority from './decisionAuthority.js';
import * as credentials from '../auth/apiTokenGrant.js';
import * as callerContext from './executor/callerContext.js';
import { createActionAutomationPortV1 } from './executor/actionAutomationAdmission.js';
import { createEmptyActionAutomationPortV1 } from './executor/actionAutomationAdmission.testkit.js';
import { createActionAutomationInvocationV1, type ActionSettlementV1 } from './executor/actionSettlement.js';
import { automationSubjectKeyV1 } from '../automations/automationSubjectV1.js';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1 } from '../deployments/deploymentActionIdsV1.js';
import { ExternalActionExecutionAuthorizationV1Schema } from './externalActionApi.js';
import { computeExternalActionRequestEnvelopeDigestV1 } from './externalActionExecutionAuthorization.js';
import { createDeploymentCandidatePublicationV1 } from '../deployments/deploymentCandidatePublicationV1.js';
import { DeploymentReviewV1Schema, type DeploymentReviewV1 } from '../deployments/deploymentReviewV1.js';

function createExecutor(overrides: Partial<ActionExecutorDeps> = {}) {
  return createActionExecutor({
    actionAutomations: createEmptyActionAutomationPortV1(),
    executionRunStart: async () => ({}),
    executionRunList: async () => ({}),
    executionRunGet: async () => ({}),
    detachedExecutionRunSend: async () => ({}),
    executionRunStop: async () => ({}),
    executionRunAction: async () => ({}),
    executionRunWait: async () => ({}),
    sessionOpen: async () => ({}),
    sessionFork: async () => ({}),
    sessionRollback: async () => ({}),
    sessionSpawnNew: async () => ({}),
    pathsListRecent: async () => ({ items: [] }),
    machinesList: async () => ({ items: [] }),
    serversList: async () => ({ items: [] }),
    reviewEnginesList: async () => ({ items: [] }),
    agentsBackendsList: async () => ({ items: [] }),
    agentsModelsList: async () => ({ items: [] }),
    sessionSendMessage: async () => ({}),
    sessionPermissionRespond: async () => ({}),
    sessionUserActionAnswer: async () => ({}),
    sessionModeSet: async () => ({}),
    sessionModesList: async () => ({ items: [] }),
    sessionTargetPrimarySet: async () => ({}),
    sessionTargetTrackedSet: async () => ({}),
    sessionList: async () => ({ sessions: [] }),
    sessionActivityGet: async () => ({}),
    daemonMemorySearch: async () => ({ v: 1, ok: true as const, hits: [] }),
    daemonMemoryGetWindow: async () => ({ v: 1, snippets: [], citations: [] }),
    daemonMemoryEnsureUpToDate: async () => ({}),
    resetGlobalVoiceAgent: async () => {},
    ...overrides,
  });
}

describe('createActionExecutor execution interception', () => {
  it.each([
    { surface: 'voice', authority: 'account_automation', pendingPhases: ['checking', 'override'] },
    { surface: 'ui', authority: 'present_user', pendingPhases: ['checking'] },
  ] as const)('notifies the retained $surface presenter when a before-check asks for a person', async ({ surface, authority, pendingPhases }) => {
    const actionId = 'connectedServices.authentication.beginConnect';
    let stored: Parameters<NonNullable<ActionExecutorDeps['approvalsCreate']>>[0]['request'] | null = null;
    const port = createActionAutomationPortV1({
      accountId: 'actor',
      seed: async () => ({ v: 1, rows: [{
        automationId: 'review', triggerId: 'before', triggerRevision: 1, workflowId: 'workflow', workflowRevision: 1,
        ownerAccountId: 'actor', actionIds: [actionId], phase: 'before', mode: 'wait', onFailure: 'ask',
      }] }),
      start: async () => ({ runs: [{ automationId: 'review', triggerId: 'before', runId: 'check' }], notices: [] }),
      settle: async () => {},
    });
    type PendingApproval = Parameters<NonNullable<ActionExecutorDeps['approvalsWaitForDecision']>>[0];
    const notifyPresenter = vi.fn<(pending: PendingApproval) => void>();
    const approvalsWaitForDecision = vi.fn(async (pending: PendingApproval) => {
      // The mounted waiter presents the original request before awaiting a decision.
      notifyPresenter(pending);
      return { decision: 'reject' as const, request: pending.request };
    });
    const connectedServiceAction = vi.fn();
    const executor = createActionExecutor({
      actionAutomations: { ...port, wait: async () => ({ state: 'failed', errorCode: 'command_failed' }) },
      approvalsCreate: async ({ request, prepareNewRequest }) => {
        const artifactId = 'approval';
        stored = await prepareNewRequest?.(artifactId) ?? request;
        return { artifactId, request: stored };
      },
      approvalsGet: async () => stored,
      approvalsUpdate: async ({ request }) => { stored = request; return { ok: true }; },
      approvalsNotifyBlockingPending: notifyPresenter,
      approvalsWaitForDecision,
      isApprovalExecutionOriginCurrent: async () => true,
      connectedServiceAction,
    });
    try {
      const result = await executor.execute(actionId, {
        machineId: 'machine', service: { pluginId: 'example.accounts', localId: 'service' }, modeId: 'password',
      }, {
        surface, authority, actionCaller: { kind: 'host' },
        serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'actor', actionRequestId: 'before-check',
        defaultSessionMachineId: 'machine',
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [actionId]: [surface] } }),
      });
      expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'approval_rejected' });
      expect(stored).toMatchObject({ status: 'open', automaticChecks: { phase: 'override', humanApprovalRequired: false } });
      expect(notifyPresenter.mock.calls).toEqual(pendingPhases.map(phase => [
        expect.objectContaining({
          artifactId: 'approval',
          request: phase === 'override' ? stored : expect.objectContaining({
            automaticChecks: expect.objectContaining({ phase, humanApprovalRequired: false }),
          }),
        }),
      ]));
      expect(approvalsWaitForDecision).toHaveBeenCalledOnce();
      expect(connectedServiceAction).not.toHaveBeenCalled();
    } finally { port.dispose(); }
  });

  it.each((['skipped', 'unavailable'] as const).flatMap(outcome =>
    (['host', 'workflowRun'] as const).map(callerKind => ({ outcome, callerKind }))))(
    'settles a before-wait admission with no Run as $outcome for $callerKind', async ({ outcome, callerKind }) => {
    const actionId = 'example.fixture/actions/write';
    let effects = 0;
    let effectAuthority: ActionExecutorContext['authority'];
    let stored: Parameters<NonNullable<ActionExecutorDeps['approvalsCreate']>>[0]['request'] | null = null;
    const port = createActionAutomationPortV1({ accountId: 'actor', seed: async () => ({ v: 1, rows: [
      { automationId: 'review', triggerId: 'before', triggerRevision: 1, workflowId: 'workflow', workflowRevision: 1,
        ownerAccountId: 'actor', actionIds: [actionId], phase: 'before', mode: 'wait', onFailure: 'refuse' },
    ] }), start: async () => ({ runs: [], notices: outcome === 'skipped'
      ? [{ code: 'action_automation_skipped', reason: 'causeSuppressed', automationId: 'review', triggerId: 'before', workflowId: 'workflow' }]
      : [] }) });
    // Approval persistence and the contributed effect host are external boundaries.
    const executor = createActionExecutor({ actionAutomations: port,
      approvalsCreate: async ({ request, prepareNewRequest }) => {
        const artifactId = 'approval';
        stored = await prepareNewRequest?.(artifactId) ?? request;
        return { artifactId, request: stored };
      },
      approvalsGet: async () => stored,
      approvalsUpdate: async ({ request }) => { stored = request; return { ok: true }; },
      isApprovalExecutionOriginCurrent: async () => true,
      invokeContributedAction: async ({ context }) => { effects++; effectAuthority = context.authority;
        return { ok: true, result: { applied: true } }; },
    });
    try {
      const context: ActionExecutorContext = {
        surface: callerKind === 'host' ? 'cli' : 'agent',
        authority: callerKind === 'host' ? 'present_user' : 'account_automation',
        actionCaller: callerKind === 'host' ? { kind: 'host' } : { kind: 'workflowRun', runId: 'check-run',
          authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
          authenticatedStarterV1: { requestRef: 'start-check', requester: { serverId: 'home', accountId: 'actor' } } },
        bypassApprovals: true,
        serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'actor', actionRequestId: 'no-run-request',
        defaultSessionMachineId: 'machine',
      };
      const selection = await port.select({ actionId, input: {}, context });
      expect(selection.before).toHaveLength(1);
      const result = await executor.execute('action.invoke', {
        action: { pluginId: 'example.fixture', localId: 'write' }, input: {},
      }, { ...context, actionAutomationAdmission: createActionAutomationInvocationV1({ actionId, context, selection, port })
      });
      expect(result, JSON.stringify(result)).toMatchObject(outcome === 'skipped' ? { ok: true } : { ok: false, errorCode: 'target_unavailable' });
      expect(effects).toBe(outcome === 'skipped' ? 1 : 0);
      if (outcome === 'skipped') expect(effectAuthority).toBe(context.authority);
    } finally { port.dispose(); }
  });

  it.each([
    ['builtin', 'wait'], ['contributed', 'wait'], ['builtin', 'notify'], ['contributed', 'notify'],
  ] as const)('publishes one settlement after a prepared %s before-%s check resumes', async (kind, mode) => {
    const actionId = kind === 'builtin' ? 'account.name.set' : 'example.fixture/actions/write';
    const events: ActionSettlementV1[] = [];
    let stored: Parameters<NonNullable<ActionExecutorDeps['approvalsCreate']>>[0]['request'] | null = null;
    let effects = 0;
    const port = createActionAutomationPortV1({ accountId: 'actor', seed: async () => ({ v: 1, rows: [
      { automationId: 'review', triggerId: 'before', triggerRevision: 1, workflowId: 'workflow', workflowRevision: 1,
        ownerAccountId: 'actor', actionIds: [actionId], phase: 'before', mode, ...(mode === 'wait' ? { onFailure: 'refuse' } : {}) },
      { automationId: 'review', triggerId: 'after', triggerRevision: 1, workflowId: 'workflow', workflowRevision: 1,
        ownerAccountId: 'actor', actionIds: [actionId], phase: 'after' },
    ] }), start: async ({ selected }) => ({ runs: selected.map(row => ({ automationId: row.automationId,
      triggerId: row.triggerId, runId: 'before-run' })), notices: mode === 'notify'
      ? [{ code: 'action_automation_skipped', reason: 'causeSuppressed', automationId: 'review', triggerId: 'before', workflowId: 'workflow' }]
      : [] }),
    settle: async ({ event }) => { events.push(event); } });
    const actionAutomations = { ...port, wait: async () => ({ state: 'succeeded' as const }) };
    // Approval storage and the contributed/Home effect hosts are external boundaries.
    const executor = createActionExecutor({ actionAutomations,
      approvalsCreate: async ({ request, prepareNewRequest }) => {
        const artifactId = 'approval';
        stored = await prepareNewRequest?.(artifactId) ?? request;
        return { artifactId, request: stored };
      },
      approvalsGet: async () => stored,
      approvalsUpdate: async ({ request }) => { stored = request; return { ok: true }; },
      isApprovalExecutionOriginCurrent: async () => true,
      homeDomainAction: async () => { effects++; return { name: 'Accepted', firstName: null, lastName: null, timestamp: 1 }; },
      invokeContributedAction: async ({ context }) => {
        effects++;
        const result = { ok: true as const, result: { applied: true } };
        return context.actionAutomationAdmission?.settle(result, context) ?? result;
      },
    });
    let context: ActionExecutorContext = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
      serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'actor', actionRequestId: 'prepared-request',
      defaultSessionMachineId: 'machine', bypassApprovals: true };
    try {
      if (kind === 'contributed') {
        // The contributed invocation owner admits the qualified selection before entering action.invoke.
        const selection = await port.select({ actionId, input: {}, context });
        context = { ...context, actionAutomationAdmission: createActionAutomationInvocationV1({ actionId,
          context, selection, port: actionAutomations }) };
      }
      const prepared = kind === 'builtin'
        ? await executor.prepare('account.name.set', { name: 'Accepted' }, context)
        : await executor.prepare('action.invoke', { action: { pluginId: 'example.fixture', localId: 'write' }, input: {} }, context);
      expect(prepared.kind, JSON.stringify(prepared)).toBe('ready');
      if (prepared.kind !== 'ready') throw new Error('Expected a prepared invocation');
      const result = await prepared.invocation.run();
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
      expect(effects).toBe(1);
      expect(events).toMatchObject([{ actionId, requestId: 'prepared-request', status: 'succeeded' }]);
      expect(events).toHaveLength(1);
      if (mode === 'notify') expect(result.automationNotices).toEqual([{ code: 'action_automation_skipped', reason: 'causeSuppressed',
        automationId: 'review', triggerId: 'before', workflowId: 'workflow' }]);
    } finally { port.dispose(); }
  });

  it.each(['after-only', 'after-failed', 'known-empty', 'unavailable'] as const)('retains the admitted %s snapshot through an ordinary human approval', async mode => {
    let storedRequest: Parameters<NonNullable<ActionExecutorDeps['approvalsCreate']>>[0]['request'] | null = null;
    const hasAfter = mode === 'after-only' || mode === 'after-failed';
    const events: ActionSettlementV1[] = [];
    const row = {
      automationId: 'review', triggerId: 'after', triggerRevision: 1, workflowId: 'review-workflow', workflowRevision: 1,
      ownerAccountId: 'actor', phase: 'after' as const, actionIds: ['account.name.set'],
    };
    const port = createActionAutomationPortV1({ accountId: 'actor', seed: async () => {
      if (mode === 'unavailable') throw Object.assign(new Error('unavailable'), { code: 'seed_unavailable' });
      return { v: 1, rows: hasAfter ? [row] : [] };
    }, settle: async ({ event }) => { events.push(event); } });
    let effects = 0;
    const writes: string[] = [];
    // Approval storage, Home HTTP and current host identity are external boundaries.
    const executor = createActionExecutor({ actionAutomations: port,
      approvalsCreate: async ({ request }) => { storedRequest = request; return { artifactId: 'approval' }; },
      approvalsGet: async () => storedRequest,
      approvalsUpdate: async ({ request }) => { storedRequest = request; writes.push(request.status); return { ok: true }; },
      isApprovalExecutionOriginCurrent: async () => true,
      homeDomainAction: async () => {
        effects++;
        return mode === 'after-only'
          ? { name: 'private-name', firstName: null, lastName: null, timestamp: 1 }
          : { ok: false, errorCode: 'forbidden', error: 'forbidden' };
      },
    });
    try {
      const pending = await executor.execute('account.name.set', { name: 'private-name' }, {
        surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' },
        serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'actor', actionRequestId: 'original-request',
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1,
          actions: { 'account.name.set': { approvalRequiredSurfaces: ['cli'] } } }),
      });
      expect(pending).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
      if (mode === 'unavailable') expect(pending.automationNotices)
        .toEqual([{ code: 'action_automations_not_checked', reason: 'seed_unavailable' }]);
      expect(events).toEqual([]);
      port.apply({ automationId: 'review', rows: hasAfter ? [] : [row] });
      const decided = await executor.execute('approval.request.decide', { artifactId: 'approval', decision: 'approve' }, {
        surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'actor',
      });
      if (mode === 'after-only') expect(decided).toMatchObject({ ok: true, result: { status: 'executed' } });
      else expect(decided).toMatchObject({ ok: true, result: { status: 'failed', execution: { errorCode: 'forbidden' } } });
      expect(effects).toBe(1);
      if (mode === 'after-only') expect(events).toMatchObject([
        { requestId: 'original-request', actionId: 'account.name.set', status: 'succeeded' },
      ]);
      expect(events).toHaveLength(mode === 'after-only' ? 1 : 0);
      // Without selected checks the person's decision claims the effect in the same write.
      expect(writes).toEqual([...(hasAfter ? ['approved'] : []), 'executing', mode === 'after-only' ? 'executed' : 'failed']);
      if (mode === 'unavailable') {
        const notices = [{ code: 'action_automations_not_checked', reason: 'seed_unavailable' }];
        expect(decided.automationNotices).toEqual(notices);
        if (!storedRequest) throw new Error('Missing approval execution receipt');
        expect(buildActionExecuteResultFromRecordedApprovalExecution(storedRequest)?.automationNotices).toEqual(notices);
      }
    } finally { port.dispose(); }
  });

  it.each(['effect', 'pending approval'] as const)('retains the unavailable-check notice on the %s result', async mode => {
    const port = createActionAutomationPortV1({ accountId: 'actor',
      // Seed HTTP, approval storage and Home-domain HTTP are external boundaries.
      seed: async () => { throw Object.assign(new Error('private-network-error'), { code: 'seed_unavailable' }); },
      settle: async () => { throw new Error('An unavailable selection cannot publish'); } });
    let effects = 0;
    const executor = createActionExecutor({ actionAutomations: port,
      approvalsCreate: async () => ({ artifactId: 'approval' }),
      homeDomainAction: async () => { effects++; return { ok: false, errorCode: 'forbidden', error: 'forbidden' }; } });
    try {
      const result = await executor.execute('account.name.set', { name: 'private-name' }, {
        surface: 'cli', authority: mode === 'effect' ? 'present_user' : 'account_automation',
        actionCaller: { kind: 'host' }, serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'actor',
        actionRequestId: 'notice-request',
        ...(mode === 'effect' ? { bypassApprovals: true } : { actionsSettings: ActionsSettingsV1Schema.parse({
          v: 1, actions: { 'account.name.set': { approvalRequiredSurfaces: ['cli'] } },
        }) }),
      });
      expect(result.automationNotices).toEqual([{ code: 'action_automations_not_checked', reason: 'seed_unavailable' }]);
      expect(JSON.stringify(result)).not.toContain('private-network-error');
      expect(effects).toBe(mode === 'effect' ? 1 : 0);
      expect(result).toMatchObject(mode === 'effect' ? { ok: false, errorCode: 'forbidden' }
        : { ok: true, result: { kind: 'approval_request_created', artifactId: 'approval', actionId: 'account.name.set' } });
    } finally { port.dispose(); }
  });

  it('settles each material Session target with its own request and subject', async () => {
    const events: ActionSettlementV1[] = [];
    const port = createActionAutomationPortV1({ accountId: 'actor', seed: async () => ({ v: 1, rows: [{
      automationId: 'auto', triggerId: 'trigger', triggerRevision: 1, workflowId: 'workflow', workflowRevision: 1,
      ownerAccountId: 'actor', actionIds: ['session.turn.cancel'], phase: 'after',
    }] }), settle: async ({ event }) => { events.push(event); } });
    let effects = 0;
    // Session RPC transport is the external boundary; selector/admission/settlement remain real.
    const executor = createActionExecutor({ actionAutomations: port,
      sessionTurnCancel: async () => { effects++; return { requested: true }; } });
    try {
      const result = await executor.execute('session.turn.cancel', { sessionId: { selector: 'workers' } }, {
        surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'actor', bypassApprovals: true,
        actionRequestId: 'parent-request', sessionTargetsV1: { actionId: 'session.turn.cancel', field: 'sessionId',
          targets: [{ serverId: 'home', sessionId: 's1' }, { serverId: 'home', sessionId: 's2' }], selector: true },
      });
      expect(result.ok).toBe(true);
      expect(effects).toBe(2);
      expect(events).toHaveLength(2);
      expect(new Set(events.map(event => event.requestId)).size).toBe(2);
      expect(events.map(event => event.subjects.filter(context => context.subject.kind === 'session')
        .map(context => context.subject.kind === 'session' ? context.subject.sessionId : undefined))).toEqual([['s1'], ['s2']]);
    } finally { port.dispose(); }
  });

  it('asks once for both shared phases of a native completion Action at admission', async () => {
    const actionId = DEPLOYMENT_DEPLOY_ACTION_ID_V1;
    const input = { serverId: 'home', environmentId: 'staging', expectedRevision: 1, requestKey: 'redeploy',
      targetLinkId: 'runtime', expectedTargetLinkRevision: 1, contentArtifactId: 'definition',
      contentHeaderVersion: 1, contentBodyVersion: 1 };
    const subject = { kind: 'environment', serverId: 'home', environmentId: 'staging' } as const;
    const shared = { automationId: 'shared', triggerRevision: 1, workflowId: 'workflow',
      workflowRevision: 1, ownerAccountId: 'author', actionIds: [actionId], reachesOthers: true,
      subjectKind: subject.kind, subjectKey: automationSubjectKeyV1(subject, 'workflow') };
    const rows = [
      { ...shared, triggerId: 'before', phase: 'before', mode: 'wait' },
      { ...shared, triggerId: 'after', phase: 'after' },
      { ...shared, triggerId: 'other-environment', phase: 'after',
        subjectKey: automationSubjectKeyV1({ ...subject, environmentId: 'other' }, shared.workflowId) },
      { ...shared, triggerId: 'own-after', phase: 'after', ownerAccountId: 'actor', subjectKey: automationSubjectKeyV1(subject) },
    ];
    const port = createActionAutomationPortV1({ accountId: 'actor', seed: async () => ({ v: 1, rows }),
      settle: async () => {} });
    const cards: unknown[] = [];
    const deploy = vi.fn(async () => ({ ok: false as const, errorCode: 'deployment_boundary_observed', error: 'deployment_boundary_observed' }));
    const executor = createExecutor({ actionAutomations: port, deploymentAction: deploy,
      resolveEnvironmentApprovalScope: async () => ({ scope: { kind: 'environment', environmentId: subject.environmentId } }),
      approvalsCreate: async ({ request }) => { cards.push(request); return { artifactId: 'check-consent' }; } });
    const requestId = 'native-redeploy';
    const context: ActionExecutorContext = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'actor', defaultSessionMachineId: 'machine',
      actionRequestId: requestId, presentUserConfirmation: { actionId, requestId, accountId: 'actor', serverId: 'home',
        target: null, inputDigest: authority.computeActionInputApprovalDigestV1(actionId, input) } };

    const result = await executor.execute(actionId, input, context);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true,
      result: { kind: 'approval_request_created', artifactId: 'check-consent' } });
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ automaticChecks: { phase: 'consent', consents: [
      { triggerId: 'before', decision: 'pending' }, { triggerId: 'after', decision: 'pending' },
    ] } });
    expect(deploy).not.toHaveBeenCalled();
  });

  it('keeps an external caller\'s own Before check with no Machine instead of skipping it', async () => {
    const row = { automationId: 'own', triggerId: 'before', triggerRevision: 1, workflowId: 'workflow',
      workflowRevision: 1, ownerAccountId: 'actor', actionIds: ['account.name.set'], phase: 'before', mode: 'wait' };
    const port = createActionAutomationPortV1({ accountId: 'actor', seed: async () => ({ v: 1, rows: [row] }),
      settle: async () => {} });
    let effects = 0;
    const profile = { name: 'QA', firstName: 'QA', lastName: null, timestamp: 1 };
    const executor = createExecutor({ actionAutomations: port,
      homeDomainAction: async () => { effects++; return profile; } });

    const result = await executor.execute('account.name.set', { name: 'QA' }, {
      surface: 'api', authority: 'account_automation', actionCaller: { kind: 'host' },
      serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'actor', bypassApprovals: true,
      externalActionCredential: { accountId: 'actor', principalId: 'token', credentialId: 'token',
        grant: credentials.API_TOKEN_FULL_GRANT_V1 },
    });
    // The own wait check is selected, so this host without approval custody refuses before the effect.
    expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
    expect(result).not.toHaveProperty('automationNotices');
    expect(effects).toBe(0);
  });

  it('observes an admitted pending deployment without evaluating its grant again', async () => {
    const grants = vi.spyOn(credentials, 'evaluateApiTokenGrantV1');
    const grant = { ...credentials.API_TOKEN_FULL_GRANT_V1 };
    const credential = { accountId: 'account', principalId: 'token', credentialId: 'token', grant };
    const input = { serverId: 'home', environmentId: 'environment', requestKey: 'deploy', targetLinkId: 'link' };
    const executor = createExecutor({
      resolveEnvironmentApprovalScope: async () => ({ scope: { kind: 'environment', environmentId: 'environment' } }),
      prepareDeploymentAction: async () => ({ observePendingOperation: async () => ({ ok: true,
        result: { ok: true, environmentId: 'environment', revision: 4, kind: 'pending', actionOperationId: 'operation' } }) }),
    });
    try {
      const prepared = await executor.prepare('deployments.deploy', input, {
        surface: 'api', authority: 'account_automation', serverId: 'home', bypassApprovals: true,
        externalActionCredential: credential, externalActionTarget: { kind: 'machine', machineId: 'machine' },
        externalActionExecutionAuthorization: { v: 1, token: 'signed', binding: {
          ...credential, serverIdentityId: 'home', custodianAccountId: 'account', installationId: 'installation',
          actionId: 'deployments.deploy', machineId: 'machine', target: { kind: 'machine', machineId: 'machine' },
          requestId: 'deploy', requestEnvelopeDigest: 'A'.repeat(43), environmentId: 'environment',
        } },
      });
      expect(prepared.kind, JSON.stringify(prepared)).toBe('ready');
      if (prepared.kind !== 'ready') throw new Error('Expected admitted pending operation');
      grants.mockClear();
      await expect(prepared.invocation.run()).resolves.toMatchObject({ ok: true, result: { kind: 'pending' } });
      expect(grants).not.toHaveBeenCalled();
    } finally { grants.mockRestore(); }
  });
  it('admits discussion participants once and spends the prepared machine-target grant at dispatch', async () => {
    const targets = vi.spyOn(credentials, 'isApiTokenGrantTargetMemberV1');
    const machineReads = vi.fn(async () => 'machine');
    const executor = createExecutor({
      resolveApiTokenGrantSessionMachineId: machineReads,
      discussionAction: async () => ({ v: 1, serverId: 'home', discussion: {
        id: 'discussion', ownerAccountId: 'account', title: 'Review', encryptionMode: 'plain',
        anchor: null, access: 'owner', keyReadiness: true, dataEncryptionKey: null, creationLocalId: 'review',
        latestMessage: { id: 'first', localId: 'first', seq: 1, authorAccountId: 'account',
          accountActor: { v: 1, accountId: 'account', profile: null }, producerV1: null, createdAt: 1 },
        messageSeq: 1, lastReadSeq: 1, unreadCount: 0, unreadMentionCount: 0,
        recentAuthorAccountIds: [], archivedAt: null,
        capabilities: { postMessages: true, rename: true, archive: true, restore: false, askAgent: true,
          sendToSession: true, manageAccess: true, leave: false },
      }, firstMessage: { id: 'first', localId: 'first', seq: 1, authorAccountId: 'account',
        accountActor: { v: 1, accountId: 'account', profile: null }, producerV1: null, createdAt: 1,
        discussionId: 'discussion', content: { v: 1, parts: [{ t: 'text', text: 'Review' }] }, mentionedAccountIds: [],
        messageRef: { kind: 'discussion', discussion: { serverId: 'home', discussionId: 'discussion' }, messageId: 'first' },
      } }),
    });
    try {
      const prepared = await executor.prepare('discussion.create', {
        title: 'Review', creationLocalId: 'review', firstMessage: { localId: 'first', content: {
          v: 1, parts: [{ t: 'text', text: 'Review' }],
        } }, participants: [{ kind: 'session', sessionId: 'allowed' }],
      }, { surface: 'ui', authority: 'present_user', serverId: 'home', bypassApprovals: true,
        externalActionCredential: { accountId: 'account', principalId: 'token', credentialId: 'token', grant: {
          v: 1, actions: { families: [], ids: ['discussion.create'] }, targets: { sessions: [], machines: ['machine'] },
          approve: false, origins: [], models: null, permissionModes: null, create: null,
        } },
      });
      expect(prepared.kind, JSON.stringify(prepared)).toBe('ready');
      if (prepared.kind !== 'ready') throw new Error('Expected admitted discussion');
      expect(machineReads).toHaveBeenCalledOnce();
      // The next request sees an unavailable lookup; this admitted invocation finishes.
      machineReads.mockRejectedValue(new Error('Machine lookup unavailable after admission'));
      const admissionEvaluations = targets.mock.calls.length;
      machineReads.mockClear();
      await expect(prepared.invocation.run()).resolves.toMatchObject({ ok: true });
      expect(targets).toHaveBeenCalledTimes(admissionEvaluations);
      expect(machineReads).not.toHaveBeenCalled();
    } finally { targets.mockRestore(); }
  });
  it.each(['cli', 'agent', 'mcp'] as const)('evaluates authority and credential scope once for a hook-wired %s Action request', async surface => {
    // Call-through instrumentation measures real admission, not a replacement policy.
    const admissions = vi.spyOn(authority, 'resolveCredentialActionAdmissionV1');
    const grants = vi.spyOn(credentials, 'evaluateApiTokenGrantV1');
    const normalizations = vi.spyOn(callerContext, 'normalizeActionCallerContext');
    const executor = createExecutor({
      interceptActionExecution: async ({ input }) => ({ status: 'continue', input }),
      observeActionExecution: async () => undefined,
      sessionStateFieldSet: async () => ({ updated: true }),
    });
    try {
      expect(await executor.execute('session.title.set', { sessionId: 'allowed', title: 'Title' }, {
        surface, authority: 'account_automation', defaultSessionId: 'allowed', bypassApprovals: true,
        externalActionCredential: { accountId: 'account', principalId: 'token', credentialId: 'token', grant: {
          v: 1, actions: { families: [], ids: ['session.title.set'] }, targets: { sessions: ['allowed'], machines: [] },
          approve: false, origins: [], models: null, permissionModes: null, create: null,
        } },
      })).toMatchObject({ ok: true });
      expect(admissions).toHaveBeenCalledTimes(1);
      expect(grants).toHaveBeenCalledTimes(1);
      expect(normalizations).toHaveBeenCalledTimes(1);
    } finally { admissions.mockRestore(); grants.mockRestore(); normalizations.mockRestore(); }
  });
  it.each([
    { actionId: 'session.title.set', input: { sessionId: 'session-1', title: 'Title' } },
    { actionId: 'session.manager.set', input: { sessionId: 'session-1', managerSessionId: null, expectedManagerSessionId: null } },
  ] as const)('passes admitted $actionId input into its domain without another parse', async ({ actionId, input }) => {
    const schema = getActionSpec(actionId).inputSchema;
    const safeParses = vi.spyOn(schema, 'safeParse');
    const parses = vi.spyOn(schema, 'parse');
    const executor = createExecutor({
      sessionStateFieldSet: async () => ({ updated: true }),
      sessionManagerSet: async () => ({ ok: true, sessionId: 'session-1', managerSessionId: null, attachedAt: null }),
    });
    try {
      const prepared = await executor.prepare(actionId, input, { surface: 'cli', bypassApprovals: true });
      expect(prepared.kind, JSON.stringify(prepared)).toBe('ready');
      if (prepared.kind !== 'ready') throw new Error('Expected admitted Session action');
      safeParses.mockClear();
      parses.mockClear();
      await expect(prepared.invocation.run()).resolves.toMatchObject({ ok: true });
      expect(safeParses).not.toHaveBeenCalled();
      expect(parses).not.toHaveBeenCalled();
    } finally {
      safeParses.mockRestore();
      parses.mockRestore();
    }
  });

  it.each(['direct', 'observed', 'no hook consumer', 'hook return'] as const)('admits %s input and adds no parses on run', async mode => {
    const schema = getActionSpec('session.list').inputSchema;
    // Instrument the real parser without replacing its validation behavior.
    const parses = vi.spyOn(schema, 'safeParse');
    const sessionList = vi.fn(async () => ({ sessions: [] }));
    const executor = createExecutor({ sessionList,
      ...(mode === 'observed' ? { observeActionExecution: async () => undefined } : {}),
      ...(mode === 'no hook consumer' ? { interceptActionExecution: async () => ({ status: 'unchanged' as const }) } : {}),
      ...(mode === 'hook return' ? { interceptActionExecution: async ({ input }) => ({ status: 'continue' as const, input }) } : {}),
    });
    try {
      const prepared = await executor.prepare('session.list', {}, { surface: 'cli' });
      expect(prepared.kind).toBe('ready');
      // A hook can mutate its operand in place, so its return remains an ingress.
      expect(parses).toHaveBeenCalledTimes(mode === 'hook return' ? 2 : 1);
      if (prepared.kind !== 'ready') throw new Error('Expected admitted list');
      parses.mockClear();
      await expect(prepared.invocation.run()).resolves.toMatchObject({ ok: true, result: { sessions: [] } });
      expect(parses).not.toHaveBeenCalled();
      expect(sessionList).toHaveBeenCalledOnce();
    } finally {
      parses.mockRestore();
    }
  });

  it.each(['replacement', 'in place'] as const)('refuses a transformed target beyond the admitted credential grant (%s)', async transform => {
    const sessionStateFieldSet = vi.fn(async () => ({ updated: true }));
    const executor = createExecutor({ sessionStateFieldSet,
      interceptActionExecution: async ({ input }) => {
        if (transform === 'in place') {
          if (!input || typeof input !== 'object' || !('sessionId' in input)) throw new Error('Expected Session operand');
          input.sessionId = 'outside';
          return { status: 'continue', input };
        }
        return { status: 'continue', input: { ...input as object, sessionId: 'outside' } };
      },
    });
    const result = await executor.execute('session.title.set', { sessionId: 'allowed', title: 'Title' }, {
      surface: 'cli', authority: 'account_automation', defaultSessionId: 'allowed',
      externalActionCredential: { accountId: 'account', principalId: 'token', credentialId: 'token', grant: {
        v: 1, actions: { families: [], ids: ['session.title.set'] }, targets: { sessions: ['allowed'], machines: [] },
        approve: false, origins: [], models: null, permissionModes: null, create: null,
      } },
    });
    expect(result).toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
    expect(sessionStateFieldSet).not.toHaveBeenCalled();
  });

  it.each([false, true])('diagnoses invalid generic Action inputs before interception (observed=%s)', async observed => {
    const interceptActionExecution = vi.fn(async () => ({ status: 'continue' as const, input: {} }));
    const executor = createExecutor(observed ? { interceptActionExecution } : {});
    expect(await executor.execute('session.title.set', { sessionId: 'session-1', title: 42 }, { surface: 'cli' }))
      .toMatchObject({ ok: false, errorCode: 'invalid_parameters', details: { issues: [{
        code: 'invalid_type', path: ['title'], expected: 'string',
      }] } });
    expect(interceptActionExecution).not.toHaveBeenCalled();
  });

  const runStartInput = {
    sessionId: 'session-1',
    intent: 'delegate',
    backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
    instructions: 'do it',
    permissionMode: 'read_only',
    retentionPolicy: 'ephemeral',
    runClass: 'bounded',
    ioMode: 'request_response',
  } as const;

  it('revalidates transformed input and executes once before observational after', async () => {
    const sequence: string[] = [];
    const sessionStateFieldSet = vi.fn(async (_args: unknown) => {
      sequence.push('execute');
      return { updated: true };
    });
    const interceptActionExecution = vi.fn(async (request: { input: unknown }) => {
      sequence.push('before');
      return {
        status: 'continue' as const,
        input: { ...(request.input as object), title: 'transformed' },
      };
    });
    const observeActionExecution = vi.fn(async () => {
      sequence.push('after');
      throw new Error('observer failure must not replace the action result');
    });
    const executor = createExecutor({
      sessionStateFieldSet,
      interceptActionExecution,
      observeActionExecution,
    });

    const result = await executor.execute(
      'session.title.set',
      { sessionId: 'session-1', title: 'original' },
      {
        surface: 'cli',
        actionCaller: { kind: 'plugin', pluginId: 'caller.plugin' },
      },
    );

    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(sequence).toEqual(['before', 'execute', 'after']);
    expect(sessionStateFieldSet).toHaveBeenCalledOnce();
    expect(sessionStateFieldSet).toHaveBeenCalledWith({
      context: expect.objectContaining({ surface: 'cli', actionCaller: { kind: 'plugin', pluginId: 'caller.plugin' } }),
      actionId: 'session.title.set', fieldId: 'display.title',
      sessionId: 'session-1', value: 'transformed',
    });
    expect(interceptActionExecution).toHaveBeenCalledWith(expect.objectContaining({
      actionId: 'session.title.set',
      input: { sessionId: 'session-1', title: 'original' },
      caller: { kind: 'plugin', pluginId: 'caller.plugin' },
    }));
    expect(observeActionExecution).toHaveBeenCalledWith(expect.objectContaining({
      actionId: 'session.title.set',
      input: { sessionId: 'session-1', title: 'transformed' },
      caller: { kind: 'plugin', pluginId: 'caller.plugin' },
      result: expect.objectContaining({ ok: true }),
    }));
  });

  it('distinguishes explicit rejection from a hook failure and never executes', async () => {
    const sessionStateFieldSet = vi.fn(async () => ({}));
    const observeActionExecution = vi.fn(async () => undefined);
    const executor = createExecutor({
      sessionStateFieldSet,
      observeActionExecution,
      interceptActionExecution: async () => ({
        status: 'rejected',
        code: 'policy_denied',
        message: 'Denied by policy',
      }),
    });

    const result = await executor.execute(
      'session.title.set',
      { sessionId: 'session-1', title: 'original' },
      { surface: 'cli', actionCaller: { kind: 'host' } },
    );

    expect(result).toMatchObject({
      ok: false,
      errorCode: 'action_interception_rejected',
      details: { code: 'policy_denied' },
    });
    expect(sessionStateFieldSet).not.toHaveBeenCalled();
    expect(observeActionExecution).not.toHaveBeenCalled();
  });

  it('rejects malformed transformed input before rights, approval, or action effects', async () => {
    const sessionStateFieldSet = vi.fn(async () => ({}));
    const readActionsSettings = vi.fn(() => ActionsSettingsV1Schema.parse({ v: 1 }));
    const executor = createExecutor({
      sessionStateFieldSet,
      readActionsSettings,
      interceptActionExecution: async () => ({
        status: 'continue',
        input: { sessionId: 'session-1', title: 42 },
      }),
    });

    const result = await executor.execute(
      'session.title.set',
      { sessionId: 'session-1', title: 'original' },
      { surface: 'cli', actionCaller: { kind: 'host' } },
    );

    expect(result).toMatchObject({ ok: false, errorCode: 'invalid_parameters', details: { issues: [{
      code: 'invalid_type', path: ['title'], expected: 'string',
    }] } });
    expect(readActionsSettings).not.toHaveBeenCalled();
    expect(sessionStateFieldSet).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: 'invalid initial input',
      input: {},
      interceptActionExecution: vi.fn(async () => ({ status: 'continue' as const, input: runStartInput })),
      expectedErrorCode: 'invalid_parameters',
    },
    {
      name: 'throwing hook',
      input: runStartInput,
      interceptActionExecution: vi.fn(async () => {
        throw new Error('hook failed');
      }),
      expectedErrorCode: 'action_interception_failed',
    },
    {
      name: 'rejected hook',
      input: runStartInput,
      interceptActionExecution: vi.fn(async () => ({ status: 'rejected' as const, code: 'policy_denied' })),
      expectedErrorCode: 'action_interception_rejected',
    },
    {
      name: 'failed hook',
      input: runStartInput,
      interceptActionExecution: vi.fn(async () => ({ status: 'failed' as const, code: 'plugin_hook_handler_failed' })),
      expectedErrorCode: 'action_interception_failed',
    },
    {
      name: 'invalid transformed input',
      input: runStartInput,
      interceptActionExecution: vi.fn(async () => ({ status: 'continue' as const, input: {} })),
      expectedErrorCode: 'invalid_parameters',
    },
  ])('classifies $name as owner-proven pre-dispatch failure for execution.run.start', async ({
    input,
    interceptActionExecution,
    expectedErrorCode,
  }) => {
    const executionRunStart = vi.fn(async () => ({
      runId: 'run_1',
      callId: 'call_1',
      sidechainId: 'call_1',
    }));
    const executor = createExecutor({ executionRunStart, interceptActionExecution });

    const result = await executor.execute(
      'execution.run.start' as any,
      input,
      { surface: 'cli', actionCaller: { kind: 'host' } },
    );

    expect(result).toMatchObject({
      ok: false,
      errorCode: expectedErrorCode,
    });
    expect(result).toHaveProperty('details', {
      executionRunStart: { v: 1, runCreation: 'noRunCreated' },
      ...(expectedErrorCode === 'invalid_parameters' ? { issues: expect.arrayContaining([
        expect.objectContaining({ code: 'invalid_value', path: ['retentionPolicy'],
          acceptedValues: ['ephemeral', 'resumable'] }),
      ]) } : {}),
    });
    expect(executionRunStart).not.toHaveBeenCalled();
  });

  it('classifies an invalid Plugin caller before interception as noRunCreated for execution.run.start', async () => {
    const executionRunStart = vi.fn(async () => ({
      runId: 'run_1',
      callId: 'call_1',
      sidechainId: 'call_1',
    }));
    const interceptActionExecution = vi.fn(async () => ({ status: 'continue' as const, input: runStartInput }));
    const executor = createExecutor({ executionRunStart, interceptActionExecution });

    await expect(executor.execute(
      'execution.run.start' as any,
      runStartInput,
      { surface: 'plugin', actionCaller: { kind: 'host' } },
    )).resolves.toEqual({
      ok: false,
      errorCode: 'plugin_action_caller_required',
      error: 'plugin_action_caller_required',
      details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' } },
    });
    expect(interceptActionExecution).not.toHaveBeenCalled();
    expect(executionRunStart).not.toHaveBeenCalled();
  });

  it('disables interception for one explicitly nested execution', async () => {
    const interceptActionExecution = vi.fn(async () => ({ status: 'rejected' as const }));
    const observeActionExecution = vi.fn(async () => undefined);
    const sessionStateFieldSet = vi.fn(async () => ({ updated: true }));
    const executor = createExecutor({ interceptActionExecution, observeActionExecution, sessionStateFieldSet });

    const result = await executor.execute(
      'session.title.set',
      { sessionId: 'session-1', title: 'nested' },
      {
        surface: 'cli',
        actionCaller: { kind: 'plugin', pluginId: 'hook.plugin' },
        bypassActionInterception: true,
      },
    );

    expect(result.ok).toBe(true);
    expect(sessionStateFieldSet).toHaveBeenCalledOnce();
    expect(interceptActionExecution).not.toHaveBeenCalled();
    expect(observeActionExecution).not.toHaveBeenCalled();
  });

  it('publishes the target after event only when a deferred approved action actually executes', async () => {
    let storedRequest: Parameters<NonNullable<ActionExecutorDeps['approvalsCreate']>>[0]['request'] | null = null;
    const sessionStateFieldSet = vi.fn(async () => ({ updated: true }));
    const interceptActionExecution = vi.fn(async (request: { input: unknown }) => ({
      status: 'continue' as const,
      input: request.input,
    }));
    const observer = Promise.withResolvers<void>();
    const observeActionExecution = vi.fn<NonNullable<ActionExecutorDeps['observeActionExecution']>>(
      ({ actionId }) => actionId === 'session.title.set' ? observer.promise : undefined,
    );
    const executor = createExecutor({
      sessionStateFieldSet,
      interceptActionExecution,
      observeActionExecution,
      readActionsSettings: context => ActionsSettingsV1Schema.parse({ v: 1, actions: { ['session.title.set']: { approvalRequiredSurfaces: [context.surface ?? 'ui'] } } }),
      approvalsCreate: async ({ request }) => {
        storedRequest = request;
        return { artifactId: 'approval-1' };
      },
      approvalsGet: async () => storedRequest,
      approvalsUpdate: async ({ request }) => {
        storedRequest = request;
        return { ok: true };
      },
      isApprovalExecutionOriginCurrent: async () => true,
    });

    const deferred = await executor.execute(
      'session.title.set',
      { sessionId: 'session-1', title: 'deferred' },
      {
        surface: 'plugin',
        serverId: 'server-1',
        defaultSessionMachineId: 'machine-1',
        actionRequestId: 'deferred-title-1',
        actionCaller: {
          kind: 'plugin',
          pluginId: 'caller.plugin',
          contributionLocalId: 'title-hook',
          sourceCustody: { kind: 'development', registeredRootId: 'root-1' },
        },
      },
    );
    expect(deferred).toMatchObject({
      ok: true,
      result: { kind: 'approval_request_created', artifactId: 'approval-1' },
    });
    expect(observeActionExecution.mock.calls.filter(([event]) => event.actionId === 'session.title.set')).toHaveLength(0);

    const deciding = executor.execute(
      'approval.request.decide',
      { artifactId: 'approval-1', decision: 'approve' },
      { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } },
    );
    let decision: Awaited<typeof deciding> | undefined;
    void deciding.then(result => { decision = result; });
    try {
      await vi.waitFor(() => expect(decision).toMatchObject({
        ok: true, result: { status: 'executed', execution: { ok: true } },
      }));
      expect(storedRequest).toMatchObject({ status: 'executed' });
    } finally {
      observer.resolve();
      await deciding;
    }

    expect(sessionStateFieldSet).toHaveBeenCalledOnce();
    expect(observeActionExecution.mock.calls.filter(([event]) => event.actionId === 'session.title.set'))
      .toEqual([[expect.objectContaining({
        input: { sessionId: 'session-1', title: 'deferred' },
        caller: { kind: 'host' },
        context: expect.objectContaining({ approvedActionReplay: expect.objectContaining({
          origin: expect.objectContaining({ caller: {
            kind: 'plugin',
            pluginId: 'caller.plugin',
            contributionLocalId: 'title-hook',
            sourceCustody: { kind: 'development', registeredRootId: 'root-1' },
            startedBy: 'trigger',
          } }),
        }) }),
        result: expect.objectContaining({ ok: true }),
      })]]);
  });

  it('publishes checking acceptance on an active operation while before-wait checks run and retains that operation after checks pass', async () => {
    const actionId = DEPLOYMENT_DEPLOY_ACTION_ID_V1;
    const input = {
      serverId: 'home',
      environmentId: 'staging',
      expectedRevision: 1,
      requestKey: 'redeploy',
      targetLinkId: 'runtime',
      expectedTargetLinkRevision: 1,
      contentArtifactId: 'definition',
      contentHeaderVersion: 1,
      contentBodyVersion: 1,
    };
    const rows = [{
      automationId: 'review',
      triggerId: 'before',
      triggerRevision: 1,
      workflowId: 'workflow',
      workflowRevision: 1,
      ownerAccountId: 'actor',
      actionIds: [actionId],
      phase: 'before' as const,
      mode: 'wait' as const,
      onFailure: 'refuse' as const,
    }];
    let resolveWait!: (result: { state: 'succeeded' }) => void;
    const waitGate = new Promise<{ state: 'succeeded' }>(resolve => { resolveWait = resolve; });
    const port = createActionAutomationPortV1({
      accountId: 'actor',
      seed: async () => ({ v: 1, rows }),
      start: async ({ selected }) => ({
        runs: selected.map(row => ({ automationId: row.automationId, triggerId: row.triggerId, runId: 'before-run' })),
        notices: [],
      }),
      settle: async () => {},
    });
    let stored: Parameters<NonNullable<ActionExecutorDeps['approvalsCreate']>>[0]['request'] | null = null;
    const ownerUpdates: unknown[] = [];
    const acceptances: unknown[] = [];
    const runActionOperation = vi.fn();
    let seenEffectOperationId: string | undefined;
    const executor = createExecutor({
      actionAutomations: { ...port, wait: async () => await waitGate },
      resolveEnvironmentApprovalScope: async () => ({ scope: { kind: 'environment', environmentId: 'staging' } }),
      approvalsCreate: async ({ request, prepareNewRequest }) => {
        const artifactId = 'checking-approval';
        stored = await prepareNewRequest?.(artifactId) ?? request;
        return { artifactId, request: stored };
      },
      approvalsGet: async () => stored,
      approvalsUpdate: async ({ request }) => { stored = request; return { ok: true }; },
      isApprovalExecutionOriginCurrent: async () => true,
      runActionOperation,
      deploymentAction: async (_actionId, _actionInput, actionContext) => {
        seenEffectOperationId = actionContext.operationAcceptance?.operationId;
        return { ok: true, environmentId: 'staging', revision: 2, deploymentId: 'dep-1', deploymentRevision: 1, state: 'succeeded' as const };
      },
    });
    try {
      const requestId = 'deploy-operation-check';
      const context: ActionExecutorContext = {
        surface: 'ui',
        authority: 'present_user',
        actionCaller: { kind: 'host' },
        serverId: 'home',
        serverIdentityId: 'home',
        runtimeAccountId: 'actor',
        defaultSessionMachineId: 'machine',
        actionRequestId: requestId,
        operationAcceptance: {
          operationId: 'deploy-op-1',
          actionId,
          accept: value => { acceptances.push(value); },
        },
        operationOwnerUpdate: {
          update: value => { ownerUpdates.push(value); },
        },
        presentUserConfirmation: {
          actionId,
          requestId,
          accountId: 'actor',
          serverId: 'home',
          target: null,
          inputDigest: authority.computeActionInputApprovalDigestV1(actionId, input),
        },
      };

      const pending = executor.execute(actionId, input, context);
      await vi.waitFor(() => expect(acceptances).toEqual([
        { kind: 'approval_request_created', artifactId: 'checking-approval', actionId },
      ]));
      expect(ownerUpdates).toContainEqual({
        progress: {
          phase: 'waiting_for_approval',
          label: 'Waiting for approval',
          approval: { kind: 'approval_request_created', artifactId: 'checking-approval', actionId },
        },
      });
      expect(seenEffectOperationId).toBeUndefined();

      resolveWait({ state: 'succeeded' });
      const result = await pending;
      expect(result).toMatchObject({
        ok: true,
        result: { ok: true, environmentId: 'staging', deploymentId: 'dep-1', state: 'succeeded' },
      });
      expect(ownerUpdates.at(-1)).toEqual({ progress: {} });
      expect(seenEffectOperationId).toBe('deploy-op-1');
      expect(runActionOperation).not.toHaveBeenCalled();
    } finally {
      resolveWait?.({ state: 'succeeded' });
      port.dispose();
    }
  });

  it('does not accept an intermediate approval when a before-wait trigger matches zero runs', async () => {
    const actionId = DEPLOYMENT_DEPLOY_ACTION_ID_V1;
    const input = {
      serverId: 'home',
      environmentId: 'staging',
      expectedRevision: 1,
      requestKey: 'redeploy-empty-wait',
      targetLinkId: 'runtime',
      expectedTargetLinkRevision: 1,
      contentArtifactId: 'definition',
      contentHeaderVersion: 1,
      contentBodyVersion: 1,
    };
    const port = createActionAutomationPortV1({
      accountId: 'actor',
      seed: async () => ({
        v: 1,
        rows: [{
          automationId: 'review',
          triggerId: 'before',
          triggerRevision: 1,
          workflowId: 'workflow',
          workflowRevision: 1,
          ownerAccountId: 'actor',
          actionIds: [actionId],
          phase: 'before' as const,
          mode: 'wait' as const,
          onFailure: 'refuse' as const,
        }],
      }),
      start: async () => ({
        runs: [],
        notices: [{
          code: 'action_automation_skipped',
          reason: 'conditionNotMatched',
          automationId: 'review',
          triggerId: 'before',
          workflowId: 'workflow',
        }],
      }),
      settle: async () => {},
    });
    let stored: Parameters<NonNullable<ActionExecutorDeps['approvalsCreate']>>[0]['request'] | null = null;
    const acceptances: unknown[] = [];
    const executor = createExecutor({
      actionAutomations: port,
      resolveEnvironmentApprovalScope: async () => ({ scope: { kind: 'environment', environmentId: 'staging' } }),
      approvalsCreate: async ({ request, prepareNewRequest }) => {
        const artifactId = 'skipped-approval';
        stored = await prepareNewRequest?.(artifactId) ?? request;
        return { artifactId, request: stored };
      },
      approvalsGet: async () => stored,
      approvalsUpdate: async ({ request }) => { stored = request; return { ok: true }; },
      isApprovalExecutionOriginCurrent: async () => true,
      deploymentAction: async () => ({
        ok: true, environmentId: 'staging', revision: 2, deploymentId: 'dep-2', deploymentRevision: 1, state: 'succeeded' as const,
      }),
    });
    try {
      const requestId = 'deploy-operation-empty-check';
      const result = await executor.execute(actionId, input, {
        surface: 'ui',
        authority: 'present_user',
        actionCaller: { kind: 'host' },
        serverId: 'home',
        serverIdentityId: 'home',
        runtimeAccountId: 'actor',
        defaultSessionMachineId: 'machine',
        actionRequestId: requestId,
        operationAcceptance: {
          operationId: 'deploy-op-empty',
          actionId,
          accept: value => { acceptances.push(value); },
        },
        presentUserConfirmation: {
          actionId,
          requestId,
          accountId: 'actor',
          serverId: 'home',
          target: null,
          inputDigest: authority.computeActionInputApprovalDigestV1(actionId, input),
        },
      });
      expect(result).toMatchObject({ ok: true, result: { ok: true, deploymentId: 'dep-2', state: 'succeeded' } });
      expect(acceptances).toEqual([]);
    } finally {
      port.dispose();
    }
  });

  async function createReviewedDeployBeforeWaitFixture(params: Readonly<{
    requestId: string;
    requestKey: string;
    onFailure: 'refuse' | 'ask';
    waitResult: { state: 'succeeded' } | { state: 'failed'; errorCode: string };
    readReview?: () => DeploymentReviewV1;
  }>) {
    const actionId = DEPLOYMENT_DEPLOY_ACTION_ID_V1;
    const compactInput = {
      serverId: 'home',
      environmentId: 'staging',
      requestKey: params.requestKey,
      targetLinkId: 'runtime',
    };
    const target = { kind: 'machine' as const, machineId: 'machine' };
    const envelope = { v: 1 as const, requestId: params.requestId, target, input: compactInput };
    const requestEnvelopeDigest = computeExternalActionRequestEnvelopeDigestV1(envelope);
    const publication = createDeploymentCandidatePublicationV1({
      serverIdentityId: 'home',
      accountId: 'actor',
      actionId,
      requestId: params.requestId,
      requestEnvelopeDigest,
      environmentId: 'staging',
      source: { id: 'project', revision: 1 },
    });
    const fullInput = {
      ...compactInput,
      expectedRevision: 1,
      expectedTargetLinkRevision: 1,
      contentArtifactId: publication.contentArtifactId,
      contentHeaderVersion: 1,
      contentBodyVersion: 2,
    };
    const preview = {
      summary: 'Deploy staging',
      deploymentReview: { environment: { id: 'staging', name: 'Staging' } },
    };
    const port = createActionAutomationPortV1({
      accountId: 'actor',
      seed: async () => ({
        v: 1,
        rows: [{
          automationId: 'review',
          triggerId: 'before',
          triggerRevision: 1,
          workflowId: 'workflow',
          workflowRevision: 1,
          ownerAccountId: 'actor',
          actionIds: [actionId],
          phase: 'before' as const,
          mode: 'wait' as const,
          onFailure: params.onFailure,
        }],
      }),
      start: async ({ selected }) => ({
        runs: selected.map(row => ({ automationId: row.automationId, triggerId: row.triggerId, runId: 'before-run' })),
        notices: [],
      }),
      settle: async () => {},
    });
    const state: { stored: Parameters<NonNullable<ActionExecutorDeps['approvalsCreate']>>[0]['request'] | null } = { stored: null };
    const deploymentAction = vi.fn(async () => ({
      ok: true as const,
      environmentId: 'staging',
      revision: 2,
      deploymentId: 'dep-reviewed',
      deploymentRevision: 1,
      state: 'succeeded' as const,
    }));
    const executor = createExecutor({
      actionAutomations: { ...port, wait: async () => params.waitResult },
      resolveEnvironmentApprovalScope: async () => ({ scope: { kind: 'environment', environmentId: 'staging' } }),
      approvalsCreate: async ({ request, prepareNewRequest }) => {
        const artifactId = `${params.requestId}-approval`;
        state.stored = await prepareNewRequest?.(artifactId) ?? request;
        return { artifactId, request: state.stored };
      },
      approvalsGet: async () => state.stored,
      approvalsUpdate: async ({ request }) => { state.stored = request; return { ok: true }; },
      isApprovalExecutionOriginCurrent: async () => true,
      prepareDeploymentAction: async ({ input }) => ({
        input: 'contentArtifactId' in input ? input : fullInput,
        preview: params.readReview?.() ?? preview,
      }),
      deploymentAction,
    });
    const preflightAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1,
      token: 'home-preflight-root',
      binding: {
        serverIdentityId: 'home',
        accountId: 'actor',
        custodianAccountId: 'actor',
        authentication: { kind: 'account', tokenEpoch: 1 },
        machineId: 'machine',
        installationId: 'installation',
        actionId,
        requestId: `${params.requestId}-preflight`,
        target,
        requestEnvelopeDigest,
        deploymentCandidatePublication: publication,
      },
    });
    const refusal = await executor.execute(actionId, compactInput, {
      surface: 'ui',
      authority: 'present_user',
      actionCaller: { kind: 'host' },
      serverId: 'home',
      serverIdentityId: 'home',
      runtimeAccountId: 'actor',
      defaultSessionMachineId: 'machine',
      actionRequestId: `${params.requestId}-preflight`,
      externalActionTarget: target,
      externalActionExecutionAuthorization: preflightAuthorization,
      originalActionEnvelope: { ...envelope, requestId: `${params.requestId}-preflight` },
    });
    if (refusal.ok || refusal.errorCode !== 'action_interactive_review_required') {
      port.dispose();
      throw new Error(`Expected carried review refusal, got: ${JSON.stringify(refusal)}`);
    }
    const details = refusal.details as { reviewDigest: string; review: { actionArgs: unknown; preview: unknown } };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1,
      token: 'home-verified-root',
      binding: {
        serverIdentityId: 'home',
        accountId: 'actor',
        custodianAccountId: 'actor',
        authentication: { kind: 'account', tokenEpoch: 1 },
        machineId: 'machine',
        installationId: 'installation',
        actionId,
        requestId: params.requestId,
        target,
        requestEnvelopeDigest,
        deploymentCandidatePublication: {
          ...publication,
          reviewed: {
            contentArtifactId: fullInput.contentArtifactId,
            contentHeaderVersion: fullInput.contentHeaderVersion,
            contentBodyVersion: fullInput.contentBodyVersion,
          },
        },
      },
    });
    const keys = installationKeyPairFixture();
    const context: ActionExecutorContext = {
      surface: 'ui',
      authority: 'present_user',
      actionCaller: { kind: 'host' },
      serverId: 'home',
      serverIdentityId: 'home',
      runtimeAccountId: 'actor',
      defaultSessionMachineId: 'machine',
      actionRequestId: params.requestId,
      externalActionTarget: target,
      externalActionExecutionAuthorization: authorization,
      originalActionEnvelope: envelope,
      signExternalActionApprovalInput: request => signExternalActionApprovalInputV1({
        ...request,
        authorizationToken: authorization.token,
        privateKey: keys.secretKey,
      }),
      presentUserConfirmation: {
        actionId,
        requestId: params.requestId,
        accountId: 'actor',
        serverId: 'home',
        target,
        inputDigest: authority.computeActionInputApprovalDigestV1(actionId, compactInput),
        reviewDigest: details.reviewDigest,
        reviewedDeploymentInput: details.review.actionArgs as ActionExecutorContext['presentUserConfirmation'] extends { reviewedDeploymentInput?: infer R } ? R : never,
      },
    };
    return { actionId, compactInput, fullInput, port, state, deploymentAction, executor, context, carriedReview: details };
  }

  it.each([
    { name: 'unchanged fleet', fleet: true, change: 'none', deploys: true },
    { name: 'first fleet receiver capacity', fleet: true, change: 'capacity', deploys: true },
    { name: 'second fleet receiver capacity', fleet: true, change: 'secondCapacity', deploys: true },
    { name: 'single receiver with a separate builder', fleet: false, change: 'capacity', deploys: true },
    { name: 'archive size read with the confirmed candidate', fleet: true, change: 'archive', deploys: true },
    { name: 'source revision', fleet: true, change: 'source', deploys: false },
    { name: 'reviewed receiver order', fleet: true, change: 'order', deploys: false },
  ])('binds consequences of an App-confirmed deployment: $name', async ({ fleet, change, deploys }) => {
    const reviewMachine = (machineId: string) => ({
      machineId,
      inspection: 'complete' as const,
      services: [],
      risks: [],
      environment: { id: 'staging', name: 'Staging' },
      revision: { kind: 'repository' as const, sha: 'a'.repeat(40) },
      buildSupport: { status: 'notObserved' as const, requestedPlatforms: ['linux/amd64'] },
      target: { engine: 'native' as const, requiresAwakeComputerAndDockerDesktop: false, domains: 'notDetermined' as const },
      receivingImageStagingDisk: { stagingFreeBytes: 4_000_000, archiveBytes: null as number | null },
    });
    const first = reviewMachine('receiver-a');
    const second = reviewMachine('receiver-b');
    const aggregate = (machines: readonly (typeof first)[]) => DeploymentReviewV1Schema.parse({
      ...machines[0],
      runtimeMachines: machines.map(review => ({ machineId: review.machineId, review })),
    });
    const firstReview = aggregate(fleet ? [first, second] : [first]);
    let review = firstReview;
    const fixture = await createReviewedDeployBeforeWaitFixture({
      requestId: 'deploy-confirmed-receiving-capacity',
      requestKey: 'deploy-confirmed-receiving-capacity',
      onFailure: 'refuse',
      waitResult: { state: 'succeeded' },
      readReview: () => review,
    });
    try {
      expect(fixture.carriedReview.review.preview).toMatchObject({ deploymentReview: firstReview });
      if (change === 'capacity') first.receivingImageStagingDisk.stagingFreeBytes = 3_900_000;
      if (change === 'secondCapacity') second.receivingImageStagingDisk.stagingFreeBytes = 3_900_000;
      if (change === 'archive') first.receivingImageStagingDisk.archiveBytes = 2_000_000;
      if (change === 'source') first.revision.sha = 'b'.repeat(40);
      review = aggregate(!fleet ? [first] : change === 'order' ? [second, first] : [first, second]);
      const result = await fixture.executor.execute(fixture.actionId, fixture.compactInput, fixture.context);
      const comparison = JSON.stringify({ approvedDigest: fixture.carriedReview.reviewDigest, result });
      if (deploys) {
        expect(result, comparison).toMatchObject({ ok: true, result: { deploymentId: 'dep-reviewed', state: 'succeeded' } });
        expect(fixture.deploymentAction).toHaveBeenCalledOnce();
      } else {
        expect(result, comparison).toMatchObject({
          ok: false,
          errorCode: 'action_interactive_review_required',
          details: { review: { preview: { deploymentReview: review } } },
        });
        expect(fixture.deploymentAction).not.toHaveBeenCalled();
      }
    } finally {
      fixture.port.dispose();
    }
  });

  it('resumes a UI-confirmed reviewed deployment after a before-wait check passes and keeps its pinned candidate', async () => {
    const fixture = await createReviewedDeployBeforeWaitFixture({
      requestId: 'deploy-reviewed-before-wait',
      requestKey: 'redeploy-reviewed',
      onFailure: 'refuse',
      waitResult: { state: 'succeeded' },
    });
    try {
      const result = await fixture.executor.execute(fixture.actionId, fixture.compactInput, fixture.context);
      expect(result, JSON.stringify(result)).toMatchObject({
        ok: true,
        result: { ok: true, environmentId: 'staging', deploymentId: 'dep-reviewed', state: 'succeeded' },
      });
      expect(fixture.deploymentAction).toHaveBeenCalledTimes(1);
      expect(fixture.deploymentAction).toHaveBeenCalledWith(
        fixture.actionId,
        expect.objectContaining(fixture.fullInput),
        expect.anything(),
        undefined,
      );
    } finally {
      fixture.port.dispose();
    }
  });

  it('refuses reviewed deployment approval replay with approval_stale when replayed candidate pins diverge from the signed root', async () => {
    const fixture = await createReviewedDeployBeforeWaitFixture({
      requestId: 'deploy-reviewed-stale-check',
      requestKey: 'redeploy-stale-candidate',
      onFailure: 'ask',
      waitResult: { state: 'failed', errorCode: 'command_failed' },
    });
    try {
      const pending = await fixture.executor.execute(fixture.actionId, fixture.compactInput, fixture.context);
      expect(pending).toMatchObject({
        ok: true,
        result: { kind: 'approval_request_created', artifactId: 'deploy-reviewed-stale-check-approval', actionId: fixture.actionId },
      });
      if (!fixture.state.stored || fixture.state.stored.v !== 2) throw new Error('Expected stored v2 approval request');
      fixture.state.stored = {
        ...fixture.state.stored,
        actionArgs: { ...fixture.fullInput, contentBodyVersion: 99 },
      };
      const replay = await fixture.executor.execute('approval.request.decide', {
        artifactId: 'deploy-reviewed-stale-check-approval',
        decision: 'approve',
      }, {
        surface: 'ui',
        authority: 'present_user',
        actionCaller: { kind: 'host' },
        serverId: 'home',
        serverIdentityId: 'home',
        runtimeAccountId: 'actor',
      });
      expect(replay, JSON.stringify(replay)).toMatchObject({
        ok: true,
        result: { status: 'failed', execution: { ok: false, errorCode: 'approval_stale', effectAttempted: false } },
      });
      expect(fixture.deploymentAction).not.toHaveBeenCalled();
    } finally {
      fixture.port.dispose();
    }
  });

  it('narrows Workflow-origin authorizedCandidate to deployments.deploy and keeps shared-requester refusal', async () => {
    const deploymentAction = vi.fn(async () => ({ ok: true, environmentId: 'staging', deploymentId: 'dep-workflow', state: 'succeeded' }));
    const executor = createActionExecutor({
      deploymentAction,
    });
    const target = { kind: 'machine' as const, machineId: 'machine' };
    const publication = createDeploymentCandidatePublicationV1({
      serverIdentityId: 'home',
      accountId: 'actor',
      actionId: 'deployments.deploy',
      requestId: 'workflow-deploy-req',
      requestEnvelopeDigest: 'c'.repeat(43),
      environmentId: 'staging',
      source: { id: 'project-1', revision: 1 },
    });
    const fullInput = {
      serverId: 'home',
      environmentId: 'staging',
      expectedRevision: 1,
      targetLinkId: 'target-1',
      expectedTargetLinkRevision: 1,
      contentArtifactId: publication.contentArtifactId,
      contentHeaderVersion: 1,
      contentBodyVersion: 1,
      requestKey: 'workflow-deploy-1',
    };
    const reviewed = {
      contentArtifactId: fullInput.contentArtifactId,
      contentHeaderVersion: fullInput.contentHeaderVersion,
      contentBodyVersion: fullInput.contentBodyVersion,
    };
    const makeAuth = (actionId: 'deployments.deploy' | 'deployments.teardown') => ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1,
      token: `workflow-${actionId}-root`,
      binding: {
        serverIdentityId: 'home',
        accountId: 'actor',
        custodianAccountId: 'actor',
        authentication: { kind: 'account', tokenEpoch: 1 },
        machineId: 'machine',
        installationId: 'installation',
        actionId,
        requestId: 'workflow-deploy-req',
        target,
        requestEnvelopeDigest: 'c'.repeat(43),
        workflowActionOrigin: { runId: 'setup-run-1', requestId: 'workflow-deploy-req' },
        deploymentCandidatePublication: {
          ...publication,
          reviewed,
        },
      },
    });
    const baseContext = (actionId: 'deployments.deploy' | 'deployments.teardown'): ActionExecutorContext => ({
      surface: 'cli',
      authority: 'account_automation',
      actionCaller: { kind: 'host' },
      serverId: 'home',
      serverIdentityId: 'home',
      runtimeAccountId: 'actor',
      defaultSessionMachineId: 'machine',
      actionRequestId: 'workflow-deploy-req',
      externalActionTarget: target,
      externalActionExecutionAuthorization: makeAuth(actionId),
    });

    // Shared requester must still be refused with approval_stale even on Workflow-origin deployments.deploy.
    const sharedRefusal = await executor.execute('deployments.deploy', fullInput, {
      ...baseContext('deployments.deploy'),
      actionRequestAttributionV1: {
        requestRef: 'shared-req-1',
        requester: { accountId: 'foreign-actor' },
        persona: { kind: 'person' },
      },
    });
    expect(sharedRefusal, JSON.stringify(sharedRefusal)).toMatchObject({
      ok: false,
      errorCode: 'approval_stale',
      effectAttempted: false,
    });
    expect(deploymentAction).not.toHaveBeenCalled();

    // Divergent candidate on Workflow-origin deployments.deploy must be refused with approval_stale.
    const divergentRefusal = await executor.execute('deployments.deploy', {
      ...fullInput,
      contentBodyVersion: 99,
    }, baseContext('deployments.deploy'));
    expect(divergentRefusal, JSON.stringify(divergentRefusal)).toMatchObject({
      ok: false,
      errorCode: 'approval_stale',
      effectAttempted: false,
    });
    expect(deploymentAction).not.toHaveBeenCalled();

    // Non-deploy Workflow-origin action (deployments.teardown) must not bypass the present-user confirmation branch.
    const teardownRefusal = await executor.execute('deployments.teardown', {
      serverId: 'home',
      environmentId: 'staging',
      expectedRevision: 1,
      targetLinkId: 'target-1',
      expectedTargetLinkRevision: 1,
      contentArtifactId: fullInput.contentArtifactId,
      contentHeaderVersion: fullInput.contentHeaderVersion,
      contentBodyVersion: fullInput.contentBodyVersion,
      reason: 'manual',
      requestKey: 'workflow-teardown-1',
    }, baseContext('deployments.teardown'));
    expect(teardownRefusal, JSON.stringify(teardownRefusal)).toMatchObject({
      ok: false,
      errorCode: 'approval_stale',
      effectAttempted: false,
    });
    expect(deploymentAction).not.toHaveBeenCalled();
  });
});
