import { expect, it } from 'vitest';
import { admitAccountWritePolicy, AccountScopedContentRootRequiredError, deriveAccountMachineKeyFromRecoverySecret, resolveAccountContentSecretKey, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { resolveConnectedAccountCryptoMaterial } from './accountScopedCryptoMaterial';

it('keeps existing Account identities on the original content key after recovery rotation', () => {
    const original = deriveAccountMachineKeyFromRecoverySecret(new Uint8Array(32).fill(7));
    const rotatedSecret = new Uint8Array(32).fill(89);
    const material = resolveConnectedAccountCryptoMaterial({ token: 'fixture', encryption: {
        type: 'legacy', secret: rotatedSecret, recoveryLocator: new Uint8Array(32).fill(37), legacyContentKey: original,
    } });
    if (!material || material.type === 'contentRoot') throw new Error('Expected predecessor read custody');
    expect(resolveAccountContentSecretKey(material)).toEqual(original);
    expect(material.contentRoot).toEqual(deriveAccountContentRootV2(rotatedSecret));
    expect(() => sealAccountScopedBlobCiphertext({
        kind: 'connected_service_credential', material, payload: {}, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        randomBytes: size => new Uint8Array(size),
    })).toThrow(AccountScopedContentRootRequiredError);
});
