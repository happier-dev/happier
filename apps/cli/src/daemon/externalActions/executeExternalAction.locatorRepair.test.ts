import { expect } from 'vitest';
import { ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeSchema,
  readExternalActionResponseExecutionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { useLocatorRepairStartReceiver } from '../../../../../packages/protocol/src/actions/executor/workflowRunActions.test';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';
import { createProjectAccountRowReaderV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { executeExternalAction, type ExternalActionExecutor } from './executeExternalAction';

useLocatorRepairStartReceiver(async (input, invocation, context, start) => {
  const accountId = 'account-1';
  const serverId = 'home';
  const installationId = 'installation-1';
  const target = context.externalActionTarget;
  if (target?.kind !== 'machine' || !context.actionRequestId) throw new Error('expected machine relay');
  const { machineId } = target;
  const envelope = ExternalActionRequestEnvelopeSchema.parse(JSON.parse(JSON.stringify({
    v: 1, requestId: context.actionRequestId, target, input,
  })));
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
    v: 1, token: 'home-signed-fixture', binding: {
      accountId, authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: serverId,
      machineId, custodianAccountId: accountId, installationId, actionId: 'workflow.run.start',
      requestId: envelope.requestId, target, accountEncryptionMode: 'plain',
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
    },
  });
  const executor: ExternalActionExecutor = { execute: async (_actionId, decoded, computer) => {
      if (!computer) throw new Error('missing computer context');
      expect(computer.surface).toBe('ui');
      expect(computer.externalActionExecutionAuthorization?.binding.requestId).toBe(envelope.requestId);
      return start(decoded, computer);
  } };
  const result = await executeExternalAction({
    actionId: 'workflow.run.start', envelope, executionAuthorization: authorization,
    principal: { accountId, authentication: { kind: 'account', tokenEpoch: 0 }, authority: 'present_user' },
    currentMachineId: machineId, currentAccountId: accountId, currentServerId: serverId,
    currentServerHttpBaseUrl: 'https://home.test', currentInstallationId: installationId,
    receivingCustody: testAccountActionCustody,
    externalActionMachineRequestPrivateKey: new Uint8Array(64),
    machineAdmission: { actorAccountId: accountId, custodianAccountId: accountId, machineId, installationId,
      role: 'manage', encryptionMode: 'plain' },
    verifyExecutionAuthorization: async () => true, resolveTarget: async () => target,
    executor,
    prepareRequesterAccountContext: async ({ authorization: admitted }) => ({
      authorization: { ...admitted, requesterAccountProjection: {
        accountId, serverId, accountEncryptionMode: 'plain', projectAccountRowCipher: createProjectAccountRowReaderV1({ mode: 'plain' }), isCurrent: async () => true, readArtifact: async () => null,
      } },
      invocation: JSON.parse(JSON.stringify(invocation)),
      executor,
      resolveTarget: async () => target,
      dispose: async () => {},
    }),
    surface: 'ui',
  });
  if (result.kind !== 'response' || result.response.v !== 1) throw new Error(JSON.stringify(result));
  return readExternalActionResponseExecutionV1(result.response);
});
