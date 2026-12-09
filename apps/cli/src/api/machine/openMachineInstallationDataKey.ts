import { decodeEncryptedDataKeyEnvelopeV1Base64 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import type { MachineInstallationIdentityV1 } from '@happier-dev/protocol/machines/identity/installationIdentity';
import {
    openMachineInstallationDataKeyEnvelopeV1,
    type MachineInstallationDataKeyScopeV1,
} from '@happier-dev/protocol/machines/identity/machineInstallationDataKeyV1';

import { readOrCreateInstallationXWingSeed } from '@/daemon/identity/store';

/**
 * Opens the Home's Base64 Session or Machine envelope sealed to this Machine's own
 * installation (`machineInstallationDataKeyV1`). The recipient tuple is this
 * daemon's own Home, Account, Machine and installation, never the Home's
 * claim, so an envelope sealed for anything else returns null.
 */
export async function openInstallationSealedDataKey(params: Readonly<{
    envelope: string | null | undefined;
    scope: MachineInstallationDataKeyScopeV1;
    homeServerIdentityId: string;
    accountId: string;
    machineId: string;
    installation: Pick<MachineInstallationIdentityV1, 'installationId' | 'publicKey'>;
    identityPath?: string;
}>): Promise<Uint8Array | null> {
    const envelope = typeof params.envelope === 'string' ? decodeEncryptedDataKeyEnvelopeV1Base64(params.envelope) : null;
    if (!envelope) return null;
    const seed = await readOrCreateInstallationXWingSeed(params.installation, params.identityPath);
    try {
        const installationXWing = await createXWingDraft11Recipient(seed);
        try {
            return await openMachineInstallationDataKeyEnvelopeV1({
                envelope,
                scope: params.scope,
                installationXWing,
                recipient: {
                    homeId: params.homeServerIdentityId,
                    accountId: params.accountId,
                    machineId: params.machineId,
                    installationId: params.installation.installationId,
                },
            });
        } finally {
            installationXWing.secretKey.fill(0);
        }
    } finally {
        seed.fill(0);
    }
}
