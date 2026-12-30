import tweetnacl from 'tweetnacl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { projectSessionSpawnNewApiRequest } from '@happier-dev/protocol/actions/actionSpecs';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1 } from '@happier-dev/protocol';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { ACTION_API_SERVER_ORIGIN } from '@happier-dev/protocol/rpc';
import axios from '@/api/client/credentialAxios';
import type { RpcHandler } from '@/api/rpc/types';
import { createDaemonExternalActionTargetResolver } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { registerExternalActionRpcHandler } from '@/rpc/handlers/externalAction';
import { projectSpawnValidationFailure } from '@/session/shared/spawnSessionContract';
import { createCliActionExecutor } from './createCliActionExecutor';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

const homeId = 'restricted-start-home';
const target = { kind: 'machine', machineId: 'owner-machine' } as const;
const installationId = 'owner-installation';

afterEach(() => { vi.restoreAllMocks(); });

/** The Machine owner's daemon: its own stored sign-in, the real signed ingress and the real executor. */
function createOwnerDaemon() {
  // Home is the boundary: its Action index lists nothing, anything else is not found. Each call is recorded.
  const http: string[] = [];
  for (const method of ['request', 'get', 'post', 'put', 'patch', 'delete'] as const) {
    vi.spyOn(axios, method).mockImplementation(async (...args: unknown[]) => {
      const first = args[0] as string | { url?: string; method?: string };
      http.push(`${method} ${typeof first === 'string' ? first : `${first?.method ?? ''} ${first?.url ?? ''}`}`);
      return method === 'request' ? { status: 200, data: { v: 1, rows: [] } } : { status: 404, data: {} };
    });
  }
  const sessionSpawnDirectTargetTransport = { machineId: target.machineId,
    readMachineMetadataSnapshot: () => ({ status: 'ready' as const, metadata: {}, metadataVersion: 1 }),
    prepare: async () => ({ ok: true as const, directory: '/workspace', directoryKind: 'managed' as const,
      directoryCreationRequired: false, checkout: null }),
    spawnedSession: {
      spawn: async () => projectSpawnValidationFailure('credential_scope_denied'),
      resolveSpawnSessionByNonce: async () => ({ status: 'not_found' as const }),
    } };
  const credentials = { encryption: null, credentialProvenance: 'stored_session' as const,
    token: `e30.${Buffer.from(JSON.stringify({ sub: 'owner', tokenEpoch: 0,
      provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature` };
  const signingKey = tweetnacl.sign.keyPair().secretKey;
  const executor = createCliActionExecutor({ token: credentials.token, credentials, sessionId: 'unused', mode: 'plain', ctx: null,
    serverId: homeId, serverIdentityId: homeId, serverHttpBaseUrl: 'https://restricted-start.test',
    externalActionMachineRequestPrivateKey: signingKey, externalActionMachineInstallationId: installationId,
    pluginActionExecutionOwner: 'current_process', sessionSpawnDirectTargetTransport });
  const handlers = new Map<string, RpcHandler>();
  registerExternalActionRpcHandler({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, {
    receivingCustody: testAccountActionCustody,
    machineId: target.machineId, currentServerId: homeId,
    resolveAccountId: async () => 'owner', resolveInstallationId: () => installationId,
    resolveTarget: createDaemonExternalActionTargetResolver({ credentials }),
    executor, externalActionMachineRequestPrivateKey: signingKey, verifyExecutionAuthorization: async () => true,
  });
  return { executor, http, dispatch: (request: unknown) => handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)!(request, {
    authorization: ACTION_API_SERVER_ORIGIN, signal: new AbortController().signal }) };
}

/** The start exactly as the Home signs it for a person with Restricted access to this Machine. */
function signedStart(authority: 'present_user' | 'account_automation') {
  const spawn = projectSessionSpawnNewApiRequest({ creationKey: 'restricted-start',
    executionTarget: { serverId: homeId, machineId: target.machineId }, directory: { kind: 'managed' },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } });
  const envelope = { v: 1 as const, requestId: 'restricted-start', target, input: projectNativeJsonValueForTransport(spawn.input) };
  const authentication = { kind: 'account' as const, tokenEpoch: 1 };
  const executionAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-signed-start', binding: {
    serverIdentityId: homeId, accountId: 'guest', authentication, custodianAccountId: 'owner', installationId,
    machineId: target.machineId, accountEncryptionMode: 'plain', restrictedTarget: true, actionId: 'session.spawn_new',
    requestId: envelope.requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), target } });
  return { input: spawn.input, executionAuthorization, request: { actionId: 'session.spawn_new', envelope, executionAuthorization,
    principal: { accountId: 'guest', authentication, authority }, placement: { machineId: target.machineId, target } } };
}

// A start lowered to automation has no creation identity in the app, so it is refused before its target, as on origin.
const refusedBeforeTarget = { ok: false, errorCode: 'invalid_parameters' };
const targetMachineRead = `get https://restricted-start.test/v1/machines/${target.machineId}`;
const readAnswer = (answer: unknown) => JSON.parse(Buffer.from((answer as { body: Uint8Array }).body).toString('utf8')) as
  Readonly<{ execution: unknown }>;

describe('another person\'s Restricted start on the Machine owner\'s executor', () => {
  it('keeps the start the Home admitted as the person\'s own, so it goes on to its target Machine', async () => {
    const { http, dispatch } = createOwnerDaemon();
    const answer = readAnswer(await dispatch(signedStart('present_user').request));
    // Kept as the person's own start, it passes admission and goes on to read its target Machine from Home.
    expect(answer.execution, JSON.stringify(http)).not.toMatchObject(refusedBeforeTarget);
    expect(http, JSON.stringify(answer)).toContain(targetMachineRead);
  });

  it('keeps a start the Home admitted as automation from running as a person', async () => {
    const { http, dispatch } = createOwnerDaemon();
    expect(readAnswer(await dispatch(signedStart('account_automation').request))).toMatchObject({ execution: refusedBeforeTarget });
    expect(http).not.toContain(targetMachineRead);
  });

  it('gives no present-person authority to a start this Machine\'s ingress did not verify', async () => {
    const { executor, http } = createOwnerDaemon();
    const { input, executionAuthorization } = signedStart('present_user');
    const answer = await executor.execute('session.spawn_new', input, { surface: 'ui', authority: 'present_user',
      actionCaller: { kind: 'host' }, actionRequestId: 'restricted-start', externalActionTarget: target,
      defaultSessionMachineId: target.machineId, externalActionExecutionAuthorization: executionAuthorization });
    expect(answer).toMatchObject(refusedBeforeTarget);
    expect(http).not.toContain(targetMachineRead);
  });
});
