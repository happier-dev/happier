import { encodeBase64 } from '@/encryption/base64';
import * as React from 'react';
import { AccountCredentialJourney } from '@/components/account/auth/AccountCredentialJourney';
import { describeSignInError } from '@/components/account/auth/accountServiceFailurePresentation';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useRouter } from 'expo-router';

import { resolvePostAuthLanding } from '@/components/onboarding/state/resolvePostAuthLanding';
import { useAuth } from '@/auth/context/AuthContext';
import { acquireHomeAuthenticationTransport } from '@/auth/enrollment/homeEnrollmentTransport';
import { authGetTokenAtEndpoint, type AuthGetTokenAtEndpointParams } from '@/auth/flows/getToken';
import { scheduleCreatedAccountPqEnrollment } from '@/auth/flows/scheduleCreatedAccountPqEnrollment';
import { resolveHomeAuthenticationTarget } from '@/auth/flows/resolveHomeAuthenticationTarget';
import { holdsAccountE2eeMaterial, TokenStorage, withAccountE2eeCustody, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { fetchAccountEncryptionMode } from '@/sync/api/account/apiAccountEncryptionMode';
import { hasAcceptedPlainAccount, savePlainAccountAcceptance } from '@/sync/ops/account/accountE2eeMaterialCustody';
import {
    resolveCurrentVerifiedServerFeaturesSnapshotForTarget,
    type VerifiedHomeServerFeaturesObservation,
} from '@/sync/api/capabilities/serverFeaturesClient';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import { getActiveServerHomeCarrier, getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { t } from '@/text';
import { trackAccountRestored } from '@/track';
import { recordRecoveryKeyEntered } from '@/components/account/useRecoveryKeyReminder';
import { fireAndForget } from '@/utils/system/fireAndForget';
import type { HostedStepPrimary } from '@/components/onboarding/unauthShell/StepFormParts';
import { SecretKeyEntryForm, type SecretKeyEntrySubmitResult } from './SecretKeyEntryForm';
import { confirmUnencryptedAccountSignIn } from '@/components/account/confirmAccountKeyDiscard';
import {
    presentFirstKeyCredentialLifecycle,
} from '@/components/account/presentFirstKeyCredentialLifecycle';
import {
    guardAccountEncryptionFirstKeyCredentialMutation,
} from '@/sync/ops/account/accountEncryptionFirstKeyExternalAuth';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import { parseToken } from '@/utils/auth/parseToken';

export type SecretKeyLoginTarget = Readonly<Pick<AuthGetTokenAtEndpointParams,
    'endpointUrl' | 'serverId' | 'runtimeOrigin' | 'homeCarrier' | 'certificateEndpoint' | 'signal' | 'expectedAccountId'
> & { canonicalServerUrl: string; serverIdentityId: string }>;

export type SecretKeyLoginFormProps = Readonly<{
    embedded?: boolean;
    returnTo?: string;
    verifiedServerFeatures?: VerifiedHomeServerFeaturesObservation;
    provisioningAdmission?: AuthGetTokenAtEndpointParams['admission'];
    onSuccess?: () => void;
    submitTitle?: string;
    /** Focus the key field on arrival (default); off when it is not the first way on the screen. */
    autoFocus?: boolean;
    /** The quiet way on under Sign in (Lost your key?). */
    secondaryAction?: Readonly<{ label: string; onPress: () => void; testID?: string }>;
    /** A host draws Sign in in its own footer (`SecretKeyEntryForm`'s hosted presentation). */
    onPrimaryChange?: (primary: HostedStepPrimary | null) => void;
} & (
    | { target: SecretKeyLoginTarget; onAuthenticated: (credentials: AuthCredentials) => void | Promise<void> }
    | { target?: undefined; onAuthenticated?: undefined }
)>;

const stylesheet = StyleSheet.create(() => ({
    container: {
        width: '100%',
        backgroundColor: 'transparent',
    },
}));

export const SecretKeyLoginForm = React.memo(function SecretKeyLoginForm(props: SecretKeyLoginFormProps) {
    return <AccountCredentialJourney request={props.target?.expectedAccountId ? null : {
        kind: 'home', profileRef: props.target?.serverId ?? getActiveServerSnapshot().serverId, returnTo: props.returnTo ?? '/',
    }}><SecretKeyLoginFormBody {...props} /></AccountCredentialJourney>;
});

const SecretKeyLoginFormBody = React.memo(function SecretKeyLoginFormBody(props: SecretKeyLoginFormProps) {
    const styles = stylesheet;
    const auth = useAuth();
    const router = useRouter();
    const mountedRef = React.useRef(true);
    const authenticationControllerRef = React.useRef<AbortController | null>(null);
    React.useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            authenticationControllerRef.current?.abort();
        };
    }, []);
    // Callers compose target props inline. Only a real target/contract change
    // retires the attempt; a fresh object describing the same Home does not.
    React.useEffect(() => () => authenticationControllerRef.current?.abort(), [
        props.target?.endpointUrl,
        props.target?.canonicalServerUrl,
        props.target?.serverId,
        props.target?.serverIdentityId,
        props.target?.runtimeOrigin,
        props.target?.homeCarrier,
        props.target?.certificateEndpoint,
        props.target?.expectedAccountId,
        props.provisioningAdmission?.kind,
        props.provisioningAdmission?.token,
        props.target?.signal,
    ]);

    const handleSuccess = React.useCallback(() => {
        if (props.onSuccess) {
            props.onSuccess();
            return;
        }
        resolvePostAuthLanding({ replace: router.dismissTo, returnTo: props.returnTo });
    }, [props.onSuccess, props.returnTo, router]);

    const handleLogin = React.useCallback(async (input: Readonly<{
        normalizedKey: string;
        secret: Uint8Array;
        locator?: Uint8Array;
        createAccount?: true;
    }>): Promise<SecretKeyEntrySubmitResult> => {
        let home = props.target?.canonicalServerUrl;
        const controller = new AbortController();
        authenticationControllerRef.current = controller;
        const cancellation = mergeAbortSignals([controller.signal, props.target?.signal]);
        const isCurrent = () => mountedRef.current && !cancellation.signal.aborted;
        let closeTransport: (() => Promise<void>) | undefined;
        let retireUnadmittedSignIn: (() => Promise<boolean>) | undefined;
        try {
            if (!isCurrent()) return { kind: 'cancelled' };
            // Sign-out retires the authenticated transport, not the selected Home.
            // Both ingress paths use the exact endpoint auth owner, which can run
            // before an authenticated connection exists and preserves the target.
            const active = getActiveServerSnapshot();
            const selectedTarget: Omit<SecretKeyLoginTarget, 'serverIdentityId'> & Readonly<{ serverIdentityId?: string }> = props.target ?? {
                ...(resolveHomeAuthenticationTarget({ kind: 'saved_profile', profileRef: active.serverId }) ?? {
                    endpointUrl: active.serverUrl, canonicalServerUrl: active.serverUrl,
                    serverId: active.serverId,
                }),
                runtimeOrigin: active.runtimeOrigin,
                homeCarrier: getActiveServerHomeCarrier() ?? undefined,
            };
            if (!selectedTarget.endpointUrl) return { kind: 'home_required' };
            home = selectedTarget.canonicalServerUrl;
            const persistenceTarget = { serverUrl: home, serverId: selectedTarget.serverId ?? selectedTarget.serverIdentityId };
            let allowed = false;
            await presentFirstKeyCredentialLifecycle({
                run: async () => {
                    const guard = await guardAccountEncryptionFirstKeyCredentialMutation(persistenceTarget);
                    return guard.kind === 'allowed' ? { kind: 'completed' } : guard;
                },
                onCompleted: () => { allowed = true; },
            });
            if (!allowed || !isCurrent()) return { kind: 'cancelled' };

            const admitted = await acquireHomeAuthenticationTransport({
                ...(selectedTarget.serverIdentityId
                    ? { serverIdentityId: selectedTarget.serverIdentityId, canonicalServerUrl: home }
                    : { runtimeOrigin: selectedTarget.runtimeOrigin ?? selectedTarget.endpointUrl }),
                certificateScope: 'home',
                signal: cancellation.signal,
            }, selectedTarget);
            closeTransport = admitted.close;
            if (!isCurrent()) return { kind: 'cancelled' };
            const target = { ...selectedTarget, ...admitted.transport, runtimeOrigin: admitted.transport.runtimeOrigin ?? undefined };

            let originalHomeId: string | undefined;
            let rotatedHomeId: string | undefined;
            const verifiedServerFeaturesSnapshot = resolveCurrentVerifiedServerFeaturesSnapshotForTarget({
                ...target,
                verified: props.verifiedServerFeatures,
            });
            const authenticated = await authGetTokenAtEndpoint({
                ...(verifiedServerFeaturesSnapshot ? { verifiedServerFeaturesSnapshot } : {}),
                ...target, secret: input.secret, locator: input.locator, proofSuite: 'discover',
                signal: cancellation.signal, isCurrent,
                // Restore never provisions: an unknown key comes back as account-not-found, and only the
                // person's explicit "Create a new Account instead" resubmits through the sign-up path.
                ...(input.createAccount
                    ? { admission: props.provisioningAdmission }
                    : { requireExistingAccount: true as const }),
                onRedeemedKeyProof: proof => {
                    if (!input.locator) originalHomeId = proof.homeId;
                    else if (proof.suite === 'ml-dsa-65') rotatedHomeId = proof.homeId;
                },
            });
            // Retirement uses the captured Home even if the form's attempt has been cancelled.
            retireUnadmittedSignIn = async () => {
                const { confirmHomeSignInLogout } = await import('@/sync/api/account/revokeCurrentHomeSignIn');
                return confirmHomeSignInLogout(createServerFetchAtEndpoint({ ...target, credentials: authenticated, signal: undefined }));
            };
            if (!isCurrent()) return { kind: 'cancelled' };
            const request = createServerFetchAtEndpoint({ ...target, credentials: authenticated });
            const recoveryHomeId = input.createAccount ? undefined : originalHomeId;
            const statementHomeId = input.createAccount ? undefined : originalHomeId ?? rotatedHomeId ?? target.serverIdentityId;
            const { mode, identity } = await fetchAccountEncryptionMode(authenticated, {
                request: (path, init) => request(path, { ...init, signal: cancellation.signal }, { includeAuth: false, retry: 'none' }),
                ...(statementHomeId ? { usage: 'fresh-authority' as const, includeIdentity: true as const } : {}),
            });
            let legacyContentKey: string | undefined;
            if (recoveryHomeId && mode === 'e2ee' && identity) {
                const { ensureRecoveryAccountPqRecipientAtHome } = await import('@/auth/flows/enrollCreatedAccountPq');
                await ensureRecoveryAccountPqRecipientAtHome(
                    (path, init, consume) => request(path, init, { retry: 'none' }, consume),
                    { homeId: recoveryHomeId, accountId: parseToken(authenticated.token), recoverySecret: input.secret,
                        signedRecipient: identity.signedXWingRecipient, credentialIsCurrent: async () => isCurrent(),
                        signal: cancellation.signal },
                );
            } else if (input.locator && mode === 'e2ee') {
                if (!rotatedHomeId) throw new Error('Authenticated Home is unavailable');
                const { readOriginalRecoveryContentKey } = await import('@/auth/encryption/readOriginalRecoveryContentKey');
                const assertCurrent = () => {
                    cancellation.signal.throwIfAborted();
                    if (!isCurrent()) throw Object.assign(new Error('Authentication cancelled'), { name: 'AbortError' });
                };
                legacyContentKey = await readOriginalRecoveryContentKey({
                    request: createServerFetchAtEndpoint({ ...target, credentials: authenticated, signal: cancellation.signal }),
                    homeId: rotatedHomeId, accountId: parseToken(authenticated.token),
                    locator: input.locator, secret: input.secret, assertCurrent,
                });
            }
            const credentials = withAccountE2eeCustody(
                { token: authenticated.token, secret: input.normalizedKey,
                    ...(input.locator ? { recoveryLocator: encodeBase64(input.locator, 'base64url') } : {}),
                    ...(legacyContentKey ? { legacyContentKey } : {}) },
                mode === 'plain' ? 'historical' : 'active',
            );
            if (mode === 'plain') {
                // A stored active pin is handled when the new sign-in is saved. Historical keys already have a local answer.
                const held = await TokenStorage.getCredentialsForServerUrl(home, { serverId: persistenceTarget.serverId });
                const holdsAccountKeys = held !== null && holdsAccountE2eeMaterial(held)
                    && parseToken(held.token) === parseToken(authenticated.token);
                if (!holdsAccountKeys && !hasAcceptedPlainAccount(credentials, statementHomeId, identity?.encryptionOffStatement)) {
                    if (!await confirmUnencryptedAccountSignIn() || !isCurrent()) return { kind: 'cancelled' };
                    await savePlainAccountAcceptance(credentials, statementHomeId, request, cancellation.signal);
                }
            }
            if (mode === 'e2ee') await createEncryptionFromAuthCredentials(credentials);
            if (!isCurrent()) return { kind: 'cancelled' };

            let completed = false;
            await presentFirstKeyCredentialLifecycle({
                run: async () => {
                    if (!isCurrent()) return { kind: 'recovery_failed' };
                    retireUnadmittedSignIn = undefined;
                    return auth.loginWithCredentials(credentials, { target: persistenceTarget, signInMethodId: 'key_challenge' });
                },
                onCompleted: () => {
                    completed = true;
                },
            });
            if (!completed || !isCurrent()) return { kind: 'cancelled' };
            if (mode === 'e2ee' && input.createAccount && originalHomeId) {
                const createdHomeId = originalHomeId;
                const address = target.runtimeOrigin ?? target.endpointUrl;
                scheduleCreatedAccountPqEnrollment({
                    endpointUrl: target.endpointUrl,
                    canonicalServerUrl: home,
                    serverId: persistenceTarget.serverId ?? createdHomeId,
                    serverIdentityId: createdHomeId,
                }, credentials.token, () => acquireHomeAuthenticationTransport({
                    serverIdentityId: createdHomeId, canonicalServerUrl: selectedTarget.canonicalServerUrl, certificateScope: 'home',
                }, { runtimeOrigin: address, homeCarrier: target.homeCarrier }));
            }
            // The key was just entered here, which is evidence the person holds it: its reminder is done. It
            // never holds the sign-in's own return.
            fireAndForget(recordRecoveryKeyEntered(persistenceTarget), { tag: 'SecretKeyLoginForm.recoveryKeyEntered' });
            trackAccountRestored();
            if (props.onAuthenticated) await props.onAuthenticated(credentials);
            else handleSuccess();
            return { kind: 'completed' };
        } catch (error) {
            if (!isCurrent()) return { kind: 'cancelled' };
            return { kind: 'failed', error, home, message: describeSignInError(error).title };
        } finally {
            cancellation.dispose();
            if (authenticationControllerRef.current === controller) authenticationControllerRef.current = null;
            try {
                if (retireUnadmittedSignIn && !await retireUnadmittedSignIn().catch(() => false)) {
                    console.warn('Could not confirm sign-out of the incomplete recovery-key login.');
                }
            } finally {
                await closeTransport?.().catch(() => console.warn('Could not release the recovery-key Home transport.'));
            }
        }
    }, [auth, handleSuccess, props]);

    return (
        <View style={styles.container}>
            <SecretKeyEntryForm
                submitTitle={props.submitTitle ?? t('connect.signInWithKeySubmit')}
                onSubmit={handleLogin}
                autoFocus={props.autoFocus}
                secondaryAction={props.secondaryAction}
                onPrimaryChange={props.onPrimaryChange}
            />
        </View>
    );
});
