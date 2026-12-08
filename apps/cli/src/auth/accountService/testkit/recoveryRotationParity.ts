import type { projectPrivateLabelForRecipientV1, PrivateLabelBindingV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import type { PasswordWrappedRecoverySecretV2 } from '@happier-dev/protocol/auth/accountPasswordCredential';

import { openCliPrivateLabel } from '@/api/privateLabels';
import { deriveNativeEmailPasswordKeys, openRotatedNativeEmailPasswordEnvelope, prepareNativeEmailPasswordCredential } from '@/auth/nativeEmailPasswordCrypto';

import { authenticateCliAccountService, parseCliAccountServiceRecoveryKey } from '../cliAccountServiceAuth';

export async function readDirectoryLabelAfterRecoveryRotation(input: Readonly<{
    endpoint: string;
    homeId: string;
    recoveryKey: string;
    binding: PrivateLabelBindingV1;
    label: ReturnType<typeof projectPrivateLabelForRecipientV1>;
    request: (path: string, init?: RequestInit) => Promise<Response>;
}>): Promise<Readonly<{ token: string; label: string | null }>> {
    const key = parseCliAccountServiceRecoveryKey(input.recoveryKey);
    if (!key) throw new Error('Expected tagged recovery backup');
    const outcome = await authenticateCliAccountService({
        service: { endpoint: input.endpoint, canonicalServerUrl: input.endpoint, serverIdentityId: input.homeId,
            advertisedMethods: { keyLoginAvailable: true, oauthProviderIds: [], preferredProvisionProviderId: null } },
        method: { kind: 'key' },
        key,
    }, { request: input.request });
    if (outcome.kind !== 'authenticated') throw new Error('Expected Directory authentication from the saved backup');
    const label = openCliPrivateLabel({ binding: input.binding, label: input.label,
        readPolicy: { kind: 'account-owned', contentEncryptionMode: 'e2ee' },
        accountKey: outcome.credential.accountContentPrivateKey });
    return { token: outcome.credential.token, label };
}

export async function createReplacementPasswordAfterRecoveryRotation(input: Readonly<{
    password: string;
    secret: Uint8Array;
    homeId: string;
    accountId: string;
    locator: Uint8Array;
}>) {
    return await prepareNativeEmailPasswordCredential(input, {
        homeId: input.homeId,
        accountId: input.accountId,
        locator: input.locator,
    });
}

export async function openPasswordAfterRecoveryRotation(
    password: string,
    envelope: PasswordWrappedRecoverySecretV2,
): Promise<Uint8Array> {
    const { wrapKey, authKey } = await deriveNativeEmailPasswordKeys({ password, kdf: envelope.kdf });
    try {
        return await openRotatedNativeEmailPasswordEnvelope(envelope, wrapKey);
    } finally {
        wrapKey.fill(0);
        authKey.fill(0);
    }
}
