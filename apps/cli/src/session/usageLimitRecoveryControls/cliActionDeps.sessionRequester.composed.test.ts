import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { RPC_ERROR_CODES, RpcError } from '@happier-dev/protocol/rpcErrors';
import { createCliActionDeps, type MachineActionDirectTargetTransport } from '@/session/actions/createCliActionDeps';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { createEmptyActionAutomationPort } from '@/testkit/actionTransportDeps';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

const sessionId = 'c123456789012345678901234';
const machineId = 'machine';
const credentials = { token: 'fixture', encryption: null } as const;
const controls = [
  ['session.usageLimit.waitResume.enable', RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE, { issueFingerprint: 'issue' }],
  ['session.usageLimit.waitResume.cancel', RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL, { issueFingerprint: 'issue', armedAtMs: 1 }],
  ['session.usageLimit.checkNow', RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CHECK_NOW, {}],
  ['session.usageLimit.consumeResetCredit', RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CONSUME_RESET_CREDIT, {}],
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

function createExecutor(invoke: MachineActionDirectTargetTransport['invoke']) {
  return createActionExecutor({ ...createCliActionDeps({
    token: credentials.token, credentials, sessionId: 'caller-session', mode: 'plain', ctx: null,
    serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://home.example.test',
    isUsageLimitRecoveryEnabled: async () => true,
    externalActionMachineInstallationId: 'installation', externalActionMachineRequestPrivateKey: new Uint8Array(64),
    machineActionDirectTargetTransport: { machineId, invoke },
  }), actionAutomations: createEmptyActionAutomationPort('owner') });
}

describe('usage-limit recovery controls requested by a Session Agent', () => {
  beforeEach(() => {
    const tuple = buildSessionMetadataEnvelopeFields({ credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain',
      writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
      metadata: { machineId, path: '/repo' }, agentState: null });
    const row = createSessionRecordFixture({ id: sessionId, active: false, machineId, encryptionMode: 'plain',
      metadataLayoutVersion: 1, metadata: tuple.sharedMetadata.ciphertext, ownerMetadata: tuple.ownerMetadata,
      metadataVersion: 1, agentState: tuple.agentState, agentStateVersion: 1, share: null });
    // Home HTTP and the Machine socket are the boundaries; transport resolution and routing stay real.
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (String(url).endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (String(url).includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: row } };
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
});
