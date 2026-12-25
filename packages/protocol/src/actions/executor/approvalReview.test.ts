import { describe, expect, it } from 'vitest';
import { ExternalActionExecutionAuthorizationV1Schema } from '../externalActionApi.js';
import { computeActionInputApprovalDigestV1 } from '../decisionAuthority.js';
import { readExternalActionBindingAuthority } from '../externalActionBindingAuthority.js';
import type { ActionExecutorContext } from './types.js';
import { resolveActionApprovalRouting } from '../actionApprovalPolicy.js';
import { getActionSpec } from '../actionSpecs.js';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '../../approvals/approvalRequestV1.js';
import { admitAccountActionInvokeConfirmationV1, admitDeliveredApprovalV1, admitPresentUserConfirmationV1, bindPresentUserActionConfirmationV1, recordPresentUserApprovalV1 } from './approvalReview.js';
import { admitDeploymentHomeInputV1 } from './deploymentHomeAdmission.js';

function consentContext(): ActionExecutorContext {
  const target = { kind: 'machine', machineId: 'machine-local' } as const;
  return {
    surface: 'plugin', authority: 'account_automation', actionCaller: { kind: 'plugin', pluginId: 'acme.parent' },
    runtimeAccountId: 'alice', serverId: 'home', serverIdentityId: 'home', actionRequestId: 'request',
    externalActionTarget: target,
    externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-proof', binding: {
      serverIdentityId: 'home', accountId: 'alice', custodianAccountId: 'alice',
      authentication: { kind: 'account', tokenEpoch: 0 }, installationId: 'installation',
      machineId: target.machineId, actionId: 'action.invoke', requestId: 'request', requestEnvelopeDigest: 'A'.repeat(43), target,
    } }),
    presentUserConfirmation: { actionId: 'action.invoke', requestId: 'request', accountId: 'alice',
      serverId: 'home', target, inputDigest: 'private-fingerprint' },
  };
}

describe('Account consent mismatch diagnostics', () => {
  it.each(['caller', 'authority', 'action'] as const)('distinguishes a failed %s origin comparison from a surface mismatch', changed => {
    const base = consentContext();
    const context: ActionExecutorContext = changed === 'caller' ? { ...base, actionCaller: { kind: 'host' } }
      : changed === 'authority' ? { ...base, authority: 'present_user' }
        : { ...base, presentUserConfirmation: { ...base.presentUserConfirmation!, actionId: 'execution.run.start' } };
    expect(admitAccountActionInvokeConfirmationV1({}, context, 'private-fingerprint'))
      .toEqual({ admitted: false, mismatch: { field: changed === 'authority' ? 'binding' : 'child_proof' } });
  });

  it.each(['account', 'binding', 'fingerprint_source', 'surface', 'child_proof'] as const)(
    'names only the failed %s comparison', field => {
      let context = consentContext();
      if (field === 'account') context = { ...context, runtimeAccountId: 'private-other-account' };
      if (field === 'binding') context = { ...context, actionRequestId: 'private-other-request' };
      if (field === 'surface') context = { ...context, surface: 'agent' };
      if (field === 'child_proof') context = { ...context, actionCaller: { kind: 'host' }, presentUserConfirmation: undefined };
      const result = admitAccountActionInvokeConfirmationV1({}, context,
        field === 'fingerprint_source' ? 'private-other-fingerprint' : 'private-fingerprint');
      expect(result).toEqual({ admitted: false, mismatch: { field } });
    },
  );

  it('consumes exact consent once and identifies reuse without widening authority', () => {
    const context = consentContext();
    expect(admitAccountActionInvokeConfirmationV1({}, context, 'private-fingerprint')).toEqual({ admitted: true });
    expect(admitAccountActionInvokeConfirmationV1({}, context, 'private-fingerprint'))
      .toEqual({ admitted: false, mismatch: { field: 'child_proof' } });
    expect(context.authority).toBe('account_automation');
  });

  it('retains the admitted host review path and diagnoses its actual comparison', () => {
    const input = { expectedContributorOccurrenceId: 'selected-occurrence' };
    const context: ActionExecutorContext = { ...consentContext(), surface: 'ui', authority: 'present_user',
      actionCaller: { kind: 'host' }, presentUserConfirmation: undefined,
      presentUserApproval: recordPresentUserApprovalV1({ actionId: 'action.invoke', input,
        requestId: 'request', decidingAccountId: 'alice' }) };
    expect(admitAccountActionInvokeConfirmationV1({ ...input, changed: true }, context, null))
      .toEqual({ admitted: false, mismatch: { field: 'fingerprint_source' } });
    expect(admitAccountActionInvokeConfirmationV1(input, context, null)).toEqual({ admitted: true });
    expect(admitAccountActionInvokeConfirmationV1(input, context, null))
      .toEqual({ admitted: false, mismatch: { field: 'child_proof' } });
  });
});

describe('a confirmed Crew update delivered to its Session', () => {
  const target = { kind: 'session', sessionId: 'lead-session' } as const;
  const update = { crewId: '0571a7c7-b278-4bd5-9f3d-4173d5e706cd', expectedRevision: { headerVersion: 1, bodyVersion: 3 },
    crew: { name: 'Release crew', members: [] }, sessionId: target.sessionId, editedRowIds: ['builder'] };

  function deliveredContext(bindingFields: Record<string, unknown> = {}): ActionExecutorContext {
    const confirmed = bindPresentUserActionConfirmationV1('crews.update', update, {
      surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, runtimeAccountId: 'alice',
      serverId: 'home', serverIdentityId: 'home', actionRequestId: 'request', externalActionTarget: target,
    });
    expect(confirmed.presentUserConfirmation).toBeDefined();
    return { ...confirmed,
      rpcSessionAuthorization: { kind: 'session.write', sessionId: target.sessionId, authority: 'sessionOwner' },
      externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-proof', binding: {
        serverIdentityId: 'home', accountId: 'alice', custodianAccountId: 'alice',
        authentication: { kind: 'account', tokenEpoch: 0 }, installationId: 'installation', machineId: 'machine-local',
        actionId: 'crews.update', requestId: 'request', requestEnvelopeDigest: 'A'.repeat(43), target, ...bindingFields,
      } }) };
  }

  it('consumes the confirmation once', () => {
    const context = deliveredContext();
    expect(admitPresentUserConfirmationV1('crews.update', update, context)).toMatchObject({ actionId: 'crews.update', requestId: 'request' });
    expect(admitPresentUserConfirmationV1('crews.update', update, context)).toBeNull();
  });

  it.each([
    ['another Crew', { ...update, crewId: 'ef5cb78f-d835-4b09-a581-d0111d22b1cb' }],
    ['another revision', { ...update, expectedRevision: { headerVersion: 1, bodyVersion: 4 } }],
    ['other edited rows', { ...update, editedRowIds: ['builder', 'reviewer'] }],
  ])('asks again for %s', (_name, input) => {
    expect(admitPresentUserConfirmationV1('crews.update', input, deliveredContext())).toBeNull();
  });

  it.each([
    ['no Home authorization', () => ({ ...deliveredContext(), externalActionExecutionAuthorization: undefined })],
    ['another requester', () => deliveredContext({ accountId: 'bob' })],
    ['another request', () => deliveredContext({ requestId: 'other-request' })],
    ['another Action', () => deliveredContext({ actionId: 'crews.delete' })],
    ['another Session', () => deliveredContext({ target: { kind: 'session', sessionId: 'other-session' } })],
    ['a terminal sign-in', () => deliveredContext({ authentication: { kind: 'terminal', tokenEpoch: 0 } })],
    ['a write by someone who does not own the Session', () => ({ ...deliveredContext(),
      rpcSessionAuthorization: { kind: 'session.write' as const, sessionId: target.sessionId } })],
    ['a confirmation attached to a request Home admitted from an Agent’s Session', () => deliveredContext({
      sessionActionSource: { machineId: 'machine-local', installationId: 'installation' },
      sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: target.sessionId, starterDepth: 0, turnDepth: 1 }, sourceTurnId: 'turn',
        callerPermissionMode: 'default', requestId: 'request' } })],
    ['a confirmation the Agent supplied', () => ({ ...deliveredContext(), surface: 'agent' as const,
      authority: 'account_automation' as const,
      actionCaller: { kind: 'session' as const, sessionId: target.sessionId, starterDepth: 0, turnDepth: 1 } })],
  ] as const)('asks again with %s', (_name, context) => {
    expect(admitPresentUserConfirmationV1('crews.update', update, context())).toBeNull();
  });

  // Update crew has no extra dialog, so the press arrives without a confirmation.
  const press = (bindingFields: Record<string, unknown> = {}): ActionExecutorContext => ({
    ...deliveredContext(bindingFields), presentUserConfirmation: undefined });
  const asks = (context: ActionExecutorContext) => resolveActionApprovalRouting({ actionId: 'crews.update',
    spec: getActionSpec('crews.update'), input: update, settings: { v: 1, actions: {} }, context }).required;

  it('runs the person’s own press without a second Ask', () => {
    expect(asks(press())).toBe(false);
  });

  it.each([
    ['an Agent', () => ({ ...press({
      sessionActionSource: { machineId: 'machine-local', installationId: 'installation' },
      sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: target.sessionId, starterDepth: 0, turnDepth: 1 }, sourceTurnId: 'turn',
        callerPermissionMode: 'default', requestId: 'request' } }), surface: 'agent' as const, authority: 'account_automation' as const,
      actionCaller: { kind: 'session' as const, sessionId: target.sessionId, starterDepth: 0, turnDepth: 1 } })],
    ['an Agent’s request that claims to be a press', () => press({
      sessionActionSource: { machineId: 'machine-local', installationId: 'installation' },
      sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: target.sessionId, starterDepth: 0, turnDepth: 1 }, sourceTurnId: 'turn',
        callerPermissionMode: 'default', requestId: 'request' } })],
    ['no Home authorization', () => ({ ...press(), externalActionExecutionAuthorization: undefined })],
    ['an authorization for another Action', () => press({ actionId: 'crews.delete' })],
    ['an authorization for another Session', () => press({ target: { kind: 'session', sessionId: 'other-session' } })],
    ['a terminal sign-in', () => press({ authentication: { kind: 'terminal', tokenEpoch: 0 } })],
    ['a write by someone who does not own the Session', () => ({ ...press(),
      rpcSessionAuthorization: { kind: 'session.write' as const, sessionId: target.sessionId } })],
  ] as const)('still asks for %s', (_name, context) => {
    expect(asks(context())).toBe(true);
  });
});

describe('terminal CLI confirmation binding', () => {
  function terminalContext(origin?: Readonly<{ runId: string; requestId: string }>): ActionExecutorContext {
    const target = { kind: 'machine', machineId: 'machine-local' } as const;
    const { binding } = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-proof', binding: {
      serverIdentityId: 'home', accountId: 'alice', custodianAccountId: 'alice',
      authentication: { kind: 'terminal', tokenEpoch: 0 }, installationId: 'installation',
      machineId: target.machineId, actionId: 'machines.managed.delete', requestId: 'request', requestEnvelopeDigest: 'A'.repeat(43), target,
      ...(origin ? { workflowActionOrigin: origin } : {}),
    } });
    return {
      surface: 'cli', authority: readExternalActionBindingAuthority(binding), actionCaller: { kind: 'host' },
      runtimeAccountId: 'alice', serverId: 'home', serverIdentityId: 'home', actionRequestId: 'request',
      externalActionTarget: target, externalActionExecutionAuthorization: { v: 1, token: 'fixture-proof', binding },
      presentUserConfirmation: { actionId: 'machines.managed.delete', requestId: 'request', accountId: 'alice',
        serverId: 'home', target, inputDigest: 'private-fingerprint' },
    };
  }

  it('refuses a Workflow-origin terminal root and keeps the direct terminal confirmation', () => {
    const input = { homeId: 'home', managedId: 'managed' };
    const confirmed = (context: ActionExecutorContext): ActionExecutorContext => ({ ...context,
      presentUserConfirmation: { ...context.presentUserConfirmation!,
        inputDigest: computeActionInputApprovalDigestV1('machines.managed.delete', input, context.sessionTargetsV1) } });
    expect(admitPresentUserConfirmationV1('machines.managed.delete', input,
      confirmed(terminalContext({ runId: 'run', requestId: 'request' })))).toBeNull();
    const direct = confirmed(terminalContext());
    expect(direct.authority).toBe('account_automation');
    expect(admitPresentUserConfirmationV1('machines.managed.delete', input, direct))
      .toMatchObject({ actionId: 'machines.managed.delete' });
    expect(direct.authority).toBe('account_automation');
    expect(admitPresentUserConfirmationV1('machines.managed.delete', input, direct)).toBeNull();
  });

  it('keeps a native credential child at its automated origin', () => {
    const actionId = 'machines.managed.credentials.install';
    const input = { homeId: 'home', managedId: 'managed', sessionId: 'session', bindingKey: 'binding',
      expectedResourceRevision: 1, expectedSourceRevision: 'source', expectedProviderTicket: 'ticket' };
    const base = terminalContext();
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ ...base.externalActionExecutionAuthorization,
      binding: { ...base.externalActionExecutionAuthorization!.binding, actionId,
        managedAdmission: { actionId, input },
        nativeCredentialSpawnChild: { requestId: 'parent-request', requestEnvelopeDigest: 'B'.repeat(43) } } });
    expect(admitPresentUserConfirmationV1(actionId, input, { ...base,
      externalActionExecutionAuthorization: authorization,
      presentUserConfirmation: { ...base.presentUserConfirmation!, actionId,
        inputDigest: computeActionInputApprovalDigestV1(actionId, input) },
    })).toBeNull();
  });

  it.each(['agent', 'plugin', 'account_ceiling', 'changed_input'] as const)(
    'does not spend terminal confirmation for %s', changed => {
      const input = { homeId: 'home', managedId: 'managed' };
      const base = terminalContext();
      const context: ActionExecutorContext = { ...base,
        ...(changed === 'agent' ? { surface: 'agent' as const } : {}),
        ...(changed === 'plugin' ? { actionCaller: { kind: 'plugin' as const, pluginId: 'acme.parent' } } : {}),
        ...(changed === 'account_ceiling' ? { externalActionExecutionAuthorization:
          ExternalActionExecutionAuthorizationV1Schema.parse({ ...base.externalActionExecutionAuthorization,
            binding: { ...base.externalActionExecutionAuthorization!.binding,
              authentication: { kind: 'account', tokenEpoch: 0 } } }) } : {}),
        presentUserConfirmation: { ...base.presentUserConfirmation!,
          inputDigest: computeActionInputApprovalDigestV1('machines.managed.delete', input) },
      };
      expect(admitPresentUserConfirmationV1('machines.managed.delete',
        changed === 'changed_input' ? { ...input, managedId: 'another-managed' } : input, context)).toBeNull();
      expect(context.authority).toBe('account_automation');
    },
  );
});

describe('present-user confirmation over a Deployment Home', () => {
  it('admits a host confirmation stated with the saved profile id after the executor names the portable Home', () => {
    const context: ActionExecutorContext = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      runtimeAccountId: 'owner', serverId: 'home-profile', serverIdentityId: 'srv_portable_home', actionRequestId: 'teardown-request' };
    const stated = { serverId: 'home-profile', environmentId: 'environment', requestKey: 'key', reason: 'manual', removeEnvironment: true };
    const confirmed = bindPresentUserActionConfirmationV1('deployments.teardown', stated, context);
    // The executor names the Home before digests (deploymentHomeAdmission); the confirmation must answer that same intent.
    const admitted = admitDeploymentHomeInputV1(stated, confirmed, undefined);
    if (!('input' in admitted)) throw new Error('Expected the admitted Home input');
    expect(admitPresentUserConfirmationV1('deployments.teardown', admitted.input, confirmed)).not.toBeNull();
  });
});

describe('an Agent’s approved request delivered to its Session', () => {
  const actionId = 'session.notes.set';
  const input = { sessionId: 'target-session', notes: 'Check the release notes' };
  const caller = { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 } as const;
  const approved = ApprovalRequestV2Schema.parse({ v: 2, status: 'executing', createdAtMs: 1, updatedAtMs: 2,
    createdBy: { surface: 'agent', sessionId: caller.sessionId }, requestedSurface: 'agent', summary: 'Set notes',
    actionId, actionArgs: input, approval: { flow: 'deferred', result: 'required' },
    decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user' },
    executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', caller, serverId: 'home', serverIdentityId: 'home',
      accountId: 'alice', sessionId: input.sessionId, actionId, requestId: 'request' } });
  const delivered: ActionExecutorContext = { surface: 'agent', authority: 'account_automation', actionCaller: caller,
    runtimeAccountId: 'alice', serverId: 'home', serverIdentityId: 'home', actionRequestId: 'request', deliveredApprovalArtifactId: 'ask',
    rpcSessionAuthorization: { kind: 'session.write', sessionId: input.sessionId } };
  const isThisHome = (serverId: string) => serverId === 'home';
  const withOrigin = (origin: Partial<ApprovalRequestV2['executionOriginV1']>) =>
    ({ request: { ...approved, executionOriginV1: { ...approved.executionOriginV1, ...origin } } as ApprovalRequestV2 });

  it('recognises the request its host is running', () => {
    expect(admitDeliveredApprovalV1(actionId, input, delivered, approved, isThisHome)).toMatchObject({ artifactId: 'ask', actionId,
      requestId: 'request', decidingAccountId: 'alice' });
    // The same id again, while its host is still running it, carries out nothing.
    expect(admitDeliveredApprovalV1(actionId, input, delivered, approved, isThisHome)).toBeNull();
    expect(admitDeliveredApprovalV1(actionId, input, { ...delivered, deliveredApprovalArtifactId: 'other-ask' }, approved, isThisHome)).not.toBeNull();
  });

  it.each<[string, Partial<{ action: 'session.notes.set' | 'session.role.set'; input: unknown; context: Partial<ActionExecutorContext>; request: ApprovalRequestV2 | null }>]>([
    ['no record', { request: null }],
    ...(['open', 'approved', 'rejected', 'canceled', 'executed', 'failed', 'outcome_unknown'] as const).map(status =>
      [`a request that is ${status}`, { request: { ...approved, status } as ApprovalRequestV2 }] as [string, { request: ApprovalRequestV2 }]),
    ['a declined request', { request: { ...approved, decision: { kind: 'reject', decidedAtMs: 2, authority: 'present_user' } } as ApprovalRequestV2 }],
    ['a decision no person made', { request: { ...approved, decision: { kind: 'approve', decidedAtMs: 2 } } as ApprovalRequestV2 }],
    ['another Action', { action: 'session.role.set' }],
    ['other input', { input: { ...input, notes: 'Something else' } }],
    ['another request', { context: { actionRequestId: 'other' } }],
    ['another asking Session', { context: { actionCaller: { ...caller, sessionId: 'other-session' } } }],
    ['another Account', { context: { runtimeAccountId: 'bob' } }],
    ['another Home', withOrigin({ serverId: 'other', serverIdentityId: 'other' })],
    ['another target Session', { context: { rpcSessionAuthorization: { kind: 'session.write', sessionId: 'other-session' } } }],
    ['a call that no Session received', { context: { rpcSessionAuthorization: undefined } }],
    ['a request from a person', withOrigin({ caller: { kind: 'host' } })],
  ])('refuses %s', (_name, changed) => {
    expect(admitDeliveredApprovalV1(changed.action ?? actionId, changed.input ?? input,
      { ...delivered, deliveredApprovalArtifactId: 'refused-ask', ...changed.context },
      changed.request === undefined ? approved : changed.request, isThisHome)).toBeNull();
  });
});

describe('an Agent’s approved Session start on the computer made for it', () => {
  const actionId = 'session.spawn_new';
  const caller = { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 } as const;
  const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
  const start = { directory: { kind: 'managed' }, agentTarget, title: 'Release notes', profileId: 'reviewer',
    sessionPlacement: { kind: 'preset', homeId: 'home', presetId: 'cloud' } };
  const approved = ApprovalRequestV2Schema.parse({ v: 2, status: 'executing', createdAtMs: 1, updatedAtMs: 2,
    createdBy: { surface: 'agent', sessionId: caller.sessionId }, requestedSurface: 'agent', summary: 'Start a Session',
    actionId, actionArgs: start, approval: { flow: 'deferred', result: 'required' },
    decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user' },
    executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', caller, serverId: 'home', serverIdentityId: 'home',
      accountId: 'alice', actionId, requestId: 'request' } });
  const controller = { machineId: 'manager', installationId: 'manager-installation' };
  const received = { ...start, executionTarget: { serverId: 'home', machineId: 'new-computer' }, sessionPlacement: { kind: 'managed' },
    managedCreation: { homeId: 'home', managedId: 'managed', controller } };
  const target = { kind: 'machine', machineId: 'new-computer' } as const;
  const root = (binding: object = {}) => ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-proof', binding: {
    serverIdentityId: 'home', accountId: 'alice', custodianAccountId: 'alice', authentication: { kind: 'terminal', tokenEpoch: 0 },
    installationId: 'installation', machineId: target.machineId, actionId, requestId: 'request', requestEnvelopeDigest: 'A'.repeat(43), target,
    managedContinuation: { managedId: 'managed', creationRequestId: 'request', expectedIntentRevision: 0, controller,
      acquireRequestEnvelopeDigest: 'B'.repeat(43) }, ...binding } });
  const context: ActionExecutorContext = { surface: 'agent', authority: 'account_automation', actionCaller: caller,
    runtimeAccountId: 'alice', serverId: 'home', serverIdentityId: 'home', actionRequestId: 'request', deliveredApprovalArtifactId: 'start-ask',
    externalActionExecutionAuthorization: root(), managedContinuationSessionCreationTag: 'creation-tag' };
  const isThisHome = (serverId: string) => serverId === 'home';

  it('counts the recorded answer once', () => {
    expect(admitDeliveredApprovalV1(actionId, received, context, approved, isThisHome)).toMatchObject({ artifactId: 'start-ask', actionId,
      requestId: 'request', decidingAccountId: 'alice' });
    expect(admitDeliveredApprovalV1(actionId, received, context, approved, isThisHome)).toBeNull();
  });

  it.each<[string, Partial<{ input: unknown; context: Partial<ActionExecutorContext>; request: ApprovalRequestV2 | null }>]>([
    ['no record', { request: null }],
    ...(['open', 'rejected', 'executed', 'failed'] as const).map(status =>
      [`a request that is ${status}`, { request: { ...approved, status } as ApprovalRequestV2 }] as [string, { request: ApprovalRequestV2 }]),
    ['a decision no person made', { request: { ...approved, decision: { kind: 'approve', decidedAtMs: 2 } } as ApprovalRequestV2 }],
    ['another Agent', { input: { ...received, agentTarget: { ...agentTarget, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } }],
    ['another Role', { input: { ...received, profileId: 'author' } }],
    ['another title', { input: { ...received, title: 'Something else' } }],
    ['another computer', { input: { ...received, executionTarget: { serverId: 'home', machineId: 'other-computer' } } }],
    ['another creation in the input', { input: { ...received, managedCreation: { ...received.managedCreation, managedId: 'other' } } }],
    ['another request', { context: { actionRequestId: 'other', externalActionExecutionAuthorization: root({ requestId: 'other' }) } }],
    ['a computer made for another request', { context: { externalActionExecutionAuthorization: root({ managedContinuation: {
      managedId: 'managed', creationRequestId: 'other', expectedIntentRevision: 0, controller, acquireRequestEnvelopeDigest: 'B'.repeat(43) } }) } }],
    ['another Account', { context: { runtimeAccountId: 'bob', externalActionExecutionAuthorization: root({ accountId: 'bob', custodianAccountId: 'bob' }) } }],
    ['another asking Session', { context: { actionCaller: { ...caller, sessionId: 'other-session' } } }],
    ['another start on that computer', { context: { managedContinuationSessionCreationTag: undefined } }],
  ])('refuses %s', (_name, changed) => {
    expect(admitDeliveredApprovalV1(actionId, changed.input ?? received,
      { ...context, deliveredApprovalArtifactId: 'refused-start-ask', ...changed.context },
      changed.request === undefined ? approved : changed.request, isThisHome)).toBeNull();
  });
});
