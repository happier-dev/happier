import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { RPC_ERROR_CODES, RpcError } from '@happier-dev/protocol/rpcErrors';
import { markRpcRequestDisposition } from '@happier-dev/sync-client/rpc/rpcDisposition';
import { createCliActionDeps, type MachineActionDirectTargetTransport } from '@/session/actions/createCliActionDeps';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import * as sessionRpc from '@/session/transport/rpc/sessionRpc';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { createEmptyActionAutomationPort } from '@/testkit/actionTransportDeps';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

const sessionId = 'c123456789012345678901234';
const machineId = 'machine';
const credentials = { token: 'fixture', encryption: null } as const;
const controls = [
  ['session.usageLimit.waitResume.enable', RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE, { issueFingerprint: 'issue' }],
  ['session.usageLimit.waitResume.cancel', RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL, { issueFingerprint: 'issue', armedAtMs: 1 }],
  [SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1.checkNow, RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CHECK_NOW, {}],
  [SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1.checkNow, RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CHECK_NOW, { operation: 'switch_account_now' }],
] as const;

/** The reviewed root Home mints for a Session Agent's Action on its own Machine. */
function sessionRequesterContext(actionId: string): RpcActionExecutorContext {
  const target = { kind: 'machine' as const, machineId };
  return {
    surface: 'mcp', authority: 'account_automation', bypassApprovals: true, approvalProfileId: null, serverId: 'home', actionRequestId: 'recovery',
    actionCaller: { kind: 'session', sessionId: 'caller-session', starterDepth: 0, turnDepth: 0 },
    machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', machineId, installationId: 'installation',
      role: 'manage', encryptionMode: 'plain' },
    externalActionTarget: target,
    externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'session-root', binding: {
      accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'terminal', tokenEpoch: 0 },
      accountEncryptionMode: 'plain', serverIdentityId: 'home', actionId, requestId: 'recovery', machineId,
      installationId: 'installation', target, requestEnvelopeDigest: 'a'.repeat(43),
    } }),
  };
}

function createDeps(invoke?: MachineActionDirectTargetTransport['invoke']) {
  return createCliActionDeps({
    token: credentials.token, credentials, sessionId: 'caller-session', mode: 'plain', ctx: null,
    serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://home.example.test',
    isUsageLimitRecoveryEnabled: async () => true,
    externalActionMachineInstallationId: 'installation', externalActionMachineRequestPrivateKey: new Uint8Array(64),
    ...(invoke ? { machineActionDirectTargetTransport: { machineId, invoke } } : {}),
  });
}

function createExecutor(invoke: MachineActionDirectTargetTransport['invoke']) {
  return createActionExecutor({ ...createDeps(invoke), actionAutomations: createEmptyActionAutomationPort('owner') });
}

async function createDistinctActiveRequester(actionId: ActionId) {
  const context = sessionRequesterContext(actionId);
  const wire = context.externalActionExecutionAuthorization!;
  const target = { kind: 'session' as const, sessionId };
  const authorization = await projectRequesterAccountActionAuthorization({
    authorization: { ...wire, binding: { ...wire.binding, accountId: 'requester', target } },
    serverIdentityId: 'home',
    bootstrap: {
      credentials: { token: 'requester-token', encryption: null },
      attribution: { accountId: 'requester', serverId: 'home', machineId, installationId: 'installation' },
      serverHttpBaseUrl: 'https://home.example.test', isCurrent: async () => true,
    },
  });
  if (!authorization) throw new Error('Requester fixture did not admit its own custody');
  const signal = new AbortController().signal;
  const requesterContext: RpcActionExecutorContext = {
    ...context,
    machineAdmission: { ...context.machineAdmission!, actorAccountId: 'requester', role: 'use' },
    externalActionExecutionAuthorization: authorization,
    externalActionTarget: target,
    expectedSessionAddress: { serverId: 'home', sessionId },
    signal,
  };
  return { authorization, requesterContext, signal };
}

describe('usage-limit recovery controls requested by a Session Agent', () => {
  let active: boolean;
  beforeEach(() => {
    active = false;
    const tuple = buildSessionMetadataEnvelopeFields({ credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain',
      writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
      metadata: { machineId, path: '/repo' }, agentState: null });
    const row = createSessionRecordFixture({ id: sessionId, active: false, machineId, encryptionMode: 'plain',
      metadataLayoutVersion: 1, metadata: tuple.sharedMetadata.ciphertext, ownerMetadata: tuple.ownerMetadata,
      metadataVersion: 1, agentState: tuple.agentState, agentStateVersion: 1, share: null });
    // Home HTTP and the Machine socket are the boundaries; transport resolution and routing stay real.
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (String(url).endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (String(url).includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: { ...row, active } } };
      throw new Error(`Unexpected HTTP read: ${url}`);
    });
    vi.spyOn(machineRpc, 'callMachineRpc').mockRejectedValue(new Error('Lost the Session requester through self-RPC'));
  });
  afterEach(() => vi.restoreAllMocks());

  it.each(controls)('runs %s for a stopped Session under the requester\'s own admission', async (actionId, method, input) => {
    const invoke = vi.fn<MachineActionDirectTargetTransport['invoke']>(async () => ({ ok: true, status: 'waiting', sessionId }));
    const result = await createExecutor(invoke).execute(actionId as ActionId, { sessionId, ...input }, sessionRequesterContext(actionId));
    expect(result).toMatchObject({ ok: true, result: { ok: true, status: 'waiting', sessionId } });
    expect(invoke.mock.calls.map(([called]) => called)).toEqual([method]);
    expect(invoke.mock.calls[0]![2]).toMatchObject({ admissionResult: { ok: true },
      localActionContext: { externalActionExecutionAuthorization: { binding: { actionId, accountId: 'owner' } } } });
  });

  it.each(controls.filter(([, , input]) => !('operation' in input)))('takes %s to the Machine as the same requester when a live runner leaves its wait to its daemon', async (actionId, method, input) => {
    active = true;
    vi.spyOn(sessionRpc, 'callSessionRpc').mockResolvedValueOnce({ ok: false, errorCode: 'unsupported_session_runtime_method' });
    const invoke = vi.fn<MachineActionDirectTargetTransport['invoke']>(async () => ({ ok: true, status: 'waiting', sessionId }));
    const result = await createExecutor(invoke).execute(actionId as ActionId, { sessionId, ...input }, sessionRequesterContext(actionId));
    expect(result).toMatchObject({ ok: true, result: { ok: true, status: 'waiting', sessionId } });
    expect(invoke.mock.calls.map(([called]) => called)).toEqual([method]);
    expect(invoke.mock.calls[0]![2]).toMatchObject({ admissionResult: { ok: true },
      localActionContext: { externalActionExecutionAuthorization: { binding: { actionId, accountId: 'owner' } } } });
  });

  it.each(controls)('refuses another person\'s %s before opening the Session as the installed Account', async (actionId, _method, input) => {
    const invoke = vi.fn<MachineActionDirectTargetTransport['invoke']>();
    const context = sessionRequesterContext(actionId);
    const result = await createExecutor(invoke).execute(actionId as ActionId, { sessionId, ...input }, { ...context,
      machineAdmission: { ...context.machineAdmission!, actorAccountId: 'grantee', role: 'use' } });
    expect(result).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
    // The executor's own target check stays signed as the requester. No read may go out as the installed Account.
    const sessionReads = vi.mocked(axios.get).mock.calls.filter(([url]) => String(url).includes('/v2/sessions/'));
    expect(sessionReads.filter(([, config]) => !config?.headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER])).toEqual([]);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('switches an active Session as its distinct admitted requester and preserves a crossed refusal', async () => {
    active = true;
    const actionId = SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1.checkNow;
    const { authorization, requesterContext, signal } = await createDistinctActiveRequester(actionId);
    const failureCause = { phase: 'rpc.admission.execution', errorClass: 'RpcError',
      errorCode: RPC_ERROR_CODES.FORBIDDEN, httpStatus: null, nativeErrorReason: 'execution_sender' } as const;
    const refusal = Object.assign(new RpcError('Session write refused', RPC_ERROR_CODES.FORBIDDEN, failureCause),
      { effectAttempted: false });
    const liveRpc = vi.spyOn(sessionRpc, 'callSessionRpc')
      .mockResolvedValueOnce({ ok: true, status: 'waiting', sessionId })
      .mockRejectedValueOnce(refusal);
    const invoke = vi.fn<MachineActionDirectTargetTransport['invoke']>();
    // The dependency receives the address and caller custody already admitted at ingress.
    const deps = createDeps(invoke);
    const switchNow = () => deps.sessionUsageLimitSwitchAccountNow!({ sessionId, context: requesterContext });
    const switched = await switchNow();
    expect(liveRpc).toHaveBeenLastCalledWith(expect.objectContaining({
      method: `${sessionId}:${SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_CHECK_NOW}`,
      request: { sessionId, operation: 'switch_account_now' },
      token: 'requester-token',
      signal,
      authorityCeiling: 'account_automation',
      externalAction: expect.objectContaining({ effectActionId: actionId, context: expect.objectContaining({
        expectedSessionAddress: requesterContext.expectedSessionAddress,
        externalActionExecutionAuthorization: authorization,
      }) }),
    }));
    const effectReads = vi.mocked(axios.get).mock.calls.filter(([url]) => String(url).includes('/v2/sessions/'));
    expect(effectReads.length).toBeGreaterThan(0);
    expect(effectReads.every(([, config]) => config?.headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]
      && config.signal === signal)).toBe(true);
    expect(switched).toMatchObject({ ok: true, status: 'waiting', sessionId });
    await expect(switchNow()).resolves.toMatchObject({
      ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN, effectAttempted: false, failureCause,
    });
    expect(liveRpc).toHaveBeenCalledTimes(2);
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each([
    [new RpcError('Forbidden', 'machine_access_denied'), 'machine_access_denied'],
    [new RpcError('No target', RPC_ERROR_CODES.METHOD_NOT_AVAILABLE), 'session_usage_limit_recovery_control_target_machine_unavailable'],
    [new Error('daemon offline'), 'session_usage_limit_recovery_control_target_machine_unavailable'],
  ])('reports %s as %s', async (failure, errorCode) => {
    const actionId = 'session.usageLimit.waitResume.cancel';
    const result = await createExecutor(async () => { throw failure; })
      .execute(actionId, { sessionId, issueFingerprint: 'issue', armedAtMs: 1 }, sessionRequesterContext(actionId));
    expect(result).toMatchObject({ ok: false, errorCode });
  });

  it.each([true, false])('keeps a reset-credit reply lost after issuance uncertain (active: %s)', async activeSession => {
    active = activeSession;
    const lostReply = markRpcRequestDisposition(new Error('reply lost'), 'outcomeUnknown');
    const liveRpc = vi.spyOn(sessionRpc, 'callSessionRpc').mockRejectedValueOnce(lostReply);
    const stoppedRpc = vi.mocked(machineRpc.callMachineRpc).mockRejectedValueOnce(lostReply);
    // The signed and ordinary Action executors use this same admitted effect adapter.
    const result = await createDeps().sessionUsageLimitConsumeResetCredit!({ sessionId, issueFingerprint: 'issue',
      serverId: 'home' });
    expect(result).toMatchObject({ ok: false, status: 'outcome_unknown', errorCode: 'outcome_unknown' });
    if (active) {
      expect(liveRpc).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        method: `${sessionId}:${SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_CONSUME_RESET_CREDIT}`, timeoutMs: null,
      }));
      expect(stoppedRpc).not.toHaveBeenCalled();
    } else {
      expect(stoppedRpc).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        method: RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CONSUME_RESET_CREDIT, timeoutMs: null,
      }));
      expect(liveRpc).not.toHaveBeenCalled();
    }
  });

  it('keeps a crossed active reset-credit request signed as the Session requester', async () => {
    active = true;
    const actionId = SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1.consumeResetCredit;
    const { authorization, requesterContext, signal } = await createDistinctActiveRequester(actionId);
    const failureCause = { phase: 'rpc.admission.execution', errorClass: 'RpcError',
      errorCode: RPC_ERROR_CODES.FORBIDDEN, httpStatus: null, nativeErrorReason: 'execution_sender' } as const;
    const deny = Object.assign(new RpcError('Session write refused', RPC_ERROR_CODES.FORBIDDEN, failureCause),
      { effectAttempted: false });
    const liveRpc = vi.spyOn(sessionRpc, 'callSessionRpc').mockRejectedValueOnce(deny);
    const stoppedRpc = vi.fn<MachineActionDirectTargetTransport['invoke']>();

    const result = await createDeps(stoppedRpc).sessionUsageLimitConsumeResetCredit!({
      sessionId, issueFingerprint: 'issue', context: requesterContext,
    });

    expect(liveRpc).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: `${sessionId}:${SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_CONSUME_RESET_CREDIT}`,
      request: { sessionId, issueFingerprint: 'issue', operation: 'consume_reset_credit' },
      token: 'requester-token', signal, authorityCeiling: 'account_automation',
      externalAction: expect.objectContaining({ effectActionId: actionId, context: expect.objectContaining({
        expectedSessionAddress: requesterContext.expectedSessionAddress,
        externalActionExecutionAuthorization: authorization,
      }) }),
    }));
    const sessionReads = vi.mocked(axios.get).mock.calls.filter(([url]) => String(url).includes('/v2/sessions/'));
    expect(sessionReads.length).toBeGreaterThan(0);
    expect(sessionReads.every(([, config]) => config?.headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]
      && config.signal === signal)).toBe(true);
    expect(result).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN, effectAttempted: false, failureCause });
    expect(stoppedRpc).not.toHaveBeenCalled();
  });

  it('keeps a reset-credit Machine connection refusal definitive before issuance', async () => {
    vi.mocked(machineRpc.callMachineRpc).mockRejectedValueOnce(markRpcRequestDisposition(new Error('could not connect'), 'notSent'));
    await expect(createDeps().sessionUsageLimitConsumeResetCredit!({ sessionId, issueFingerprint: 'issue', serverId: 'home' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'session_usage_limit_recovery_control_target_machine_unavailable' });
  });
});
