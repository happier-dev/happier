import { expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import { computeExternalActionRequestEnvelopeDigestV1, type ActionExecutorContext } from '@happier-dev/protocol/actions';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { executeExternalAction } from './executeExternalAction';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

it('gives a handoff the original request, which names the folder to a computer of another person', async () => {
  const actionId = 'session.handoff';
  const target = { kind: 'machine', machineId: 'source' } as const;
  const authentication = { kind: 'account', tokenEpoch: 1 } as const;
  const account = { accountId: 'person', authentication, authority: 'present_user' } as const;
  const envelope = { v: 1 as const, requestId: 'handoff-request', target,
    input: { sessionId: 'session', targetMachineId: 'target', targetPath: '/work/folder' } };
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted-root', binding: {
    accountId: account.accountId, authentication, actionId, requestId: envelope.requestId, target,
    serverIdentityId: 'srv_home', machineId: target.machineId, custodianAccountId: account.accountId,
    installationId: 'installation', admittedMachineRole: 'manage', accountEncryptionMode: 'plain',
    handoffAdmission: { sessionId: 'session', sourceMachineId: target.machineId, sourceInstallationId: 'installation',
      targetMachineId: 'target', targetInstallationId: 'target-installation' },
    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
  } });
  const contexts: (ActionExecutorContext | undefined)[] = [];
  // The move itself is the boundary; this records the context it receives.
  const executor = { execute: async (_id: string, _input: unknown, context?: ActionExecutorContext) => {
    contexts.push(context);
    return { ok: false as const, errorCode: 'fixture_stop', error: 'fixture_stop' };
  } };
  await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId, envelope, principal: account,
    currentMachineId: target.machineId, currentAccountId: account.accountId, currentInstallationId: 'installation',
    currentServerId: 'srv_home', executionAuthorization: authorization, executor,
    verifyExecutionAuthorization: async () => true,
    externalActionMachineRequestPrivateKey: tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(7)).secretKey,
    resolveTarget: async () => target,
  });
  expect(contexts).toHaveLength(1);
  expect(contexts[0]?.originalActionEnvelope).toEqual(envelope);
});
