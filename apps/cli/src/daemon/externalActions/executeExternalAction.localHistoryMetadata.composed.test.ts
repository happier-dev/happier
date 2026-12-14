import { afterEach, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { LOCAL_HISTORY_ACTION } from '@happier-dev/protocol/actions/specs/localHistoryActionIdsV1';
import { LocalHistoryStatusResultV1Schema } from '@happier-dev/protocol/storage/localHistoryV1';
import { SocketRpcMachineAdmissionContextV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { executeExternalAction } from './executeExternalAction';

afterEach(() => vi.restoreAllMocks());

// Home's signature verification and Machine RPC are transport boundaries. The
// signed ingress, requester projection, Project admission and CLI deps stay real.
it.each([false, true])('admits encrypted-Account Local History metadata without content custody (homeMcp=%s)', async homeMcp => {
  const accountId = 'history-requester';
  const home = 'srv_history_metadata';
  const machineId = 'history-machine';
  const principal = { accountId, principalId: accountId, credentialId: 'history-token',
    grant: API_TOKEN_FULL_GRANT_V1, authority: 'account_automation' as const };
  const target = { kind: 'machine' as const, machineId };
  const envelope = { v: 1 as const, requestId: `history-${homeMcp}`, target,
    input: { serverId: home, machineId, includeTotals: false } };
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
  const result = await executeExternalAction({ actionId: LOCAL_HISTORY_ACTION.status, envelope, principal,
    currentMachineId: machineId, currentAccountId: 'different-installed-account',
    currentInstallationId: 'history-installation', currentServerId: home,
    currentServerHttpBaseUrl: 'https://history-metadata.test', executionAuthorization: authorization,
    machineAdmission: SocketRpcMachineAdmissionContextV1Schema.parse({ actorAccountId: accountId,
      custodianAccountId: 'different-installed-account', machineId, installationId: 'history-installation',
      role: 'manage', encryptionMode: 'e2ee' }),
    externalActionMachineRequestPrivateKey: installation.secretKey,
    verifyExecutionAuthorization: async () => true,
    resolveTarget: async () => target,
    executor: { execute: (actionId, input, context) => executor.execute(actionId, input,
      { ...context, bypassApprovals: true }) },
  });
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'response', response: { execution: { ok: true, result: status } } });
  expect(invoked).toMatchObject([{ method: LOCAL_HISTORY_ACTION.status,
    request: { serverId: home, machineId, includeTotals: false } }]);
});
