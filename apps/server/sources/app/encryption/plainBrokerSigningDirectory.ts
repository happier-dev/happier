import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES } from '@happier-dev/protocol/crypto/accountMlDsa65WireSizes';

export const plainBrokerSigningDirectoryAccountSelect = {
    status: true, encryptionMode: true, plainBrokerSigningPublicKey: true,
} as const;

export function projectCurrentPlainBrokerSigningKeyFromAccount(account: Readonly<{
    status: string;
    encryptionMode: string;
    plainBrokerSigningPublicKey: Uint8Array | null;
}>): Uint8Array | null {
    if (account.status !== 'active' || account.encryptionMode !== 'plain') return null;
    const key = account.plainBrokerSigningPublicKey;
    return key?.length === ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES ? key : null;
}
