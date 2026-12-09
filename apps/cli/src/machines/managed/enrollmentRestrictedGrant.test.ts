import { describe, expect, it } from 'vitest';
import {
  automationArmingGrantXWingContextV1, automationRunGrantXWingContextV1, type AccountArmedWorkflowGrantV1,
} from '@happier-dev/protocol/automations/automationApiV3';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { openMachineSecretGrantBoxV1, sealMachineSecretGrantBoxV1,
  verifyHostedRestrictedRunGrantOriginV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { verifyMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { sealManagedEnrollmentRestrictedGrant, signManagedEnrollmentInstallation } from './enrollmentRestrictedGrant';

const key = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');

describe('Restricted managed enrollment grant', () => {
  it('signs an ordinary guest only for the Account recipient held by the Full controller', async () => {
    const secret = new Uint8Array(32).fill(15);
    const account = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(secret)));
    const guestSeed = new Uint8Array(32).fill(16);
    const guest = await createXWingDraft11Recipient(guestSeed);
    const installation = { installationId: 'ordinary-guest-installation',
      installationEd25519Pk: key(deriveEd25519KeyPair(guestSeed).publicKey), installationXWingPk: key(guest.publicKey) };
    const accountMlDsa65Pk = key(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(secret)));
    const scope = { homeId: 'srv_managed_home', accountId: 'account', machineId: 'ordinary-guest' };
    const input = { ...scope, installation, accountMlDsa65Pk, accountXWingPk: key(account.publicKey),
      credentials: { token: 'test', encryption: { type: 'legacy' as const, secret } } };
    account.secretKey.fill(0);
    guest.secretKey.fill(0);

    const binding = await signManagedEnrollmentInstallation(input);
    await expect(verifyMachineInstallationBindingV1({ binding, accountMlDsa65Pk, expected: { v: 1, ...scope, ...installation } }))
      .resolves.toEqual(binding);
    await expect(signManagedEnrollmentInstallation({ ...input, accountXWingPk: key(guest.publicKey) }))
      .rejects.toMatchObject({ code: 'no_trusted_machine_online' });
  });

  it('seals only the prepared Run to the pinned installation and authenticates the exact delivered ciphertext', async () => {
    const secret = new Uint8Array(32).fill(11);
    const accountMlDsa65Pk = key(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(secret)));
    const accountSeed = deriveAccountXWingSeedV1(deriveAccountContentRootV2(secret));
    const guestSeed = new Uint8Array(32).fill(12);
    const account = await createXWingDraft11Recipient(accountSeed);
    const guest = await createXWingDraft11Recipient(guestSeed);
    const installation = { installationId: 'guest-installation',
      installationEd25519Pk: key(deriveEd25519KeyPair(guestSeed).publicKey), installationXWingPk: key(guest.publicKey) };
    const placement = { runId: 'frozen-run', automationRunId: 'frozen-run', managedId: 'managed-guest', machineId: 'guest' };
    const plaintext = new Uint8Array([19, 20, 40]);
    const arming = { v: 1 as const, homeId: 'srv_managed_home', accountId: 'account', automationId: 'workflow', templateVersion: 2,
      armingGrantId: '00000000-0000-4000-8000-000000000001', recipientBindingDigest: key(new Uint8Array(32)), resources: [], tokenEpoch: 0 };
    const grant: AccountArmedWorkflowGrantV1 = { ...arming, sealedContent: await sealMachineSecretGrantBoxV1({
      plaintext, recipientXWingPublicKey: account.publicKey, context: automationArmingGrantXWingContextV1(arming),
      randomBytes: length => new Uint8Array(length).fill(13),
    }) };
    const credentials = { token: 'test', encryption: { type: 'legacy' as const, secret } };
    const preparedRun = new Uint8Array([11, 22, 33]);
    const preparedBytes = preparedRun.slice();
    const prepareRun = async (openedArm: Uint8Array) => {
      expect(openedArm).toEqual(plaintext);
      return preparedBytes;
    };
    const input = { grant, accountMlDsa65Pk, accountXWingPk: key(account.publicKey), placement, installation, credentials, prepareRun };
    const delivery = await sealManagedEnrollmentRestrictedGrant(input);
    const { restrictedRunGrant, installationBinding } = delivery;
    const { v, originProof, sealedContent, ...scope } = restrictedRunGrant;
    expect(v).toBe(1);
    expect(await openMachineSecretGrantBoxV1({ sealedContent, recipientXWingSeed: guestSeed,
      context: automationRunGrantXWingContextV1(scope) })).toEqual(preparedRun);
    expect(preparedBytes).toEqual(new Uint8Array(preparedRun.length));
    expect(await openMachineSecretGrantBoxV1({ sealedContent, recipientXWingSeed: accountSeed,
      context: automationRunGrantXWingContextV1(scope) })).toBeNull();
    expect(await verifyHostedRestrictedRunGrantOriginV1({ scope: { ...scope, ...installation }, sealedContent,
      accountMlDsa65Pk, proof: originProof })).toBe(true);
    expect(await verifyMachineInstallationBindingV1({ binding: installationBinding, accountMlDsa65Pk, expected: {
      v: 1, homeId: arming.homeId, accountId: arming.accountId, machineId: placement.machineId, ...installation,
    } })).toEqual(installationBinding);
    await expect(sealManagedEnrollmentRestrictedGrant({ ...input, grant: { ...grant, templateVersion: 3 } }))
      .rejects.toMatchObject({ code: 'automation_rearm_required' });
    await expect(sealManagedEnrollmentRestrictedGrant({ ...input, accountXWingPk: key(guest.publicKey) }))
      .rejects.toMatchObject({ code: 'automation_rearm_required' });
    await expect(sealManagedEnrollmentRestrictedGrant({ ...input, credentials: { token: 'test', encryption: null } }))
      .rejects.toMatchObject({ code: 'no_trusted_machine_online' });
  });
});
