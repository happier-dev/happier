import type { AccountPqCurrentBindingProof } from '@happier-dev/protocol/crypto/accountPqCurrentBinding';
import { serializeRestrictedWorkflowRunClaimPlaintext } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { useTeamArmedWorkflowFirstStart } from '@/daemon/workflows/restrictedWorkflowRunClaimPlaintext';
import { randomBytes } from 'node:crypto';

import {
  automationRunGrantXWingContextV1,
  type AccountArmedWorkflowGrantV1, type AutomationTeamArmedWorkflowStartV1,
} from '@happier-dev/protocol/automations/automationApiV3';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import {
  sealMachineSecretGrantBoxV1,
  signHostedRestrictedRunGrantOriginV2,
} from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import {
  signMachineInstallationBindingV1, signMachineInstallationBindingV2, type MachineInstallationBindingPayloadV1,
  type MachineInstallationPublicFactsV1,
} from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';

import { readAccountE2eeCustody, type StoredCredentials } from '@/persistence';
import { ManagedMachineControllerError } from './controllerErrors';

function requireManagedEnrollmentSigningSecret(credentials: StoredCredentials): Uint8Array {
  const { encryption } = credentials;
  if (encryption?.type !== 'legacy' || readAccountE2eeCustody(credentials) !== 'active') {
    throw new ManagedMachineControllerError('no_trusted_machine_online');
  }
  return encryption.secret;
}

async function requireEnrollmentAccountXWingSeed(recoverySecret: Uint8Array, publicKey: string,
  refusal: 'no_trusted_machine_online' | 'automation_rearm_required'): Promise<Uint8Array> {
  const root = deriveAccountContentRootV2(recoverySecret);
  const seed = deriveAccountXWingSeedV1(root);
  root.fill(0);
  try {
    const recipient = await createXWingDraft11Recipient(seed);
    recipient.secretKey.fill(0);
    if (Buffer.from(recipient.publicKey).toString('base64url') !== publicKey) {
      throw new ManagedMachineControllerError(refusal);
    }
    return seed;
  } catch (error) {
    seed.fill(0);
    throw error;
  }
}

export async function signManagedEnrollmentInstallation(input: Readonly<{
  homeId: string; accountId: string; machineId: string; accountMlDsa65Pk: string; accountXWingPk: string;
  installation: MachineInstallationPublicFactsV1; credentials: StoredCredentials;
}>) {
  const { homeId, accountId, machineId, accountMlDsa65Pk, installation, credentials } = input;
  const recoverySecret = requireManagedEnrollmentSigningSecret(credentials);
  const seed = await requireEnrollmentAccountXWingSeed(recoverySecret, input.accountXWingPk, 'no_trusted_machine_online');
  seed.fill(0);
  const binding = await signMachineInstallationBindingV1({
    payload: { v: 1, homeId, accountId, machineId, ...installation }, accountMlDsa65Pk, recoverySecret, randomBytes,
  });
  if (!binding) throw new ManagedMachineControllerError('no_trusted_machine_online');
  return binding;
}

/** Open the admitted arm on its paired controller; delegate only this first Run. */
export async function sealManagedEnrollmentRestrictedGrant(input: Readonly<{
  grant: AccountArmedWorkflowGrantV1;
  accountBinding: AccountPqCurrentBindingProof;
  controller: MachineInstallationBindingPayloadV1;
  installationEd25519SecretKey: Uint8Array;
  installationXWingSeed: Uint8Array;
  placement: Readonly<{ runId: string; automationRunId: string; managedId: string; machineId: string }>;
  installation: MachineInstallationPublicFactsV1;
  frozenInputs: AutomationTeamArmedWorkflowStartV1['frozenInputs'];
}>) {
  const { grant, placement, installation, controller } = input;
  const presetId = grant.armingDelegation?.presetId;
  if (!presetId || controller.accountId !== grant.accountId) {
    throw new ManagedMachineControllerError('automation_rearm_required');
  }
  const result = await useTeamArmedWorkflowFirstStart({
    grant, frozenInputs: input.frozenInputs,
    teamController: { presetId, installation: controller, requesterBinding: input.accountBinding },
    installationEd25519SecretKey: input.installationEd25519SecretKey,
    installationXWingSeed: input.installationXWingSeed, randomBytes,
    use: async (start, { delegation, delegateSigningSeed }) => {
      const scope = {
        homeId: grant.homeId, accountId: grant.accountId, automationId: grant.automationId,
        templateVersion: grant.templateVersion, armingGrantId: grant.armingGrantId, ...placement,
        ...installation,
      };
      const signer = { delegation, delegateSigningSeed, randomBytes, scope };
      const installationBinding = await signMachineInstallationBindingV2(signer);
      if (!installationBinding) throw new ManagedMachineControllerError('automation_rearm_required');
      const plaintext = serializeRestrictedWorkflowRunClaimPlaintext(start);
      try {
        const sealedContent = await sealMachineSecretGrantBoxV1({ plaintext,
          recipientXWingPublicKey: Buffer.from(installation.installationXWingPk, 'base64url'),
          context: automationRunGrantXWingContextV1(scope), randomBytes });
        const originProof = await signHostedRestrictedRunGrantOriginV2({ ...signer, sealedContent });
        if (!originProof) throw new ManagedMachineControllerError('automation_rearm_required');
        const { installationEd25519Pk: _ed, installationXWingPk: _xwing, ...deliveryScope } = scope;
        return { installationBinding, restrictedRunGrant: { v: 1 as const, ...deliveryScope, sealedContent, originProof } };
      } finally {
        plaintext.fill(0);
      }
    },
  });
  if (!result) throw new ManagedMachineControllerError('automation_rearm_required');
  return result;
}
