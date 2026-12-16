import { describe, expect, it } from 'vitest';

import { deriveAccountMlDsa65PublicKey } from '../../crypto/accountMlDsa65.js';
import { createXWingDraft11Recipient } from '../../crypto/xWingDraft11.js';
import { deriveAccountSigningSeedV2 } from '../../crypto/keyDerivation.js';
import { signMachineInstallationBindingV1 } from '../../machines/identity/machineInstallationBindingV1.js';
import { openMachineInstallationDataKeyEnvelopeV1 } from '../../machines/identity/machineInstallationDataKeyV1.js';
import { encodeCanonicalBase64Url } from '../../machines/peer/mediation/strictBase64Url.js';
import { sealRestrictedSpawnSessionDataKeyV1 } from './sessionCreationAuthorizationV1.js';

const randomBytes = (length: number) => globalThis.crypto.getRandomValues(new Uint8Array(length));

describe('Session start sealed to another person\'s installation', () => {
  it('accepts an unsigned registered key only from a Full installation', async () => {
    const installationXWing = await createXWingDraft11Recipient(new Uint8Array(32).fill(4));
    const binding = { actionId: 'session.spawn_new', accountEncryptionMode: 'e2ee' as const, accountId: 'requester',
      custodianAccountId: 'custodian', serverIdentityId: 'srv_sharedHome', machineId: 'machine', installationId: 'installation' };
    const registered = { installationId: 'installation', installationPublicKey: encodeCanonicalBase64Url(new Uint8Array(32).fill(3)),
      installationXWingPublicKey: encodeCanonicalBase64Url(installationXWing.publicKey) };
    const dataKey = new Uint8Array(32).fill(9);
    const seal = (installation: Parameters<typeof sealRestrictedSpawnSessionDataKeyV1>[0]['installation']) =>
      sealRestrictedSpawnSessionDataKeyV1({ binding, installation, dataKey, sessionId: 'session', randomBytes });

    const envelope = await seal({ ...registered, accessClass: 'full' });
    if (!envelope) throw new Error('Expected a Full installation to receive the Session key');
    await expect(openMachineInstallationDataKeyEnvelopeV1({ envelope, installationXWing, scope: { purpose: 'session', sessionId: 'session' },
      recipient: { homeId: 'srv_sharedHome', accountId: 'custodian', machineId: 'machine', installationId: 'installation' } }))
      .resolves.toEqual(dataKey);

    const recoverySecret = new Uint8Array(32).fill(1);
    const installationBinding = await signMachineInstallationBindingV1({ recoverySecret, randomBytes,
      accountMlDsa65Pk: encodeCanonicalBase64Url(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret))),
      payload: { v: 1, homeId: 'srv_sharedHome', accountId: 'custodian', machineId: 'machine', installationId: 'installation',
        installationEd25519Pk: registered.installationPublicKey, installationXWingPk: registered.installationXWingPublicKey } });
    if (!installationBinding) throw new Error('Expected a signed installation');
    await expect(seal({ ...registered, accessClass: 'restricted' })).resolves.toBeNull();
    await expect(seal(registered)).resolves.toBeNull();
    await expect(seal({ ...registered, accessClass: 'restricted', installationBinding })).resolves.toBeNull();
  });
});
