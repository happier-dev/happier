import { createAccountKvCipher } from '@happier-dev/protocol/crypto/accountKvCipher';
import type { AccountScopedContentCryptoMaterial } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { createSessionDataKeyCipher } from './sessionDataKeyCipher';

/** Native/web AES implementation; Protocol owns the Account-KV selection rule. */
export function createUiAccountKvCipher(
    mode: 'plain' | 'e2ee',
    material: AccountScopedContentCryptoMaterial | null,
    options?: Pick<Parameters<typeof createAccountKvCipher>[0], 'writePolicy' | 'readPredecessorHistory'>,
) {
    return createAccountKvCipher({ mode, material, ...options, randomBytes: getRandomBytes, dataKeyCipher: createSessionDataKeyCipher });
}
