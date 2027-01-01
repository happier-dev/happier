import { deriveMlDsa65PublicKey } from '@happier-dev/protocol/crypto/mlDsa65';

/** The key a Home signs connection permissions with: the stored secret is the 32-byte seed. */
export const routeGrantKeyFixture = (secretKey: Uint8Array = crypto.getRandomValues(new Uint8Array(32))) =>
    ({ publicKey: deriveMlDsa65PublicKey(secretKey), secretKey });
