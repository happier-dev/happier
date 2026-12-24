import { parseSessionDataKeyValue, serializeSessionDataKeyValue, type SessionDataKeyCipher } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { AES256Encryption } from './encryptor';

const sharedTextEncoder = new TextEncoder();
const sharedTextDecoder = new TextDecoder();

/** Native/web AES-GCM for Protocol owners that seal JSON under a data key. */
export function createSessionDataKeyCipher(key: Uint8Array): SessionDataKeyCipher {
    const aes = new AES256Encryption(key);
    return {
        seal: async value => encodeBase64(await aes.encryptBytes(sharedTextEncoder.encode(serializeSessionDataKeyValue(value))), 'base64'),
        open: async sealed => {
            try {
                const bytes = await aes.decryptBytes(decodeBase64(sealed, 'base64'));
                return parseSessionDataKeyValue(sharedTextDecoder.decode(bytes));
            } catch { return { status: 'authentication_failed' }; }
        },
    };
}
