import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import { getCurrentAuth, setCurrentAuth } from './currentAuth';
export { getCurrentAuth, setCurrentAuth } from './currentAuth';
import { readCredentialAuthorityKind, type CredentialAuthorityKind } from './credentialAuthority';
import { HomeCredentialReviewChangedError, TokenStorage, areCredentialsEqual, homeAccountCredentialScope, replayHomeCredentialMutation, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { forgetLastSignInMethod, lastSignInMethodState, onboardingAuthHistoryState } from '@/sync/domains/state/onboardingUiState';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { createServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { parseToken } from '@/utils/auth/parseToken';
import { captureActiveServerRuntimeTarget, getActiveServerSnapshot, subscribeActiveServer } from '@/sync/domains/server/serverRuntime';
import {
    areServerProfileIdentifiersEquivalent,
    listServerProfiles,
    resolveServerProfileScopeId,
    resolveUniqueServerProfileByUrl,
} from '@/sync/domains/server/serverProfiles';
import { createServerUrlComparableKey } from '@/sync/domains/server/url/serverUrlCanonical';
import { subscribeAuthCredentialsInvalidation } from '@/sync/runtime/orchestration/authCredentialsInvalidation';
import { captureHomeCredentialReadSuccessor, subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { log } from '@/log';
import { Modal } from '@/modal/ModalManager';
import { fireAndForget } from '@/utils/system/fireAndForget';
import type {
    AccountEncryptionFirstKeyCredentialPersistenceOptions,
    AccountEncryptionFirstKeyRecoveryHandle,
} from '@/sync/ops/account/accountEncryptionFirstKeyExternalAuth';
import { loadExpoPushTokensToUnregister } from '@/sync/domains/state/pushTokenRegistration';
import { listenDesktopAccountAuthActions, requestAdmittedDesktopLogout, type DesktopAccountCredentialMutationNotice } from '@/desktop/window/accountWindowAuthBoundary';
import { resolveDesktopWindowContext } from '@/desktop/window/isDesktopAuxiliaryWindowContext';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { desktopHostKind, getDesktopHostWindowLabel, listenDesktopHostEvent } from '@/utils/platform/desktopHost';

type CompletedAuthCredentialLifecycle = Readonly<{ kind: 'completed'; homeSignOut?: 'unconfirmed' }>;

export type AuthCredentialLifecycleResult =
    | CompletedAuthCredentialLifecycle
    | Readonly<{
        kind: 'finish_encryption_setup';
        recovery: AccountEncryptionFirstKeyRecoveryHandle;
    }>
    | Readonly<{ kind: 'recovery_failed' }>
    /** The person chose to keep the Account key a different Account's sign-in would replace. */
    | Readonly<{ kind: 'kept' }>;

type AuthLogoutOptions = Readonly<{
    beforeMutation?: () => void | Promise<void>;
    scope?: 'focused-home' | 'all-credentials';
    /** The calling operation already handled Account access on the Home. */
    localOnly?: true;
    /** Record a confirmed sign-out issued by the existing Account Action. */
    deliberateSignOut?: true;
    /** Retain the original Home during confirmed-erasure local cleanup recovery. */
    target?: HomeCredentialTarget;
    expectedCredentials?: AuthCredentials;
}>;

type AdmittedAuthLogout = Readonly<{
    options?: Omit<AuthLogoutOptions, 'beforeMutation'>;
    activeServer: HomeCredentialTarget;
    forgottenScope: ReturnType<typeof getActiveServerAccountScope>;
    archiveServerId: string;
}>;

/** The exact Home a credential belongs to: endpoint URL plus stable identity. */
export type HomeCredentialTarget = Readonly<{
    serverUrl: string;
    serverId?: string;
}>;

export type AuthCredentialPersistenceOptions = Readonly<{
        firstKeyRecoveryAuthorization?: AccountEncryptionFirstKeyCredentialPersistenceOptions['firstKeyRecoveryAuthorization'];
        /**
         * The exact Home this credential was issued by, captured before the
         * awaits that produced it. Focus can move to another Home while an
         * external authentication is still resolving, so a targeted write is
         * bound to this Home and never to whichever Home happens to be focused
         * when the token finally arrives.
         */
        target?: HomeCredentialTarget;
        /** Refuse adoption when another Account replaced the captured one. */
        expectedCredentials?: AuthCredentials;
        /** The saved sign-in already reviewed before this Account was created. */
        reviewedCredentials?: AuthCredentials | null;
        /** Used only after the historical-key Forget action confirms destructive discard. */
        discardHistoricalEncryption?: boolean;
        /**
         * The catalog method id the person signed in with. Recorded as device history on success so the
         * returning Welcome leads with it; absent for credential replacements that are not a sign-in.
         */
        signInMethodId?: string;
    }>;

export interface AuthContextType {
    /** Signed-in presentation does not imply credentials !== null. */
    isAuthenticated: boolean;
    credentials: AuthCredentials | null;
    credentialAuthorityKind: CredentialAuthorityKind;
    login: (
        token: string,
        secret: string,
        options?: AuthCredentialPersistenceOptions,
    ) => Promise<AuthCredentialLifecycleResult>;
    loginWithCredentials: (
        credentials: AuthCredentials,
        options?: AuthCredentialPersistenceOptions,
    ) => Promise<AuthCredentialLifecycleResult>;
    logout: (
        options?: AuthLogoutOptions,
    ) => Promise<AuthCredentialLifecycleResult>;
    refreshFromActiveServer: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

async function refuseInjectedCredentialMutation(): Promise<AuthCredentialLifecycleResult> {
    throw new Error('Injected credentials are controlled by the embedding host');
}

async function keepInjectedCredential(): Promise<void> {}

/** Bridge-owned credentials use the same auth projection without the Account persistence lifecycle. */
export function InjectedAuthProvider(props: Readonly<{
    credentials: AuthCredentials | null;
    authenticatedDisplay?: boolean;
    children: ReactNode;
}>) {
    const value = React.useMemo<AuthContextType>(() => ({
        isAuthenticated: props.authenticatedDisplay ?? (props.credentials !== null),
        credentials: props.credentials,
        credentialAuthorityKind: readCredentialAuthorityKind(props.credentials?.token),
        login: refuseInjectedCredentialMutation,
        loginWithCredentials: refuseInjectedCredentialMutation,
        logout: refuseInjectedCredentialMutation,
        refreshFromActiveServer: keepInjectedCredential,
    }), [props.credentials, props.authenticatedDisplay]);
    useEffect(() => {
        setCurrentAuth(value);
        return () => {
            if (getCurrentAuth() === value) setCurrentAuth(null);
        };
    }, [value]);
    return <AuthContext.Provider value={value}>{props.children}</AuthContext.Provider>;
}

function resolveActiveServerKey(snapshot: Readonly<{
    serverId?: string | null;
    serverUrl?: string | null;
}>): string | null {
    const serverId = String(snapshot.serverId ?? '').trim();
    const serverUrl = String(snapshot.serverUrl ?? '').trim();
    if (!serverId && !serverUrl) return null;
    return `${serverId}|${serverUrl}|${captureActiveServerRuntimeTarget().generation}`;
}

function isSameServerTarget(
    left: Readonly<{ serverId?: string | null; serverUrl?: string | null }>,
    right: Readonly<{ serverId?: string | null; serverUrl?: string | null }>,
): boolean {
    const leftServerId = String(left.serverId ?? '').trim();
    const rightServerId = String(right.serverId ?? '').trim();
    const leftServerUrl = createServerUrlComparableKey(String(left.serverUrl ?? ''));
    const rightServerUrl = createServerUrlComparableKey(String(right.serverUrl ?? ''));
    if (leftServerId && rightServerId) {
        if (!areServerProfileIdentifiersEquivalent(leftServerId, rightServerId)) {
            return false;
        }
        return !leftServerUrl || !rightServerUrl || leftServerUrl === rightServerUrl;
    }
    return Boolean(
        leftServerUrl
        && leftServerUrl === rightServerUrl,
    );
}

export function AuthProvider({ children, initialCredentials }: { children: ReactNode; initialCredentials: AuthCredentials | null }) {
    const [isAuthenticated, setIsAuthenticated] = useState(!!initialCredentials);
    const [credentials, setCredentials] = useState<AuthCredentials | null>(initialCredentials);
    const initiallyAuthenticatedRef = React.useRef(initialCredentials !== null);
    const credentialAuthorityKind = React.useMemo(() => readCredentialAuthorityKind(credentials?.token), [credentials?.token]);
    const activeServerKeyRef = React.useRef<string | null>(
        resolveActiveServerKey(getActiveServerSnapshot()),
    );
    const isLoginSyncInFlightRef = React.useRef(false);
    const loginSyncServerKeyRef = React.useRef<string | null>(null);

    const refreshFromActiveServer = React.useCallback(async () => {
        const { switchConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
        const nextCredentials = await switchConnectionToActiveServer();
        if (!nextCredentials) {
            const activeServerKey = resolveActiveServerKey(getActiveServerSnapshot());
            if (isLoginSyncInFlightRef.current && activeServerKey === loginSyncServerKeyRef.current) return;
        }
        setCredentials(previous => nextCredentials && areCredentialsEqual(previous, nextCredentials) ? previous : nextCredentials);
        setIsAuthenticated(Boolean(nextCredentials));
    }, []);

    const loginWithCredentials = React.useCallback(async (
        newCredentials: AuthCredentials,
        options?: AuthCredentialPersistenceOptions,
    ): Promise<AuthCredentialLifecycleResult> => {
        const requestedTarget = options?.target;
        const initiatingHome = requestedTarget ?? getActiveServerSnapshot();
        const targetProfile = initiatingHome.serverId ? null : resolveUniqueServerProfileByUrl(initiatingHome.serverUrl, { includeCanonicalServerUrl: true });
        const archiveServerId = initiatingHome.serverId || (targetProfile ? resolveServerProfileScopeId(targetProfile) : null);
        const target: HomeCredentialTarget = {
            serverUrl: initiatingHome.serverUrl,
            ...(archiveServerId ? { serverId: archiveServerId } : {}),
        };
        const {
            guardAccountEncryptionFirstKeyCredentialMutation,
            isAccountEncryptionFirstKeyCredentialPersistenceAuthorized,
        } = await import('@/sync/ops/account/accountEncryptionFirstKeyExternalAuth');
        if (
            !isAccountEncryptionFirstKeyCredentialPersistenceAuthorized(
                options,
                newCredentials,
            )
        ) {
            const guard =
                await guardAccountEncryptionFirstKeyCredentialMutation(
                    requestedTarget
                        ? {
                            serverUrl: target.serverUrl,
                            ...(target.serverId
                                ? { serverId: target.serverId }
                                : {}),
                        }
                        : undefined,
                );
            if (guard.kind !== 'allowed') {
                return guard;
            }
        }
        let previousCredentials: AuthCredentials | null;
        let reviewed = options?.reviewedCredentials;
        for (;;) {
            const expected = options?.expectedCredentials;
            if (expected) {
                previousCredentials = await TokenStorage.getCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId });
            } else if (reviewed !== undefined) {
                previousCredentials = reviewed;
            } else {
                const { readHomeCredentialsBeforeAdoption } = await import('@/sync/domains/server/adoptHomeProfile');
                const { confirmSavedAccountKeyReplacement } = await import('@/components/account/confirmAccountKeyDiscard');
                previousCredentials = await readHomeCredentialsBeforeAdoption(target);
                if (!await confirmSavedAccountKeyReplacement(previousCredentials, newCredentials)) return { kind: 'kept' };
            }
            // Only an explicit sign-in can ask whether the Home's Plain mode is expected for a key this device holds.
            const plainAccountAcceptance = options?.signInMethodId && !expected
                ? await (await import('@/sync/ops/account/accountE2eeMaterialCustody')).verifyPlainAccountForExplicitSignIn({
                    previous: previousCredentials, credentials: newCredentials, target,
                }) : undefined;
            if (plainAccountAcceptance === 'declined') return { kind: 'kept' };
            try {
                const success = await TokenStorage.setCredentialsForServerUrl(
                    target.serverUrl,
                    {
                        serverId: target.serverId,
                        ...(expected ? { expectedCredentials: expected } : { reviewedCredentials: previousCredentials }),
                        ...(plainAccountAcceptance === 'accepted' ? { verifiedPlainAccount: true } : {}),
                        preserveHistoricalEncryption: options?.discardHistoricalEncryption !== true,
                    },
                    newCredentials,
                );
                if (!success) throw new Error('Failed to save credentials');
                break;
            } catch (error) {
                if (!(error instanceof HomeCredentialReviewChangedError)) throw error;
                if (reviewed !== undefined) {
                    const { readHomeCredentialsBeforeAdoption } = await import('@/sync/domains/server/adoptHomeProfile');
                    const latest = await readHomeCredentialsBeforeAdoption(target, 'surface');
                    if ((latest && resolveAuthCredentialsScopeKey(latest)) !== (reviewed && resolveAuthCredentialsScopeKey(reviewed))) {
                        return { kind: 'kept' };
                    }
                    reviewed = latest;
                }
            }
        }
        let retirePendingArchives = false;
        if (previousCredentials) {
            try {
                retirePendingArchives = parseToken(previousCredentials.token) !== parseToken(newCredentials.token);
            } catch {
                console.warn('AuthContext.loginWithCredentials: invalid token while comparing account identities');
                retirePendingArchives = true;
            }
        }
        const effectiveCredentials = await TokenStorage.getCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId });
        if (!effectiveCredentials || effectiveCredentials.token !== newCredentials.token) {
            throw new Error('Stored credential changed during authentication');
        }
        const readSuccessor = target.serverId ? captureHomeCredentialReadSuccessor(target.serverId) : () => undefined;
        if (retirePendingArchives && archiveServerId) {
            const { getStorage } = await import('@/sync/domains/state/storageStore');
            getStorage().getState().clearSessionArchiveOperations(archiveServerId);
        }
        // Device history survives every scoped Home or Account logout.
        if (onboardingAuthHistoryState.read('completed') !== true) {
            onboardingAuthHistoryState.set('completed', true);
        }
        if (options?.signInMethodId) {
            lastSignInMethodState.set('method', options.signInMethodId);
            if (!await TokenStorage.clearHomeDeliberateSignOut(target)) log.log('Could not clear the local Home sign-out intent');
        }
        if (!isSameServerTarget(target, getActiveServerSnapshot())) {
            // The credential belongs to a Home that is no longer focused. It is
            // persisted there; publishing it as the focused runtime's auth state
            // would attribute one Home's bearer to another.
            return { kind: 'completed' };
        }
        const { resolveCredentialsForActiveServer, switchConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
        const publishedCredentials = !('secret' in effectiveCredentials) && !effectiveCredentials.refreshCredential
            ? await resolveCredentialsForActiveServer(getActiveServerSnapshot())
            : effectiveCredentials;
        const successor = readSuccessor();
        const currentCredentials = successor ? successor.credentials : publishedCredentials;
        if (!publishedCredentials || !currentCredentials || successor?.accountLeft
            || !isSameServerTarget(target, getActiveServerSnapshot())) {
            return { kind: 'completed' };
        }
        setCredentials(currentCredentials);
        setIsAuthenticated(true);
        isLoginSyncInFlightRef.current = true;
        loginSyncServerKeyRef.current = resolveActiveServerKey(getActiveServerSnapshot());
        fireAndForget(
            (async () => {
                try {
                    // TokenStorage is already authoritative. Reuse the one
                    // active-connection owner so an Iroh-only Home publishes a
                    // verified runtime origin before Sync initializes/switches.
                    await switchConnectionToActiveServer();
                } finally {
                    isLoginSyncInFlightRef.current = false;
                    loginSyncServerKeyRef.current = null;
                }
            })(),
            { tag: 'AuthContext.login.switchConnectionToActiveServer' },
        );
        return { kind: 'completed' };
    }, [refreshFromActiveServer]);

    const login = React.useCallback(
        async (
            token: string,
            secret: string,
            options?: AuthCredentialPersistenceOptions,
        ) => {
            const newCredentials: AuthCredentials = { token, secret };
            return await loginWithCredentials(newCredentials, options);
        },
        [loginWithCredentials],
    );

    const applyAdmittedLogout = React.useCallback(async (admission: AdmittedAuthLogout): Promise<CompletedAuthCredentialLifecycle> => {
        const [
            { getStorage },
            { trackLogout },
            { resetCrashReportsOnLogout },
            { clearPreRestartBugReportSnapshot },
            { clearBugReportLogBuffer },
            { clearBugReportUserActionTrail },
            { forgetPluginAccountAvailabilityArtifacts },
            { revokeCurrentHomeSignIn },
            { unregisterPushTokenForHomeBestEffort },
            { switchConnectionToActiveServer },
            { forgetStoredAccounts, forgetStoredLists, reportSavedListsRemovalFailure, storedHomeIds },
            { removeRunnerCreatorCustodyForAccount },
        ] = await Promise.all([
            import('@/sync/domains/state/storageStore'),
            import('@/track'),
            import('@/utils/system/sentry'),
            import('@/utils/system/preRestartBugReportSnapshot'),
            import('@/utils/system/bugReportLogBuffer'),
            import('@/utils/system/bugReportActionTrail'),
            import('@/sync/domains/plugins/availability/projection'),
            import('@/sync/api/account/revokeCurrentHomeSignIn'),
            import('@/sync/engine/account/syncAccount'),
            import('@/sync/runtime/orchestration/connectionManager'),
            import('@/sync/domains/state/forgetStoredAccounts'),
            import('@/sync/domains/ephemeralRunner/runnerCreatorDraftRemoval'),
        ]);
        const { options, activeServer, forgottenScope, archiveServerId } = admission;
        // The next person's problem report starts empty.
        const clearReportData = async () => {
            resetCrashReportsOnLogout();
            clearBugReportLogBuffer();
            clearBugReportUserActionTrail();
            await clearPreRestartBugReportSnapshot();
        };
        const logoutTarget = options?.target;
        const activeServerId = String(activeServer.serverId ?? '').trim();
        const activeServerUrl = String(activeServer.serverUrl ?? '').trim();
        const activeCredentials = options?.expectedCredentials ?? (activeServerUrl && !logoutTarget
            ? await TokenStorage.getCredentialsForServerUrl(activeServerUrl, {
                serverId: activeServerId || undefined,
            }).catch(() => null)
            : null);
        const onDeliberateSignOutPersistenceFailure = () => log.log('Could not remember the deliberate Home sign-out');
        if (options?.scope === 'all-credentials') {
            const pushTokens = loadExpoPushTokensToUnregister();
            const resolvedHomes = await Promise.all(listServerProfiles().map(async (profile) => {
                const serverId = resolveServerProfileScopeId(profile);
                const profileCredentials = await TokenStorage
                    .getCredentialsForServerUrl(profile.serverUrl, { serverId })
                    .catch(() => null);
                return profileCredentials ? { profile, serverId, credentials: profileCredentials } : null;
            }));
            const signedInHomes = resolvedHomes.filter((home): home is NonNullable<typeof home> => home !== null);
            const pushTargetsFor = (home: typeof signedInHomes[number]) => pushTokens.map(pushToken => ({
                credentials: home.credentials,
                token: pushToken,
                serverUrl: home.profile.serverUrl,
                profile: home.profile,
            }));
            const credentialsRemoved = await TokenStorage.removeCredentials(options?.localOnly ? undefined : {
                deliberatelySignedOutHomes: signedInHomes.map(({ profile, serverId }) => ({ serverUrl: profile.serverUrl, serverId })),
                onDeliberateSignOutPersistenceFailure,
            });
            const accountDirectoryCredentialsRemoved =
                await TokenStorage.accountDirectoryAuthCredentials.clear(!options.localOnly);
            if (!credentialsRemoved || !accountDirectoryCredentialsRemoved) {
                throw new Error('Failed to remove all local credentials');
            }
            getStorage().getState().clearSessionArchiveOperations();

            trackLogout();
            await clearReportData();
            if (forgottenScope) {
                forgetPluginAccountAvailabilityArtifacts(forgottenScope);
            }
            loginSyncServerKeyRef.current = null;
            setCredentials(null);
            setIsAuthenticated(false);
            await switchConnectionToActiveServer();
            // Leaving stands. Report separately if the rebuildable lists or other local records remain.
            const storedAccounts = { homeIds: listServerProfiles().flatMap(profile => storedHomeIds(resolveServerProfileScopeId(profile))) };
            const deviceCleanup = Promise.all([
                forgetStoredAccounts(storedAccounts).catch(async cause => {
                    console.warn('[storage] Some data of the forgotten Accounts could not be removed from this device.', cause);
                    const { offerStoredAccountsRemovalAgain } = await import('@/components/settings/account/offerStoredAccountsRemovalAgain');
                    fireAndForget(offerStoredAccountsRemovalAgain(storedAccounts), { tag: 'AuthContext.logout.removeStoredAgain' });
                }),
                ...signedInHomes.map(async home => {
                    const scope = homeAccountCredentialScope(home.serverId, home.credentials.token);
                    if (scope) await removeRunnerCreatorCustodyForAccount(scope);
                }),
            ]).catch(cause => console.warn('[auth] Some data of the forgotten Accounts could not be removed from this device.', cause))
                // After the line above, so it reads what is stored now and not what this tab remembered.
                .then(forgetLastSignInMethod);
            if (options?.localOnly) {
                fireAndForget(Promise.allSettled(signedInHomes.flatMap(pushTargetsFor).map(unregisterPushTokenForHomeBestEffort)),
                    { tag: 'AuthContext.logout.unregisterAllPushTokens' });
                await deviceCleanup;
                return { kind: 'completed' };
            }
            // This device has left every Home already; each Home is told with the credential it issued.
            const homeSignOuts = await Promise.all(signedInHomes.map(home => revokeCurrentHomeSignIn({
                serverId: home.serverId || undefined,
                profile: home.profile,
                credentials: home.credentials,
                unregisterPushTokens: () => Promise.allSettled(pushTargetsFor(home).map(unregisterPushTokenForHomeBestEffort)),
            })));
            await deviceCleanup;
            return { kind: 'completed', ...(homeSignOuts.every(Boolean) ? {} : { homeSignOut: 'unconfirmed' as const }) };
        }

        const activeProfile = activeServerUrl && activeCredentials
            ? listServerProfiles().find((profile) => (
                areServerProfileIdentifiersEquivalent(resolveServerProfileScopeId(profile), activeServerId)
            ))
            : undefined;
        const erasureAccountId = options?.localOnly && forgottenScope
            && await TokenStorage.hasPendingNativeAccountErasure(activeServerUrl, forgottenScope)
            ? forgottenScope.accountId : undefined;
        const pushCleanupTargets = !erasureAccountId && activeServerUrl && activeCredentials
            ? loadExpoPushTokensToUnregister().map((pushToken) => ({
                    credentials: activeCredentials,
                    token: pushToken,
                    serverUrl: activeServerUrl,
                    ...(activeProfile ? { profile: activeProfile } : {}),
                }))
            : [];
        const unregisterPushTokens = () => Promise.allSettled(pushCleanupTargets.map(unregisterPushTokenForHomeBestEffort));
        const shouldRevoke = !options?.localOnly && Boolean(activeServerUrl && activeCredentials);
        trackLogout();
        await clearReportData();
        // Signing out forgets this Account on this device, so its Artifact
        // bytes are deleted as well as retired. An Account switch or
        // deactivation deliberately does not: it retires reachability and
        // leaves the Account-qualified bytes inert and reusable.
        if (forgottenScope) forgetPluginAccountAvailabilityArtifacts(forgottenScope);
        // Home logout is scoped to the focused Home. Device-global Home-view
        // persistence, other Home credentials, and Account Service credentials
        // remain intact; only an explicit global-forget flow may clear them.
        if (activeServerUrl) {
            try {
                const removed = await TokenStorage.removeCredentialsForServerUrl(activeServerUrl, {
                    serverId: activeServerId || undefined,
                    ...(options?.expectedCredentials ? { expectedCredentials: options.expectedCredentials } : {}),
                    ...((shouldRevoke || options?.deliberateSignOut) && activeCredentials ? {
                        expectedCredentials: activeCredentials,
                        ...(!options?.expectedCredentials ? { acceptRenewedSignIn: true as const } : {}),
                        deliberateSignOut: true, onDeliberateSignOutPersistenceFailure,
                    } : {}),
                    ...(erasureAccountId ? { confirmedErasureAccountId: erasureAccountId } : {}),
                });
                if (!removed) throw new Error('Failed to remove active Home credentials');
            } catch (cause) {
                if (!erasureAccountId) throw cause;
                throw Object.assign(new Error('Failed to remove credentials for the erased Account', { cause }), {
                    code: 'account_erasure_credential_remove_failed',
                });
            }
        }
        if (archiveServerId) getStorage().getState().clearSessionArchiveOperations(archiveServerId);
        const focusedCredentials = getCurrentAuth()?.credentials;
        const shouldClearFocusedAuth = (
            (!activeServerId && !activeServerUrl)
            || isSameServerTarget(activeServer, getActiveServerSnapshot())
        ) && (!options?.expectedCredentials || !focusedCredentials || focusedCredentials.token === options.expectedCredentials.token);
        if (shouldClearFocusedAuth) {
            loginSyncServerKeyRef.current = null;
            setCredentials(null);
            setIsAuthenticated(false);
        }
        if (shouldClearFocusedAuth) {
            await switchConnectionToActiveServer();
        }
        // The Home can supply these lists again. Drafts and unsent messages wait here for the next sign-in.
        const leftScope = forgottenScope ?? (activeCredentials ? homeAccountCredentialScope(activeServerId, activeCredentials.token) : null);
        const deviceCleanup = leftScope
            ? forgetStoredLists({ homeIds: storedHomeIds(leftScope.serverId), accountId: leftScope.accountId })
                .catch(reportSavedListsRemovalFailure)
            : undefined;
        if (!shouldRevoke || !activeCredentials) {
            fireAndForget(unregisterPushTokens(), { tag: 'AuthContext.logout.unregisterPushToken' });
            await deviceCleanup;
            return { kind: 'completed' };
        }
        // This device has left the Home already, so a Home that is down or slow can't keep the person signed in here.
        const homeSignOutConfirmed = await revokeCurrentHomeSignIn({
            serverId: activeServerId || undefined,
            profile: activeProfile ?? { serverUrl: activeServerUrl },
            credentials: activeCredentials,
            unregisterPushTokens,
        });
        await deviceCleanup;
        return { kind: 'completed', ...(homeSignOutConfirmed ? {} : { homeSignOut: 'unconfirmed' }) };
    }, []);

    const logout = React.useCallback(async (
        options?: AuthLogoutOptions,
    ): Promise<AuthCredentialLifecycleResult> => {
        const logoutTarget = options?.target;
        const activeServer = logoutTarget ?? getActiveServerSnapshot();
        const activeServerId = String(activeServer.serverId ?? '').trim();
        const activeServerUrl = String(activeServer.serverUrl ?? '').trim();
        if (options?.target && (!options.expectedCredentials || options.scope === 'all-credentials')) {
            throw new Error('Targeted logout requires the original Home credentials');
        }
        const targetProfile = logoutTarget
            ? listServerProfiles().find(profile => isSameServerTarget(logoutTarget, {
                serverId: resolveServerProfileScopeId(profile), serverUrl: profile.serverUrl,
            })) : null;
        const forgottenScope = options?.target && options.expectedCredentials
            ? createServerAccountScope(targetProfile ? resolveServerProfileScopeId(targetProfile) : activeServerId,
                parseToken(options.expectedCredentials.token))
            : getActiveServerAccountScope();
        if (options?.target && !forgottenScope) throw new Error('Original Home Account scope is unavailable');
        // PA-CUSTODY1 guards the credential this logout destroys: a focused logout
        // removes only the active Home's credential, so only that Home's retained
        // first-key custody blocks it; forgetting every credential (or a logout
        // with no addressable active Home) stays guarded by custody on any Home.
        const { guardAccountEncryptionFirstKeyCredentialMutation } = await import('@/sync/ops/account/accountEncryptionFirstKeyExternalAuth');
        const guard =
            await guardAccountEncryptionFirstKeyCredentialMutation(
                options?.scope === 'all-credentials' || !activeServerUrl
                    ? undefined
                    : {
                        serverUrl: activeServerUrl,
                        ...(activeServerId ? { serverId: activeServerId } : {}),
                    },
            );
        if (guard.kind !== 'allowed') {
            return guard;
        }
        await options?.beforeMutation?.();
        const admission = {
            options, activeServer, forgottenScope,
            archiveServerId: targetProfile ? resolveServerProfileScopeId(targetProfile) : activeServerId,
        };
        if (desktopHostKind() !== null && resolveDesktopWindowContext().role === 'secondary') {
            const remote = await requestAdmittedDesktopLogout({
                activeServer: { serverUrl: activeServerUrl, ...(activeServerId ? { serverId: activeServerId } : {}) },
                forgottenScope, archiveServerId: admission.archiveServerId,
                forgetAll: options?.scope === 'all-credentials', targeted: Boolean(options?.target),
                ...(options?.localOnly ? { localOnly: true } : {}),
                ...(options?.deliberateSignOut ? { deliberateSignOut: true } : {}),
                ...(options?.expectedCredentials ? { expectedCredentialScopeKey: resolveAuthCredentialsScopeKey(options.expectedCredentials) } : {}),
            });
            return { kind: 'completed', ...remote };
        }
        return await applyAdmittedLogout(admission);
    }, [applyAdmittedLogout]);

    useEffect(() => {
        if (desktopHostKind() !== 'tauri' || resolveDesktopWindowContext().role !== 'primary') return;
        let disposed = false;
        let unlisten: (() => void) | undefined;
        fireAndForget(listenDesktopAccountAuthActions({ logout: async data => {
            if (disposed) return {};
            let expectedCredentials: AuthCredentials | undefined;
            if (data.expectedCredentialScopeKey !== undefined) {
                const stored = await TokenStorage.getCredentialsForServerUrl(data.activeServer.serverUrl, { serverId: data.activeServer.serverId });
                if (!stored || resolveAuthCredentialsScopeKey(stored) !== data.expectedCredentialScopeKey) throw new Error('Original Home credential changed');
                expectedCredentials = stored;
            }
            // The originating Auth owner already admitted this mutation and ran its callback.
            // Primary alone applies it, so all app windows leave the same credential lifetime.
            const { homeSignOut } = await applyAdmittedLogout({
                activeServer: data.activeServer, forgottenScope: data.forgottenScope,
                archiveServerId: data.archiveServerId,
                options: {
                    ...(data.forgetAll ? { scope: 'all-credentials' as const } : {}),
                    ...(data.targeted ? { target: data.activeServer } : {}),
                    ...(data.localOnly ? { localOnly: true } : {}),
                    ...(data.deliberateSignOut ? { deliberateSignOut: true } : {}),
                    ...(expectedCredentials ? { expectedCredentials } : {}),
                },
            });
            return homeSignOut ? { homeSignOut } : {};
        }, credentialJourney: async data => {
            if (disposed) return;
            const { openDesktopCredentialJourneyInMain } = await import('@/auth/flows/accountCredentialJourney');
            await openDesktopCredentialJourneyInMain(data, refreshFromActiveServer);
        } }).then(dispose => {
            if (disposed) dispose();
            else unlisten = dispose;
        }), { tag: 'AuthContext.desktopLogout.listen' });
        return () => { disposed = true; unlisten?.(); };
    }, [applyAdmittedLogout, refreshFromActiveServer]);

    useEffect(() => {
        if (desktopHostKind() !== 'tauri') return;
        const windowLabel = getDesktopHostWindowLabel();
        const primary = resolveDesktopWindowContext().role === 'primary';
        let disposed = false;
        let unlisten: (() => void) | undefined;
        fireAndForget(listenDesktopHostEvent<DesktopAccountCredentialMutationNotice>('desktopAppWindow://account-teardown', notice => {
            if (notice.sourceWindowLabel !== windowLabel) {
                for (const mutation of notice.mutations) replayHomeCredentialMutation(mutation);
            }
            if (primary) {
                fireAndForget(refreshFromActiveServer(), { tag: 'AuthContext.desktopAccountTeardown.refreshFromActiveServer' });
            }
        }).then(dispose => {
            if (disposed) dispose();
            else unlisten = dispose;
        }), { tag: 'AuthContext.desktopAccountTeardown.listen' });
        return () => { disposed = true; unlisten?.(); };
    }, [refreshFromActiveServer]);

    // Single source of truth for the context value so consumers (and the non-React
    // `getCurrentAuth()` bridge) share one identity-stable object. Without this memo the
    // provider hands every consumer a fresh object on each render, re-rendering all ~50
    // `useAuth()` callers — including the root layout Stack subtree — on unrelated renders.
    const value = React.useMemo<AuthContextType>(() => ({
        isAuthenticated,
        credentials,
        credentialAuthorityKind,
        login,
        loginWithCredentials,
        logout,
        refreshFromActiveServer,
    }), [isAuthenticated, credentials, credentialAuthorityKind, login, loginWithCredentials, logout, refreshFromActiveServer]);

    // Update global auth state when local state changes
    useEffect(() => {
        setCurrentAuth(value);
    }, [value]);

    useEffect(() => {
        return subscribeHomeCredentialChange((event, { accountLeft, appliedAuthorityRetired }) => {
            if (!areServerProfileIdentifiersEquivalent(event.serverId, getActiveServerSnapshot().serverId)) return;
            if (appliedAuthorityRetired) {
                fireAndForget(refreshFromActiveServer(), { tag: 'AuthContext.homeCredentialsChanged.refreshFromActiveServer' });
                return;
            }
            const { credentials: renewed, previousCredentials: predecessor } = event;
            if (!accountLeft && renewed && predecessor) {
                setCredentials(previous => areCredentialsEqual(previous, predecessor)
                    && !areCredentialsEqual(previous, renewed) ? renewed : previous);
            }
        });
    }, [refreshFromActiveServer]);

    useEffect(() => {
        const unsubscribe = subscribeActiveServer((snapshot, change) => {
            const serverKey = resolveActiveServerKey(snapshot);
            if (activeServerKeyRef.current === serverKey) return;
            activeServerKeyRef.current = serverKey;
            // Another tab switched Homes: open dialogs still show the Account that leaves. A switch asked for
            // here keeps them, because the dialog in front is the one that asked.
            if (change?.followsOtherTab) Modal.hideAll();
            fireAndForget(refreshFromActiveServer(), { tag: 'AuthContext.refreshFromActiveServer' });
        });
        // Cold restore can learn a newer Home descriptor before the listener mounts.
        if (initiallyAuthenticatedRef.current) {
            fireAndForget(refreshFromActiveServer(), { tag: 'AuthContext.refreshFromActiveServerOnMount' });
        }
        return unsubscribe;
    }, [refreshFromActiveServer]);

    useEffect(() => {
        return subscribeAuthCredentialsInvalidation((event) => {
            if (
                event.kind
                === 'first_key_recovery_required'
            ) {
                fireAndForget((async () => {
                    const { disconnectActiveServerConnectionIfCurrent } = await import('@/sync/runtime/orchestration/connectionManager');
                    const disconnected = await disconnectActiveServerConnectionIfCurrent({
                        serverId: event.serverId,
                        serverUrl: event.serverUrl,
                        ...(event.generation === undefined ? {} : { generation: event.generation }),
                    });
                    if (!disconnected) return;
                    loginSyncServerKeyRef.current = null;
                    setCredentials(null);
                    setIsAuthenticated(false);
                })(), {
                    tag: 'AuthContext.authCredentialsInvalidated.firstKeyRecovery',
                });
                return;
            }
            fireAndForget(refreshFromActiveServer(), {
                tag: 'AuthContext.authCredentialsInvalidated.refreshFromActiveServer',
            });
        });
    }, [refreshFromActiveServer]);

    return (
        <AuthContext.Provider value={value}>
            {children}
        </AuthContext.Provider>
    );
}

/** Mount after supplied-Home admission, independently of the focused Home's auth. */
export function ConcurrentSessionCacheRuntime({ children }: { children: ReactNode }) {
    useEffect(() => {
        let disposed = false;
        let stop: (() => void) | undefined;
        fireAndForget(
            import('@/sync/runtime/orchestration/concurrentSessionCache').then((module) => {
                if (disposed) return;
                module.startConcurrentSessionCacheSync();
                stop = module.stopConcurrentSessionCacheSync;
            }),
            { tag: 'AuthContext.ConcurrentSessionCacheRuntime.start' },
        );
        return () => {
            disposed = true;
            stop?.();
        };
    }, []);

    return <>{children}</>;
}

export function useOptionalAuth(): AuthContextType | null {
    return useContext(AuthContext) ?? null;
}

export function useAuth() {
    const context = useContext(AuthContext);
    if (context === undefined) {
        throw new Error('useAuth must be used within an AuthProvider');
    }
    return context;
}
