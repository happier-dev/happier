import { HomeCarrierPolicyError } from '@happier-dev/cli-common/homeEnrollment';
import { ACCOUNT_DIRECTORY_ERROR_CODES_V1, AccountDirectoryErrorCodeV1Schema } from '@happier-dev/protocol/auth/accountDirectory';
import { isHomeIdentityMismatch } from '@/auth/flows/authenticationFailure';
import { resolveHomeDisplayAddressForUrl } from '@/components/settings/server/homeDisplayName';
import { AccountDirectoryRequestError, AccountDirectoryResponseError } from '@/sync/api/accountDirectory/accountDirectoryClient';
import { readHomeTransportFailure } from '@/sync/http/client';
import { NonRetryableServerResponseError, RetryableServerResponseError } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';
import { NATIVE_CRYPTO_WORKER_UNAVAILABLE_CODE } from '@/sync/encryption/nativeCryptoWorker/types';
import {
    isCompletedAccountPostAuthResult,
    type AccountPostAuthFailureCode,
    type AccountPostAuthResult,
} from '@/sync/ops/accountDirectory/completeAccountServicePostAuth';
import type { AuthenticatedHomeLinkRevocationResult } from '@/sync/ops/accountDirectory/provisionAuthenticatedHomeLink';

/** Failures a sign-in reaches before a post-auth continuation exists. */
export type AccountServiceOAuthCallbackFailureCode =
    | 'credential_storage_failed'
    | 'provider_failed'
    | 'invalid_request'
    | 'request_expired'
    | 'identity_changed'
    | 'service_unavailable'
    | 'token_exchange_failed'
    | 'directory_link_conflict'
    /** It stopped without a known cause. */
    | 'not_finished';

export type AccountServiceFailureCode =
    | AccountPostAuthFailureCode
    | { source: 'oauth_callback'; code: AccountServiceOAuthCallbackFailureCode };

export type AccountServiceFailurePresentation = Readonly<{
    title: string;
    body: string;
    /** Trying the same way again cannot help; the way on is another one. */
    anotherWay?: true;
}>;

type OAuthErrorKey =
    | 'notFinished' | 'provider' | 'expired' | 'identityChanged' | 'unavailable' | 'exchange' | 'storage'
    | 'homeLink' | 'directoryRefresh' | 'homeEnrollment' | 'invalid' | 'accountDisabled' | 'notAllowed';

function oauthError(key: OAuthErrorKey): AccountServiceFailurePresentation {
    return {
        title: t(`settingsAccount.accountServiceOAuth.errors.${key}.title`),
        body: t(`settingsAccount.accountServiceOAuth.errors.${key}.body`),
    };
}

function homeEnrollmentFailure(body: string): AccountServiceFailurePresentation {
    return { title: t('settingsAccount.accountServiceOAuth.errors.homeEnrollment.title'), body };
}

/**
 * The one presenter for every typed Account-Service failure. The OAuth
 * callback, the post-auth continuation and the Settings Account section all
 * render the same localized title/body pair for the same code, so a Home
 * rejection, a disabled account and a transient directory outage never
 * collapse into one generic "open Account settings" sentence.
 */
export function describeAccountServiceFailure(code: AccountServiceFailureCode): AccountServiceFailurePresentation {
    switch (code.source) {
        case 'directory':
            switch (code.code) {
                case 'invalid_token':
                case 'approval_expired':
                    return oauthError('expired');
                case 'account-disabled':
                    return oauthError('accountDisabled');
                case 'directory_unavailable':
                case 'home_unavailable':
                case 'rate_limited':
                case 'unsupported_version':
                case 'unsupported_capability':
                    return oauthError('unavailable');
                case 'invalid_request':
                    return oauthError('invalid');
                case 'directory_link_not_found':
                case 'invalid_issuer':
                case 'invalid_subject':
                case 'invalid_audience':
                case 'invalid_client_key':
                case 'invalid_assertion_signature':
                case 'assertion_expired':
                case 'assertion_clock_skew':
                case 'descriptor_revision_conflict':
                case 'label_mode_mismatch':
                    return oauthError('homeLink');
                case 'approval_rejected':
                    return homeEnrollmentFailure(t('connect.pairingRejectedBody'));
                case 'approval_required':
                case 'approval_invalid':
                    return oauthError('homeEnrollment');
                default:
                    return unreachable(code);
            }
        case 'home_auth':
            return code.code === 'encryption_setup_required'
                ? { title: t('settingsAccount.firstKeyRecovery.title'), body: t('settingsAccount.encryptionModeDescription') }
                : oauthError('homeEnrollment');
        case 'home':
            switch (code.code) {
                case 'rejected':
                    return homeEnrollmentFailure(t('connect.pairingRejectedBody'));
                case 'expired':
                    return oauthError('expired');
                case 'partial_commit':
                    return homeEnrollmentFailure(t('connect.homeEnrollmentPartialCommitBody'));
                case 'transport_unavailable':
                    return homeEnrollmentFailure(t(code.reason === 'relays_missing'
                        ? 'connect.browserHomeUnreachable' : 'connect.homeEnrollmentRetryBody'));
                case 'failed':
                    return code.reason === NATIVE_CRYPTO_WORKER_UNAVAILABLE_CODE
                        ? { title: t('connect.updateRequiredTitle'), body: t('connect.updateRequiredBody') }
                        : homeEnrollmentFailure(t('settingsAccount.accountServiceHomeConnectionFailed'));
                case 'cancelled':
                    return oauthError('homeEnrollment');
                default:
                    return unreachable(code);
            }
        case 'directory_validation':
            return oauthError('identityChanged');
        case 'local':
            switch (code.code) {
                case 'session_mismatch':
                    return oauthError('invalid');
                case 'link_failed':
                    return oauthError('homeLink');
                case 'refresh_failed':
                    return oauthError('directoryRefresh');
                case 'account_mode_unavailable':
                case 'entry_failed':
                    return oauthError('homeEnrollment');
                default:
                    return unreachable(code);
            }
        case 'oauth_callback':
            switch (code.code) {
                case 'credential_storage_failed':
                    return oauthError('storage');
                case 'provider_failed':
                    return oauthError('provider');
                case 'invalid_request':
                    return oauthError('invalid');
                case 'request_expired':
                    return oauthError('expired');
                case 'identity_changed':
                    return oauthError('identityChanged');
                case 'service_unavailable':
                    return oauthError('unavailable');
                case 'token_exchange_failed':
                    return oauthError('exchange');
                case 'directory_link_conflict':
                    return oauthError('homeLink');
                case 'not_finished':
                    return oauthError('notFinished');
                default:
                    return unreachable(code);
            }
        default:
            return unreachable(code);
    }
}

/** Classify the OAuth redirect using fixed copy and the provider's standard cancellation signal. */
export function classifyOAuthProviderRejection(code: string): AccountServiceFailureCode | 'cancelled' {
    switch (code) {
        case 'access_denied':
            return 'cancelled';
        case 'invalid_state':
            return { source: 'oauth_callback', code: 'invalid_request' };
        case 'server_error':
        case 'temporarily_unavailable':
        case 'oauth_not_configured':
        case 'broker_not_configured':
        case 'broker_operation_unavailable':
        case 'broker_operation_outcome_uncertain':
        case 'workos_platform_unavailable':
            return { source: 'oauth_callback', code: 'service_unavailable' };
        default:
            return { source: 'oauth_callback', code: 'provider_failed' };
    }
}

/** The Home itself did not answer: the sign-in service has no part in it. */
export function describeHomeNotAnswering(homeUrl: string): AccountServiceFailurePresentation {
    return {
        title: t('welcome.serverUnavailableTitle'),
        body: t('welcome.serverUnavailableBody', { serverUrl: resolveHomeDisplayAddressForUrl(homeUrl) }),
    };
}

/**
 * A sign-in that threw on this device: the cause the error carries, or that it did not finish. `homeUrl` names the
 * Home when the request went to a Home and not to the sign-in service.
 */
export function describeSignInError(error: unknown, homeUrl?: string): AccountServiceFailurePresentation {
    if (homeUrl && readHomeTransportFailure(error) !== null) return describeHomeNotAnswering(homeUrl);
    if (error instanceof AccountDirectoryRequestError && error.code) {
        return describeAccountServiceFailure({ source: 'directory', code: error.code });
    }
    const unavailable = readHomeTransportFailure(error) !== null
        || (error instanceof HomeCarrierPolicyError && isHomeIdentityMismatch(error))
        || error instanceof RetryableServerResponseError
        || (error instanceof NonRetryableServerResponseError || error instanceof AccountDirectoryRequestError) && error.status >= 500
        || error instanceof HappyError && (error.kind === 'config' || error.kind === 'network' || error.kind === 'server');
    return describeAccountServiceFailure({ source: 'oauth_callback', code: unavailable ? 'service_unavailable' : 'not_finished' });
}

/** The button starts a new attempt, retries a transient failure, or leaves a disabled account. */
export function describeOAuthSignInFailure(code: AccountServiceFailureCode, homeUrl?: string) {
    const presentation = describeAccountServiceFailure(code);
    if (code.source === 'directory' && code.code === 'account-disabled') {
        return {
            ...presentation,
            body: homeUrl ? t('errors.accountDisabled', { home: homeUrl }) : presentation.body,
            action: { kind: 'leave', label: t('common.done') },
        } as const;
    }
    const unavailable = code.source === 'oauth_callback' && code.code === 'service_unavailable'
        || code.source === 'directory' && (code.code === 'directory_unavailable' || code.code === 'home_unavailable' || code.code === 'rate_limited');
    return {
        ...presentation,
        action: { kind: 'restart', label: unavailable ? t('common.retry') : t('settingsAccount.accountServiceOAuth.actions.startAgain') },
    } as const;
}

/** Present the Home's finalization response without treating its status as an Account Service credential result. */
export function describeHomeOAuthFinalizeFailure(code: string, status: number, homeUrl?: string) {
    if (code === 'signup-disabled') {
        return { title: t('errors.permissionDenied'), body: t('errors.signupDisabled'), action: { kind: 'leave', label: t('common.done') } } as const;
    }
    if (code === 'keyless-disabled') {
        return {
            title: t('errors.permissionDenied'),
            body: t('settingsAccount.accountServiceOAuth.keylessDisabled'),
            action: { kind: 'leave', label: t('common.done') },
        } as const;
    }
    if (code === 'not-eligible') {
        return {
            ...oauthError('notAllowed'),
            action: { kind: 'restart', label: t('settingsAccount.accountServiceOAuth.actions.startAgain') },
        } as const;
    }
    const failure = classifyAccountServiceOAuthCallbackFailure(code);
    if (failure.source === 'oauth_callback' && failure.code === 'token_exchange_failed') {
        return describeOAuthSignInFailure({
            source: 'oauth_callback',
            code: status >= 500 ? 'service_unavailable' : 'provider_failed',
        });
    }
    return describeOAuthSignInFailure(failure, homeUrl);
}

/** A Directory write can refuse a stale target or leave the outcome unconfirmed. */
export function describeAccountDirectoryMutationFailure(error: unknown, operation: 'set_preferred' | 'remove'): string {
    if (readHomeTransportFailure(error) !== null) return t('errors.scmOutcomeUnknown');
    if (!(error instanceof AccountDirectoryRequestError)) return t('errors.operationFailed');
    if (error.code === ACCOUNT_DIRECTORY_ERROR_CODES_V1.invalidToken) return t('settingsAccount.accountServiceReconnectDescription');
    if (operation === 'set_preferred' && error.status === 404 && error.code === ACCOUNT_DIRECTORY_ERROR_CODES_V1.directoryUnavailable) {
        return t('settingsAccount.accountServicePreferredHomeMissing');
    }
    if (error.status === 408 || error.status >= 500) return t('errors.scmOutcomeUnknown');
    if (error.code) return describeAccountServiceFailure({ source: 'directory', code: error.code }).body;
    if (error.status === 401) return t('settingsAccount.accountServiceReconnectDescription');
    if (error.status === 403) return t('errors.permissionDenied');
    return t('errors.operationFailed');
}

export function describeAccountHomeUnlinkFailure(
    result: Exclude<AuthenticatedHomeLinkRevocationResult, { kind: 'unlinked' }>,
    homeName: string,
): string {
    if (result.kind === 'unavailable') {
        switch (result.reason) {
            case 'home_credentials_unavailable':
                return t('server.homes.signInAgainTitle', { name: homeName });
            case 'home_profile_unavailable':
                return t('connect.scanExistingHomeQrTitle');
            case 'home_transport_unavailable':
                return t('server.homes.unavailableTitle', { name: homeName });
            default:
                return unreachable(result.reason);
        }
    }
    if (result.error instanceof AccountDirectoryResponseError || readHomeTransportFailure(result.error) !== null) {
        return t('errors.scmOutcomeUnknown');
    }
    if (result.error instanceof AccountDirectoryRequestError) {
        if (result.error.status === 401) return t('server.homes.signInAgainTitle', { name: homeName });
        if (result.error.status === 403) return t('errors.permissionDenied');
        if (result.error.status === 408 || result.error.status >= 500) return t('errors.scmOutcomeUnknown');
        if (result.error.code) return describeAccountServiceFailure({ source: 'directory', code: result.error.code }).body;
    }
    return t('errors.operationFailed');
}

/**
 * The one reason sentence for a post-auth result, shared by the continuation
 * card and every surface that announces the same result (such as Settings'
 * Home-approval live region), so a result never reads one way on the card and
 * another way in its announcement. `signInToHome` is whether the surface offers
 * direct Home sign-in as the recovery.
 */
export function describeAccountPostAuthResultReason(
    result: AccountPostAuthResult,
    context: Readonly<{ signInToHome: boolean; homeName: string }>,
): string {
    const { homeName, signInToHome } = context;
    switch (result.kind) {
        case 'approval_required':
            return t('settingsAccount.accountServiceOAuth.approvalWait.waitingBody');
        case 'account_connected':
            return t('settingsAccount.accountServiceOAuth.focusedHomePreserved');
        case 'explicit_target_not_linked':
            return signInToHome
                ? t('settingsAccount.accountServiceOAuth.notLinked.body', { homeName })
                : t('settingsAccount.accountServiceOAuth.notLinked.scanBody', { homeName });
        case 'account_connected_no_homes':
            return t('settingsAccount.accountServiceOAuth.noHomes.body');
        case 'home_material_required':
            return result.reason === 'invalid_material'
                ? t('connect.invalidSecretKey')
                : t('welcome.accountKeyMissingDescription', { service: homeName });
        case 'failure':
            if (result.recovery === 'reauthenticate_account') return t('settingsAccount.accountServiceDiscoveryUnavailableDescription');
            if (result.recovery === 'use_home_auth') {
                return signInToHome
                    ? t('settingsAccount.accountServiceOAuth.notLinked.body', { homeName })
                    : t('connect.scanExistingHomeQrBody');
            }
            return describeAccountServiceFailure(result.code).body;
        default:
            return isCompletedAccountPostAuthResult(result)
                ? t('settingsAccount.accountServiceOAuth.success.body')
                : t('settingsAccount.accountServiceOAuth.errors.homeEnrollment.body');
    }
}

/**
 * The exchange client reports its refusals as hyphenated client codes and passes
 * the Home's own `error` body through untouched. Both reach the callback as one
 * string, so this is where that string becomes the typed failure the single
 * presenter already understands — a Home-named refusal keeps its own directory
 * copy rather than collapsing into a generic exchange failure.
 */
export function classifyAccountServiceOAuthCallbackFailure(code: string): AccountServiceFailureCode {
    const directory = AccountDirectoryErrorCodeV1Schema.safeParse(code);
    if (directory.success) return { source: 'directory', code: directory.data };
    switch (code) {
        case 'invalid-pending':
            return { source: 'oauth_callback', code: 'invalid_request' };
        case 'request-expired':
            return { source: 'oauth_callback', code: 'request_expired' };
        case 'identity-changed':
        case 'canonical-url-changed':
            return { source: 'oauth_callback', code: 'identity_changed' };
        case 'service-unavailable':
            return { source: 'oauth_callback', code: 'service_unavailable' };
        case 'credential-storage-failed':
            return { source: 'oauth_callback', code: 'credential_storage_failed' };
        default:
            return { source: 'oauth_callback', code: 'token_exchange_failed' };
    }
}

function unreachable(value: never): never {
    throw new Error(`Unhandled Account Service failure: ${JSON.stringify(value)}`);
}
