import type { AccountSettingsCleanupV1 } from '@happier-dev/protocol/account/settings/accountSettingsStoredContentEnvelope';
import { resolveAccountScopedWriteRule, sealAccountScopedBlobCiphertext, type AccountScopedContentCryptoMaterial, type AccountScopedWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { getRandomBytes } from '@/platform/cryptoRandom';

/** Entity-row operations seal the exact captured Settings document in the same Account mode. */
export function sealAccountSettingsCleanup(mode: 'plain' | 'e2ee', material: AccountScopedContentCryptoMaterial | null,
    writePolicy: AccountScopedWritePolicy, version: number, raw: Readonly<Record<string, unknown>>): AccountSettingsCleanupV1 {
    if (mode === 'plain') return { expectedSettingsVersion: version, nextSettings: { t: 'plain', v: raw } };
    if (!material) throw new Error('encryption-material-unavailable');
    return { expectedSettingsVersion: version, nextSettings: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
        writeRule: resolveAccountScopedWriteRule(writePolicy),
        kind: 'account_settings', material, payload: raw, randomBytes: getRandomBytes,
    }) } };
}
