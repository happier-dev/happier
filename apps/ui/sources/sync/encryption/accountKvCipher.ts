import { createAccountKvCipher } from '@happier-dev/protocol/crypto/accountKvCipher';
import type { AccountScopedContentCryptoMaterial, AccountScopedWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { parseSessionDataKeyValue, serializeSessionDataKeyValue } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { AES256Encryption } from './encryptor';

const sharedTextEncoder = new TextEncoder();
const sharedTextDecoder = new TextDecoder();

/** Native/web AES implementation; Protocol owns the Account-KV selection rule. */
export function createUiAccountKvCipher(
    mode: 'plain' | 'e2ee',
    material: AccountScopedContentCryptoMaterial | null,
    options?: AccountScopedWritePolicy & Pick<Parameters<typeof createAccountKvCipher>[0], 'readPredecessorHistory'>,
) {
    return createAccountKvCipher({ mode, material, ...options, randomBytes: getRandomBytes, dataKeyCipher: key => {
        const aes = new AES256Encryption(key);
        return {
            seal: async value => encodeBase64(await aes.encryptBytes(sharedTextEncoder.encode(serializeSessionDataKeyValue(value))), 'base64'),
            open: async encoded => {
                try {
                    const bytes = await aes.decryptBytes(decodeBase64(encoded, 'base64'));
                    return parseSessionDataKeyValue(sharedTextDecoder.decode(bytes));
                } catch { return { status: 'authentication_failed' }; }
            },
        };
    } });
}
