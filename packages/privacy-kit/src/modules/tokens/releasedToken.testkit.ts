import * as jose from 'jose';

import { deriveReleasedTokenKeyMaterial } from './tokenKey';

/** Makes tokens as Happier 0.2 did, for tests of the reader that still accepts them. */
export async function createReleasedTokenGenerator(opts: Readonly<{ service: string; seed: string }>) {
    const { privateKey, publicKey } = await deriveReleasedTokenKeyMaterial(opts);
    const key = await jose.importJWK({
        kty: 'OKP',
        crv: 'Ed25519',
        d: jose.base64url.encode(privateKey),
        x: jose.base64url.encode(publicKey),
    }, 'EdDSA');
    return {
        publicKey,
        new: async (d: Readonly<{ user?: string; extras?: Readonly<Record<string, unknown>>; keyId?: string }>) =>
            await new jose.SignJWT({ sub: d.user, ...d.extras })
                .setProtectedHeader({ alg: 'EdDSA', ...(d.keyId === undefined ? {} : { kid: d.keyId }) })
                .setIssuedAt()
                .setNotBefore('0s')
                .setIssuer(opts.service)
                .setJti(crypto.randomUUID())
                .sign(key),
    };
}
