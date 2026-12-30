import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_MODEL_SET_ACTION_ID_V1, SESSION_STOP_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SessionActionRpcOriginV1Schema } from '@happier-dev/protocol/socketRpc';
import { reloadConfiguration } from '@/configuration';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { createSessionRpcAuthorization } from '../session/client/sessionRpcAuthorization';
import { RpcHandlerManager } from './RpcHandlerManager';

const homeServerIdentityId = 'srv_home';
const machineId = 'machine';
const sessionId = 'session-1';
const request = { v: 1, unarm: true } as const;

// The custodian daemon spends a foreign requester's signed model change at its
// retained Session and forwards the Home-verified root without an Account box.
describe('a signed retained Session Action at the Session runner', () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'happier-retained-session-action-'));
    process.env.HAPPIER_HOME_DIR = directory;
    reloadConfiguration();
  });
  afterEach(async () => {
    delete process.env.HAPPIER_HOME_DIR;
    reloadConfiguration();
    await rm(directory, { recursive: true, force: true });
  });

  async function setModel(options: Readonly<{ targetSessionId?: string; source?: 'authenticated_home_socket' }> = {}) {
    const installation = await readOrCreateInstallationIdentity();
    const applied: unknown[] = [];
    const runner = new RpcHandlerManager({ scopePrefix: sessionId, scopeKind: 'session', localMachineId: machineId,
      encryptionMode: 'plain', logger: () => {},
      protectedSessionRequester: { accountId: 'requester', homeServerIdentityId },
      authorizeRequest: createSessionRpcAuthorization({ sessionId, localMachineId: machineId, serverUrl: 'https://home.test',
        isClosed: () => false, readHomeServerIdentityId: () => homeServerIdentityId }),
      prepareRequesterAccountContext: async () => null });
    runner.registerHandler(SESSION_RPC_METHODS.SESSION_MODEL_TRANSITION, async (params: unknown) => {
      applied.push(params);
      return { ok: true };
    });
    const callerInputAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'model-root', binding: {
      accountId: 'requester', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 },
      accountEncryptionMode: 'plain', serverIdentityId: homeServerIdentityId, actionId: SESSION_MODEL_SET_ACTION_ID_V1,
      requestId: 'model-request', machineId, installationId: installation.installationId,
      target: { kind: 'session', sessionId: options.targetSessionId ?? sessionId }, requestEnvelopeDigest: 'a'.repeat(43),
    } });
    const response = await runner.handleRequest({ method: `${sessionId}:${SESSION_RPC_METHODS.SESSION_MODEL_TRANSITION}`,
      params: request, requestId: 'rpc_11111111-1111-4111-8111-111111111111',
      callerAuthority: 'present_user', callerInputAuthorization,
      machineAdmission: { actorAccountId: 'requester', custodianAccountId: 'owner', machineId,
        installationId: installation.installationId, role: 'use', encryptionMode: 'plain' },
    }, undefined, options.source ?? 'authenticated_home_socket');
    return { response, applied };
  }

  it('applies the requester\'s signed model change to the exact retained Session', async () => {
    const { response, applied } = await setModel();
    expect(response).not.toMatchObject({ errorCode: 'RPC_FORBIDDEN' });
    expect(applied).toEqual([request]);
  });

  it('refuses a root signed for another Session before the handler runs', async () => {
    const { response, applied } = await setModel({ targetSessionId: 'session-2' });
    expect(response).toMatchObject({ errorCode: 'RPC_FORBIDDEN', effectAttempted: false });
    expect(applied).toEqual([]);
  });
});

it.each(['session.archive', SESSION_STOP_ACTION_ID_V1] as const)(
  'spends the Home-admitted Session Stop on the lending computer for %s', async actionId => {
    const installationId = 'lender-installation';
    const sessionActionOrigin = SessionActionRpcOriginV1Schema.parse({ v: 1,
      caller: { kind: 'session', sessionId: 'asker-session', starterDepth: 0, turnDepth: 0 },
      callerPermissionMode: 'default', sourceTurnId: 'asking-turn', requestId: 'stop-ask' });
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-verified-stop', binding: {
      accountId: 'guest', custodianAccountId: 'lender', authentication: { kind: 'account', tokenEpoch: 0 },
      accountEncryptionMode: 'e2ee', serverIdentityId: homeServerIdentityId, actionId, requestId: sessionActionOrigin.requestId,
      machineId, installationId, target: { kind: 'session', sessionId }, requestEnvelopeDigest: 'a'.repeat(43),
      sessionActionOrigin, sessionActionSource: { machineId, installationId },
      sessionStopAdmission: { accountId: 'guest', homeId: homeServerIdentityId, sessionId, machineId, installationId },
    } });
    const receiver = new RpcHandlerManager({ scopePrefix: machineId, localMachineId: machineId, encryptionMode: 'plain', logger: () => {},
      // The Home socket has verified the signed request and written the Session owner stamp.
      authorizeRequest: async () => ({ ok: true }) });
    receiver.registerHandler(RPC_METHODS.STOP_SESSION, input => ({ stoppedSession: input }));
    const packet = { method: `${machineId}:${RPC_METHODS.STOP_SESSION}`, params: { sessionId },
      callerAuthority: 'account_automation' as const, callerInputAuthorization: root, sessionActionOrigin,
      authorization: { kind: 'session.write' as const, authority: 'sessionOwner' as const, sessionId },
      machineAdmission: { actorAccountId: 'guest', custodianAccountId: 'lender', machineId, installationId,
        role: 'use' as const, encryptionMode: 'e2ee' as const } };
    const fromHome = (input: typeof packet) => receiver.handleRequest(input, undefined, 'authenticated_home_socket');

    expect(await fromHome(packet)).toEqual({ stoppedSession: { sessionId } });
    expect(await receiver.handleRequest(packet)).toMatchObject({ errorCode: 'RPC_FORBIDDEN', effectAttempted: false });
    expect(await fromHome({ ...packet, params: { sessionId: 'other-session' },
      authorization: { ...packet.authorization, sessionId: 'other-session' } }))
      .toMatchObject({ errorCode: 'RPC_FORBIDDEN', effectAttempted: false });
  });
