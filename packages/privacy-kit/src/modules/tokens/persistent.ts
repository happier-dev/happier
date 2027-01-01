import { decodeJwt, jwtVerify, SignJWT, type CryptoKey, type JWTVerifyOptions } from 'jose';
import type { Bytes } from '../../types';
import { deriveSecureKey } from '../crypto/deriveSecureKey';
import {
    deriveReleasedTokenKeyMaterial,
    importEd25519PublicJwk,
    wasLegacyBunStandardBase64PrivateJwkAccepted,
} from './tokenKey';

async function readVerifiedClaims(token: string, key: CryptoKey | Uint8Array, service: string, options: JWTVerifyOptions) {
    try {
        const { payload, protectedHeader } = await jwtVerify(token, key, options);
        if (payload.iss !== service) {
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
        };
    } catch {
        return null;
    }
}

/** Makes and checks the tokens of one service. Whoever holds the seed can do both. */
export async function createPersistentToken(opts: {
    service: string,
    seed: string,
    keyId?: string
}) {
    const key = (await deriveSecureKey({
        key: opts.seed,
        usage: `${opts.service} Persistent Token HS256`,
    })).subarray(0, 32);

    return {
        new: async (d: {
            user?: string,
            extras?: Record<string, unknown>,
            expiresInSeconds?: number
        }) => {
            let jwt = new SignJWT({ sub: d.user, ...d.extras })
                .setProtectedHeader({ alg: 'HS256', ...(opts.keyId === undefined ? {} : { kid: opts.keyId }) })
                .setIssuedAt()
                .setNotBefore('0s')
                .setIssuer(opts.service)
                .setJti(crypto.randomUUID());
            if (d.expiresInSeconds !== undefined) jwt = jwt.setExpirationTime(`${d.expiresInSeconds}s`);
            return await jwt.sign(key);
        },
        verify: async (token: string, options?: Readonly<{ allowExpired?: boolean }>) => {
            // Renewal may verify an expired signature, but normal requests use
            // the real clock. The signed expiry still bounds the verification
            // clock and issuer/signature checks remain with jose.
            let expiration: number | undefined;
            try {
                expiration = options?.allowExpired ? decodeJwt(token).exp : undefined;
            } catch {
                return null;
            }
            const currentDate = expiration !== undefined && Number.isSafeInteger(expiration) && expiration > 0
                ? new Date(Math.min(Date.now(), (expiration - 1) * 1000))
                : undefined;
            return await readVerifiedClaims(token, key, opts.service,
                { algorithms: ['HS256'], ...(currentDate ? { currentDate } : {}) });
        },
    };
}

/** The public key that checks the Ed25519 tokens Happier 0.2 made from this seed. */
export async function resolveReleasedPersistentTokenPublicKey(opts: {
    service: string;
    seed: string;
}): Promise<Bytes> {
    return (await deriveReleasedTokenKeyMaterial(opts)).publicKey;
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
        const keyMaterial = await deriveReleasedTokenKeyMaterial({ service: opts.service, seed });
        if (wasLegacyBunStandardBase64PrivateJwkAccepted(keyMaterial.privateKey)) {
            return { candidateIndex, publicKey: keyMaterial.publicKey };
        }
    }

    return null;
}

/** Reads the Ed25519 tokens Happier 0.2 made. Nothing makes them any more. */
export async function createReleasedPersistentTokenVerifier(opts: {
    service: string,
    publicKey: Bytes
}) {
    const key = await importEd25519PublicJwk(opts.publicKey);
    return {
        verify: (token: string) => readVerifiedClaims(token, key, opts.service, { algorithms: ['EdDSA'] }),
    };
}
