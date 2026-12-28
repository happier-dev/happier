import { afterEach, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { openExternalActionResponseV2, sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import {
  EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1,
  ExternalActionExecutionAuthorizationV1Schema,
  parseExternalActionDaemonDispatchResult,
  type ExternalActionDaemonDispatchRequest,
} from '@happier-dev/protocol/actions/externalActionApi';
import { ACTION_API_SERVER_ORIGIN } from '@happier-dev/protocol/rpc';
import { CliAccountModeDowngradeUnverifiedError } from '@/api/client/accountModeAdmission';
import type { RpcHandler } from '@/api/rpc/types';
import { registerExternalActionRpcHandler } from '@/rpc/handlers/externalAction';
import { LOCAL_HISTORY_ACTION } from '@happier-dev/protocol/actions/specs/localHistoryActionIdsV1';
import { LocalHistoryStatusResultV1Schema } from '@happier-dev/protocol/storage/localHistoryV1';
import { SocketRpcMachineAdmissionContextV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

afterEach(() => vi.restoreAllMocks());

// Home's signature verification and Machine RPC are transport boundaries. The
// signed ingress, requester projection, Project admission and CLI deps stay real.
it.each([false, true])('admits encrypted-Account Local History metadata without content custody (homeMcp=%s)', async homeMcp => {
  const accountId = 'history-requester';
  const home = 'srv_history_metadata';
  const machineId = 'history-machine';
  const principal = { accountId, principalId: accountId, credentialId: '0bacdaab-7e9f-4496-a18a-80be202a4b67',
    grant: API_TOKEN_FULL_GRANT_V1, authority: 'account_automation' as const };
  const target = { kind: 'machine' as const, machineId };
  const input = { serverId: home, machineId, includeTotals: false };
  const binding = { serverIdentityId: home, accountId, credentialId: principal.credentialId,
    actionId: LOCAL_HISTORY_ACTION.status, requestId: `history-${homeMcp}`, target };
  const material = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(24) };
  const envelope = homeMcp ? { v: 1 as const, requestId: binding.requestId, target, input }
    : sealExternalActionRequestV2({ writePolicy: 'invocation', projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding, material, input, randomBytes: tweetnacl.randomBytes });
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-history-root', binding: {
    accountId, principalId: accountId, credentialId: principal.credentialId, grant: principal.grant,
    accountEncryptionMode: 'e2ee', serverIdentityId: home, machineId,
    custodianAccountId: 'different-installed-account', installationId: 'history-installation',
    actionId: LOCAL_HISTORY_ACTION.status, requestId: envelope.requestId, target,
    ...(homeMcp ? { homeMcp: true } : {}),
    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
  } });
  const status = LocalHistoryStatusResultV1Schema.parse({ sources: [], keptDueAtMs: null });
  const installation = tweetnacl.sign.keyPair();
  const invoked: unknown[] = [];
  const deps = createCliActionDeps({ token: 'unusable-installed-bearer',
    credentials: { token: 'unusable-installed-bearer', encryption: null },
    serverId: home, serverIdentityId: home, serverHttpBaseUrl: 'https://history-metadata.test',
    externalActionMachineInstallationId: 'history-installation', externalActionMachineRequestPrivateKey: installation.secretKey,
    sessionId: '', mode: 'plain', ctx: null,
    machineActionDirectTargetTransport: { machineId, invoke: async (method, request) => {
      invoked.push({ method, request });
      return status;
    } },
  });
  const executor = createActionExecutor(deps);
  const receive = (receivingCustody: Parameters<typeof registerExternalActionRpcHandler>[1]['receivingCustody']) => {
  const handlers = new Map<string, RpcHandler>();
  registerExternalActionRpcHandler({ registerHandler: (method, handle) => { handlers.set(method, handle); } }, {
    receivingCustody,
    machineId, currentServerId: home, currentServerHttpBaseUrl: 'https://history-metadata.test',
    resolveAccountId: async () => 'different-installed-account', resolveInstallationId: () => 'history-installation',
    externalActionMachineRequestPrivateKey: installation.secretKey,
    verifyExecutionAuthorization: async ({ authorization: presented }) => presented.token === authorization.token,
    resolveTarget: async () => target,
    resolveEncryption: async () => ({ serverIdentityId: home, material }),
    executor: { execute: (actionId, input, context) => executor.execute(actionId, input,
      { ...context, bypassApprovals: true }) },
  });
  const receiver = handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1);
  if (!receiver) throw new Error('Missing registered Action receiver');
  return receiver;
  };
  // Home's answer that the computer's owner has a plain Account.
  const receiver = receive(testAccountActionCustody);
  const dispatch = { actionId: LOCAL_HISTORY_ACTION.status, envelope, principal,
    placement: { machineId, target }, executionAuthorization: authorization,
  } satisfies ExternalActionDaemonDispatchRequest;
  const signal = new AbortController().signal;
  const admitted = { authorization: ACTION_API_SERVER_ORIGIN, signal,
    machineAdmission: SocketRpcMachineAdmissionContextV1Schema.parse({ actorAccountId: accountId,
      custodianAccountId: 'different-installed-account', machineId, installationId: 'history-installation',
      role: 'manage', encryptionMode: 'e2ee' }),
  };
  const readExecution = (value: unknown) => {
    const reply = parseExternalActionDaemonDispatchResult(value);
    if (reply?.kind !== 'response') return reply;
    const response = reply.prepared.response;
    return response.v === 1 ? response.execution
      : envelope.v === 2 ? openExternalActionResponseV2({ envelope: response, binding, request: envelope, material }) : null;
  };
  // A computer that can't tell whether its owner is encrypted reads nothing out.
  expect(readExecution(await receive({ ...testAccountActionCustody, admitPlainOwnAccount: async () => {
    throw new CliAccountModeDowngradeUnverifiedError();
  } })(dispatch, admitted))).toMatchObject({ ok: false,
    errorCode: 'requester_account_context_unavailable', effectAttempted: false });
  expect(invoked).toEqual([]);
  const result = await receiver(dispatch, admitted);
  const reply = parseExternalActionDaemonDispatchResult(result);
  expect(reply?.kind, reply?.kind === 'invalid_request' ? reply.errorCode : undefined).toBe('response');
  if (reply?.kind !== 'response') throw new Error('Missing prepared Action response');
  const response = reply.prepared.response;
  expect(response.v).toBe(envelope.v);
  const execution = response.v === 1 ? response.execution
    : envelope.v === 2 ? openExternalActionResponseV2({ envelope: response, binding, request: envelope, material }) : null;
  expect(execution?.ok, execution?.ok === false ? execution.errorCode : undefined).toBe(true);
  expect(execution).toMatchObject({ ok: true, result: status });
  expect(invoked).toEqual([{ method: LOCAL_HISTORY_ACTION.status, request: input }]);

  const withoutAdmission = parseExternalActionDaemonDispatchResult(await receiver(dispatch, {
    authorization: ACTION_API_SERVER_ORIGIN, signal,
  }));
  const refusal = withoutAdmission?.kind === 'response' && withoutAdmission.prepared.response.v === 1
    ? withoutAdmission.prepared.response.execution : withoutAdmission;
  expect(refusal).toMatchObject({ errorCode: 'requester_account_context_unavailable' });
  expect(invoked).toHaveLength(1);
});
