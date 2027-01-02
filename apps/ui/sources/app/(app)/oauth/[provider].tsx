import React from 'react';
import { Platform, View } from 'react-native';
import { useRouter, useLocalSearchParams, type Href } from 'expo-router';
import { useRouter as useDestinationRouter } from '@/components/appShell/workspace/destinationRoute';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { maybeCompleteAuthSession } from 'expo-web-browser';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { resolvePostAuthLanding } from '@/components/onboarding/state/resolvePostAuthLanding';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { useUnistyles } from 'react-native-unistyles';

import {
    useAuth,
    type AuthCredentialLifecycleResult,
} from '@/auth/context/AuthContext';
import { Modal } from '@/modal';
import { presentSharedReadersEncryptionNotice } from '@/components/settings/account/presentSharedReadersEncryptionNotice';
import { HappyError } from '@/utils/errors/errors';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { t } from '@/text';
import {
    TokenStorage,
    homeAccountCredentialScope,
    normalizeAccountDirectoryEndpoint,
    type AuthCredentials,
    type PendingAccountDirectoryAuth,
    type AccountHomeAuthenticationContinuation,
    type PendingExternalAuth,
} from '@/auth/storage/tokenStorage';
import { createAccountServiceReturn } from '@/auth/accountDirectory/accountDirectoryNavigation';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { readHomeEnrollmentTransportFailure } from '@/auth/enrollment/homeEnrollmentTransport';
import { HomeCarrierAuthenticationRefusal } from '@/sync/runtime/homeCarrier';
import { readHomeClientCertificateFailure } from '@/sync/runtime/homeClientCertificates/types';
import { describeHomeCertificateFailure } from '@/components/homes/add/homeClientCertificatePresentation';
import { ProviderResetConfirmationRequiredSchema, type ProviderResetConfirmation } from '@happier-dev/protocol/auth/externalOAuth';
import { finalizeKeyedExternalOAuth } from '@/auth/flows/finalizeKeyedExternalOAuth';
import { readContactedHomeAddress } from '@/auth/flows/homeAddressTrust';
import { reviewSavedAccountKeyBeforeCreation } from '@/components/account/confirmAccountKeyDiscard';
import { discloseProvisionedRecoveryKey, discloseUnconfirmedProvisionedRecoveryKey } from '@/components/account/auth/completeHomeCredentialAuthentication';
import { canonicalizeKeyChallengeV2AudienceOrigin } from '@happier-dev/protocol/auth/keyChallenge';
import { probeServerFeaturesAtUrl } from '@/sync/api/capabilities/serverFeaturesClient';
import {
    createServerFetchAtEndpoint,
    readHomeTransportFailure,
    ServerFetchWriteTimeoutError,
    serverFetch,
} from '@/sync/http/client';
import { isSessionSharingSupported } from '@/sync/api/capabilities/sessionSharingSupport';
import { getAuthProvider } from '@/auth/providers/registry';
import type { HomeOAuthRequestContext } from '@/auth/providers/types';
import { isSafeExternalAuthUrl } from '@/auth/providers/externalAuthUrl';
import { createHomeOAuthRequestContext, withHomeOAuthTransport } from '@/auth/providers/homeExternalAuthTarget';
import { scheduleCreatedAccountPqEnrollment } from '@/auth/flows/scheduleCreatedAccountPqEnrollment';
import type { CreatedAccountHome } from '@/auth/flows/enrollCreatedAccountPq';
import { accountDirectoryAuthClient, acquireAccountServiceAuthTransport, createVerifiedAccountServiceAuthority } from '@/auth/accountDirectory/accountDirectoryAuthClient';
import { closeHomeAuthenticationTransport } from '@/auth/flows/withHomeAuthenticationTransport';
import { HomeRecoveryAuthenticationFlow } from '@/components/account/auth/HomeRecoveryAuthenticationFlow';
import { cancelAccountServiceOAuth, launchAccountServiceOAuthAuthentication } from '@/components/account/auth/accountServiceAuthenticationActions';
import { OAuthBrowserWaitStep, type OAuthBrowserWait } from '@/components/account/auth/OAuthBrowserWaitStep';
import { isHomeIdentityMismatch } from '@/auth/flows/authenticationFailure';
import { resolveHomeDisplayAddressForUrl } from '@/components/settings/server/homeDisplayName';
import { openExternalAuthenticationUrl } from '@/auth/flows/openExternalAuthenticationUrl';
import { buildContentKeyBinding } from '@/auth/oauth/contentKeyBinding';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { createServerUrlComparableKey } from '@/sync/domains/server/url/serverUrlCanonical';
import { setActiveServerAndSwitch } from '@/sync/domains/server/activeServerSwitch';
import { assertSameHomeAnswers } from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { resolveRoutineServerSelectionScope } from '@/sync/domains/server/selection/serverSelectionScope';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { Text } from '@/components/ui/text/Text';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { trackAccountCreated, trackAccountRestored } from '@/track';
import { HostedTermsConsent } from '@/components/account/auth/HostedTermsConsent';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';

import { AuthRouteStepFrame } from '@/components/onboarding/ui/AuthRouteStepFrame';
import { StepMark } from '@/components/onboarding/unauthShell/StepMark';
import { describeOAuthProvider, oauthProviderIconName } from '@/components/account/auth/homeAuthenticationActionPresentation';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';
import { admitInternalRouteHref, admitOpaqueInternalReturnPath, normalizeInternalReturnPath } from '@/utils/path/routeUtils';
import { buildHomeRecoveryHref } from '@/components/settings/server/navigation/serverSettingsRouteParams';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import {
    resolveServerProfileScopeId,
    resolveServerProfileForPortableIdentity,
    getServerProfileById,
} from '@/sync/domains/server/serverProfiles';
import {
    cancelAccountPasswordEnrollmentExternalAuth,
    clearAccountPasswordEnrollmentExternalAuthCustody,
    guardAccountEncryptionFirstKeyCredentialMutation,
    openAccountEncryptionFirstKeyExternalAuthUrl,
    readAccountPasswordEnrollmentExternalAuthCallbackContext,
    resumeAccountPasswordEnrollmentExternalAuth,
    resumeAccountEncryptionFirstKeyExternalAuth,
} from '@/sync/ops/account/accountEncryptionFirstKeyExternalAuth';
import {
    presentFirstKeyCredentialLifecycle,
} from '@/components/account/presentFirstKeyCredentialLifecycle';
import { createServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createManagedIdentityProviderClient } from '@/components/settings/home/identity/managedIdentityProviderClient';
import {
    consumePendingIdentityProviderTest,
    recordIdentityProviderTestReturn,
} from '@/components/settings/home/identity/identityProviderTestReturn';
import {
    homeChannelAppReturnHref,
    readHomeChannelAppReturnParams,
    recordHomeChannelAppReturn,
} from '@/components/plugins/homeChannelApps/homeChannelAppReturn';
import { HOME_CHANNEL_APP_RETURN_PARAMS_V1 } from '@happier-dev/protocol/plugins/contributions/webhooks';
import { consumePendingGitHubAppManifestSetup, consumePendingGitHubAppVerification } from '@/components/settings/home/githubApps/githubAppOAuthReturn';
import { managedGitHubAppFailureMessage } from '@/components/settings/home/githubApps/ManagedGitHubAppFailure';
import { homeAdministrationGitHubAppPath } from '@/components/settings/home/governance/homeAdministrationRoutes';
import { teamGitHubAppPath } from '@/components/settings/teams/teamsRoutes';
import { completeTeamSignInBrowserReturn, teamSignInReturnPath } from '@/components/teams/entry/teamSignInPath';
import {
    isTeamAuthenticationFailureCode,
    presentTeamAuthenticationFailure,
    type TeamAuthenticationFailureCode,
} from '@/components/teams/entry/teamAuthenticationFailure';
import {
    classifyAccountServiceOAuthCallbackFailure,
    classifyOAuthProviderRejection,
    describeAccountServiceFailure,
    describeHomeOAuthFinalizeFailure,
    describeHomeNotAnswering,
    describeOAuthSignInFailure,
    describeSignInError,
    type AccountServiceFailureCode,
} from '@/components/account/auth/accountServiceFailurePresentation';
import { TeamInvitationPostAuthContinuationV1Schema } from '@happier-dev/protocol/teams';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
type AccountDirectoryCallbackStage = 'signing_in';
type HomeOAuthRetry = Readonly<{
    profileRef: string;
    providerId: string;
    returnTo: string;
}>;
type AccountDirectoryCallbackState =
    | Readonly<{ kind: 'progress'; stage: AccountDirectoryCallbackStage; providerName: string; endpointUrl: string }>
    | Readonly<{ kind: 'error'; failure: AccountServiceFailureCode; providerName: string; badgeIconName?: IconName; endpointUrl: string; returnToEntry?: true }>
    | Readonly<{ kind: 'browser_wait'; wait: OAuthBrowserWait; returnTo: string }>;
type ExternalSignInFailure = Readonly<{
    presentation: ReturnType<typeof describeOAuthSignInFailure>;
    iconName: IconName;
    restart: Href;
    retry?: HomeOAuthRetry;
    retryFinalize?: () => void;
}>;

/** The Home gave no answer; the sign-in can be started again from its card. */
const describeHomeSilence = (homeUrl: string): ReturnType<typeof describeOAuthSignInFailure> => ({
    ...describeOAuthSignInFailure({ source: 'oauth_callback', code: 'service_unavailable' }), ...describeHomeNotAnswering(homeUrl),
});

const describeHomeIdentityMismatch = (homeUrl: string): ReturnType<typeof describeOAuthSignInFailure> => ({
    title: describeOAuthSignInFailure({ source: 'oauth_callback', code: 'token_exchange_failed' }).title,
    body: t('errors.homeIdentityMismatch', { home: resolveHomeDisplayAddressForUrl(homeUrl) }),
    action: { kind: 'leave', label: t('common.done') },
});

/** What answered at this address didn't prove to be this Home. */
const describeUnconfirmedHome = (homeUrl: string): ReturnType<typeof describeOAuthSignInFailure> => ({
    ...describeOAuthSignInFailure({ source: 'oauth_callback', code: 'not_finished' }),
    title: t('welcome.homeSignInRefusedTitle'),
    body: t('errors.homeAddressNotConfirmed', { home: resolveHomeDisplayAddressForUrl(homeUrl) }),
});

const ACCOUNT_ENCRYPTION_FIRST_KEY_PURPOSE =
    'account_encryption_first_key';
const ACCOUNT_PASSWORD_ENROLLMENT_PURPOSE =
    'account_password_enrollment';
const ACCOUNT_DIRECTORY_PURPOSE = 'account_directory';
const IDENTITY_CONNECTION_TEST_PURPOSE = 'identity_connection_test';
const GITHUB_APP_INSTALLATION_VERIFICATION_PURPOSE = 'github_app_installation_verification';
const GITHUB_APP_MANIFEST_SETUP_PURPOSE = 'github_app_manifest_setup';

function normalizeAccountDirectoryIdentityParam(value: string | null): string | null {
    return String(value ?? '').trim() || null;
}

async function guardOrdinaryAuthIngress(
): Promise<AuthCredentialLifecycleResult> {
    const result =
        await guardAccountEncryptionFirstKeyCredentialMutation();
    return result.kind === 'allowed'
        ? { kind: 'completed' }
        : result;
}

function paramString(params: Record<string, unknown>, key: string): string | null {
    const value = (params as any)[key];
    if (Array.isArray(value)) return typeof value[0] === 'string' ? value[0] : null;
    if (typeof value === 'string') return value;

    // Cold-start/hydration on web can temporarily omit search params from expo-router's
    // useLocalSearchParams, even though the URL already contains them. Fall back to
    // window.location.search so the OAuth return page can still finalize.
    try {
        const search = (globalThis as any)?.window?.location?.search;
        if (typeof search !== 'string' || !search) return null;
        const parsed = new URLSearchParams(search.startsWith('?') ? search : `?${search}`);
        const fromSearch = parsed.get(key);
        return typeof fromSearch === 'string' ? fromSearch : null;
    } catch {
        return null;
    }
}

function mapUsernameErrorToMessage(code: string): string {
    switch (code) {
        case 'username-taken':
            return t('friends.username.taken');
        case 'invalid-username':
        case 'username-required':
            return t('friends.username.invalid');
        case 'username-disabled':
            return t('friends.username.disabled');
        case 'friends-disabled':
            return t('friends.disabled');
        default:
            return t('errors.tokenExchangeFailed');
    }
}

function mapFinalizeErrorToMessage(code: string): string {
    switch (code) {
        case 'username-taken':
        case 'invalid-username':
        case 'username-required':
        case 'username-disabled':
        case 'friends-disabled':
            return mapUsernameErrorToMessage(code);
        case 'invalid-pending':
            return t('errors.oauthStateMismatch');
        case 'home-link-provisioning-failed':
            return t('errors.operationFailed');
        case 'provider-already-linked':
            return t('settingsAccount.certificateElsewhereSummary');
        case 'not-eligible':
            return t('settingsAccount.accountServiceOAuth.errors.notAllowed.body');
        default:
            return t('errors.tokenExchangeFailed');
    }
}

const invalidSignIn = { source: 'oauth_callback', code: 'invalid_request' } as const;

/** A provider's `access_denied` means the person cancelled there or the provider refused them: it never says which. */
function publishCancelledSignIn(iconName: IconName, by: 'person' | 'provider') {
    publishPresentationNotice({
        key: 'oauth-return',
        severity: 'info',
        message: t(by === 'provider' ? 'settingsAccount.accountServiceOAuth.cancelledOrRefused' : 'errors.oauthCancelled'),
        leading: <Icon name={iconName} size={ICON_SIZE.sm} />,
    });
}

function trackSuccessfulOAuthAuth(params: {
    secret: string | null;
    intent: 'signup' | 'reset' | null;
}) {
    if (params.intent === 'reset') {
        trackAccountRestored();
        return;
    }
    if (params.intent === 'signup' || params.secret) {
        trackAccountCreated();
        return;
    }
    trackAccountRestored();
}

function tryResolveProviderIdFromWebPathname(): string | null {
    try {
        const pathname = (globalThis as any)?.window?.location?.pathname;
        if (typeof pathname !== 'string' || !pathname.trim()) return null;
        const match = pathname.match(/\/oauth\/([^/?#]+)/i);
        const provider = match?.[1]?.toString?.().trim?.().toLowerCase?.() ?? '';
        return provider || null;
    } catch {
        return null;
    }
}

/** The provider recognised the Account; this device still needs its key, then goes on where the sign-in started. */
function buildRestoreRedirectUrl(params: Readonly<{
    providerId: string;
    presentation?: PendingExternalAuth['presentation'];
    returnTo?: string | null;
}>): `/restore?${string}` {
    const query = new URLSearchParams({ provider: params.providerId, reason: 'provider_already_linked' });
    if (params.presentation?.displayName) query.set('providerName', params.presentation.displayName);
    const returnTo = admitOpaqueInternalReturnPath(params.returnTo);
    if (returnTo && returnTo !== '/') query.set('returnTo', returnTo);
    return `/restore?${query.toString()}`;
}

function normalizeComparableServerUrl(value: unknown): string {
    if (typeof value !== 'string') return '';
    return createServerUrlComparableKey(value);
}

type ProvisioningMode = 'plain' | 'e2ee';

function resolveProvisioningDecision(storagePolicy: string | null, raw: string | null): ProvisioningMode | 'choose' | 'unavailable' {
    // Older Homes omit provisioningModes. Fall back to the policy those Homes returned.
    const modes = raw?.split(',').map((value) => value.trim().toLowerCase());
    const allowPlain = storagePolicy !== 'required_e2ee' && (modes?.includes('plain') ?? true);
    const allowE2ee = storagePolicy !== 'plaintext_only' && (modes?.includes('e2ee') ?? true);
    if (allowPlain && allowE2ee) return storagePolicy === 'optional' ? 'choose' : 'e2ee';
    if (allowPlain) return 'plain';
    if (allowE2ee) return 'e2ee';
    return 'unavailable';
}

async function maybeActivateServerTarget(
    rawServerUrl: unknown,
    rawServerIdentityId: unknown,
    refreshAuth: () => Promise<void>,
): Promise<void> {
    const serverUrl = typeof rawServerUrl === 'string' ? rawServerUrl.trim() : '';
    const serverIdentityId = typeof rawServerIdentityId === 'string'
        ? rawServerIdentityId.trim()
        : '';
    if (!serverUrl || !serverIdentityId) return;

    const active = getActiveServerSnapshot();
    if (
        active.serverId === serverIdentityId
        && normalizeComparableServerUrl(active.serverUrl) === normalizeComparableServerUrl(serverUrl)
    ) return;

    const resolved = resolveServerProfileForPortableIdentity(serverIdentityId);
    if (
        resolved.kind !== 'resolved'
        || normalizeComparableServerUrl(resolved.profile.canonicalServerUrl ?? resolved.profile.serverUrl)
            !== normalizeComparableServerUrl(serverUrl)
    ) return;
    await activateOAuthReturnHome(resolveServerProfileScopeId(resolved.profile), refreshAuth);
}

function activateOAuthReturnHome(serverId: string, refreshAuth: () => Promise<void>) {
    return setActiveServerAndSwitch({
        serverId,
        scope: resolveRoutineServerSelectionScope(Platform.OS, isDesktopHost()),
        refreshAuth,
    });
}

function clearReturnedExternalAuth(custody: PendingExternalAuth) {
    return TokenStorage.clearPendingExternalAuth({
        serverUrl: custody.serverUrl,
        serverId: custody.serverId,
        removeExact: custody,
    });
}

function OAuthProviderReturnBody() {
    const router = useRouter();
    const destinationRouter = useDestinationRouter();
    const replaceAdmitted = useEventCallback((href: Href) => destinationRouter.replaceAdmitted(href));
    const params = useLocalSearchParams() as any;
    const auth = useAuth();
    const { theme } = useUnistyles();

    const [busy, setBusy] = React.useState(false);
    const [usernameHint, setUsernameHint] = React.useState<string | null>(null);
    const [usernameValue, setUsernameValue] = React.useState<string>('');
    const [provisioningChoice, setProvisioningChoice] = React.useState<ProvisioningMode | 'choose' | null>(null);
    const provisioningChoiceOpen = provisioningChoice === 'choose';
    const chosenDirectoryProvisioningMode = provisioningChoiceOpen ? null : provisioningChoice;
    const [termsRequiredMode, setTermsRequiredMode] = React.useState<'plain' | 'e2ee' | null>(null);
    const [termsAccepted, setTermsAccepted] = React.useState(false);
    const [termsProblem, setTermsProblem] = React.useState(false);
    const [directoryUsername, setDirectoryUsername] = React.useState<{ pendingKey: string; value: string } | null>(null);
    const [directoryTermsRequired, setDirectoryTermsRequired] = React.useState(false);
    const [directoryTermsAccepted, setDirectoryTermsAccepted] = React.useState(false);
    const [accountDirectoryJourney, setAccountDirectoryJourney] =
        React.useState<AccountDirectoryCallbackState | null>(null);
    const [persistedAccountDirectoryReturn, setPersistedAccountDirectoryReturn] =
        React.useState(false);
    /**
     * A typed Team answer from finalize. It is presented in place, in Team
     * terms, with the exact Home-qualified Team page as the way forward; the
     * Team context is never collapsed into a generic alert and the Home root.
     */
    const [teamFailure, setTeamFailure] = React.useState<Readonly<{
        code: TeamAuthenticationFailureCode;
        returnTo: string;
    }> | null>(null);
    const [externalFailure, setExternalFailure] = React.useState<ExternalSignInFailure | null>(null);
    const [homeOAuthRetry, setHomeOAuthRetry] = React.useState<HomeOAuthRetry | null>(null);
    const accountDirectoryAttemptRef = React.useRef<null | Readonly<{
        controller: AbortController;
        target: Readonly<{ endpoint: string; serverIdentityId: string }> | null;
        pending: PendingAccountDirectoryAuth | null;
        returnTo: string;
    }>>(null);
    const credentialCommitStartedRef = React.useRef(false);
    const pendingAuthContextRef = React.useRef<null | Readonly<{
        providerId: string;
        providerName: string;
        /** The start-time Home presentation, re-persisted if custody is rewritten here. */
        presentation?: PendingExternalAuth['presentation'];
        pending: string;
        proof: string | null;
        secret: string | null;
        intent: 'signup' | 'reset' | null;
        accountContinuation?: AccountHomeAuthenticationContinuation;
        teamContinuation?: NonNullable<PendingExternalAuth['teamContinuation']>;
        continuationCustody: PendingExternalAuth;
        controller: AbortController;
        returnTo: string;
        serverUrl?: string;
        serverId?: string;
        storagePolicy: string | null;
        provisioning: string | null;
        provisioningModes: string | null;
        accountMode: string | null;
        username: string | null;
        chosenMode: 'plain' | 'e2ee' | null;
        /** The saved sign-in this attempt already asked about, so Terms or a username can't ask again. */
        reviewedCredentials?: AuthCredentials | null;
    }>>(null);

    const resolvedProviderId =
        ((paramString(params, 'provider') ?? '').trim().toLowerCase()
            || tryResolveProviderIdFromWebPathname()
            || '').trim().toLowerCase();
    const resolvedFlow = paramString(params, 'flow');
    const resolvedStatus = paramString(params, 'status');
    const resolvedError = paramString(params, 'error');
    const resolvedPending = paramString(params, 'pending') ?? '';
    const resolvedLogin = paramString(params, 'login') ?? '';
    const resolvedReason = paramString(params, 'reason');
    const resolvedAdmissionReference = paramString(params, 'admissionReference');
    const resolvedConnectUsername = paramString(params, 'username');
    const resolvedMode = paramString(params, 'mode');
    const resolvedStoragePolicy = paramString(params, 'storagePolicy');
    const resolvedProvisioning = paramString(params, 'provisioning');
    const resolvedProvisioningModes = paramString(params, 'provisioningModes');
    const directoryProvisioningRequired = resolvedProvisioning === 'required';
    const resolvedAccountMode = paramString(params, 'accountMode');
    const resolvedPurpose = paramString(params, 'purpose');
    const resolvedResultHandle = paramString(params, 'resultHandle');
    const resolvedRegistrationId = paramString(params, 'registrationId');
    const resolvedInstallationVerified = paramString(params, 'verified');
    const resolvedInstallationId = paramString(params, 'installationId');
    const resolvedManifestCreated = paramString(params, 'created');
    const resolvedCredentialTarget = paramString(params, 'credentialTarget');
    const resolvedChannelInstallation = paramString(params, HOME_CHANNEL_APP_RETURN_PARAMS_V1.installation);
    const resolvedChannelAppError = paramString(params, HOME_CHANNEL_APP_RETURN_PARAMS_V1.error);
    const resolvedEndpointUrl =
        paramString(params, 'endpointUrl')
        ?? paramString(params, 'endpoint');
    const resolvedEndpointIdentity =
        paramString(params, 'endpointServerIdentityId')
        ?? paramString(params, 'serverIdentityId')
        ?? paramString(params, 'serverId');
    const resolvedCanonicalServerUrl = paramString(params, 'canonicalServerUrl');
    const resolvedDirectoryReturn =
        resolvedPurpose === ACCOUNT_DIRECTORY_PURPOSE
        || resolvedCredentialTarget === ACCOUNT_DIRECTORY_PURPOSE;

    const returnHomeAuthenticationRequired = React.useCallback(async (ctx: NonNullable<typeof pendingAuthContextRef.current>) => {
        if (!ctx.accountContinuation) return false;
        const custody = ctx.continuationCustody;
        if (ctx.controller.signal.aborted || !await TokenStorage.isPendingExternalAuthContinuationCurrent(custody)) return true;
        const destination = createAccountServiceReturn(ctx.accountContinuation);
        if (!destination) return true;
        await TokenStorage.clearPendingExternalAuth({ serverUrl: custody.serverUrl!, serverId: custody.serverId });
        if (ctx.controller.signal.aborted) return true;
        if (!await TokenStorage.recordAccountDirectoryOAuthReturn({ ...ctx.accountContinuation,
            homeAuthenticationFailure: { homeServerIdentityId: ctx.accountContinuation.homeServerIdentityId, code: 'restore_required' },
        }, { expectedCredentialTokenDigest: ctx.accountContinuation.credentialTokenDigest })) return true;
        pendingAuthContextRef.current = null;
        router.replace(admitInternalRouteHref(destination));
        return true;
    }, [router]);

    const finalizeAuth = React.useCallback((params: { mode: 'plain' | 'e2ee'; termsAcceptance?: { version: typeof HAPPIER_CLOUD_TERMS_VERSION } }): Promise<void> => {
        const ctx = pendingAuthContextRef.current;
        if (!ctx) {
            router.replace('/');
            return Promise.resolve();
        }

        const promise = (async () => {
            setBusy(true);
            let closeTransport = async () => {};
            let continuationPending = ctx.continuationCustody;
            const { signal } = ctx.controller;
            const ownsSavedContinuation = async () => (!ctx.accountContinuation && !ctx.teamContinuation && ctx.intent !== 'reset')
                || Boolean(continuationPending && await TokenStorage.isPendingExternalAuthContinuationCurrent(continuationPending) && !signal.aborted);
            const ownsContinuation = async () => !signal.aborted && await ownsSavedContinuation() && !signal.aborted;
            // A Team-scoped attempt fails back to the exact Home-qualified Team
            // page it started from; only an ordinary Home attempt falls to the root.
            const failureReturnTo = ctx.teamContinuation ? ctx.returnTo : '/';
            const iconName = oauthProviderIconName(ctx.providerId, ctx.presentation);
            const clearTeamContinuationCustody = () => clearReturnedExternalAuth(continuationPending);
            const showFinalizeFailure = async (
                presentation: ReturnType<typeof describeHomeOAuthFinalizeFailure>,
                retryFinalize?: () => void,
            ) => {
                if (!await ownsContinuation()) return;
                if (!retryFinalize) {
                    await clearTeamContinuationCustody();
                    if (signal.aborted) return;
                    pendingAuthContextRef.current = null;
                }
                const home = !ctx.teamContinuation && !ctx.accountContinuation && ctx.intent !== 'signup' && ctx.serverId
                    ? getServerProfileById(ctx.serverId)
                    : null;
                let restart: Href;
                if (home) {
                    restart = buildHomeRecoveryHref({ profileRef: home.id, returnTo: admitOpaqueInternalReturnPath(ctx.returnTo) ?? '/' });
                } else {
                    restart = admitInternalRouteHref(failureReturnTo);
                }
                setExternalFailure({ presentation, iconName, restart, ...(retryFinalize ? { retryFinalize } : home && ctx.secret ? { retry: {
                    profileRef: home.id, providerId: ctx.providerId,
                    returnTo: admitOpaqueInternalReturnPath(ctx.returnTo) ?? '/',
                } } : {}) });
            };
            // The Home has usually not seen the provider's answer yet, so Retry can finish with it; it refuses a used one.
            const finishAgain = () => {
                setExternalFailure(null);
                void finalizeAuth(params);
            };
            try {
                if (!await ownsContinuation()) return;
                if (params.mode === 'plain' && !ctx.proof) {
                    await clearTeamContinuationCustody();
                    pendingAuthContextRef.current = null;
                    setExternalFailure({ presentation: describeOAuthSignInFailure(invalidSignIn), iconName, restart: admitInternalRouteHref(failureReturnTo) });
                    return;
                }

                let secret = ctx.secret;
                if (params.mode === 'e2ee' && !secret) {
                    const seed = getRandomBytes(32);
                    secret = encodeBase64(seed, 'base64url');
                    const updatedCustody = { ...continuationPending, secret };
                    const stored = await TokenStorage.setPendingExternalAuth(updatedCustody, ctx.serverUrl ? {
                        serverUrl: ctx.serverUrl,
                        serverId: ctx.serverId,
                    } : undefined);
                    if (signal.aborted) {
                        if (stored) await clearReturnedExternalAuth(updatedCustody);
                        return;
                    }
                    if (!stored) {
                        const guard =
                            await guardAccountEncryptionFirstKeyCredentialMutation();
                        if (guard.kind !== 'allowed') {
                            await presentFirstKeyCredentialLifecycle({
                                run: guardOrdinaryAuthIngress,
                            });
                        } else {
                            setExternalFailure({ presentation: describeOAuthSignInFailure(invalidSignIn), iconName, restart: admitInternalRouteHref(failureReturnTo) });
                        }
                        return;
                    }
                    continuationPending = updatedCustody;
                    pendingAuthContextRef.current = { ...ctx, secret, continuationCustody: updatedCustody };
                }

                const base = typeof ctx.serverUrl === 'string' ? ctx.serverUrl.trim().replace(/\/+$/, '') : '';
                const acquired = base
                    ? await acquireAccountServiceAuthTransport({
                        serverIdentityId: ctx.accountContinuation?.homeServerIdentityId ?? ctx.serverId ?? '',
                        canonicalServerUrl: base,
                        certificateScope: 'home',
                    })
                    : null;
                if (acquired) closeTransport = acquired.close;
                if (!await ownsContinuation()) return;
                const finalizePath =
                    params.mode === 'plain'
                        ? `/v1/auth/external/${encodeURIComponent(ctx.providerId)}/finalize-keyless`
                        : `/v1/auth/external/${encodeURIComponent(ctx.providerId)}/finalize`;
                const request = base
                    ? createServerFetchAtEndpoint({
                        endpointUrl: base,
                        ...acquired?.transport,
                        runtimeOrigin: acquired?.transport.runtimeOrigin ?? undefined,
                        ...(ctx.serverId ? { serverId: ctx.serverId } : {}),
                    })
                    : serverFetch;

                // What follows carries the provider's one-time code and proof. Another machine may have this address by
                // now, so it is asked first; an Account Service return was asked when its transport was acquired.
                if (base && !ctx.accountContinuation && !acquired?.transport.homeCarrier) {
                    try {
                        await assertSameHomeAnswers({ serverUrl: base, runtimeOrigin: acquired?.transport.runtimeOrigin ?? base, signal });
                    } catch (error) {
                        if (signal?.aborted) return;
                        // Asking another Home again can't help, so its card leads back to choosing how to sign in.
                        if (isHomeIdentityMismatch(error)) await showFinalizeFailure(describeHomeIdentityMismatch(base));
                        else await showFinalizeFailure(describeHomeSilence(base), finishAgain);
                        return;
                    }
                }
                const target = base ? { serverUrl: base, ...(ctx.serverId ? { serverId: ctx.serverId } : {}) } : undefined;
                const provisioningRequired = (ctx.provisioning === 'required' && !ctx.accountMode) || params.termsAcceptance !== undefined;
                const review = ctx.reviewedCredentials !== undefined
                    ? { reviewedCredentials: ctx.reviewedCredentials }
                    : target && provisioningRequired && ctx.intent !== 'reset'
                        ? await reviewSavedAccountKeyBeforeCreation(target, ownsContinuation)
                        : undefined;
                if (review === null) {
                    if (!await ownsContinuation()) return;
                    await clearTeamContinuationCustody();
                    pendingAuthContextRef.current = null;
                    replaceAdmitted(admitInternalRouteHref(admitOpaqueInternalReturnPath(ctx.returnTo) ?? '/'));
                    return;
                }
                if (review && pendingAuthContextRef.current) {
                    pendingAuthContextRef.current = { ...pendingAuthContextRef.current, ...review };
                }
                const sendFinalize = async (body: object) => await request(finalizePath, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(body), signal,
                }, { includeAuth: false, retry: 'none' });
                const pending = {
                    pending: ctx.pending,
                    ...(params.termsAcceptance ? { termsAcceptance: params.termsAcceptance } : {}),
                    ...(ctx.proof ? { proof: ctx.proof } : {}),
                    ...(ctx.username ? { username: ctx.username } : {}),
                };
                let response: Response;
                let pqEnrollmentHome: CreatedAccountHome | undefined;
                if (params.mode === 'plain') {
                    response = await sendFinalize(pending);
                } else {
                    const secretBytes = decodeBase64(secret!, 'base64url');
                    try {
                        const reset = ctx.intent === 'reset';
                        const address = base || getActiveServerSnapshot().serverUrl;
                        const origin = canonicalizeKeyChallengeV2AudienceOrigin(address);
                        const features = await probeServerFeaturesAtUrl({ endpointUrl: address, ...acquired?.transport,
                            serverId: ctx.serverId, signal });
                        const serverIdentityId = ctx.accountContinuation?.homeServerIdentityId
                            ?? (features.status === 'ready' ? features.serverIdentityId : null);
                        if (!origin || !serverIdentityId) throw new Error('OAuth Key Challenge Home identity is unavailable');
                        if (ctx.accountContinuation && base) pqEnrollmentHome = {
                            endpointUrl: base, canonicalServerUrl: base,
                            serverIdentityId, serverId: ctx.serverId ?? serverIdentityId,
                        };
                        const supportsSharing = await isSessionSharingSupported({ ...(ctx.serverId ? { serverId: ctx.serverId } : {}) });
                        const binding = supportsSharing ? await buildContentKeyBinding(secretBytes) : {};
                        const provisioningEndpoint = { endpointUrl: address, ...acquired?.transport,
                            runtimeOrigin: acquired?.transport.runtimeOrigin ?? undefined, serverId: ctx.serverId, serverIdentityId };
                        const finalize = (resetConfirmation?: ProviderResetConfirmation) => finalizeKeyedExternalOAuth({
                            providerId: ctx.providerId,
                            pending: { ...pending, ...binding, ...(reset ? { reset: true, resetConfirmation } : {}) },
                            secret: secretBytes, expectedAudience: { origin, serverIdentityId },
                            // This Home return uses a fresh key generated for this attempt.
                            credentialKind: 'account', bootstrapping: true,
                            request, ownsCustody: ownsContinuation, signal,
                            contactedAddress: readContactedHomeAddress(request, acquired?.transport.homeCarrier),
                            reportedCanonicalAddress: features.status === 'ready'
                                ? features.features.capabilities.server.canonicalServerUrl : null,
                            ...(!reset || typeof resetConfirmation === 'number' ? { provisioningFinalize: {
                                request: createServerFetchAtEndpoint({ ...provisioningEndpoint, credentials: null }),
                                endpoint: provisioningEndpoint,
                                onIssued: () => { credentialCommitStartedRef.current = true; },
                                onUnconfirmed: async (key) => await discloseUnconfirmedProvisionedRecoveryKey(key, { serverUrl: address, serverId: ctx.serverId }, address),
                            } } : {}),
                        });
                        response = await finalize(reset ? 'preview' : undefined);
                        while (reset && response.status === 409) {
                            const preview = ProviderResetConfirmationRequiredSchema.safeParse(await response.clone().json().catch(() => null));
                            if (!preview.success) break;
                            if (!await ownsContinuation()) return;
                            const count = preview.data.teamArtifactCustodyLossCount;
                            const body = t('connect.lostAccessConfirmBody');
                            const confirmed = await Modal.confirm(
                                t('connect.lostAccessConfirmTitle'),
                                count > 0 ? [body, t('connect.lostAccessTeamItemsWarning', { count })].join('\n\n') : body,
                                { confirmText: t('connect.lostAccessConfirmButton'), destructive: true },
                            );
                            if (!await ownsContinuation()) return;
                            if (!confirmed) {
                                await clearTeamContinuationCustody();
                                pendingAuthContextRef.current = null;
                                replaceAdmitted(admitInternalRouteHref(admitOpaqueInternalReturnPath(ctx.returnTo) ?? '/'));
                                return;
                            }
                            response = await finalize(count);
                        }
                    } finally {
                        secretBytes.fill(0);
                    }
                }
                const json = await response.json().catch(() => ({}));
                if (!await ownsContinuation()) return;

                if (response.ok && json?.token) {
                    // The invitation continuation is the exception: the Home sends
                    // it only for a first-time invitation redemption. Every other
                    // Team-scoped admission (existing member, JIT, provisioned)
                    // answers with the credential alone, and that credential is
                    // committed like any other. Same contract as the mTLS return.
                    let retainPostAuthInvitation = false;
                    if (json.teamInvitationContinuation !== undefined) {
                        const parsed = TeamInvitationPostAuthContinuationV1Schema.safeParse(
                            json.teamInvitationContinuation,
                        );
                        if (!ctx.teamContinuation
                            || !parsed.success
                            || parsed.data.reference !== ctx.pending
                            || parsed.data.teamId !== ctx.teamContinuation.teamId
                        ) {
                            await clearTeamContinuationCustody();
                            pendingAuthContextRef.current = null;
                            setExternalFailure({ presentation: describeOAuthSignInFailure(invalidSignIn), iconName, restart: admitInternalRouteHref(failureReturnTo) });
                            return;
                        }
                        if (!ctx.serverUrl) return;
                        const updatedPending = await TokenStorage.recordTeamInvitationPostAuthContinuation(
                            continuationPending!,
                            parsed.data,
                            {
                                serverUrl: ctx.serverUrl,
                                ...(ctx.serverId ? { serverId: ctx.serverId } : {}),
                            },
                        );
                        if (!updatedPending) {
                            pendingAuthContextRef.current = null;
                            setExternalFailure({ presentation: describeOAuthSignInFailure(invalidSignIn), iconName, restart: admitInternalRouteHref(failureReturnTo) });
                            return;
                        }
                        if (signal.aborted) {
                            await clearReturnedExternalAuth(updatedPending);
                            return;
                        }
                        continuationPending = updatedPending;
                        pendingAuthContextRef.current = { ...ctx, continuationCustody: updatedPending };
                        retainPostAuthInvitation = true;
                    }
                    const persistenceOptions = {
                        ...(target ? { target } : {}),
                        ...review,
                        signInMethodId: ctx.providerId,
                    } as const;
                    credentialCommitStartedRef.current = true;
                    let kept = false;
                    await presentFirstKeyCredentialLifecycle({
                        run: async () => {
                            const result = params.mode === 'plain'
                                ? await auth.loginWithCredentials({ token: String(json.token) }, persistenceOptions)
                                : await auth.login(String(json.token), secret!, persistenceOptions);
                            kept = result.kind === 'kept';
                            return result;
                        },
                        onCompleted: async () => {
                            // The sign-in is saved; signing in may itself have replaced this page, and the person still needs their way on.
                            if (!await ownsSavedContinuation()) return;
                            // Sync enrolls after applying the active Home's credentials.
                            // An Account Directory continuation can link a Home without activating it.
                            if (json.accountCreated === true && pqEnrollmentHome) {
                                const home = pqEnrollmentHome;
                                scheduleCreatedAccountPqEnrollment(home, String(json.token),
                                    () => acquireAccountServiceAuthTransport({ ...home, certificateScope: 'home' }));
                            }
                            // Only a retained invitation continuation keeps the
                            // pending record; the Team page drops its secret and removes
                            // it once the invitation has a final answer.
                            const cleared = !retainPostAuthInvitation && await clearTeamContinuationCustody();
                            pendingAuthContextRef.current = null;
                            setUsernameHint(null);
                            setProvisioningChoice(null);
                            setTermsRequiredMode(null);
                            if (ctx.accountContinuation) {
                                const destination = createAccountServiceReturn(ctx.accountContinuation);
                                if (!destination) throw new Error('Invalid Home authentication return');
                                if (!await TokenStorage.recordAccountDirectoryOAuthReturn({ ...ctx.accountContinuation,
                                    authenticatedHome: { homeServerIdentityId: ctx.accountContinuation.homeServerIdentityId,
                                        credentials: params.mode === 'plain' ? { token: String(json.token) } : { token: String(json.token), secret: secret! } },
                                }, { expectedCredentialTokenDigest: ctx.accountContinuation.credentialTokenDigest })) {
                                    throw new Error('Account Service credential custody changed');
                                }
                                resolvePostAuthLanding({ replace: replaceAdmitted, continuation: admitInternalRouteHref(destination) });
                                return;
                            }
                            await maybeActivateServerTarget(ctx.serverUrl, ctx.serverId, auth.refreshFromActiveServer);
                            trackSuccessfulOAuthAuth({
                                secret,
                                intent: ctx.intent,
                            });
                            resolvePostAuthLanding({
                                replace: replaceAdmitted,
                                revealHome: router.replace,
                                teamContinuation: ctx.teamContinuation
                                    ? completeTeamSignInBrowserReturn(ctx.teamContinuation, {
                                        postAuthInvitation: retainPostAuthInvitation, transferDraftIntent: cleared,
                                    })
                                    : undefined,
                                returnTo: ctx.returnTo,
                            });
                        },
                    });
                    if (kept) {
                        if (target && secret && params.mode === 'e2ee' && json.accountCreated === true) {
                            const recoverySecret = decodeBase64(secret, 'base64url');
                            try {
                                await discloseProvisionedRecoveryKey(recoverySecret, target, true);
                            } finally {
                                recoverySecret.fill(0);
                            }
                        }
                        // The person kept the sign-in this device has. This one is spent, so go back to where they started.
                        await clearTeamContinuationCustody();
                        pendingAuthContextRef.current = null;
                        replaceAdmitted(admitInternalRouteHref(admitOpaqueInternalReturnPath(ctx.returnTo) ?? '/'));
                    }
                    return;
                }

                const err = typeof json?.error === 'string' ? json.error : 'token-exchange-failed';
                if (err === 'terms_acceptance_required') {
                    setTermsRequiredMode(params.mode);
                    return;
                }
                if (err === 'provider-already-linked') {
                    await TokenStorage.clearPendingExternalAuth();
                    pendingAuthContextRef.current = null;
                    router.replace(buildRestoreRedirectUrl(ctx));
                    return;
                }
                if (err === 'restore-required') {
                    if (await returnHomeAuthenticationRequired(ctx)) return;
                    await TokenStorage.clearPendingExternalAuth();
                    pendingAuthContextRef.current = null;
                    router.replace(buildRestoreRedirectUrl(ctx));
                    return;
                }
                if (err === 'username-required' || err === 'username-taken') {
                    const initialHint = err === 'username-taken' ? t('friends.username.taken') : t('friends.username.invalid');
                    setUsernameHint(initialHint);
                    return;
                }
                if (ctx.teamContinuation && isTeamAuthenticationFailureCode(err)) {
                    await clearTeamContinuationCustody();
                    pendingAuthContextRef.current = null;
                    setTeamFailure({ code: err, returnTo: ctx.returnTo });
                    return;
                }

                await showFinalizeFailure(describeHomeOAuthFinalizeFailure(err, response.status, ctx.serverUrl));
            } catch (error) {
                if (signal.aborted) return;
                const homeUrl = ctx.serverUrl ?? getActiveServerSnapshot().serverUrl;
                if (isHomeIdentityMismatch(error)) {
                    await showFinalizeFailure(describeHomeIdentityMismatch(homeUrl));
                    return;
                }
                const transportFailure = readHomeEnrollmentTransportFailure(error);
                const certificateFailure = readHomeClientCertificateFailure(error);
                // What answered wasn't confirmed as this Home, so its card doesn't send the provider's answer there again.
                if (error instanceof HomeCarrierAuthenticationRefusal || transportFailure === 'iroh_transport_failed_closed'
                    || transportFailure === 'no_approved_application_origin') {
                    await showFinalizeFailure(describeUnconfirmedHome(homeUrl));
                    return;
                }
                if (!transportFailure && !certificateFailure && !readHomeTransportFailure(error) && !(error instanceof ServerFetchWriteTimeoutError)) throw error;
                const silence = ctx.accountContinuation
                    ? describeOAuthSignInFailure({ source: 'oauth_callback', code: 'service_unavailable' })
                    : describeHomeSilence(homeUrl);
                const presentation = {
                    ...silence,
                    ...(certificateFailure ? describeHomeCertificateFailure(certificateFailure.code) : null),
                    ...(transportFailure === 'relays_missing' ? { body: t('connect.browserHomeUnreachable') } : {}),
                };
                // Once the sign-in is saved only opening the Home failed, and there is nothing left to finish.
                await showFinalizeFailure(presentation, pendingAuthContextRef.current ? finishAgain : undefined);
            } finally {
                await closeHomeAuthenticationTransport(closeTransport);
                credentialCommitStartedRef.current = false;
                setBusy(false);
            }
        })();
        fireAndForget(promise, { tag: 'OAuthProviderReturn.finalizeAuth' });
        return promise;
    }, [auth, replaceAdmitted, router, returnHomeAuthenticationRequired]);

    const submitUsername = React.useCallback(() => {
        if (busy) return;
        const nextUsername = usernameValue.trim();
        if (!nextUsername) {
            setUsernameHint(t('friends.username.invalid'));
            return;
        }

        const directoryAttempt = accountDirectoryAttemptRef.current;
        if (directoryAttempt?.pending && (directoryAttempt.pending.mode === 'keyed' || directoryProvisioningRequired)) {
            if (directoryAttempt.controller.signal.aborted) return;
            setUsernameHint(null);
            setDirectoryUsername({ pendingKey: resolvedPending, value: nextUsername });
            return;
        }
        const ctx = pendingAuthContextRef.current;
        if (!ctx) {
            router.replace('/');
            return;
        }
        const nextCtx = { ...ctx, username: nextUsername };
        pendingAuthContextRef.current = nextCtx;
        setUsernameHint(null);

        if (nextCtx.accountMode === 'e2ee') {
            router.replace('/restore');
            return;
        }
        if (nextCtx.accountMode === 'plain') {
            finalizeAuth({ mode: 'plain' });
            return;
        }
        if (nextCtx.provisioning === 'required') {
            const decision = resolveProvisioningDecision(nextCtx.storagePolicy, nextCtx.provisioningModes);
            if (decision === 'choose') {
                setProvisioningChoice('choose');
            } else if (decision === 'unavailable') {
                fireAndForget(TokenStorage.clearPendingExternalAuth(), { tag: 'OAuthProviderReturn.provisioningModesUnavailable' });
                pendingAuthContextRef.current = null;
                setExternalFailure({
                    presentation: describeOAuthSignInFailure({ source: 'oauth_callback', code: 'service_unavailable' }),
                    iconName: oauthProviderIconName(nextCtx.providerId, nextCtx.presentation),
                    restart: '/',
                });
            } else {
                finalizeAuth({ mode: decision });
            }
            return;
        }

        finalizeAuth({ mode: nextCtx.secret ? 'e2ee' : 'plain' });
    }, [busy, directoryProvisioningRequired, finalizeAuth, resolvedPending, router, usernameValue]);

    const handleBack = React.useCallback(() => {
        safeRouterBack({ router, fallbackHref: '/' });
    }, [router]);

    /** Leaves for good: a sign-in that could still be finished is dropped, so its return address can't finish it later. */
    const leaveHomeAuthentication = React.useCallback(async (destination: Href) => {
        const ctx = pendingAuthContextRef.current;
        if (ctx) {
            ctx.controller.abort('home-oauth-cancelled');
            pendingAuthContextRef.current = null;
            await clearReturnedExternalAuth(ctx.continuationCustody);
        }
        router.replace(destination);
    }, [router]);

    const cancelHomeAuthentication = React.useCallback(async () => {
        if (credentialCommitStartedRef.current) return;
        const ctx = pendingAuthContextRef.current;
        if (!ctx) return handleBack();
        await leaveHomeAuthentication(admitInternalRouteHref(admitOpaqueInternalReturnPath(ctx.returnTo) ?? '/'));
    }, [handleBack, leaveHomeAuthentication]);

    const chooseProvisioningMode = React.useCallback(async (mode: ProvisioningMode) => {
        const directoryAttempt = accountDirectoryAttemptRef.current;
        if (directoryAttempt?.pending) {
            if (!directoryAttempt.controller.signal.aborted) setProvisioningChoice(mode);
            return;
        }
        const ctx = pendingAuthContextRef.current;
        if (!ctx) {
            router.replace('/');
            return;
        }
        pendingAuthContextRef.current = { ...ctx, chosenMode: mode };
        setProvisioningChoice(null);
        return finalizeAuth({ mode });
    }, [finalizeAuth, router]);

    const channelAppReturn = React.useMemo(() => resolvedFlow === 'connect' && resolvedProviderId
        ? readHomeChannelAppReturnParams(resolvedProviderId, resolvedChannelInstallation, resolvedChannelAppError) : null,
    [resolvedFlow, resolvedProviderId, resolvedChannelInstallation, resolvedChannelAppError]);
    const refreshAuth = useEventCallback(auth.refreshFromActiveServer);
    React.useEffect(() => {
        if (!channelAppReturn) return;
        let disposed = false;
        fireAndForget((async () => {
            const pending = await TokenStorage.getPendingExternalConnect();
            if (disposed) return;
            const bound = pending?.provider === resolvedProviderId && pending.accountId ? pending : null;
            const { accountId, serverId, serverUrl } = bound ?? {};
            const home = serverId ? getServerProfileById(serverId) : null;
            if (bound) await TokenStorage.clearPendingExternalConnect();
            if (disposed) return;
            if (home && serverId && serverUrl && accountId
                && normalizeComparableServerUrl(home.serverUrl) === normalizeComparableServerUrl(serverUrl)) {
                const arrival = await activateOAuthReturnHome(resolveServerProfileScopeId(home), refreshAuth).catch(() => 'blocked' as const);
                if (disposed) return;
                if (arrival !== 'blocked') {
                    recordHomeChannelAppReturn({ ...channelAppReturn, requestedBy: { serverId, accountId } });
                    router.replace(admitInternalRouteHref(admitOpaqueInternalReturnPath(bound?.returnTo) ?? '/settings/account'));
                    return;
                }
            }
            recordHomeChannelAppReturn('error' in channelAppReturn ? channelAppReturn
                : { pluginId: channelAppReturn.pluginId, error: 'approval_not_started' });
            router.replace(admitInternalRouteHref(homeChannelAppReturnHref(channelAppReturn.pluginId)));
        })(), { tag: 'OAuthProviderReturn.handleChannelAppReturn' });
        return () => { disposed = true; };
    }, [channelAppReturn, refreshAuth, resolvedProviderId, router]);

    React.useEffect(() => {
        if (channelAppReturn) return;
        const providerId = resolvedProviderId;
        const flow = resolvedFlow;
        const status = resolvedStatus;
        const error = resolvedError;
        const pendingFromParams = resolvedPending;
        const loginFromParams = resolvedLogin;
        const reasonFromParams = resolvedReason;
        const loginFn = auth.login;
        const credentialsFromAuth = auth.credentials;
        // Claim the live ceremony during this effect setup, before the
        // originating Settings screen's deferred unmount cleanup runs.
        // No secret leaves the process-local owner.
        const passwordEnrollmentCallbackContext =
            flow === 'auth'
                && providerId
                && (
                    resolvedPurpose === ACCOUNT_PASSWORD_ENROLLMENT_PURPOSE
                    || resolvedPurpose === null
                )
                ? readAccountPasswordEnrollmentExternalAuthCallbackContext(
                    providerId,
                )
                : null;
        let retireClaimedPasswordEnrollmentOnDispose =
            passwordEnrollmentCallbackContext !== null;

        let disposed = false;
        const controller = new AbortController();
        const isAbort = (e: unknown) => {
            if (controller.signal.aborted) return true;
            const name = (e as any)?.name;
            return typeof name === 'string' && name.toLowerCase() === 'aborterror';
        };

        const safeSetBusy = (value: boolean) => {
            if (disposed || controller.signal.aborted) return;
            setBusy(value);
        };
        const safeReplace = (path: string) => {
            if (disposed || controller.signal.aborted) return;
            router.replace(admitInternalRouteHref(path));
        };
        fireAndForget((async () => {
            if (resolvedPurpose === GITHUB_APP_MANIFEST_SETUP_PURPOSE) {
                const pendingSetup = consumePendingGitHubAppManifestSetup();
                const created = Boolean(resolvedRegistrationId) && resolvedManifestCreated === '1' && !error;
                if (created && !pendingSetup) {
                    // The Home stored the App; only this browser lacks the record of which
                    // administration tree started the setup, so it cannot open the App itself.
                    await Modal.alertAsync(
                        t('identityAdministration.githubManifestCreatedTitle'),
                        t('identityAdministration.githubManifestCreatedElsewhere'),
                    );
                    safeReplace('/settings');
                    return;
                }
                if (!pendingSetup || !resolvedRegistrationId || !created) {
                    await Modal.alertAsync(t('common.error'), managedGitHubAppFailureMessage(error ?? ''));
                    safeReplace('/settings');
                    return;
                }
                safeReplace(pendingSetup.kind === 'home'
                    ? homeAdministrationGitHubAppPath(pendingSetup.serverId, resolvedRegistrationId)
                    : teamGitHubAppPath(
                        { serverId: pendingSetup.serverId, teamId: pendingSetup.teamId },
                        resolvedRegistrationId,
                    ));
                return;
            }
            if (resolvedPurpose === GITHUB_APP_INSTALLATION_VERIFICATION_PURPOSE) {
                const pendingVerification = resolvedRegistrationId
                    ? consumePendingGitHubAppVerification(resolvedRegistrationId)
                    : null;
                const fallback = pendingVerification?.returnTo ?? '/settings';
                const verified = Boolean(resolvedRegistrationId)
                    && Boolean(resolvedInstallationId)
                    && resolvedInstallationVerified === '1'
                    && !error;
                if (verified && !pendingVerification) {
                    // The Home verified and stored the installation; only this browser lacks the
                    // record of which App page started it (another origin or browser), so it
                    // cannot open the App itself.
                    await Modal.alertAsync(
                        t('identityAdministration.githubInstallationVerifiedTitle'),
                        t('identityAdministration.githubInstallationVerifiedElsewhere'),
                    );
                } else if (!verified) {
                    await Modal.alertAsync(t('common.error'), error === 'invalid_state'
                        ? t('identityAdministration.githubVerificationReturnExpired')
                        : managedGitHubAppFailureMessage(error ?? ''));
                }
                safeReplace(fallback);
                return;
            }
            if (resolvedPurpose === IDENTITY_CONNECTION_TEST_PURPOSE) {
                const pendingTest = consumePendingIdentityProviderTest(providerId);
                const fallback = pendingTest?.returnTo ?? '/settings';
                if (!pendingTest) {
                    await Modal.alertAsync(t('common.error'), t('identityAdministration.error'));
                    safeReplace(fallback);
                    return;
                }
                if (!resolvedResultHandle || error) {
                    recordIdentityProviderTestReturn(pendingTest, {
                        kind: 'failed',
                        code: error ?? 'identity_connection_test_invalid',
                    });
                    safeReplace(fallback);
                    return;
                }
                const scope = createServerAccountScope(pendingTest.serverId, pendingTest.accountId);
                if (!scope) {
                    recordIdentityProviderTestReturn(pendingTest, {
                        kind: 'failed',
                        code: 'identity_connection_test_invalid',
                    });
                    safeReplace(fallback);
                    return;
                }
                const actionInput = {
                    owner: { kind: 'home' as const },
                    id: pendingTest.providerId,
                    resultHandle: resolvedResultHandle,
                };
                const result = await createManagedIdentityProviderClient(scope).execute(
                    'identity.providers.test.consume',
                    actionInput,
                    { signal: controller.signal },
                );
                if (result.kind === 'failed') {
                    recordIdentityProviderTestReturn(pendingTest, {
                        kind: 'failed',
                        code: result.failure.code,
                    });
                } else if (result.kind === 'approval_pending') {
                    recordIdentityProviderTestReturn(pendingTest, {
                        kind: 'approval_pending',
                        artifactId: result.artifactId,
                        actionId: 'identity.providers.test.consume',
                        scope,
                    });
                } else {
                    recordIdentityProviderTestReturn(pendingTest, {
                        kind: 'completed',
                        diagnostics: result.value.diagnostics ?? null,
                    });
                }
                safeReplace(fallback);
                return;
            }
            const callbackDirectoryEndpoint = normalizeAccountDirectoryEndpoint(resolvedEndpointUrl ?? '');
            const callbackDirectoryIdentity = normalizeAccountDirectoryIdentityParam(resolvedEndpointIdentity);
            const exactCallbackDirectoryTarget = callbackDirectoryEndpoint && callbackDirectoryIdentity
                ? { endpoint: callbackDirectoryEndpoint, serverIdentityId: callbackDirectoryIdentity }
                : null;
            const exactCallbackCustody = resolvedDirectoryReturn && exactCallbackDirectoryTarget
                ? await TokenStorage.resolvePendingAccountDirectoryAuthCustody(providerId, exactCallbackDirectoryTarget)
                : null;
            const directoryCustody = exactCallbackCustody && exactCallbackCustody.kind !== 'absent'
                ? exactCallbackCustody
                : resolvedDirectoryReturn && !exactCallbackDirectoryTarget && providerId
                    ? await TokenStorage.resolvePendingAccountDirectoryAuthCustody(providerId)
                    : resolvedDirectoryReturn
                        ? { kind: 'corrupt' as const }
                        : { kind: 'absent' as const };
            const custodyPending = directoryCustody.kind === 'matched'
                ? directoryCustody.pending
                : null;
            const directoryEndpoint = normalizeAccountDirectoryEndpoint(
                resolvedEndpointUrl ?? custodyPending?.endpoint ?? '',
            );
            const directoryIdentity = normalizeAccountDirectoryIdentityParam(
                resolvedEndpointIdentity ?? custodyPending?.serverIdentityId ?? null,
            );
            const directoryTarget = directoryEndpoint && directoryIdentity
                ? {
                    endpoint: directoryEndpoint,
                    serverIdentityId: directoryIdentity,
                }
                : null;
            // Persisted custody is authoritative for the callback family. URL
            // markers help cold-start rendering, but a redirect/intermediary
            // may omit them; the captured endpoint identity still correlates
            // the return to its dedicated Directory continuation namespace.
            let pendingDirectoryAuth: PendingAccountDirectoryAuth | null = custodyPending;
            let directoryCustodyFailure: 'ambiguous' | 'corrupt' | 'unavailable' | null =
                directoryCustody.kind === 'ambiguous'
                || directoryCustody.kind === 'corrupt'
                || directoryCustody.kind === 'unavailable'
                    ? directoryCustody.kind
                    : null;
            const isDirectoryReturn = pendingDirectoryAuth !== null
                || directoryCustodyFailure !== null;
            if (!disposed && !controller.signal.aborted) {
                setPersistedAccountDirectoryReturn(isDirectoryReturn && !resolvedDirectoryReturn);
            }

            if (isDirectoryReturn) {
                const directoryReturnTo =
                    normalizeInternalReturnPath(pendingDirectoryAuth?.returnTo)
                    ?? '/settings/account';
                const directoryProvider = providerId
                    ? getAuthProvider(providerId)
                    : null;
                const providerPresentation = describeOAuthProvider(providerId, pendingDirectoryAuth?.presentation);
                accountDirectoryAttemptRef.current = {
                    controller,
                    target: directoryTarget,
                    pending: pendingDirectoryAuth,
                    returnTo: directoryReturnTo,
                };
                credentialCommitStartedRef.current = false;
                const safeSetDirectoryJourney = (
                    state: AccountDirectoryCallbackState,
                ) => {
                    if (disposed || controller.signal.aborted) return;
                    setAccountDirectoryJourney(state);
                };
                const setDirectoryStage = (stage: AccountDirectoryCallbackStage) => {
                    safeSetDirectoryJourney({
                        kind: 'progress',
                        stage,
                        ...providerPresentation,
                        endpointUrl: directoryEndpoint ?? resolvedEndpointUrl ?? '',
                    });
                };
                setDirectoryStage('signing_in');
                safeSetBusy(true);
                try {
                    if (directoryCustodyFailure) {
                        safeSetDirectoryJourney({
                            kind: 'error',
                            failure: { source: 'oauth_callback', code: 'credential_storage_failed' },
                            ...providerPresentation,
                            endpointUrl: directoryEndpoint ?? resolvedEndpointUrl ?? '',
                        });
                        return;
                    }
                    if (error) {
                        if (directoryTarget && pendingDirectoryAuth) {
                            await TokenStorage
                                .clearPendingAccountDirectoryAuth(directoryTarget, {
                                    expected: pendingDirectoryAuth,
                                })
                                .catch(() => false);
                        }
                        const failure = classifyOAuthProviderRejection(error);
                        if (failure === 'cancelled') {
                            publishCancelledSignIn(providerPresentation.badgeIconName ?? 'sign-in', 'provider');
                            safeReplace(pendingDirectoryAuth?.accountEntryReturnTo ?? directoryReturnTo);
                            return;
                        }
                        safeSetDirectoryJourney({
                            kind: 'error',
                            failure,
                            ...providerPresentation,
                            endpointUrl: directoryEndpoint ?? resolvedEndpointUrl ?? '',
                        });
                        return;
                    }

                    if (
                        !providerId
                        || !directoryProvider
                    ) {
                        if (directoryTarget && pendingDirectoryAuth) {
                            await TokenStorage
                                .clearPendingAccountDirectoryAuth(directoryTarget, {
                                    expected: pendingDirectoryAuth,
                                })
                                .catch(() => false);
                        }
                        safeSetDirectoryJourney({
                            kind: 'error',
                            failure: { source: 'oauth_callback', code: 'invalid_request' },
                            ...providerPresentation,
                            endpointUrl: directoryEndpoint ?? resolvedEndpointUrl ?? '',
                        });
                        return;
                    }

                    const username = directoryUsername?.pendingKey === resolvedPending ? directoryUsername.value : undefined;
                    const acceptsUsername = pendingDirectoryAuth?.mode === 'keyed' || directoryProvisioningRequired;
                    if (acceptsUsername && status === 'username_required' && username === undefined) {
                        if (disposed || controller.signal.aborted) return;
                        setUsernameHint(reasonFromParams === 'invalid_login' ? t('friends.username.invalid') : t('friends.username.taken'));
                        setUsernameValue(loginFromParams ?? '');
                        return;
                    }

                    const provisioningMode = directoryProvisioningRequired
                        ? chosenDirectoryProvisioningMode ?? resolveProvisioningDecision(resolvedStoragePolicy, resolvedProvisioningModes)
                        : undefined;
                    if (provisioningMode === 'choose') {
                        if (!disposed && !controller.signal.aborted) setProvisioningChoice('choose');
                        return;
                    }
                    if (provisioningMode === 'unavailable') {
                        safeSetDirectoryJourney({
                            kind: 'error',
                            failure: { source: 'oauth_callback', code: 'service_unavailable' },
                            ...providerPresentation,
                            endpointUrl: directoryEndpoint ?? resolvedEndpointUrl ?? '',
                        });
                        return;
                    }

                    const result = await accountDirectoryAuthClient.exchangeOAuth({
                        providerId,
                        purpose: resolvedPurpose ?? pendingDirectoryAuth?.purpose ?? null,
                        credentialTarget: resolvedCredentialTarget
                            ?? pendingDirectoryAuth?.credentialTarget
                            ?? null,
                        endpointUrl: resolvedEndpointUrl ?? pendingDirectoryAuth?.endpoint ?? null,
                        serverIdentityId: resolvedEndpointIdentity
                            ?? pendingDirectoryAuth?.serverIdentityId
                            ?? null,
                        canonicalServerUrl: resolvedCanonicalServerUrl
                            ?? pendingDirectoryAuth?.canonicalServerUrl
                            ?? null,
                        pendingKey: resolvedPending,
                        mode: resolvedMode,
                        pending: pendingDirectoryAuth,
                        username,
                        provisioningMode,
                        ...(directoryTermsAccepted ? { termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } } : {}),
                        onCredentialCommitStarted: () => {
                            credentialCommitStartedRef.current = true;
                            setDirectoryStage('signing_in');
                        },
                        signal: controller.signal,
                    });
                    if (controller.signal.aborted && (
                        result.kind !== 'cancelled' || !result.accountCredentialCommitted
                    )) return;
                    if (result.kind === 'authenticated') {
                        resolvePostAuthLanding({ replace: replaceAdmitted, continuation: admitInternalRouteHref(result.destination) });
                        return;
                    }
                    if (result.kind === 'cancelled') {
                        if (result.accountCredentialCommitted && pendingDirectoryAuth) {
                            const destination = createAccountServiceReturn(pendingDirectoryAuth);
                            if (destination) router.replace(admitInternalRouteHref(destination));
                        }
                        return;
                    }
                    if (result.kind === 'failed' && result.code === 'terms_acceptance_required') {
                        setDirectoryTermsRequired(true);
                        return;
                    }

                    if (
                        result.kind === 'failed' && result.code === 'keyed-authentication-required'
                        && !directoryProvisioningRequired
                        && pendingDirectoryAuth?.mode === 'keyless'
                        && directoryEndpoint
                        && directoryIdentity
                        && pendingDirectoryAuth.returnTo
                    ) {
                        let keyedStart: Awaited<ReturnType<typeof accountDirectoryAuthClient.startOAuth>> | null = null;
                        try {
                            keyedStart = await accountDirectoryAuthClient.startOAuth({
                                endpointUrl: directoryEndpoint,
                                endpointServerIdentityId: directoryIdentity,
                                canonicalServerUrl: pendingDirectoryAuth.canonicalServerUrl,
                                providerId,
                                presentation: pendingDirectoryAuth.presentation,
                                mode: 'keyed',
                                entryIntent: pendingDirectoryAuth.entryIntent,
                                returnTo: pendingDirectoryAuth.returnTo,
                                accountEntryReturnTo: pendingDirectoryAuth.accountEntryReturnTo,
                                ...(pendingDirectoryAuth.linkHomeServerIdentityId ? { linkHomeServerIdentityId: pendingDirectoryAuth.linkHomeServerIdentityId } : {}),
                                ...(pendingDirectoryAuth.explicitHomeServerIdentityId ? { explicitHomeServerIdentityId: pendingDirectoryAuth.explicitHomeServerIdentityId } : {}),
                                signal: controller.signal,
                            });
                            if (!isSafeExternalAuthUrl(keyedStart.url)) {
                                throw new Error('Invalid keyed Account Service OAuth URL');
                            }
                            const keyedPending = keyedStart.pending;
                            const handoff = await openExternalAuthenticationUrl(keyedStart.url, keyedPending.desktopAttemptId);
                            if (handoff === 'system_browser') {
                                safeSetDirectoryJourney({
                                    kind: 'browser_wait',
                                    returnTo: keyedPending.accountEntryReturnTo ?? directoryReturnTo,
                                    wait: {
                                        ...providerPresentation,
                                        destination: { kind: 'find_homes' },
                                        cancel: () => cancelAccountServiceOAuth(keyedPending),
                                    },
                                });
                            }
                            return;
                        } catch {
                            if (keyedStart) {
                                await cancelAccountServiceOAuth(keyedStart.pending);
                            }
                            safeSetDirectoryJourney({
                                kind: 'error',
                                failure: { source: 'oauth_callback', code: 'token_exchange_failed' },
                                ...providerPresentation,
                                endpointUrl: directoryEndpoint,
                            });
                            return;
                        }
                    }

                    if (acceptsUsername && result.kind === 'failed'
                        && (result.code === 'username-required' || result.code === 'invalid-username' || result.code === 'username-taken')) {
                        setUsernameHint(mapFinalizeErrorToMessage(result.code));
                        return;
                    }

                    // A failed or tampered continuation is single-use from the
                    // client perspective. Never clear replacement custody that
                    // a newer OAuth start already installed for the same target.
                    if (directoryTarget && pendingDirectoryAuth
                        && (result.kind === 'relink_required' || !result.retryable)) {
                        await TokenStorage
                            .clearPendingAccountDirectoryAuth(directoryTarget, {
                                expected: pendingDirectoryAuth,
                            })
                            .catch(() => false);
                    }
                    safeSetDirectoryJourney({
                        kind: 'error',
                        failure: result.kind === 'relink_required'
                            ? { source: 'oauth_callback', code: 'directory_link_conflict' }
                            : classifyAccountServiceOAuthCallbackFailure(result.code),
                        ...(result.kind === 'failed' && result.code === 'token-exchange-failed' && !result.retryable
                            ? { returnToEntry: true as const } : {}),
                        ...providerPresentation,
                        endpointUrl: directoryEndpoint ?? resolvedEndpointUrl ?? '',
                    });
                } finally {
                    safeSetBusy(false);
                }
                return;
            }

            const pendingAuthStateForFlow =
                flow === 'auth'
                    ? await TokenStorage
                        .readPendingExternalAuthContinuationState()
                    : null;
            const hasStoredFirstKeyContinuation = Boolean(
                pendingAuthStateForFlow?.value
                    ?.accountEncryptionFirstKey,
            );
            const hasProcessLocalPasswordEnrollmentContinuation =
                passwordEnrollmentCallbackContext !== null;
            const clearPendingPasswordEnrollmentAuth = async () => {
                clearAccountPasswordEnrollmentExternalAuthCustody();
            };
            const isFirstKeyReturn =
                resolvedPurpose
                    === ACCOUNT_ENCRYPTION_FIRST_KEY_PURPOSE
                || hasStoredFirstKeyContinuation;
            const isPasswordEnrollmentReturn =
                resolvedPurpose === ACCOUNT_PASSWORD_ENROLLMENT_PURPOSE
                || hasProcessLocalPasswordEnrollmentContinuation;

            if (!providerId) {
                if (isFirstKeyReturn || isPasswordEnrollmentReturn) {
                    if (isPasswordEnrollmentReturn) {
                        await clearPendingPasswordEnrollmentAuth();
                    } else {
                        await TokenStorage.clearPendingExternalAuth();
                    }
                    await Modal.alert(
                        t('common.error'),
                        t('errors.oauthInitializationFailed'),
                    );
                }
                safeReplace(isPasswordEnrollmentReturn ? '/settings/account/security' : '/');
                return;
            }

            // A fresh load holds no Home projection. The start's own custody carries
            // the Home-projected presentation, so a dynamic provider keeps its name
            // (teams-lane-03/01 §10.2) instead of being re-derived from its id.
            const pendingConnect = flow === 'auth'
                ? null
                : await TokenStorage.getPendingExternalConnect();
            const boundConnect = pendingConnect?.provider === providerId ? pendingConnect : null;
            const connectReturnTo = admitOpaqueInternalReturnPath(boundConnect?.returnTo) ?? '/settings/account';
            const startCustody = flow === 'auth'
                ? pendingAuthStateForFlow?.serverMismatch ? null : pendingAuthStateForFlow?.value
                : boundConnect;
            const boundPresentation = startCustody?.provider === providerId ? startCustody.presentation : undefined;
            const provider = getAuthProvider(providerId, boundPresentation);
            const iconName = oauthProviderIconName(providerId, boundPresentation);
            const showInvalidSignIn = (restart: string) => {
                if (disposed || controller.signal.aborted) return;
                setExternalFailure({
                    presentation: describeOAuthSignInFailure(invalidSignIn),
                    iconName,
                    restart: admitInternalRouteHref(restart),
                });
            };
            if (!provider) {
                if (isFirstKeyReturn || isPasswordEnrollmentReturn) {
                    if (isPasswordEnrollmentReturn) {
                        await clearPendingPasswordEnrollmentAuth();
                    } else {
                        await TokenStorage.clearPendingExternalAuth();
                    }
                } else if (flow === 'auth') {
                    showInvalidSignIn('/');
                    return;
                }
                await Modal.alert(t('common.error'), t('errors.oauthInitializationFailed'));
                safeReplace(isPasswordEnrollmentReturn ? '/settings/account/security' : '/');
                return;
            }

            if (error) {
                const failure = classifyOAuthProviderRejection(error);
                if (failure === 'cancelled') {
                    publishCancelledSignIn(iconName, 'provider');
                } else if (flow !== 'auth') {
                    if (error === 'oauth_not_configured') {
                        await Modal.alert(t('common.error'), t('friends.providerGate.notConfigured', { provider: provider.displayName ?? providerId }));
                    } else if (error === 'invalid_state') {
                        await Modal.alert(t('common.error'), t('errors.oauthStateMismatch'));
                    } else {
                        const { title, body } = describeAccountServiceFailure(failure);
                        await Modal.alert(title, body);
                    }
                }
                let passwordEnrollmentReturnTo = '/settings/account/security';
                let authenticationReturnTo: Href = '/';
                let homeRetry: HomeOAuthRetry | undefined;
                let teamRefusal: typeof teamFailure = null;
                if (flow !== 'auth') {
                    await TokenStorage.clearPendingExternalConnect();
                } else if (isPasswordEnrollmentReturn) {
                    const target = passwordEnrollmentCallbackContext?.target;
                    const serverUrl = target?.serverUrl ?? '';
                    const serverId = target?.serverId ?? '';
                    const currentCredentials = serverUrl && serverId
                        ? await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId }).catch(() => null)
                        : null;
                    if (serverUrl && serverId) {
                        const cancelled = await cancelAccountPasswordEnrollmentExternalAuth({
                            provider: providerId,
                            currentCredentials,
                            target: { serverUrl, serverId },
                        });
                        passwordEnrollmentReturnTo = cancelled.returnTo;
                    } else {
                        await clearPendingPasswordEnrollmentAuth();
                    }
                } else if (isFirstKeyReturn) {
                    await TokenStorage.clearPendingExternalAuth();
                } else {
                    const pendingAuth = pendingAuthStateForFlow?.value;
                    if (!pendingAuthStateForFlow?.serverMismatch && pendingAuth?.provider === providerId) {
                        if (pendingAuth.teamContinuation) {
                            const teamReturnTo = teamSignInReturnPath({
                                teamId: pendingAuth.teamContinuation.destination.teamId,
                                carrier: pendingAuth.teamContinuation.homeServerIdentityId,
                                returnTo: pendingAuth.teamContinuation.returnTo,
                            });
                            authenticationReturnTo = admitInternalRouteHref(teamReturnTo);
                            if (isTeamAuthenticationFailureCode(error)) teamRefusal = { code: error, returnTo: teamReturnTo };
                        } else if (!pendingAuth.accountContinuation && pendingAuth.serverId && pendingAuth.intent !== 'signup') {
                            const home = getServerProfileById(pendingAuth.serverId);
                            if (home) {
                                const retry = { profileRef: home.id, providerId,
                                    returnTo: admitOpaqueInternalReturnPath(pendingAuth.returnTo) ?? '/' };
                                // Welcome already offers every way in to the Home it shows, so a person who only cancelled goes back there.
                                const startedOnWelcome = failure === 'cancelled' && /^\/(?:\?|$)/.test(retry.returnTo)
                                    && !auth.credentials && getServerProfileById(getActiveServerSnapshot().serverId)?.id === home.id;
                                if (startedOnWelcome) authenticationReturnTo = admitInternalRouteHref(retry.returnTo);
                                else authenticationReturnTo = buildHomeRecoveryHref(retry);
                                if (failure !== 'cancelled') homeRetry = retry;
                            }
                        }
                        await clearReturnedExternalAuth(pendingAuth);
                    }
                }
                let restart: Href = '/settings/account';
                if (flow === 'auth' && !isFirstKeyReturn && !isPasswordEnrollmentReturn) {
                    restart = authenticationReturnTo;
                } else if (isPasswordEnrollmentReturn) {
                    restart = admitInternalRouteHref(passwordEnrollmentReturnTo);
                } else if (flow !== 'auth') {
                    restart = admitInternalRouteHref(connectReturnTo);
                }
                if (disposed || controller.signal.aborted) return;
                if (failure === 'cancelled' || flow !== 'auth') router.replace(restart);
                else if (teamRefusal) setTeamFailure(teamRefusal);
                else setExternalFailure({ presentation: describeOAuthSignInFailure(failure), iconName, restart, retry: homeRetry });
                return;
            }

            if (flow === 'auth') {
                const pending = pendingFromParams;
                if (
                    hasProcessLocalPasswordEnrollmentContinuation
                    && resolvedPurpose
                        !== ACCOUNT_PASSWORD_ENROLLMENT_PURPOSE
                ) {
                    await clearPendingPasswordEnrollmentAuth();
                    await Modal.alert(
                        t('common.error'),
                        t('errors.oauthStateMismatch'),
                    );
                    safeReplace('/settings/account/security');
                    return;
                }
                if (resolvedPurpose === ACCOUNT_PASSWORD_ENROLLMENT_PURPOSE) {
                    const target = passwordEnrollmentCallbackContext?.target;
                    const serverUrl = target?.serverUrl ?? '';
                    const serverId = target?.serverId ?? '';
                    const currentCredentials = serverUrl && serverId
                        ? await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId }).catch(() => null)
                        : null;
                    if (!currentCredentials || !serverUrl || !serverId) {
                        await clearPendingPasswordEnrollmentAuth();
                        await Modal.alert(t('common.error'), t('errors.oauthInitializationFailed'));
                        safeReplace('/settings/account/security');
                        return;
                    }
                    try {
                        safeSetBusy(true);
                        const resumed = await resumeAccountPasswordEnrollmentExternalAuth({
                            provider: providerId,
                            pending,
                            currentCredentials,
                            target: { serverUrl, serverId },
                        });
                        // The Settings route now owns the same-process handoff
                        // and consumes it exactly once. Every earlier route
                        // disposal must retire the claimed ceremony instead.
                        retireClaimedPasswordEnrollmentOnDispose = false;
                        safeReplace(resumed.returnTo);
                    } catch (callbackError) {
                        await Modal.alert(t('common.error'), t('errors.oauthStateMismatch'));
                        clearAccountPasswordEnrollmentExternalAuthCustody();
                        safeReplace('/settings/account/security');
                    } finally {
                        safeSetBusy(false);
                    }
                    return;
                }
                if (
                    resolvedPurpose
                    === ACCOUNT_ENCRYPTION_FIRST_KEY_PURPOSE
                ) {
                    const firstKeyState =
                        pendingAuthStateForFlow?.value;
                    const firstKeyServerUrl =
                        typeof firstKeyState?.serverUrl === 'string'
                            ? firstKeyState.serverUrl.trim()
                            : '';
                    const firstKeyServerId =
                        typeof firstKeyState?.serverId === 'string'
                            ? firstKeyState.serverId.trim()
                            : '';
                    const currentCredentials =
                        firstKeyServerUrl && firstKeyServerId
                            ? await TokenStorage.getCredentialsForServerUrl(
                                firstKeyServerUrl,
                                { serverId: firstKeyServerId },
                            ).catch(() => null)
                            : credentialsFromAuth
                                ?? await TokenStorage.getCredentials()
                                    .catch(() => null);
                    if (!currentCredentials) {
                        await TokenStorage.clearPendingExternalAuth();
                        await Modal.alert(
                            t('common.error'),
                            t('errors.oauthInitializationFailed'),
                        );
                        safeReplace('/settings/account');
                        return;
                    }
                    try {
                        safeSetBusy(true);
                        const resumed =
                            await resumeAccountEncryptionFirstKeyExternalAuth({
                                provider: providerId,
                                pending,
                                currentCredentials,
                                ...(firstKeyServerUrl && firstKeyServerId
                                    ? {
                                        target: {
                                            serverUrl: firstKeyServerUrl,
                                            serverId: firstKeyServerId,
                                        },
                                    }
                                    : {}),
                                persistCredentials: auth.loginWithCredentials,
                                signal: controller.signal,
                                confirmFinishedRunHistory: async retained => {
                                    if (disposed || controller.signal.aborted) return false;
                                    const { confirmFirstKeyEncryptionRetry } = await import('@/components/settings/account/useCloudComputersBeforeEncryption');
                                    if (disposed || controller.signal.aborted) return false;
                                    return confirmFirstKeyEncryptionRetry(retained, firstKeyServerId ?? null, controller.signal);
                                },
                            });
                        if (disposed || controller.signal.aborted) return;
                        if (resumed.authorizationUrl) {
                            await openAccountEncryptionFirstKeyExternalAuthUrl(resumed.authorizationUrl);
                            return;
                        }
                        if (!disposed && !controller.signal.aborted && resumed.sharedReadersAwaitingEncryption) {
                            presentSharedReadersEncryptionNotice();
                        }
                        safeReplace(resumed.returnTo);
                    } catch (error) {
                        await Modal.alert(
                            t('common.error'),
                            error instanceof HappyError && error.code === 'migration_too_large'
                                ? error.message : t('errors.oauthStateMismatch'),
                        );
                        if (
                            !(error instanceof HappyError)
                            || error.code
                                !==
                                'first-key-pending-custody-failed'
                        ) {
                            safeReplace('/settings/account');
                        }
                    } finally {
                        safeSetBusy(false);
                    }
                    return;
                }
                if (hasStoredFirstKeyContinuation) {
                    await TokenStorage.clearPendingExternalAuth();
                    await Modal.alert(
                        t('common.error'),
                        t('errors.oauthStateMismatch'),
                    );
                    safeReplace('/settings/account');
                    return;
                }
                const pendingAuthState =
                    pendingAuthStateForFlow!;
                const state = pendingAuthState.value;
                const secret = typeof state?.secret === 'string' ? state.secret : null;
                const proof = typeof state?.proof === 'string' ? state.proof : null;
                const serverUrlMismatch =
                    pendingAuthState.serverMismatch;
                const teamAdmissionReferenceMismatch = state?.teamContinuation !== undefined
                    && resolvedAdmissionReference !== state.teamContinuation.admissionReference;

                if (!pending || !state || state.provider !== providerId || (!proof && !secret) || serverUrlMismatch || teamAdmissionReferenceMismatch) {
                    if (serverUrlMismatch || teamAdmissionReferenceMismatch) {
                        const mismatchRecoveryPath = teamAdmissionReferenceMismatch && state?.teamContinuation
                            ? teamSignInReturnPath({
                                teamId: state.teamContinuation.destination.teamId,
                                carrier: state.teamContinuation.homeServerIdentityId,
                                returnTo: state.teamContinuation.returnTo,
                            })
                            : '/';
                        await TokenStorage.clearPendingExternalAuth();
                        showInvalidSignIn(mismatchRecoveryPath);
                        return;
                    }
                    // In dev (React strict-mode) or certain hydration paths, this screen can mount more than once.
                    // If another instance already completed the flow, pending state may have been cleared even
                    // though the user is now logged in. Avoid showing a false-negative OAuth error in that case.
                    const existingCredentials = await TokenStorage.getCredentials().catch(() => null);
                    if (existingCredentials?.token) {
                        safeReplace('/');
                        return;
                    }
                    showInvalidSignIn('/');
                    return;
                }
                // The continuation stores the Home's *portable* identity. That is
                // the Team entry page's `target` carrier, not its device-local
                // `serverId` convenience: passing it as `serverId` resolved it
                // through the local profile-id namespace, which can match an
                // unrelated profile and cannot report an ambiguous Home. Build the
                // URL through the one Team sign-in return owner.
                const returnTo = state.teamContinuation
                    ? teamSignInReturnPath({
                        teamId: state.teamContinuation.destination.teamId,
                        carrier: state.teamContinuation.homeServerIdentityId,
                        returnTo: state.teamContinuation.returnTo,
                    })
                    : state.returnTo ?? '/';

                try {
                    const login = loginFromParams;
                    pendingAuthContextRef.current = {
                        providerId,
                        providerName: provider.displayName ?? providerId,
                        ...(state.presentation ? { presentation: state.presentation } : {}),
                        pending,
                        proof,
                        secret,
                        intent: (state.intent as any) ?? null,
                        ...(state.accountContinuation ? { accountContinuation: state.accountContinuation } : {}),
                        ...(state.teamContinuation ? { teamContinuation: state.teamContinuation } : {}),
                        controller,
                        continuationCustody: state,
                        returnTo,
                        serverUrl: state.serverUrl,
                        serverId: state.serverId,
                        storagePolicy: resolvedStoragePolicy,
                        provisioning: resolvedProvisioning,
                        provisioningModes: resolvedProvisioningModes,
                        accountMode: resolvedAccountMode,
                        username: null,
                        chosenMode: null,
                    };

                    if (status === 'username_required') {
                        const reason = reasonFromParams;
                        const initialHint = reason === 'invalid_login' ? t('friends.username.invalid') : t('friends.username.taken');
                        setUsernameHint(initialHint);
                        setUsernameValue(login || '');
                        return;
                    }

                    // The Home finishes a Team's company sign-in (and takes over the person's Groups) before it answers
                    // that they continue with their own key.
                    if (resolvedAccountMode === 'plain' || (resolvedAccountMode === 'e2ee' && state.teamContinuation && proof)) {
                        finalizeAuth({ mode: 'plain' });
                        return;
                    }

                    if (resolvedAccountMode === 'e2ee') {
                        if (await returnHomeAuthenticationRequired(pendingAuthContextRef.current)) return;
                        safeReplace(buildRestoreRedirectUrl({ providerId, presentation: state.presentation, returnTo }));
                        return;
                    }

                    if (resolvedProvisioning === 'required') {
                        const decision = resolveProvisioningDecision(resolvedStoragePolicy, resolvedProvisioningModes);
                        if (decision === 'choose') {
                            setProvisioningChoice('choose');
                        } else if (decision === 'unavailable') {
                            await TokenStorage.clearPendingExternalAuth({
                                serverUrl: state.serverUrl, serverId: state.serverId, removeExact: state,
                            });
                            pendingAuthContextRef.current = null;
                            showInvalidSignIn(state.teamContinuation ? returnTo : '/');
                        } else {
                            finalizeAuth({ mode: decision });
                        }
                        return;
                    }

                    const fallbackKeyless = (resolvedMode ?? '').toString().trim().toLowerCase() === 'keyless';
                    if (fallbackKeyless && proof) {
                        finalizeAuth({ mode: 'plain' });
                        return;
                    }

                    finalizeAuth({ mode: secret ? 'e2ee' : 'plain' });
                    return;
                } catch (e) {
                    if (isAbort(e)) return;
                    throw e;
                } finally {
                    safeSetBusy(false);
                }
            }

            // connect flow (default)
            // The continuation names the exact Home whose credential started the
            // connect. Finalize, cancel and the replacement credential all belong
            // to that Home, whichever Home is focused now (TA-R14/TA-R16).
            const connectTarget = boundConnect?.serverUrl && boundConnect.serverId
                ? { serverUrl: boundConnect.serverUrl, serverId: boundConnect.serverId }
                : null;
            const credentials = connectTarget
                ? await TokenStorage.getCredentialsForServerUrl(
                    connectTarget.serverUrl,
                    { serverId: connectTarget.serverId },
                ).catch(() => null)
                : credentialsFromAuth;
            const withConnectRequestContext = async <T,>(
                run: (context?: HomeOAuthRequestContext) => Promise<T>,
            ): Promise<T> => {
                if (!connectTarget) return await run();
                const profile = getServerProfileById(connectTarget.serverId);
                return await withHomeOAuthTransport({
                    serverIdentityId: profile?.serverIdentityId ?? connectTarget.serverId,
                    canonicalServerUrl: connectTarget.serverUrl,
                }, { signal: controller.signal }, (transport) =>
                    run(createHomeOAuthRequestContext(connectTarget, transport, controller.signal) ?? undefined));
            };
            const finalizeConnectNavigation = async () => {
                await TokenStorage.clearPendingExternalConnect();
                safeReplace(connectReturnTo);
            };
            const finalizeConnectAndAdoptCredential = async (input: Readonly<{
                pending: string;
                username: string;
            }>): Promise<boolean> => {
                if (!credentials) return false;
                const replacement = await withConnectRequestContext((context) => provider.finalizeConnect(credentials, input, context));
                if (!replacement.token) return true;
                const adopted = { ...credentials, token: replacement.token };
                const lifecycle = await auth.loginWithCredentials(adopted, {
                    ...(connectTarget ? { target: connectTarget } : {}),
                    expectedCredentials: credentials,
                });
                return lifecycle.kind === 'completed';
            };
            const alertConnectFailure = async (error: unknown): Promise<void> => {
                const homeUrl = connectTarget?.serverUrl ?? getActiveServerSnapshot().serverUrl;
                if (isHomeIdentityMismatch(error)) {
                    await Modal.alert(t('common.error'), t('errors.homeIdentityMismatch', { home: resolveHomeDisplayAddressForUrl(homeUrl) }));
                } else if (error instanceof HappyError) {
                    await Modal.alert(t('common.error'), mapFinalizeErrorToMessage(error.message));
                } else {
                    const { title, body } = describeSignInError(error, homeUrl);
                    await Modal.alert(title, body);
                }
            };
            const presentTeamConnectFailure = async (error: unknown): Promise<boolean> => {
                if (!(error instanceof HappyError) || !isTeamAuthenticationFailureCode(error.message)) return false;
                await TokenStorage.clearPendingExternalConnect();
                setTeamFailure({ code: error.message, returnTo: connectReturnTo });
                return true;
            };
            if (status === 'connected') {
                const pending = paramString(params, 'pending');
                const username = resolvedConnectUsername;
                // Released Homes completed the identity mutation in the callback and
                // returned no pending handle. Preserve that predecessor completion.
                if (!pending) {
                    await finalizeConnectNavigation();
                    return;
                }
                if (!username || !credentials) {
                    await Modal.alert(t('common.error'), t('errors.oauthStateMismatch'));
                    await finalizeConnectNavigation();
                    return;
                }
                try {
                    safeSetBusy(true);
                    if (!await finalizeConnectAndAdoptCredential({ pending, username })) return;
                } catch (e) {
                    if (await presentTeamConnectFailure(e)) return;
                    await alertConnectFailure(e);
                } finally {
                    safeSetBusy(false);
                }
                await finalizeConnectNavigation();
                return;
            }

            if (status !== 'username_required') {
                await finalizeConnectNavigation();
                return;
            }

            const pending = paramString(params, 'pending') ?? '';
            const login = paramString(params, 'login') ?? '';
            const reason = paramString(params, 'reason');
            if (!credentials || !pending) {
                await Modal.alert(t('common.error'), t('friends.username.required'));
                await finalizeConnectNavigation();
                return;
            }

            let hint = reason === 'invalid_login' ? t('friends.username.invalid') : t('friends.username.taken');
            let defaultValue = login || undefined;

            while (true) {
                const next = await Modal.prompt(
                        t('profile.username'),
                        hint,
                        {
                            placeholder: t('profile.username'),
                            defaultValue,
                            confirmText: t('common.save'),
                            cancelText: t('common.cancel'),
                    },
                );

                if (next == null) {
                    try {
                        await withConnectRequestContext((context) => provider.cancelConnectPending(credentials, pending, context));
                    } catch (error) {
                        // The person cancelled and nothing was connected, whether or not the Home could clear its own note of it.
                        if (isHomeIdentityMismatch(error)) await alertConnectFailure(error);
                        else publishCancelledSignIn(iconName, 'person');
                    } finally {
                        await finalizeConnectNavigation();
                    }
                    return;
                }

                try {
                    safeSetBusy(true);
                    if (!await finalizeConnectAndAdoptCredential({ pending, username: next })) return;
                    await finalizeConnectNavigation();
                    return;
                } catch (e) {
                    if (await presentTeamConnectFailure(e)) return;
                    if (e instanceof HappyError) {
                        if (e.message === 'username-taken') {
                            hint = t('friends.username.taken');
                            defaultValue = next;
                            continue;
                        }
                        if (e.message === 'invalid-username') {
                            hint = t('friends.username.invalid');
                            defaultValue = next;
                            continue;
                        }
                        if (e.message === 'invalid-pending') {
                            await Modal.alert(t('common.error'), t('errors.oauthStateMismatch'));
                            await finalizeConnectNavigation();
                            return;
                        }
                        await alertConnectFailure(e);
                        await finalizeConnectNavigation();
                        return;
                    }

                    await alertConnectFailure(e);
                    await finalizeConnectNavigation();
                    return;
                } finally {
                    safeSetBusy(false);
                }
            }
        })(), { tag: 'OAuthProviderReturn.handleRedirect' });

        return () => {
            disposed = true;
            controller.abort('oauth-return-disposed');
            if (retireClaimedPasswordEnrollmentOnDispose) {
                clearAccountPasswordEnrollmentExternalAuthCustody();
            }
        };
	    // Keep deps primitive so we don't dispose mid-flight due to param identity changes.
	    }, [
        replaceAdmitted,
        router,
        resolvedProviderId,
        resolvedFlow,
        resolvedStatus,
        resolvedError,
        resolvedPending,
        resolvedLogin,
        resolvedReason,
        resolvedAdmissionReference,
        resolvedConnectUsername,
        resolvedPurpose,
        resolvedResultHandle,
        resolvedCredentialTarget,
        channelAppReturn,
        resolvedEndpointUrl,
        resolvedEndpointIdentity,
        resolvedCanonicalServerUrl,
        resolvedDirectoryReturn,
        resolvedMode,
        resolvedProvisioning,
        resolvedProvisioningModes,
        resolvedStoragePolicy,
        directoryProvisioningRequired,
        chosenDirectoryProvisioningMode,
        directoryTermsAccepted,
        directoryUsername,
        auth.login,
        auth.loginWithCredentials,
        resolvedFlow === 'auth' ? '' : homeAccountCredentialScope(
            getActiveServerSnapshot().serverId,
            auth.credentials?.token,
        )?.accountId ?? '',
    ]);

    const cancelAccountDirectoryJourney = React.useCallback(async () => {
        if (credentialCommitStartedRef.current) return;
        const attempt = accountDirectoryAttemptRef.current;
        attempt?.controller.abort('account-service-oauth-cancelled');
        const fallbackEndpoint = normalizeAccountDirectoryEndpoint(
            resolvedEndpointUrl ?? '',
        );
        const fallbackIdentity = normalizeAccountDirectoryIdentityParam(
            resolvedEndpointIdentity,
        );
        const target = attempt?.target ?? (fallbackEndpoint && fallbackIdentity
            ? {
                endpoint: fallbackEndpoint,
                serverIdentityId: fallbackIdentity,
            }
            : null);
        if (target && attempt?.pending) {
            await TokenStorage
                .clearPendingAccountDirectoryAuth(target, { expected: attempt.pending })
                .catch(() => false);
        }
        accountDirectoryAttemptRef.current = null;
        credentialCommitStartedRef.current = false;
        router.replace(admitInternalRouteHref(attempt?.pending?.accountEntryReturnTo ?? attempt?.returnTo ?? '/settings/account'));
    }, [resolvedEndpointIdentity, resolvedEndpointUrl, router]);

    const recoverAccountDirectoryJourney = React.useCallback(async () => {
        const attempt = accountDirectoryAttemptRef.current;
        if (busy || attempt?.controller.signal.aborted) return;
        const pending = attempt?.pending;
        if (attempt && pending) {
            const signal = attempt.controller.signal;
            setBusy(true);
            try {
                const { transport, close } = await acquireAccountServiceAuthTransport({ ...pending, signal });
                try {
                    const discovery = await accountDirectoryAuthClient.discoverAuthenticationMethods({
                        endpointUrl: pending.endpoint, expectedServerIdentityId: pending.serverIdentityId, ...transport, signal,
                    });
                    if (discovery.kind === 'supported_account_service') {
                        const method = discovery.authenticationActions.find(({ execution }) => execution.kind === 'oauth'
                            && execution.providerId === pending.provider && (!pending.mode || execution.mode === pending.mode));
                        if (method?.execution.kind === 'oauth') {
                            const result = await launchAccountServiceOAuthAuthentication({
                                authority: createVerifiedAccountServiceAuthority(discovery), execution: method.execution,
                                presentation: method.method.presentation,
                                intent: pending.entryIntent, returnTo: attempt.returnTo,
                                accountEntryReturnTo: pending.accountEntryReturnTo, transport, signal,
                                onBrowserHandoff: (handoff) => setAccountDirectoryJourney({
                                    kind: 'browser_wait',
                                    returnTo: pending.accountEntryReturnTo ?? attempt.returnTo,
                                    wait: { ...handoff, destination: { kind: 'find_homes' } },
                                }),
                            });
                            if (result.kind !== 'failed') return;
                        }
                    }
                } finally { await closeHomeAuthenticationTransport(close); }
            } catch {
                // The service entry offers recovery if the original provider is unavailable.
            } finally { if (!signal.aborted) setBusy(false); }
            if (signal.aborted) return;
        }
        accountDirectoryAttemptRef.current = null;
        credentialCommitStartedRef.current = false;
        router.replace(admitInternalRouteHref(pending?.accountEntryReturnTo ?? attempt?.returnTo ?? '/settings/account'));
    }, [busy, router]);

    const wizardTitle =
        termsRequiredMode
            ? t('settingsAccount.nativePassword.createTitle')
            : provisioningChoiceOpen
            ? t('welcome.chooseEncryptionTitle')
            : usernameHint != null
                ? t('profile.username')
                : t('setupOnboarding.resumeIntentTitle');

    const wizardSubtitle =
        termsRequiredMode
            ? t('settings.termsOfService')
            : provisioningChoiceOpen
            ? t(resolvedDirectoryReturn || persistedAccountDirectoryReturn
                ? 'welcome.chooseEncryptionServiceBody' : 'welcome.chooseEncryptionBody')
            : usernameHint != null
                ? usernameHint
                : t('setupOnboarding.resumeIntentBody');

    // The return lands in the step frame (the welcome pane signed out): its choices and field are
    // the shared button and field owners on the frame's column, not a centred island of their own.
    const body = termsRequiredMode ? (
        <View style={{ width: '100%', gap: theme.space.s16 }}>
            <HostedTermsConsent testID="oauth-terms-accept" checked={termsAccepted}
                onChange={(checked) => { setTermsAccepted(checked); setTermsProblem(false); }} showRequired={termsProblem} />
            <RoundButton testID="oauth-terms-continue" size="normal" title={t('common.continue')}
                disabled={busy} action={async () => {
                    if (!termsAccepted) { setTermsProblem(true); return; }
                    await finalizeAuth({ mode: termsRequiredMode, termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } });
                }} />
        </View>
    ) : provisioningChoiceOpen ? (
        <View style={{ width: '100%', gap: theme.space.s12 }}>
            <RoundButton
                testID="oauth-provisioning-choice-e2ee"
                size="normal"
                title={t('welcome.chooseEncryptionEncrypted')}
                action={async () => { await chooseProvisioningMode('e2ee'); }}
                disabled={busy}
            />
            <RoundButton
                testID="oauth-provisioning-choice-plain"
                size="normal"
                display="secondary"
                title={t('welcome.chooseEncryptionPlain')}
                action={async () => { await chooseProvisioningMode('plain'); }}
                disabled={busy}
            />
            {busy ? <ActivitySpinner size="small" /> : null}
        </View>
    ) : usernameHint != null ? (
        <View style={{ width: '100%', gap: theme.space.s16 }}>
            <FieldTextInput
                testID="oauth-username-input"
                value={usernameValue}
                onChangeText={setUsernameValue}
                autoCapitalize="none"
                accessibilityLabel={t('profile.username')}
                placeholder={t('profile.username')}
                returnKeyType="done"
                onSubmitEditing={submitUsername}
            />
            <RoundButton
                testID="oauth-username-save"
                size="normal"
                title={t('common.save')}
                onPress={submitUsername}
                loading={busy}
            />
            <RoundButton
                testID="oauth-username-cancel"
                size="normal"
                display="inverted"
                title={t('common.cancel')}
                onPress={resolvedDirectoryReturn || persistedAccountDirectoryReturn ? cancelAccountDirectoryJourney : cancelHomeAuthentication}
            />
        </View>
    ) : busy ? (
        <View style={{ alignItems: 'flex-start' }}>
            <ActivitySpinner size="small" />
        </View>
    ) : null;

    const visibleAccountDirectoryJourney = (resolvedDirectoryReturn || persistedAccountDirectoryReturn)
        ? accountDirectoryJourney ?? {
                kind: 'progress' as const,
                stage: 'signing_in' as const,
                providerName: getAuthProvider(resolvedProviderId)?.displayName
                    ?? resolvedProviderId,
                endpointUrl: normalizeAccountDirectoryEndpoint(
                    resolvedEndpointUrl ?? '',
                ) ?? resolvedEndpointUrl ?? '',
            }
        : null;

    if (teamFailure) {
        const presentation = presentTeamAuthenticationFailure(teamFailure.code);
        // A terminal answer of the sign-in step: it reads in the step frame like every other
        // terminal step (heading, the cause, the way forward), never as a card floating outside it.
        return (
            <AuthRouteStepFrame
                testID="oauth-team-failure"
                status
                mark={<StepMark iconName={presentation.glyph} />}
                title={presentation.title}
                subtitle={presentation.body}
                primary={{
                    testID: 'oauth-team-failure-action',
                    label: t('teams.entry.returnToTeamSignIn'),
                    onPress: () => router.replace(admitInternalRouteHref(teamFailure.returnTo)),
                }}
                secondary={{
                    testID: 'oauth-team-failure-secondary-action',
                    label: t('teams.entry.returnToHappier'),
                    onPress: () => router.replace('/'),
                }}
            >
                {null}
            </AuthRouteStepFrame>
        );
    }

    if (directoryTermsRequired) {
        return <AuthRouteStepFrame
            testID="oauth-account-directory-terms"
            mark={<StepMark iconName="file-text" />}
            title={t('settingsAccount.nativePassword.createTitle')}
            subtitle={t('settings.termsOfService')}
            onBack={() => { void cancelAccountDirectoryJourney(); }}
            primary={{ testID: 'oauth-account-directory-terms-continue', label: t('common.continue'), disabled: busy,
                onPress: () => {
                    if (!termsAccepted) { setTermsProblem(true); return; }
                    setDirectoryTermsRequired(false);
                    setDirectoryTermsAccepted(true);
                } }}
        >
            <HostedTermsConsent testID="oauth-account-directory-terms-accept" checked={termsAccepted}
                onChange={(checked) => { setTermsAccepted(checked); setTermsProblem(false); }} showRequired={termsProblem} />
        </AuthRouteStepFrame>;
    }

    if (visibleAccountDirectoryJourney && !provisioningChoiceOpen) {
        if (visibleAccountDirectoryJourney.kind === 'browser_wait') {
            const { wait, returnTo } = visibleAccountDirectoryJourney;
            return <OAuthBrowserWaitStep wait={wait} onBack={async () => {
                await wait.cancel();
                router.replace(admitInternalRouteHref(returnTo));
            }} />;
        }
        if (usernameHint !== null) {
            return (
                <AuthRouteStepFrame
                    testID="oauth-return-wizard"
                    mark={<StepMark iconName={oauthProviderIconName(resolvedProviderId, accountDirectoryAttemptRef.current?.pending?.presentation)} />}
                    title={wizardTitle}
                    subtitle={wizardSubtitle}
                    onBack={cancelAccountDirectoryJourney}
                >
                    {body}
                </AuthRouteStepFrame>
            );
        }
        const canCancel = accountDirectoryJourney?.kind === 'progress'
            && accountDirectoryJourney.stage === 'signing_in'
            && !credentialCommitStartedRef.current;
        if (visibleAccountDirectoryJourney.kind === 'error') {
            const directoryFailure = describeOAuthSignInFailure(visibleAccountDirectoryJourney.failure);
            // A failed sign-in is the step's own answer (lab direction A): the provider's mark, what happened, and
            // Start again; never a card under a "Signing in…" heading that is no longer true.
            return (
                <AuthRouteStepFrame
                    testID="oauth-account-directory-failure"
                    status
                    mark={<StepMark iconName={visibleAccountDirectoryJourney.badgeIconName ?? 'sign-in'} />}
                    title={directoryFailure.title}
                    subtitle={directoryFailure.body}
                    onBack={() => { void cancelAccountDirectoryJourney(); }}
                    backDisabled={busy}
                    primary={{
                        testID: 'oauth-account-directory-recover',
                        label: visibleAccountDirectoryJourney.returnToEntry ? t('common.done') : directoryFailure.action.label,
                        disabled: busy,
                        onPress: directoryFailure.action.kind === 'restart' && !visibleAccountDirectoryJourney.returnToEntry
                            ? recoverAccountDirectoryJourney
                            : () => { void cancelAccountDirectoryJourney(); },
                    }}
                >
                    {null}
                </AuthRouteStepFrame>
            );
        }
        return (
            <AuthRouteStepFrame
                testID="oauth-return-wizard"
                title={t('settingsAccount.accountServiceOAuth.stages.signingIn')}
                secondary={canCancel
                    ? { label: t('common.cancel'), onPress: () => { void cancelAccountDirectoryJourney(); } }
                    : undefined}
                footerHint={canCancel ? (
                    <Text testID="oauth-account-directory-cancel-note">
                        {t('settingsAccount.accountServiceOAuth.cancelNote')}
                    </Text>
                ) : undefined}
            >
                <View style={{ alignItems: 'flex-start' }}>
                    <ActivitySpinner size="small" />
                </View>
            </AuthRouteStepFrame>
        );
    }

    // The recovery flow is its own signed-out step (it frames itself with the Home it signs in to).
    if (homeOAuthRetry) return (
        <HomeRecoveryAuthenticationFlow profileRef={homeOAuthRetry.profileRef} returnTo={homeOAuthRetry.returnTo}
            retryOAuth={homeOAuthRetry} onAuthenticated={() => resolvePostAuthLanding({
                replace: replaceAdmitted, returnTo: homeOAuthRetry.returnTo, revealHome: router.replace,
            })}
            onBack={() => setHomeOAuthRetry(null)} />
    );

    if (externalFailure) return (
        <AuthRouteStepFrame testID="oauth-external-failure" status
            mark={<StepMark iconName={externalFailure.iconName} />}
            title={externalFailure.presentation.title} subtitle={externalFailure.presentation.body}
            onBack={() => { void leaveHomeAuthentication(externalFailure.restart); }}
            primary={{ testID: 'oauth-external-start-again', label: externalFailure.presentation.action.label,
                onPress: externalFailure.retryFinalize ?? (() => {
                    if (externalFailure.presentation.action.kind === 'restart' && externalFailure.retry) {
                        setHomeOAuthRetry(externalFailure.retry);
                    } else router.replace(externalFailure.restart);
                }) }}>
            {null}
        </AuthRouteStepFrame>
    );

    return (
        <AuthRouteStepFrame
            testID="oauth-return-wizard"
            progress={{ index: 1, count: 3 }}
            title={wizardTitle}
            subtitle={wizardSubtitle}
            onBack={visibleAccountDirectoryJourney ? cancelAccountDirectoryJourney
                : resolvedFlow === 'auth' ? cancelHomeAuthentication : handleBack}
            backDisabled={credentialCommitStartedRef.current}
        >
            {body}
        </AuthRouteStepFrame>
    );
}

export default function OAuthProviderReturn() {
    const completedParentAuthSession = React.useMemo(() => {
        try {
            return maybeCompleteAuthSession().type === 'success';
        } catch {
            return false;
        }
    }, []);

    if (completedParentAuthSession) return null;
    return <OAuthProviderReturnBody />;
}
