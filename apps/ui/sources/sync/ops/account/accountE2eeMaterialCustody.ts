import type { AuthContextType } from '@/auth/context/AuthContext';
import { acquireAccountServiceAuthTransport } from '@/auth/accountDirectory/accountDirectoryAuthClient';
import { resolveHomeAuthenticationTarget } from '@/auth/flows/resolveHomeAuthenticationTarget';
import { fetchAccountEncryptionMode } from '@/sync/api/account/apiAccountEncryptionMode';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import { parseToken } from '@/utils/auth/parseToken';
import {
    holdsAccountE2eeMaterial,
    readAccountE2eeCustody,
    withAccountE2eeCustody,
    type AuthCredentials,
} from '@/auth/storage/tokenStorage';
import type { CapturedAccountSettingsRequest } from '@/sync/api/account/accountSettingsRequest';

/**
 * This device's one writer for the custody of its Account E2EE material. The
 * key bytes never change; removing them stays the confirmed Forget Action.
 */
export async function persistAccountE2eeMaterialCustody(params: Readonly<{
    credentials: AuthCredentials;
    custody: 'active' | 'historical';
    /** Before the Account opens nothing runs under the credential yet, so only its Home is known. */
    captured: Pick<CapturedAccountSettingsRequest, 'target'> & Partial<Pick<CapturedAccountSettingsRequest, 'prepareCredentialAdoption'>>;
    persistCredentials: AuthContextType['loginWithCredentials'];
}>): Promise<boolean> {
    const { credentials, captured } = params;
    if (!holdsAccountE2eeMaterial(credentials)) return false;
    if (readAccountE2eeCustody(credentials) === params.custody) return true;
    const next = withAccountE2eeCustody(credentials, params.custody);
    captured.prepareCredentialAdoption?.(next);
    const result = await params.persistCredentials(next, {
        target: { serverUrl: captured.target.serverUrl, serverId: captured.target.serverId },
        expectedCredentials: credentials,
    });
    return result.kind === 'completed';
}

/**
 * An explicit sign-in on a device that still holds this Account's keys as active: true when the Home
 * reports the Account as Plain, which the person is then asked about. Only that case reads the Home, once.
 * An unreadable Home leaves the keys active, so the device keeps refusing instead of guessing.
 */
export async function verifyPlainAccountForExplicitSignIn(params: Readonly<{
    previous: AuthCredentials | null;
    credentials: AuthCredentials;
    target: Readonly<{ serverUrl: string; serverId?: string }>;
}>): Promise<boolean> {
    const { previous, credentials, target } = params;
    if (!previous || !holdsAccountE2eeMaterial(previous) || readAccountE2eeCustody(previous) !== 'active') return false;
    try {
        if (parseToken(previous.token) !== parseToken(credentials.token)) return false;
        const home = target.serverId ? resolveHomeAuthenticationTarget({ kind: 'saved_profile', profileRef: target.serverId }) : null;
        if (!home) return false;
        const acquired = await acquireAccountServiceAuthTransport({
            serverIdentityId: home.serverIdentityId,
            canonicalServerUrl: home.canonicalServerUrl,
            certificateScope: 'home',
        }, { runtimeOrigin: home.endpointUrl });
        try {
            const request = createServerFetchAtEndpoint({
                endpointUrl: home.endpointUrl,
                serverId: home.serverId,
                credentials,
                ...acquired.transport,
                runtimeOrigin: acquired.transport.runtimeOrigin ?? undefined,
            });
            const { mode } = await fetchAccountEncryptionMode(credentials, {
                request: (path, init) => request(path, init, { includeAuth: false, retry: 'none' }),
                usage: 'fresh-authority',
                retry: 'none',
            });
            return mode === 'plain';
        } finally {
            await acquired.close();
        }
    } catch {
        return false;
    }
}
