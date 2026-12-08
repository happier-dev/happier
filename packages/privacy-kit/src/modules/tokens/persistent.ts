import { decodeJwt, jwtVerify, SignJWT } from 'jose';
import type { Bytes } from '../../types';
import {
    deriveTokenKeyMaterial,
    importEd25519PrivateJwk,
    importEd25519PublicJwk,
    wasLegacyBunStandardBase64PrivateJwkAccepted,
} from './tokenKey';

export async function createPersistentTokenGenerator(opts: {
    service: string,
    seed: string,
    keyId?: string
}) {

    const keyMaterial = await deriveTokenKeyMaterial({
        service: opts.service,
        seed: opts.seed,
        lifetime: 'Persistent',
    });
    const key = await importEd25519PrivateJwk(keyMaterial);

    // Create token
    return {
        new: async (d: {
            user?: string,
            extras?: Record<string, unknown>,
            expiresInSeconds?: number
        }) => {
            let jwt = new SignJWT({ sub: d.user, ...d.extras })
                .setProtectedHeader({ alg: 'EdDSA', ...(opts.keyId === undefined ? {} : { kid: opts.keyId }) })
                .setIssuedAt()
                .setNotBefore('0s')
                .setIssuer(opts.service)
                .setJti(crypto.randomUUID());
            if (d.expiresInSeconds !== undefined) jwt = jwt.setExpirationTime(`${d.expiresInSeconds}s`);
            const signed = await jwt.sign(key);
            return signed;
        },
        publicKey: keyMaterial.publicKey
    };
}

/**
 * Finds the public key selected by privacy-kit 0.0.25's standard-Base64 JWK
 * import under Bun 1.3.5. This is a read-only compatibility path for tokens
 * already issued by that implementation; it must never select a new signer.
 */
export async function resolveLegacyBunStandardBase64PersistentTokenPublicKey(opts: {
    service: string;
    seedCandidates: readonly string[];
}): Promise<{ candidateIndex: number; publicKey: Bytes } | null> {
    for (let candidateIndex = 0; candidateIndex < opts.seedCandidates.length; candidateIndex += 1) {
        const seed = opts.seedCandidates[candidateIndex];
        if (seed === undefined) {
            continue;
        }
        const keyMaterial = await deriveTokenKeyMaterial({
            service: opts.service,
            seed,
            lifetime: 'Persistent',
        });
        if (wasLegacyBunStandardBase64PrivateJwkAccepted(keyMaterial.privateKey)) {
            return { candidateIndex, publicKey: keyMaterial.publicKey };
        }
    }

    return null;
}

export async function createPersistentTokenVerifier(opts: {
    service: string,
    publicKey: Bytes
}) {

    const key = await importEd25519PublicJwk(opts.publicKey);

    return {
        verify: async (token: string, options?: Readonly<{ allowExpired?: boolean }>) => {
            try {
                // Renewal may verify an expired signature, but normal requests use
                // the real clock. The signed expiry still bounds the verification
                // clock and issuer/signature checks remain with jose.
                const expiration = options?.allowExpired ? decodeJwt(token).exp : undefined;
                const currentDate = expiration !== undefined && Number.isSafeInteger(expiration) && expiration > 0
                    ? new Date(Math.min(Date.now(), (expiration - 1) * 1000))
                    : undefined;
                const { payload, protectedHeader } = await jwtVerify(token, key, currentDate ? { currentDate } : undefined);
                if (payload.iss !== opts.service) {
                    return null;
                }
                const { iss, sub, aud, jti, nbf, exp, iat, ...extras } = payload;
                return {
                    user: sub ?? null,
                    uuid: jti ?? null,
                    extras: extras ?? {},
                    ...(iat === undefined ? {} : { issuedAt: iat }),
                    ...(exp === undefined ? {} : { expiresAt: exp }),
                    ...(protectedHeader.kid === undefined ? {} : { keyId: protectedHeader.kid }),
                }
            } catch (e) {
                return null;
            }
        }
    }
}

export const persistentToken = {
    generator: createPersistentTokenGenerator,
    verifier: createPersistentTokenVerifier
}
