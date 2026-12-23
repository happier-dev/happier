import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { readAuthTokenProvenance } from '@happier-dev/protocol/auth/authToken';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { parseTokenPayload } from '@/utils/auth/parseToken';

import {
    isDataKeyAuthCredentials,
    isLegacyAuthCredentials,
    isRotatedContentAuthCredentials,
    readAccountE2eeCustody,
    type AuthCredentials,
} from './tokenStorage';

function fingerprintCredentialPart(value: string): string {
    return `sha256:${bytesToHex(sha256(utf8ToBytes(value)))}`;
}

// Credentials are immutable values and every Account RPC resolves their scope several times, so one
// object is fingerprinted once. A renewed bearer resolves to the same sign-in scope.
const scopeKeyByCredentials = new WeakMap<AuthCredentials, string>();

export function resolveAuthCredentialsScopeKey(credentials: AuthCredentials): string {
    const known = scopeKeyByCredentials.get(credentials);
    if (known !== undefined) return known;
    const scopeKey = fingerprintAuthCredentials(credentials);
    scopeKeyByCredentials.set(credentials, scopeKey);
    return scopeKey;
}

/** The Home sign-in a bearer belongs to. Homes issue it as the top-level `sid` claim. */
export function readTokenSignInId(claims: Readonly<Record<string, unknown>>): string | null {
    return typeof claims.sid === 'string' && claims.sid.length > 0 ? claims.sid : null;
}

/** The Home sign-in of an installed bearer; null for a legacy or opaque one. */
export function readOwnSignInId(token: string): string | null {
    try {
        return readTokenSignInId(parseTokenPayload(token));
    } catch {
        return null;
    }
}

/** A local lifetime discriminator for a credential already installed for a Home. */
function fingerprintBearerScope(token: string): string {
    try {
        const { jti: _jti, iat: _iat, nbf: _nbf, exp: _exp, ...claims } = parseTokenPayload(token);
        const kind = readAuthTokenProvenance(claims, { allowLegacyHome: false })?.provenance.kind;
        if (readTokenSignInId(claims) !== null
            && (kind === 'account' || kind === 'terminal' || kind === 'account_directory')) {
            // Access-token renewal reissues these signed claims and changes only the JWT lifetime.
            return `sign-in:${fingerprintCredentialPart(createCanonicalJsonSigningInput(claims))}`;
        }
    } catch {
        // Legacy and opaque bearers have no signed sign-in scope to compare.
    }
    return fingerprintCredentialPart(token);
}

/**
 * Whether two bearers belong to the same sign-in. Renewal changes only the lifetime claims of a
 * signed sid-bearing bearer; opaque and legacy bearers still compare exactly. Key material is not compared.
 */
export function isSameAuthBearerSignIn(left: string, right: string): boolean {
    return left === right || fingerprintBearerScope(left) === fingerprintBearerScope(right);
}

function fingerprintAuthCredentials(credentials: AuthCredentials): string {
    // Reclassified custody is a new Account mode admission scope for the same material.
    const custody = readAccountE2eeCustody(credentials) === 'historical' ? ['historical'] : [];
    if (isLegacyAuthCredentials(credentials)) {
        return [
            'legacy',
            fingerprintBearerScope(credentials.token),
            fingerprintCredentialPart(credentials.secret),
            credentials.recoveryLocator ? fingerprintCredentialPart(credentials.recoveryLocator) : '',
            credentials.legacyContentKey ? fingerprintCredentialPart(credentials.legacyContentKey) : '',
            ...custody,
        ].join('\u0000');
    }
    if (isRotatedContentAuthCredentials(credentials)) {
        return [
            'rotated-content',
            fingerprintBearerScope(credentials.token),
            fingerprintCredentialPart(credentials.rotatedContent.contentRoot),
            fingerprintCredentialPart(credentials.rotatedContent.recoveryLocator),
            ...custody,
        ].join('\u0000');
    }
    if (!isDataKeyAuthCredentials(credentials)) {
        return [
            'token-only',
            fingerprintBearerScope(credentials.token),
        ].join('\u0000');
    }
    return [
        'data-key',
        fingerprintBearerScope(credentials.token),
        fingerprintCredentialPart(credentials.encryption.publicKey),
        fingerprintCredentialPart(credentials.encryption.machineKey),
        credentials.encryption.contentRoot ? fingerprintCredentialPart(credentials.encryption.contentRoot) : '',
        ...custody,
    ].join('\u0000');
}
