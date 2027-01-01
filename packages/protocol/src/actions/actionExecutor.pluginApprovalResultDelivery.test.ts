import { describe, expect, it } from 'vitest';
import { TargetActionApprovalRequestV1Schema, type TargetActionApprovalRequestV1 } from '../approvals/targetActionApprovalRequestV1.js';
import { admitTargetActionApprovalTransition } from '../approvals/targetActionApprovalRequestTransition.js';
import { createActionExecutor } from './actionExecutor.js';
import { materializeActionRequestAttributionV1 } from './actionRequestAttributionV1.js';
import { ExternalActionExecutionAuthorizationV1Schema } from './externalActionApi.js';
import { computeExternalActionRequestEnvelopeDigestV1 } from './externalActionExecutionAuthorization.js';
import { computeActionInputApprovalDigestV1 } from './decisionAuthority.js';
import { buildTargetActionApprovalDecisionResult, createTargetActionApprovalDecision } from './targetActionApprovalDecision.js';
import { restorePluginErrorFromWire } from '../plugins/errors.js';
import { rejectUnavailableSessionInputV1, SESSION_INPUT_MACHINE_DISCONNECTED_PHASE_V1 } from '../sessions/messages/sessionInputAdmission.js';
import type { ActionExecutorContext, ActionExecutorDeps } from './executor/types.js';

type Delivery = NonNullable<ActionExecutorDeps['sessionSendMessage']>;
const localId = 'approval-result:plugin-ask';
const input = { title: 'private operand' };
const invocation = { action: { pluginId: 'acme.tickets', localId: 'write' }, input };

/** A guest's Ask binds the Session call Home admitted for them; the token and signature are opaque here. */
function signedGuestOrigin(actionRequestAttributionV1: ReturnType<typeof materializeActionRequestAttributionV1>) {
  const target = { kind: 'session' as const, sessionId: 'asking-session' };
  return { target, callerPermissionMode: 'default', sessionInputSource: { sourceSessionId: 'asking-session', sourceTurnId: 'turn', via: 'action' },
    externalActionInputSignature: 'a'.repeat(4412),
    externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-issued', binding: {
      accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 }, serverIdentityId: 'srv_home',
      machineId: 'machine', installationId: 'installation', actionId: 'action.invoke', requestId: 'ask', target,
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId: 'ask', target, input: invocation }),
      sessionActionOrigin: { v: 1, actionRequestAttributionV1, sourceTurnId: 'turn', callerPermissionMode: 'default', requestId: 'ask',
        caller: { kind: 'session', sessionId: 'asking-session', starterDepth: 0, turnDepth: 0 } },
      sessionActionSource: { machineId: 'machine', installationId: 'installation' } } }) };
}

/** Artifact storage, the plugin's own run and the Session sender are the boundaries; decision and publication stay real. */
function pluginAsk(options: Readonly<{ sender?: 'owner' | 'guest'; caller?: 'session' | 'host'; waits?: boolean; fails?: boolean;
  deliver?: Delivery; isRequesterSourceCurrent?: () => Promise<boolean> }> = {}) {
  const guest = options.sender === 'guest';
  const attribution = materializeActionRequestAttributionV1({ requestRef: 'original-input',
    requester: { serverId: 'home', accountId: guest ? 'guest' : 'owner' },
    persona: { serverId: 'home', sessionId: 'asking-session' }, origin: null });
  let stored = TargetActionApprovalRequestV1Schema.parse({ v: 1, kind: 'plugin_target_action', status: 'open',
    createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'agent' }, requestedSurface: 'agent',
    qualifiedActionId: 'acme.tickets/actions/write', input, secretInputPaths: [],
    sourceCustody: { kind: 'development', registeredRootId: 'root' }, policyFingerprint: 'a'.repeat(64),
    subjectFingerprint: 'b'.repeat(64), summary: 'Write a ticket',
    replayPlacement: { serverId: 'home', machineId: 'machine', defaultSessionId: 'asking-session' },
    ...(options.waits ? { approvalInputCustody: 'live_only' } : {}),
    executionOriginV1: { v: 1, surface: 'agent', authority: 'account_automation', actionId: 'action.invoke', requestId: 'ask',
      accountId: 'owner', serverId: 'home', serverIdentityId: 'srv_home', machineId: 'machine', sessionId: 'asking-session',
      ...(options.caller === 'host' ? {} : { requesterSessionMachineId: 'machine' }),
      caller: options.caller === 'host' ? { kind: 'host' }
        : { kind: 'session', sessionId: 'asking-session', starterDepth: 0, turnDepth: 0 },
      actionRequestAttributionV1: attribution, ...(guest ? signedGuestOrigin(attribution) : {}) },
    ...(guest ? { requesterConfirmation: { requestRef: 'original-input', requesterAccountId: 'guest', executionAccountId: 'owner',
      personaSessionRef: { serverId: 'home', sessionId: 'asking-session' }, inputDigest: computeActionInputApprovalDigestV1('action.invoke',
        invocation) } } : {}),
  });
  let runs = 0;
  const deliveries: Parameters<Delivery>[0][] = [];
  const read = async () => stored;
  const update = async ({ request }: Readonly<{ request: TargetActionApprovalRequestV1 }>) => {
    const admitted = admitTargetActionApprovalTransition(stored, request);
    if (admitted.ok) stored = TargetActionApprovalRequestV1Schema.parse(JSON.parse(JSON.stringify(request)));
    return admitted;
  };
  const executor = createActionExecutor({
    approvalsGet: read, approvalsUpdate: async () => { throw new Error('A plugin request has its own writer'); },
    targetActionApprovalReplay: createTargetActionApprovalDecision({ read, update,
      isRequesterSourceCurrent: options.isRequesterSourceCurrent ?? (async () => true),
      executeApproved: async ({ request, persist, nextTimestamp }) => {
        const executing = TargetActionApprovalRequestV1Schema.parse({ ...request, status: 'executing' });
        const refused = await persist(executing);
        if (refused) return refused;
        runs += 1;
        const settled = TargetActionApprovalRequestV1Schema.parse({ ...executing, status: options.fails ? 'failed' : 'executed',
          execution: { executedAtMs: nextTimestamp(executing), ...(options.fails
            ? { ok: false, errorCode: 'ticket_closed', error: 'ticket_closed' } : { ok: true, result: { ticket: 7 } }) } });
        return await persist(settled) ?? buildTargetActionApprovalDecisionResult(settled);
      } }),
    sessionSendMessage: async args => {
      deliveries.push(args);
      return await (options.deliver ?? (async sent => ({ status: 'accepted', localId: sent.localId! })))(args);
    },
  } as Partial<ActionExecutorDeps>);
  const decide = (decision: 'approve' | 'reject', accountId = guest ? 'guest' : 'owner', context: Partial<ActionExecutorContext> = {}) =>
    executor.execute('approval.request.decide', { artifactId: 'plugin-ask', decision }, {
      surface: 'rpc', authority: 'present_user', runtimeAccountId: 'owner', serverId: 'home', serverIdentityId: 'srv_home',
      // The deciding person looks at another Session; the answer still goes to the one that asked.
      defaultSessionId: 'other-session',
      ...(guest ? { requesterApprovalDecision: { sessionId: 'asking-session', isCurrent: async () => true,
        actor: { kind: 'accountUser', accountId, relationship: accountId === 'owner' ? 'owner' : 'sharedApprover' } } } : {}),
      ...context });
  const replay = () => executor.replayApprovedApprovalRequest({ artifactId: 'plugin-ask', callerAuthority: 'account_automation',
    currentAccount: { accountId: 'owner', serverId: 'home', serverIdentityId: 'srv_home' } });
  /** The asking computer's own Account feed names the finished request. */
  const feedPass = () => executor.replayApprovedApprovalRequest({ artifactId: 'plugin-ask', publishRecordedResultForMachineId: 'machine',
    currentAccount: { accountId: 'owner', serverId: 'home', serverIdentityId: 'srv_home' } });
  return { decide, replay, feedPass, deliveries, read: () => stored, runs: () => runs,
    messages: () => deliveries.map(sent => [sent.sessionId, sent.localId, JSON.parse(sent.message)]) };
}

describe('the result of a plugin Action a Session asked for', () => {
  it('keeps the same requester Ask open during a Home outage and executes it once after recovery', async () => {
    let currentness: 'stale' | 'unavailable' | 'current' = 'stale';
    const ask = pluginAsk({ sender: 'guest', isRequesterSourceCurrent: async () => {
      if (currentness === 'unavailable') throw restorePluginErrorFromWire({ code: 'project_requester_home_unavailable', retryable: true });
      return currentness === 'current';
    } });
    const open = ask.read();
    expect(await ask.decide('approve')).toMatchObject({ ok: false, errorCode: 'approval_stale' });
    currentness = 'unavailable';
    expect(await ask.decide('approve')).toMatchObject({ ok: false, errorCode: 'project_requester_home_unavailable' });
    expect(ask.read()).toEqual(open);
    expect(ask.runs()).toBe(0);
    expect(ask.deliveries).toEqual([]);

    currentness = 'current';
    expect(await ask.decide('approve')).toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(await ask.decide('approve')).toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(ask.runs()).toBe(1);
    expect(ask.deliveries).toHaveLength(1);
  });

  it.each(['owner', 'guest'] as const)('reaches the asking Session once when %s answers', async sender => {
    for (const [decision, fails, expected] of [
      ['approve', false, { status: 'executed', execution: { ok: true, result: { ticket: 7 } } }],
      ['approve', true, { status: 'failed', execution: { ok: false, errorCode: 'ticket_closed' } }],
      ['reject', false, { status: 'rejected' }],
    ] as const) {
      const ask = pluginAsk({ sender, fails });
      expect(await ask.decide(decision)).toMatchObject({ ok: true, result: { status: expected.status,
        delivery: { status: 'accepted', localId } } });
      expect(ask.messages()).toEqual([['asking-session', localId,
        expect.objectContaining({ artifactId: 'plugin-ask', actionId: 'acme.tickets/actions/write', ...expected,
          ...('execution' in expected ? { execution: expect.objectContaining(expected.execution) } : {}) })]]);
      expect(ask.deliveries[0]!.message).not.toContain('private operand');
      expect(ask.read()).toMatchObject({ status: expected.status, delivery: { status: 'accepted', localId } });
      // A repeat reads the kept receipt; it neither sends nor runs again.
      expect(await ask.decide(decision)).toMatchObject({ ok: true });
      // A repeat without the guest is refused, as for a built-in Action.
      expect(await ask.replay()).toMatchObject(sender === 'guest' ? { ok: false, errorCode: 'present_user_required' }
        : { ok: true, result: { status: expected.status, delivery: { status: 'accepted' } } });
      expect({ sent: ask.deliveries.length, runs: ask.runs() }).toEqual({ sent: 1, runs: decision === 'reject' ? 0 : 1 });
    }
  });

  it('counts as received when its Session holds it but could not start for it', async () => {
    const ask = pluginAsk({ deliver: async sent => ({ status: 'accepted', localId: sent.localId!,
      startFailure: { kind: 'launch_error', code: 'unsupported', message: 'cannot start' } }) as never });
    expect(await ask.decide('approve')).toMatchObject({ ok: true, result: { delivery: { status: 'accepted', localId } } });
    expect(ask.read().delivery).toEqual({ status: 'accepted', localId });
  });

  it('is not sent for an answer nobody could give', async () => {
    const ask = pluginAsk({ sender: 'guest' });
    expect(await ask.decide('approve', 'owner')).toMatchObject({ ok: false });
    expect(ask.read().status).toBe('open');
    expect(ask.deliveries).toEqual([]);
  });

  it.each([
    { name: 'the plugin caller still waits for it', options: { waits: true } },
    { name: 'no Session asked', options: { caller: 'host' } },
  ] as const)('is not sent when $name', async ({ options }) => {
    const ask = pluginAsk(options);
    await ask.decide('reject');
    expect(ask.read().status).toBe('rejected');
    expect(ask.deliveries).toEqual([]);
  });

  it('is sent once by the asking computer when its connection was away and came back', async () => {
    let connected = false;
    const ask = pluginAsk({ deliver: async sent => connected ? { status: 'accepted', localId: sent.localId! }
      : rejectUnavailableSessionInputV1(SESSION_INPUT_MACHINE_DISCONNECTED_PHASE_V1) });
    await ask.decide('approve');
    expect(ask.read()).toMatchObject({ status: 'executed', delivery: { status: 'rejected' } });
    connected = true;
    for (let pass = 0; pass < 2; pass++) await ask.feedPass();
    expect(ask.read()).toMatchObject({ status: 'executed', delivery: { status: 'accepted', localId } });
    expect({ sent: ask.deliveries.map(sent => sent.localId), runs: ask.runs() }).toEqual({ sent: [localId, localId], runs: 1 });
  });

  it('keeps the run when the Session could not take it, and sends it again only for a person', async () => {
    let reachable = false;
    const ask = pluginAsk({ deliver: async sent => reachable ? { status: 'accepted', localId: sent.localId! }
      : { ok: false, errorCode: 'session_input_target_unavailable', error: 'session_input_target_unavailable' } });
    expect(await ask.decide('approve')).toMatchObject({ ok: true, result: { status: 'executed', delivery: { status: 'rejected' } } });
    reachable = true;
    expect(await ask.replay()).toMatchObject({ ok: true, result: { delivery: { status: 'rejected' } } });
    expect(ask.deliveries).toHaveLength(1);
    expect(await ask.decide('approve')).toMatchObject({ ok: true, result: { delivery: { status: 'accepted' } } });
    expect(ask.read()).toMatchObject({ status: 'executed', delivery: { status: 'accepted' } });
    expect({ sent: ask.deliveries.length, runs: ask.runs() }).toEqual({ sent: 2, runs: 1 });
  });
});
