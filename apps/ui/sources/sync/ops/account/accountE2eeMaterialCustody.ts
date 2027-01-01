import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { readAccountEncryptionOffAtMsV1, sealAccountEncryptionOffStatementV1 } from '@happier-dev/protocol/account/encryptionOffStatementV1';
import type { AuthContextType } from '@/auth/context/AuthContext';
import { acquireAccountServiceAuthTransport, deriveAccountDirectoryCredentialRetention } from '@/auth/accountDirectory/accountDirectoryAuthClient';
import { resolveHomeAuthenticationTarget } from '@/auth/flows/resolveHomeAuthenticationTarget';
import { fetchAccountEncryptionMode } from '@/sync/api/account/apiAccountEncryptionMode';
import { resolveAccountScopedCryptoMaterialFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import { createServerFetchAtEndpoint, type ServerFetch } from '@/sync/http/client';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { parseToken } from '@/utils/auth/parseToken';
import {
    holdsAccountE2eeMaterial,
    isLegacyAuthCredentials,
    readAccountE2eeCustody,
    TokenStorage,
    updateMatchingDirectoryKeyCustody,
    withAccountE2eeCustody,
    type AuthCredentials,
} from '@/auth/storage/tokenStorage';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import type { CapturedAccountSettingsRequest } from '@/sync/api/account/accountSettingsRequest';

/**
 * This device's one writer for the custody of its Account E2EE material. The
 * key bytes never change; removing them stays the confirmed Forget Action.
 */
export async function persistAccountE2eeMaterialCustody(params: Readonly<{
    credentials: AuthCredentials;
    expectedCredentials?: AuthCredentials;
    custody: 'active' | 'historical';
    /** Before the Account opens nothing runs under the credential yet, so only its Home is known. */
    captured: Pick<CapturedAccountSettingsRequest, 'target'> & Partial<Pick<CapturedAccountSettingsRequest, 'prepareCredentialAdoption'>>;
    persistCredentials: AuthContextType['loginWithCredentials'];
    /** The statement of the person's choice this follows. */
    encryptionOffAtMs?: number;
}>): Promise<boolean> {
    const { credentials, captured, expectedCredentials = credentials } = params;
    if (!holdsAccountE2eeMaterial(credentials)) return false;
    if (credentials === expectedCredentials && readAccountE2eeCustody(credentials) === params.custody) {
        await syncMatchingDirectoryCustody(captured.target.serverId, credentials, params.custody);
        return true;
    }
    const savedEncryptionOffAtMs = credentials.encryptionOffAtMs;
    const encryptionOffAtMs = params.encryptionOffAtMs ?? (
        params.custody === 'active' && readAccountE2eeCustody(credentials) === 'historical'
            ? Math.max(Date.now(), (savedEncryptionOffAtMs ?? -1) + 1)
            : undefined
    );
    const next = withAccountE2eeCustody(credentials, params.custody, encryptionOffAtMs);
    captured.prepareCredentialAdoption?.(next);
    try {
        const result = await params.persistCredentials(next, {
            target: { serverUrl: captured.target.serverUrl, serverId: captured.target.serverId },
            expectedCredentials,
        });
        if (result.kind !== 'completed') return false;
    } catch (error) {
        // The Home's push, or another tab, can lead to the same save before this one.
        const stored = await TokenStorage.getCredentialsForServerUrl(captured.target.serverUrl, { serverId: captured.target.serverId });
        if (!stored || resolveAuthCredentialsScopeKey(stored) !== resolveAuthCredentialsScopeKey(next)) throw error;
    }
    await syncMatchingDirectoryCustody(captured.target.serverId, next, params.custody);
    return true;
}

async function syncMatchingDirectoryCustody(
    serverId: string, credentials: AuthCredentials, custody: 'active' | 'historical',
): Promise<void> {
    try {
        const home = resolveHomeAuthenticationTarget({ kind: 'saved_profile', profileRef: serverId });
        const retainedKey = home && deriveAccountDirectoryCredentialRetention(credentials)?.retainedContentKey;
        if (!home || !retainedKey || await updateMatchingDirectoryKeyCustody({
            serverIdentityId: home.serverIdentityId, accountId: parseToken(credentials.token),
            publicKey: retainedKey.publicKey, custody,
        })) return;
    } catch {
        // The Home result still stands if its Directory copy cannot be matched or saved.
    }
    console.warn('Could not update the Account Directory key custody.');
}

/**
 * Encryption was turned off or on again on another device, and this device's keys follow. The caller has checked why:
 * `historical` needs the statement only the Account's keys can seal, `active` needs these to be the Account's current keys.
 * A newer statement's time is saved also when the keys are history already, so it can't count after encryption is on again.
 * Changing the custody at the open Home reconnects it.
 */
export async function followAccountEncryptionChange(params: Readonly<{
    credentials: AuthCredentials;
    target: Readonly<{ serverUrl: string; serverId: string }>;
}> & (Readonly<{ custody: 'historical'; encryptionOffAtMs: number }> | Readonly<{ custody: 'active'; legacyContentKey?: string }>)): Promise<void> {
    const { target, custody } = params;
    const stored = await TokenStorage.getCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId });
    if (!stored || !holdsAccountE2eeMaterial(stored)
        || resolveAuthCredentialsScopeKey(stored) !== resolveAuthCredentialsScopeKey(params.credentials)) return;
    const encryptionOffAtMs = 'encryptionOffAtMs' in params ? params.encryptionOffAtMs : undefined;
    const alreadySo = readAccountE2eeCustody(stored) === custody;
    const legacyContentKey = custody === 'active' ? params.legacyContentKey : undefined;
    const completed = legacyContentKey && isLegacyAuthCredentials(stored) && !stored.legacyContentKey
        ? { ...stored, legacyContentKey } : stored;
    if (encryptionOffAtMs === undefined ? alreadySo && completed === stored : encryptionOffAtMs <= (stored.encryptionOffAtMs ?? -1)) return;
    const next = withAccountE2eeCustody(completed, custody, encryptionOffAtMs);
    if (!await TokenStorage.setCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId, expectedCredentials: stored }, next)) return;
    await syncMatchingDirectoryCustody(target.serverId, next, custody);
    if (alreadySo && completed === stored || !areServerProfileIdentifiersEquivalent(target.serverId, getActiveServerSnapshot().serverId)) return;
    const { switchConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    await switchConnectionToActiveServer();
}

export function hasAcceptedPlainAccount(
    credentials: AuthCredentials, homeId: string | undefined, ciphertext: string | undefined,
): boolean {
    if (!homeId || !ciphertext || !holdsAccountE2eeMaterial(credentials)) return false;
    try {
        const acceptedAt = readAccountEncryptionOffAtMsV1({
            ciphertext, homeId, accountId: parseToken(credentials.token),
            material: resolveAccountScopedCryptoMaterialFromCredentials(credentials, true, true),
        });
        return acceptedAt !== null && acceptedAt > (credentials.encryptionOffAtMs ?? -1);
    } catch {
        return false;
    }
}

/** Share only a person's affirmative decision. The local sign-in can continue if this Home can't save it. */
export async function savePlainAccountAcceptance(
    credentials: AuthCredentials, homeId: string | undefined, request: ServerFetch, signal?: AbortSignal,
): Promise<void> {
    if (!homeId || signal?.aborted || !holdsAccountE2eeMaterial(credentials)) return;
    try {
        const encryptionOffStatement = sealAccountEncryptionOffStatementV1({
            accountId: parseToken(credentials.token), homeId, offAtMs: Date.now(),
            material: resolveAccountScopedCryptoMaterialFromCredentials(credentials, true, true), randomBytes: getRandomBytes,
        });
        await request(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, {
            method: 'PUT', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ encryptionOffStatement }), signal,
        }, { retry: 'none' });
    } catch {
        // Keep the person's local choice. Another device can ask when it needs the answer.
    }
}

type HomeTarget = Readonly<{ serverUrl: string; serverId?: string }>;

async function withSignInHomeRequest<T>(
    target: HomeTarget, credentials: AuthCredentials,
    use: (homeId: string, request: ServerFetch) => Promise<T>,
): Promise<T | undefined> {
    const home = target.serverId ? resolveHomeAuthenticationTarget({ kind: 'saved_profile', profileRef: target.serverId }) : null;
    if (!home) return undefined;
    const acquired = await acquireAccountServiceAuthTransport({
        serverIdentityId: home.serverIdentityId,
        canonicalServerUrl: home.canonicalServerUrl,
        certificateScope: 'home',
    }, { runtimeOrigin: home.endpointUrl });
    try {
        return await use(home.serverIdentityId, createServerFetchAtEndpoint({
            endpointUrl: home.endpointUrl,
            serverId: home.serverId,
            credentials,
            ...acquired.transport,
            runtimeOrigin: acquired.transport.runtimeOrigin ?? undefined,
        }));
    } finally {
        await acquired.close().catch(() => console.warn('Could not release the sign-in Home transport.'));
    }
}

/** The affirmative action in Account Settings and on the Home admission card. */
export async function keepAccountE2eeMaterial(params: Readonly<{
    credentials: AuthCredentials;
    captured: Pick<CapturedAccountSettingsRequest, 'target'>
        & Partial<Pick<CapturedAccountSettingsRequest, 'request' | 'prepareCredentialAdoption'>>;
    persistCredentials: AuthContextType['loginWithCredentials'];
}>): Promise<boolean> {
    const { credentials, captured } = params;
    if (captured.request) {
        const home = resolveHomeAuthenticationTarget({ kind: 'saved_profile', profileRef: captured.target.serverId });
        await savePlainAccountAcceptance(credentials, home?.serverIdentityId, captured.request);
    } else {
        await withSignInHomeRequest(captured.target, credentials, (homeId, request) =>
            savePlainAccountAcceptance(credentials, homeId, request)).catch(() => undefined);
    }
    return await persistAccountE2eeMaterialCustody({ ...params, custody: 'historical' });
}

/** An explicit sign-in can retire the active pin for the same Account after the person's answer. */
export async function verifyPlainAccountForExplicitSignIn(params: Readonly<{
    previous: AuthCredentials | null;
    credentials: AuthCredentials;
    target: HomeTarget;
}>): Promise<'accepted' | 'declined' | undefined> {
    const { previous, credentials, target } = params;
    if (!previous || !holdsAccountE2eeMaterial(previous) || readAccountE2eeCustody(previous) !== 'active') return;
    try {
        if (parseToken(previous.token) !== parseToken(credentials.token)) return;
        return await withSignInHomeRequest(target, credentials, async (homeId, request): Promise<'accepted' | 'declined' | undefined> => {
            const { mode, identity } = await fetchAccountEncryptionMode({ token: credentials.token }, {
                request: (path, init) => request(path, init, { includeAuth: false, retry: 'none' }),
                usage: 'fresh-authority',
                includeIdentity: true,
                retry: 'none',
            });
            if (mode !== 'plain') return;
            if (hasAcceptedPlainAccount(previous, homeId, identity?.encryptionOffStatement)) return 'accepted';
            const { confirmUnencryptedAccountSignIn } = await import('@/components/account/confirmAccountKeyDiscard');
            if (!await confirmUnencryptedAccountSignIn()) return 'declined';
            const material = holdsAccountE2eeMaterial(credentials) ? credentials : previous;
            await savePlainAccountAcceptance({ ...material, token: credentials.token }, homeId, request);
            return 'accepted';
        });
    } catch {
        // An unreadable Home leaves the active pin in place.
        return undefined;
    }
}
