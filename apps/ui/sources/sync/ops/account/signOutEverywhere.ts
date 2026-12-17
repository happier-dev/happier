import { authGetToken } from '@/auth/flows/getToken';
import { isLegacyAuthCredentials, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { decodeBase64 } from '@/encryption/base64';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { serverFetch } from '@/sync/http/client';

export type SignOutEverywhereResult = Readonly<{
    /** True only when the server confirmed it. */
    confirmed: boolean;
    /** A working sign-in for this device. The caller must store it: the old one may already be refused. */
    token: string | null;
}>;

function readToken(body: unknown): string | null {
    const token = body !== null && typeof body === 'object' ? (body as Record<string, unknown>).token : null;
    return typeof token === 'string' && token ? token : null;
}

/** Ends every other sign-in of the Account on the active server. This device keeps the new sign-in it gets back. */
export async function signOutEverywhere(credentials: AuthCredentials): Promise<SignOutEverywhereResult> {
    const { generation } = getActiveServerSnapshot();
    try {
        const response = await serverFetch('/v1/auth/sign-out-everywhere', {
            method: 'POST',
            headers: { Authorization: `Bearer ${credentials.token}` },
        }, { includeAuth: false, retry: 'none' });
        if (response.ok) {
            const token = readToken(await response.json());
            if (token) return { confirmed: true, token };
        } else if (response.status !== 401 && response.status < 500) {
            return { confirmed: false, token: null };
        }
    } catch {
        // Not knowing is handled below, the same way as an unreadable answer.
    }

    // The server may have signed everyone out before its answer got lost, this device included. Signing in again with
    // the secret key keeps the person in; they still see that the sign-out itself is unconfirmed.
    if (!isLegacyAuthCredentials(credentials) || getActiveServerSnapshot().generation !== generation) {
        return { confirmed: false, token: null };
    }
    const token = await authGetToken(decodeBase64(credentials.secret, 'base64url')).catch(() => null);
    return { confirmed: false, token };
}
