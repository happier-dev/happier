import { randomBytes } from 'node:crypto';

import {
  automationArmingGrantXWingContextV1,
  automationRunGrantXWingContextV1,
  type AccountArmedWorkflowGrantV1,
} from '@happier-dev/protocol/automations/automationApiV3';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import {
  openMachineSecretGrantBoxV1,
  sealMachineSecretGrantBoxV1,
  signHostedRestrictedRunGrantOriginV1,
} from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import {
  signMachineInstallationBindingV1,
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

/** The caller obtains the arm from Home admission and the recipient from its pinned guest. */
export async function sealManagedEnrollmentRestrictedGrant(input: Readonly<{
  grant: AccountArmedWorkflowGrantV1;
  accountMlDsa65Pk: string;
  accountXWingPk: string;
  placement: Readonly<{ runId: string; automationRunId: string; managedId: string; machineId: string }>;
  installation: MachineInstallationPublicFactsV1;
  credentials: StoredCredentials;
  prepareRun(openedArm: Uint8Array): Promise<Uint8Array>;
}>) {
  const { grant, accountMlDsa65Pk, placement, installation, credentials } = input;
  const recoverySecret = requireManagedEnrollmentSigningSecret(credentials);
  const seed = await requireEnrollmentAccountXWingSeed(recoverySecret, input.accountXWingPk, 'automation_rearm_required');
  let plaintext: Uint8Array | null = null;
  let preparedRun: Uint8Array | undefined;
  try {
    plaintext = await openMachineSecretGrantBoxV1({
      sealedContent: grant.sealedContent,
      recipientXWingSeed: seed,
      context: automationArmingGrantXWingContextV1(grant),
    });
    if (!plaintext) throw new ManagedMachineControllerError('automation_rearm_required');

    const bindingPayload = {
      v: 1 as const, homeId: grant.homeId, accountId: grant.accountId, machineId: placement.machineId, ...installation,
    };
    const installationBinding = await signMachineInstallationBindingV1({
      payload: bindingPayload, accountMlDsa65Pk, recoverySecret, randomBytes,
    });
    if (!installationBinding) throw new ManagedMachineControllerError('automation_rearm_required');

    const scope = {
      homeId: grant.homeId, accountId: grant.accountId, automationId: grant.automationId,
      templateVersion: grant.templateVersion, armingGrantId: grant.armingGrantId, ...placement,
      installationId: installation.installationId,
    };
    preparedRun = await input.prepareRun(plaintext);
    const sealedContent = await sealMachineSecretGrantBoxV1({
      plaintext: preparedRun,
      recipientXWingPublicKey: Buffer.from(installation.installationXWingPk, 'base64url'),
      context: automationRunGrantXWingContextV1(scope),
      randomBytes,
    });
    const originProof = await signHostedRestrictedRunGrantOriginV1({
      scope: { ...scope, ...installation }, sealedContent, accountMlDsa65Pk, recoverySecret, randomBytes,
    });
    if (!originProof) throw new ManagedMachineControllerError('automation_rearm_required');
    return { installationBinding, restrictedRunGrant: { v: 1 as const, ...scope, sealedContent, originProof } };
  } finally {
    preparedRun?.fill(0);
    plaintext?.fill(0);
    seed.fill(0);
  }
}
