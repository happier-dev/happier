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

});
