import nacl from 'tweetnacl';
import { describe, expect, it, vi } from 'vitest';
import {
  computeExternalActionRequestEnvelopeDigestV1,
  ExternalActionExecutionAuthorizationV1Schema,
  openExternalActionResponseV2,
  sealExternalActionRequestV2,
} from '@happier-dev/protocol/actions';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { signMachineInstallationXWingKeyV1 } from '@happier-dev/protocol/machines/identity/installationXWingKeySignatureV1';
import { projectManagedCreationContinuationV1, sealManagedCreationActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';

import { admitCliReportedAccountMode, readCliInstalledActiveAccountKeys } from '@/api/client/accountModeAdmission';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import type { StoredCredentials } from '@/persistence';
import { createDaemonExternalActionTargetResolver } from './daemonExternalActionTargetResolver';
import { executeExternalAction, type ExternalActionExecutor } from './executeExternalAction';
import { readOwnInstallationRecipient } from './openInstalledControllerCodec';

const accountId = 'member';
const serverIdentityId = 'srv_home';
const machineId = 'created-computer';
const authentication = { kind: 'account', tokenEpoch: 0 } as const;
const creationRequestId = 'member-creation';
const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
/** The first sign-in of a member's computer holds none of their keys; "Give full access" signs it in again with them. */
const signIns: Record<'restricted' | 'full', StoredCredentials> = {
  restricted: { token, encryption: null },
  full: { token, encryption: { type: 'rotatedContent', contentRoot: new Uint8Array(32).fill(3), recoveryLocator: new Uint8Array(32).fill(5) } },
};

/** The created computer, and the remaining steps its creation sends as the controller seals them. */
async function createdComputer() {
  const installed = await readOrCreateInstallationIdentity();
  const privateKey = decodeBase64(installed.privateKey, 'base64url');
  const recipient = await readOwnInstallationRecipient(installed);
  const execute = vi.fn<ExternalActionExecutor['execute']>().mockResolvedValue({ ok: true, result: {} });
  const target = { kind: 'machine', machineId } as const;
  const controller = { machineId: 'controller', installationId: 'controller-installation' };
  const parent = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-parent', binding: {
    accountId, authentication, custodianAccountId: 'preset-owner', serverIdentityId, accountEncryptionMode: 'e2ee',
    ...controller, target: { kind: 'machine', machineId: controller.machineId }, actionId: 'machines.managed.acquire',
    requestId: creationRequestId, requestEnvelopeDigest: 'a'.repeat(43), admittedMachineRole: 'use', managedAcquireDelegation: true,
  } });
  const steps = {
    'machines.setup.apply': { homeId: serverIdentityId, machineId, targets: [{ homeId: serverIdentityId, machineId,
      desiredRevision: 0, recipePlans: [], sources: [{ kind: 'direct', setup: {} }] }] },
    'session.spawn_new': { executionTarget: { serverId: serverIdentityId, machineId }, directory: { kind: 'managed' }, memoryEnabled: false,
      creationKey: 'member-session', agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      connectedServices: { v: 2, bindingsByServiceId: {} } },
  };
  return {
    execute,
    async receive(actionId: keyof typeof steps, signIn: StoredCredentials) {
      const material = { type: 'dataKey', machineKey: nacl.randomBytes(32) } as const;
      const frame = { serverIdentityId, accountId, authentication, actionId, requestId: creationRequestId, target };
      const base = sealExternalActionRequestV2({ binding: frame, material, writePolicy: 'invocation', input: steps[actionId],
        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, randomBytes: nacl.randomBytes });
      const continuation = { managedId: 'managed-computer', creationRequestId, expectedIntentRevision: 1 };
      const xwing = { installationId: installed.installationId,
        installationXWingPublicKey: encodeBase64(recipient.installationXWing.publicKey, 'base64url') };
      const envelope = sealManagedCreationActionCodecV1({ authorization: parent, actionId, continuation, envelope: base, material,
        recipient: { ...xwing, machineId, installationPublicKey: installed.publicKey,
          installationXWingKeySignature: signMachineInstallationXWingKeyV1(xwing, privateKey) },
        kem: recipient.installationXWing.kem, randomBytes: nacl.randomBytes });
      const executionAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-child', binding: {
        ...frame, custodianAccountId: accountId, machineId, installationId: installed.installationId, accountEncryptionMode: 'e2ee',
        admittedMachineRole: 'manage',
        ...(base.machineRuntimeDemand ? { machineRuntimeDemand: base.machineRuntimeDemand } : {}),
        ...(base.deploymentPreparationAdmission ? { deploymentPreparationAdmission: base.deploymentPreparationAdmission } : {}),
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        managedContinuation: projectManagedCreationContinuationV1(parent.binding, continuation),
      } });
      const result = await executeExternalAction({
        actionId, envelope, executionAuthorization, principal: { accountId, authority: 'present_user', authentication },
        currentMachineId: machineId, currentAccountId: accountId, currentInstallationId: installed.installationId,
        currentServerId: serverIdentityId, externalActionMachineRequestPrivateKey: privateKey,
        // The fixture supplies the Home's answer that the creation is still current.
        verifyExecutionAuthorization: async () => true,
        readInstalledAccountKeys: () => readCliInstalledActiveAccountKeys(signIn),
        admitPlainOwnAccount: async () => { await admitCliReportedAccountMode('plain', signIn); },
        resolveTarget: createDaemonExternalActionTargetResolver({ credentials: signIn }),
        executor: { execute },
      });
      if (result.kind !== 'response') throw new Error(JSON.stringify(result));
      return openExternalActionResponseV2({ envelope: result.response, request: envelope, binding: frame, material });
    },
  };
}

describe("the remaining steps of a member's computer creation", () => {
  it.each(['machines.setup.apply', 'session.spawn_new'] as const)('%s runs while the computer has restricted access', async actionId => {
    await withConfiguredDaemonTestHome({ prefix: 'creation-restricted-', machineId }, async () => {
      const computer = await createdComputer();
      await computer.receive(actionId, signIns.restricted);
      expect(computer.execute.mock.calls.map(([id]) => id)).toEqual([actionId]);
    });
  });

  // The App offers full access only once the creation has ended. A press that still comes first ends the creation visibly.
  it.each(['machines.setup.apply', 'session.spawn_new'] as const)('%s asks for the person when full access was given before it', async actionId => {
    await withConfiguredDaemonTestHome({ prefix: 'creation-full-access-', machineId }, async () => {
      const computer = await createdComputer();
      expect(await computer.receive(actionId, signIns.full)).toMatchObject({ ok: false, errorCode: 'account_key_proof_required' });
      expect(computer.execute).not.toHaveBeenCalled();
    });
  });
});
