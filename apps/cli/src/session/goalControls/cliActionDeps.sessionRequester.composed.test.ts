import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import type { CliActionDepsParams } from '@/session/actions/cliActionDeps/types';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import * as sessionRpc from '@/session/transport/rpc/sessionRpc';
import { createEmptyActionAutomationPort } from '@/testkit/actionTransportDeps';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

const sessionId = 'c123456789012345678901234';
const machineId = 'machine';
const credentials = { token: 'fixture', encryption: null } as const;
/** Get, set and clear share one routed control; clear adds only the approval gate before it. */
const controls = [
  ['session.goal.get', SESSION_RPC_METHODS.SESSION_GOAL_GET, {}],
  ['session.goal.set', SESSION_RPC_METHODS.SESSION_GOAL_SET, { objective: 'Ship it' }],
  ['session.goal.set', SESSION_RPC_METHODS.SESSION_GOAL_SET_IF_CURRENT, { status: 'complete', expectedRevision: 'goal-revision' }],
] as const;

/** The reviewed root Home mints for an Action on this Machine. */
function requesterContext(actionId: string): RpcActionExecutorContext {
  const target = { kind: 'machine' as const, machineId };
  return {
    surface: 'mcp', authority: 'account_automation', bypassApprovals: true, approvalProfileId: null, serverId: 'home', actionRequestId: 'goal',
    actionCaller: { kind: 'host' },
    machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', machineId, installationId: 'installation',
      role: 'manage', encryptionMode: 'plain' },
    externalActionTarget: target,
    externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'session-root', binding: {
      accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'terminal', tokenEpoch: 0 },
      accountEncryptionMode: 'plain', serverIdentityId: 'home', actionId, requestId: 'goal', machineId,
      installationId: 'installation', target, requestEnvelopeDigest: 'a'.repeat(43),
    } }),
  };
}

function createExecutor(sessionId: string, invokeBoundSessionRpc?: CliActionDepsParams['invokeBoundSessionRpc']) {
  return createActionExecutor({ ...createCliActionDeps({
    token: credentials.token, credentials, sessionId, mode: 'plain', ctx: null,
    serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://home.example.test',
    ...(invokeBoundSessionRpc ? { invokeBoundSessionRpc, rawSession: { active: true, machineId } } : {}),
    externalActionMachineInstallationId: 'installation', externalActionMachineRequestPrivateKey: new Uint8Array(64),
  }), actionAutomations: createEmptyActionAutomationPort('owner') });
}

describe('live Session Goal controls received by the Machine', () => {
  beforeEach(() => {
    const tuple = buildSessionMetadataEnvelopeFields({ credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain',
      writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
      metadata: { machineId, path: '/repo' }, agentState: null });
    const row = createSessionRecordFixture({ id: sessionId, active: true, machineId, encryptionMode: 'plain',
      metadataLayoutVersion: 1, metadata: tuple.sharedMetadata.ciphertext, ownerMetadata: tuple.ownerMetadata,
      metadataVersion: 1, agentState: tuple.agentState, agentStateVersion: 1, share: null });
    // Home HTTP and the Machine socket are the boundaries; transport resolution and routing stay real.
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (String(url).endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (String(url).includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: row } };
      throw new Error(`Unexpected HTTP read: ${url}`);
    });
    vi.spyOn(sessionRpc, 'callSessionRpc').mockResolvedValue({ ok: true });
  });
  afterEach(() => vi.restoreAllMocks());

  const otherPerson = (actionId: string): RpcActionExecutorContext => {
    const context = requesterContext(actionId);
    return { ...context, machineAdmission: { ...context.machineAdmission!, actorAccountId: 'grantee', role: 'use' } };
  };

  it.each(controls)('runs %s for the installed Account', async (actionId, method, input) => {
    await createExecutor('caller-session').execute(actionId as ActionId, { sessionId, ...input }, requesterContext(actionId));
    expect(vi.mocked(sessionRpc.callSessionRpc).mock.calls.map(([call]) => call.method)).toEqual([`${sessionId}:${method}`]);
  });

  it.each(controls)('refuses another person\'s %s before opening the Session as the installed Account', async (actionId, _method, input) => {
    const result = await createExecutor('caller-session').execute(actionId as ActionId, { sessionId, ...input }, otherPerson(actionId));
    expect(result).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
    // The executor's own target check stays signed as the requester. No read may go out as the installed Account.
    const sessionReads = vi.mocked(axios.get).mock.calls.filter(([url]) => String(url).includes(`/v2/sessions/${sessionId}`));
    expect(sessionReads.filter(([, config]) => !config?.headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER])).toEqual([]);
    expect(sessionRpc.callSessionRpc).not.toHaveBeenCalled();
  });

  it.each(controls)('refuses another person\'s %s on the bound Session', async (actionId, _method, input) => {
    const invoke = vi.fn(async () => ({ ok: true }));
    const result = await createExecutor(sessionId, invoke).execute(actionId as ActionId, { sessionId, ...input }, otherPerson(actionId));
    expect(result).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
    expect(invoke).not.toHaveBeenCalled();
  });
});
