import { installationKeyPairFixture } from '../machines/identity/installationRecipientV1.testkit.js';
import { expect, it } from 'vitest';

import { encodeBase64 } from '../crypto/base64.js';
import { deriveAccountMlDsa65PublicKey } from '../crypto/accountMlDsa65.js';
import { deriveAccountSigningSeedV2 } from '../crypto/keyDerivation.js';
import { createXWingDraft11Recipient } from '../crypto/xWingDraft11.js';
import { signRestrictedArmingDelegationV1 } from '../deployments/machineSecretGrantV1.js';
import { signMachineInstallationBindingV2 } from '../machines/identity/machineInstallationBindingV1.js';
import { commitArmedActionOperandV1 } from './armedActionCommitmentV1.js';
import {
  deriveArmedWorkflowProjectFilesCopySourceKeyV1,
  verifyArmedWorkflowProjectFilesCopySourceV1,
} from './automationArmedWorkflowMaterialV1.js';

const randomBytes = (length: number) => new Uint8Array(length).fill(7);

it('verifies exactly the signed plain source operand and V2 receiver, then refuses substituted facts and older arms', async () => {
  const recoverySecret = new Uint8Array(32).fill(1);
  const accountSigningSeed = deriveAccountSigningSeedV2(recoverySecret);
  const accountMlDsa65Pk = encodeBase64(await deriveAccountMlDsa65PublicKey(accountSigningSeed), 'base64url');
  const delegateSigningSeed = new Uint8Array(32).fill(2);
  const actionKeySeed = new Uint8Array(32).fill(3);
  const receiverInstallation = installationKeyPairFixture(new Uint8Array(32).fill(4));
  const receiverXWing = await createXWingDraft11Recipient(new Uint8Array(32).fill(5));
  const sourceInstallation = installationKeyPairFixture(new Uint8Array(32).fill(6));
  const sourceXWing = await createXWingDraft11Recipient(new Uint8Array(32).fill(7));
  const expected = {
    homeId: 'srv_copy-source', accountId: 'owner',
    sourceRecipient: { machineId: 'source', installationId: 'source-installation',
      installationMlDsa65PublicKey: encodeBase64(sourceInstallation.publicKey, 'base64url'),
      installationXWingPublicKey: encodeBase64(sourceXWing.publicKey, 'base64url') },
    runId: 'run', managedId: 'managed', receiverMachineId: 'receiver', receiverInstallationId: 'receiver-installation',
  };
  const operand = {
    input: { serverId: expected.homeId, machineId: expected.sourceRecipient.machineId,
      source: { kind: 'folder' as const, path: '/chosen/project' }, materialization: { kind: 'attach' as const } },
    projectFiles: { kind: 'copy_once' as const },
  };
  const actionKey = deriveArmedWorkflowProjectFilesCopySourceKeyV1(actionKeySeed);
  const scope = {
    v: 1 as const, homeId: expected.homeId, accountId: expected.accountId, automationId: 'workflow', templateVersion: 1,
    armingGrantId: '00000000-0000-4000-8000-000000000001', presetId: 'preset', resources: [],
    capability: 'restrictedEnrollmentAndFirstRun' as const,
    actionCommitments: [] as string[],
    delegate: { kind: 'home' as const, keyId: 'arm', mlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(delegateSigningSeed), 'base64url') },
  };
  scope.actionCommitments.push(commitArmedActionOperandV1(scope, 'projects.open', actionKey, operand));
  const delegation = await signRestrictedArmingDelegationV1({ scope, recoverySecret, accountMlDsa65Pk, randomBytes });
  if (!delegation) throw new Error('Expected arm delegation');
  const receiverScope = { homeId: expected.homeId, accountId: expected.accountId, automationId: scope.automationId,
      templateVersion: scope.templateVersion, armingGrantId: scope.armingGrantId,
      runId: expected.runId, automationRunId: expected.runId, managedId: expected.managedId,
      machineId: expected.receiverMachineId, installationId: expected.receiverInstallationId,
      installationMlDsa65Pk: encodeBase64(receiverInstallation.publicKey, 'base64url'),
      installationXWingPk: encodeBase64(receiverXWing.publicKey, 'base64url') } as const;
  const binding = await signMachineInstallationBindingV2({
    delegation, delegateSigningSeed, randomBytes, scope: receiverScope,
  });
  if (!binding) throw new Error('Expected V2 binding');
  const verify = (changes: Partial<Parameters<typeof verifyArmedWorkflowProjectFilesCopySourceV1>[0]> = {}) =>
    verifyArmedWorkflowProjectFilesCopySourceV1({
      arm: { launchFacts: { projectFilesCopySourceRecipient: expected.sourceRecipient } },
      actionKey, operand, binding, accountMlDsa65Pk, expected, ...changes,
    });

  await expect(verify()).resolves.toEqual({ kind: 'verified', receiverXWingPublicKey: receiverXWing.publicKey, projectFiles: operand.projectFiles });
  await expect(verify({ operand: { ...operand, input: { ...operand.input, source: { kind: 'folder', path: '/other/project' } } } }))
    .resolves.toMatchObject({ kind: 'refused', reason: 'commitment_invalid' });
  await expect(verify({ operand: { ...operand, input: { ...operand.input, machineId: 'other-source' } } }))
    .resolves.toMatchObject({ kind: 'refused', reason: 'source_recipient_invalid' });
  await expect(verify({ expected: { ...expected, runId: 'other-run' } }))
    .resolves.toMatchObject({ kind: 'refused', reason: 'receiver_binding_invalid' });
  await expect(verify({ expected: { ...expected, receiverMachineId: 'other-receiver' } }))
    .resolves.toMatchObject({ kind: 'refused', reason: 'receiver_binding_invalid' });

  const { actionCommitments: _oldCommitments, ...olderScope } = scope;
  const olderDelegation = await signRestrictedArmingDelegationV1({ scope: olderScope, recoverySecret, accountMlDsa65Pk, randomBytes });
  if (!olderDelegation) throw new Error('Expected older arm delegation');
  const olderBinding = await signMachineInstallationBindingV2({
    delegation: olderDelegation, delegateSigningSeed, randomBytes, scope: receiverScope,
  });
  await expect(verify({ binding: olderBinding! })).resolves.toMatchObject({ kind: 'refused', reason: 'commitment_missing' });
});
