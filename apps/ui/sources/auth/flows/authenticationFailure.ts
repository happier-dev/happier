import { AccountDirectoryRouteErrorResponseV1Schema, HomeApplicationOriginV1Schema } from '@happier-dev/protocol/auth/accountDirectory';
import { AuthErrorCodeSchema } from '@happier-dev/protocol/auth/errors';
import { HappyError } from '@/utils/errors/errors';

export function readHomeCertificateRecoveryGateway(details: unknown): string | undefined {
    if (!details || typeof details !== 'object' || !('gatewayUrl' in details)) return undefined;
    const address = HomeApplicationOriginV1Schema.safeParse(details.gatewayUrl);
    return address.success && new URL(address.data).protocol === 'https:' ? address.data : undefined;
}

/**
 * Client-side refusal code for a key-challenge proof issued by a Home other
 * than the one this device expects. Origin differences are not a refusal: one
 * Home is legitimately reached through several hostnames, ports and tunnels.
 */
export const HOME_IDENTITY_MISMATCH_AUTH_CODE = 'home-identity-mismatch';

export function isHomeIdentityMismatch(error: unknown): boolean {
    return error instanceof Error && 'code' in error
        && (error.code === HOME_IDENTITY_MISMATCH_AUTH_CODE || error.code === 'identity_mismatch');
}

/**
 * Client-side refusal code for a challenge that names an address the selected
 * endpoint did not, on a Home this device has never completed authentication
 * with. At first contact the Home's identity is learned through that same
 * endpoint, so the selected address is the only fact the endpoint cannot choose.
 */
export const HOME_ADDRESS_MISMATCH_AUTH_CODE = 'home-address-mismatch';

export function createHomeAddressMismatchFailure(): HappyError {
    return new HappyError(
        'Authentication failed: the issued key-challenge names an unconfirmed Home address.',
        false,
        { kind: 'auth', code: HOME_ADDRESS_MISMATCH_AUTH_CODE },
    );
}

export function createHomeIdentityMismatchFailure(): HappyError {
    return new HappyError(
        'Authentication failed: the issued key-challenge belongs to a different Home identity.',
        false,
        { kind: 'auth', code: HOME_IDENTITY_MISMATCH_AUTH_CODE },
    );
}

/**
 * Client-side code for a Home that offers no way to sign in with a recovery key: it turned that sign-in off, or this
 * sign-in needs an address it does not have. The Home answered, so this is a setting and not an outage. It says nothing about
 * a bearer that still works, so it is not an `auth` failure.
 */
export const KEY_SIGN_IN_UNAVAILABLE_CODE = 'key-sign-in-unavailable';

export function createKeySignInUnavailableFailure(message: string): HappyError {
    return new HappyError(message, false, { kind: 'config', code: KEY_SIGN_IN_UNAVAILABLE_CODE });
}

/** Whether a failed renewal is the Home's final answer. An outage, a Home error or an unreadable answer is not. */
export function isSignInRenewalRefusal(error: unknown): boolean {
    return error instanceof HappyError && (error.code === KEY_SIGN_IN_UNAVAILABLE_CODE
        || error.status === 401 && (error.code === 'invalid_token' || error.code === 'account-not-found' || error.code === 'invalid-signature')
        || error.status === 403 && (error.code === 'method_not_available' || error.code === 'account-disabled'
            || error.code === 'provider-required' || error.code === 'not-eligible'));
}

/** Interpret a Home's bearer refusal, including the wire formats from 0.2 and earlier. */
export function readHomeSignInRejection(body: unknown): 'invalid_token' | 'account-not-found' | undefined {
    if (body === null || typeof body !== 'object' || Array.isArray(body) || 'authorizationRefusal' in body) return;
    const { error, code } = body as { error?: unknown; code?: unknown };
    if (error === 'invalid_token') return error;
    if (error === 'account-not-found') return error;
    if (error !== 'Invalid token') return;
    if (code === 'account-not-found') return code;
    if (code === 'invalid-token' || code === undefined) return 'invalid_token';
}

/** Preserve only public error codes, never server diagnostic text. */
export function createAuthenticationFailure(
    status: number,
    payload: unknown,
    target: 'ordinary_home' | 'account_directory' = 'ordinary_home',
): HappyError {
    const candidate = payload !== null && typeof payload === 'object' && !Array.isArray(payload)
        ? (payload as { error?: unknown }).error
        : undefined;
    const parsed = AuthErrorCodeSchema.safeParse(candidate);
    let code: string | undefined = target === 'ordinary_home' && status === 401 ? readHomeSignInRejection(payload) : undefined;
    if (!code && parsed.success) code = parsed.data;
    if (!code && target === 'ordinary_home' && status === 403 && candidate === 'method_not_available') code = candidate;
    // The key challenge names a refused proof in words.
    if (!code && status === 401 && candidate === 'Invalid signature') code = 'invalid-signature';
    if (!code && target === 'account_directory') {
        const directoryError = AccountDirectoryRouteErrorResponseV1Schema.safeParse(payload);
        if (directoryError.success) code = directoryError.data.error;
    }
    const isServerFailure = status >= 500;
    return new HappyError(`Authentication failed: ${status}`, isServerFailure, {
        status,
        kind: isServerFailure ? 'server' : 'auth',
        ...(code ? { code } : {}),
    });
}
