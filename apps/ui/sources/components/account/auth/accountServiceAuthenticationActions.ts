import { router } from 'expo-router';
import { HAPPIER_CLOUD_TERMS_REQUIRED_MESSAGE } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { chooseCertificateAccountCreation } from '@/auth/flows/homeCertificateSignIn';
import { readHomeCertificateRecoveryGateway } from '@/auth/flows/authenticationFailure';
import { closeHomeAuthenticationTransport } from '@/auth/flows/withHomeAuthenticationTransport';
import { resolveEmailPasswordProvisionModes } from '@/auth/capabilities/authMethodCapabilities';
import { beginAccountDirectoryCertificateSignIn, type ChooseCertificateAccountCreation } from '@/auth/accountDirectory/accountDirectoryCertificateSignIn';
import { admitInternalRouteHref } from '@/utils/path/routeUtils';
import { describeHomeCertificateFailure } from '@/components/homes/add/homeClientCertificatePresentation';
import { readHomeClientCertificateFailure } from '@/sync/runtime/homeClientCertificates/types';
import { HappyError } from '@/utils/errors/errors';

import type { AccountContinuationIntent } from '@happier-dev/cli-common/accountService';

import { accountDirectoryAuthClient, acquireAccountServiceAuthTransport, type AccountDirectoryAuthTransport, type AccountDirectoryAuthenticationAction, type AccountDirectoryOAuthExchangeResult, type AccountDirectoryOAuthStartResult, type VerifiedAccountServiceAuthority } from '@/auth/accountDirectory/accountDirectoryAuthClient';
import { isSafeExternalAuthUrl } from '@/auth/providers/externalAuthUrl';
import { TokenStorage, type PendingAccountDirectoryAuth } from '@/auth/storage/tokenStorage';
import { prepareAccountCredentialJourney } from '@/auth/flows/accountCredentialJourney';
import { openExternalAuthenticationUrl, type OAuthBrowserHandoff } from '@/auth/flows/openExternalAuthenticationUrl';
import type { IconName } from '@/components/ui/icons/Icon';
import { t } from '@/text';

import { describeAccountServiceFailure, describeSignInError, type AccountServiceFailurePresentation } from './accountServiceFailurePresentation';
import { describeHomeAuthenticationAction, describeOAuthProvider } from './homeAuthenticationActionPresentation';

type OAuthExecution = Extract<AccountDirectoryAuthenticationAction['execution'], { kind: 'oauth' }>;
type OAuthProviderPresentation = AccountDirectoryAuthenticationAction['method']['presentation'];

async function startAccountServiceOAuthAuthentication(input: Readonly<{
    authority: VerifiedAccountServiceAuthority;
    execution: OAuthExecution;
    presentation?: OAuthProviderPresentation;
    intent: AccountContinuationIntent;
    returnTo: string;
    accountEntryReturnTo?: string;
    transport?: AccountDirectoryAuthTransport;
    signal?: AbortSignal;
}>): Promise<AccountDirectoryOAuthStartResult> {
    return await accountDirectoryAuthClient.startOAuth({
        endpointUrl: input.authority.endpointUrl,
        endpointServerIdentityId: input.authority.serverIdentityId,
        canonicalServerUrl: input.authority.canonicalServerUrl,
        providerId: input.execution.providerId,
        presentation: input.presentation,
        mode: input.execution.mode,
        entryIntent: input.intent,
        returnTo: input.returnTo,
        ...(input.accountEntryReturnTo !== undefined ? { accountEntryReturnTo: input.accountEntryReturnTo } : {}),
        transport: input.transport,
        signal: input.signal,
    });
}

export type AccountServiceBrowserHandoff = OAuthBrowserHandoff & ReturnType<typeof describeOAuthProvider>;

export type AccountServiceOAuthLaunchOutcome =
    | Readonly<{ kind: 'opened' | 'cancelled' }>
    | Readonly<{ kind: 'failed'; presentation: AccountServiceFailurePresentation }>;

export async function cancelAccountServiceOAuth(pending: PendingAccountDirectoryAuth): Promise<void> {
    await TokenStorage.clearPendingAccountDirectoryAuth({
        endpoint: pending.endpoint, serverIdentityId: pending.serverIdentityId,
    }, { expected: pending }).catch(() => false);
}

/**
 * Starts an account-service OAuth ceremony and hands its URL to the browser. The one launch
 * routine for every surface that offers account-service sign-in: a start the invoking surface no
 * longer wants, an unsafe URL, or a failed hand-off clears the pending ceremony it created, so no
 * surface leaves an orphaned pending sign-in behind.
 */
export async function launchAccountServiceOAuthAuthentication(input: Readonly<{
    authority: VerifiedAccountServiceAuthority;
    execution: OAuthExecution;
    presentation?: OAuthProviderPresentation;
    intent: AccountContinuationIntent;
    returnTo: string;
    accountEntryReturnTo?: string;
    transport?: AccountDirectoryAuthTransport;
    signal?: AbortSignal;
    isCurrent?: () => boolean;
    onBrowserHandoff?: (handoff: AccountServiceBrowserHandoff) => void;
}>): Promise<AccountServiceOAuthLaunchOutcome> {
    if (input.isCurrent?.() === false) return { kind: 'cancelled' };
    let started: AccountDirectoryOAuthStartResult | null = null;
    try {
        const move = prepareAccountCredentialJourney({ kind: 'account_directory', request: {
            service: input.authority, intent: input.intent, returnTo: input.accountEntryReturnTo ?? input.returnTo,
        } });
        if (move) { await move(); return { kind: 'opened' }; }
        started = await startAccountServiceOAuthAuthentication(input);
        const pending = started.pending;
        const cancel = () => cancelAccountServiceOAuth(pending);
        if (input.signal?.aborted || input.isCurrent?.() === false) {
            await cancel();
            return { kind: 'cancelled' };
        }
        if (!isSafeExternalAuthUrl(started.url)) throw new Error('Unsafe account-service sign-in URL');
        const handoff = await openExternalAuthenticationUrl(started.url, pending.desktopAttemptId);
        // Once the browser owns the URL, a return may have already unmounted the launcher.
        if (input.signal?.aborted || input.isCurrent?.() === false) return { kind: 'cancelled' };
        if (handoff === 'system_browser') {
            input.onBrowserHandoff?.({ cancel, ...describeOAuthProvider(pending.provider, pending.presentation) });
        }
        return { kind: 'opened' };
    } catch (error) {
        if (started) {
            await cancelAccountServiceOAuth(started.pending);
        }
        return input.signal?.aborted ? { kind: 'cancelled' } : { kind: 'failed', presentation: describeSignInError(error) };
    }
}

export function describeAccountServiceCertificateError(error: unknown): AccountServiceFailurePresentation {
    const gateway = error instanceof HappyError ? readHomeCertificateRecoveryGateway(error.details) : undefined;
    if (gateway) return {
        title: t('welcome.signInWithCertificate'),
        body: t('homesJourneys.certificate.service.gatewayElsewhere', { address: gateway }),
        anotherWay: true,
    };
    const transport = readHomeClientCertificateFailure(error);
    const transportCopy = transport ? describeHomeCertificateFailure(transport.code, false, 'account_service') : null;
    if (transportCopy) return transportCopy;
    switch (error instanceof HappyError ? error.code : undefined) {
        case 'method-off':
        case 'invalid-step-up-request':
            return { title: t('welcome.certificateOffTitle'), body: t('homesJourneys.certificate.service.offBody') };
        case 'not-eligible':
            return { title: t('homesJourneys.certificate.rejectedTitle'), body: t('homesJourneys.certificate.service.rejectedBody') };
        case 'mtls-required':
            return { title: t('homesJourneys.certificate.service.requiredTitle'), body: t('homesJourneys.certificate.service.requiredBody') };
        case 'invalid-code':
            return { title: t('welcome.certificateLinkSpentTitle'), body: t('connectedServices.errors.accountAuthenticationRestartRequired') };
        case 'account-disabled':
            return describeAccountServiceFailure({ source: 'directory', code: 'account-disabled' });
        case 'restore-required':
            return { title: t('welcome.certificateUnlockTitle'), body: t('welcome.certificateUnlockBody') };
        case 'keyed-authentication-required':
            return { title: t('welcome.certificateNoAccountTitle'), body: t('welcome.certificateNoAccountBody'), anotherWay: true };
        case 'e2ee-required':
            return { title: t('settingsAccount.requireE2eeNeedsEncryptionTitle'), body: t('homesJourneys.certificate.service.encryptionRequiredBody') };
        case 'signup-provider-disabled':
            return { title: t('errors.permissionDenied'), body: t('errors.signupDisabled') };
        case 'identity-changed':
            return describeAccountServiceFailure({ source: 'oauth_callback', code: 'identity_changed' });
        case 'identity-unavailable':
            return { title: t('errors.permissionDenied'), body: t('settingsAccount.certificateElsewhereSummary') };
        case 'terms_acceptance_required':
            return { title: t('settings.termsOfService'), body: HAPPIER_CLOUD_TERMS_REQUIRED_MESSAGE };
        default:
            return describeSignInError(error);
    }
}

export function describeAccountServiceCertificateOutcomeFailure(
    outcome: Extract<AccountDirectoryOAuthExchangeResult, { kind: 'failed' }>,
): AccountServiceFailurePresentation {
    if (outcome.code === 'certificate-account-created') return {
        title: t('welcome.signInWithCertificate'),
        body: t('settingsAccount.certificateAccountCreated'),
        anotherWay: true,
    };
    return describeAccountServiceFailure({
        source: 'oauth_callback', code: outcome.code === 'credential-storage-failed' ? 'credential_storage_failed' : 'not_finished',
    });
}

/** The protections the service offers for a new Account made with a certificate. */
function certificateAccountCreationModes(actions: readonly AccountDirectoryAuthenticationAction[]): readonly ('plain' | 'e2ee')[] {
    return [...new Set(actions.flatMap(({ execution }) => execution.kind === 'mtls' && execution.action === 'provision'
        ? resolveEmailPasswordProvisionModes(execution.mode ?? 'either') : []))];
}

async function chooseAfterMissingAccount(actions: readonly AccountDirectoryAuthenticationAction[], signal?: AbortSignal) {
    const modes = certificateAccountCreationModes(actions);
    return modes.length > 0 ? await chooseCertificateAccountCreation(modes, 'no_account', signal) : 'not_offered';
}

/** A browser return starts without the service's ways in, so it asks the service for them first. */
export const chooseReturningCertificateAccountCreation: ChooseCertificateAccountCreation = async (pending, signal) => {
    const { transport, close } = await acquireAccountServiceAuthTransport({ ...pending, signal });
    let discovery;
    try {
        discovery = await accountDirectoryAuthClient.discoverAuthenticationMethods({
            endpointUrl: pending.endpoint, expectedServerIdentityId: pending.serverIdentityId, ...transport, signal,
        });
    } finally {
        await closeHomeAuthenticationTransport(close);
    }
    if (discovery.kind !== 'supported_account_service') {
        throw new HappyError('Account Service unavailable', true, { kind: 'network' });
    }
    return await chooseAfterMissingAccount(discovery.authenticationActions, signal);
};

export async function launchAccountServiceCertificateAuthentication(input: Readonly<{
    authority: VerifiedAccountServiceAuthority;
    /** Everything the service offers: it says whether a certificate without an Account can create one. */
    authenticationActions: readonly AccountDirectoryAuthenticationAction[];
    execution: Extract<AccountDirectoryAuthenticationAction['execution'], { kind: 'mtls' }>;
    intent: AccountContinuationIntent;
    returnTo: string;
    accountEntryReturnTo?: string;
    signal?: AbortSignal;
    automatic?: boolean;
    isCurrent?: () => boolean;
    onBrowserHandoff?: (handoff: AccountServiceBrowserHandoff) => void;
}>): Promise<AccountServiceOAuthLaunchOutcome> {
    if (input.isCurrent?.() === false || input.signal?.aborted || input.execution.action === 'connect') return { kind: 'cancelled' };
    let pending: PendingAccountDirectoryAuth | undefined;
    try {
        const move = !input.automatic && prepareAccountCredentialJourney({ kind: 'account_directory', request: {
            service: input.authority, intent: input.intent, returnTo: input.accountEntryReturnTo ?? input.returnTo,
        } });
        if (move) { await move(); return { kind: 'opened' }; }
        const creates = input.execution.action === 'provision';
        if (creates && input.automatic) return { kind: 'cancelled' };
        const provisioningMode = creates
            ? await chooseCertificateAccountCreation(certificateAccountCreationModes(input.authenticationActions), 'chosen', input.signal)
            : undefined;
        if (provisioningMode === null) return { kind: 'cancelled' };
        const result = await beginAccountDirectoryCertificateSignIn({
            service: input.authority, intent: input.intent, returnTo: input.returnTo, accountEntryReturnTo: input.accountEntryReturnTo,
            provisioningMode, signal: input.signal, automatic: input.automatic,
            chooseAccountCreation: (_pending, signal) => chooseAfterMissingAccount(input.authenticationActions, signal),
        });
        if (result.kind === 'browser') pending = result.pending;
        if (input.signal?.aborted || input.isCurrent?.() === false) {
            if (pending) await cancelAccountServiceOAuth(pending);
            return { kind: 'cancelled' };
        }
        if (result.kind === 'authenticated') {
            router.replace(admitInternalRouteHref(result.destination));
            return { kind: 'opened' };
        }
        if (result.kind === 'browser') {
            const handoff = await openExternalAuthenticationUrl(result.url, result.pending.desktopAttemptId);
            if (handoff === 'system_browser' && !input.signal?.aborted && input.isCurrent?.() !== false) {
                const presentation = describeHomeAuthenticationAction({ execution: input.execution, providerName: '' });
                input.onBrowserHandoff?.({
                    cancel: () => cancelAccountServiceOAuth(result.pending),
                    providerName: presentation.title, badgeIconName: presentation.iconName,
                });
            }
            return { kind: 'opened' };
        }
        if (result.kind === 'cancelled' || input.automatic) return { kind: 'cancelled' };
        return { kind: 'failed', presentation: result.kind === 'failed'
            ? describeAccountServiceCertificateOutcomeFailure(result)
            : describeAccountServiceFailure({ source: 'oauth_callback', code: 'not_finished' }) };
    } catch (error) {
        if (pending) await cancelAccountServiceOAuth(pending);
        const gateway = error instanceof HappyError ? readHomeCertificateRecoveryGateway(error.details) : undefined;
        return input.signal?.aborted || (input.automatic && !gateway)
            ? { kind: 'cancelled' } : { kind: 'failed', presentation: describeAccountServiceCertificateError(error) };
    }
}

export type AccountServiceAuthenticationActionPresentation = Readonly<{
    /** Stable test-ID suffix: `<method>-<action>-<mode>`. */
    slug: string;
    title: string;
    subtitle: string;
    iconName: IconName;
    accentColor?: string;
}>;

/** How the advertised method reads in the account-entry cards and the Account page's method strip. */
export function describeAccountServiceAuthenticationAction(
    entry: AccountDirectoryAuthenticationAction,
    serviceName: string,
): AccountServiceAuthenticationActionPresentation {
    const { method, action, execution } = entry;
    const { providerName } = describeOAuthProvider(method.id, method.presentation);
    const base = describeHomeAuthenticationAction({ execution, providerName, providerPresentation: method.presentation });
    const providerTitle = t('welcome.signUpWithProvider', { provider: providerName });
    // Email creation is its own journey (mailbox first), never the generated-key "get started".
    const emailPassword = execution.kind === 'email_password';
    const providerProvision = action.id === 'provision' && !emailPassword && execution.kind !== 'mtls';
    return {
        slug: `${method.id}-${action.id}-${action.mode}`,
        title: providerProvision ? t('welcome.welcomePrimaryButton') : base.title,
        subtitle: execution.kind === 'generated_key'
            ? t('welcome.welcomePrimarySubtitle')
            : providerProvision ? providerTitle : serviceName,
        iconName: base.iconName,
        ...(method.presentation?.connectButtonColor ? { accentColor: method.presentation.connectButtonColor } : {}),
    };
}

/** How many sign-in methods show as buttons before the rest move behind "More ways to sign in". */
const VISIBLE_SIGN_IN_METHODS = 3;

export type AccountServiceMethodStrip = Readonly<{
    /** The recommended way in: the first advertised OAuth sign-in, else the first other sign-in. */
    primary: AccountDirectoryAuthenticationAction | null;
    /** The other ways in, shown beside the primary. */
    secondary: readonly AccountDirectoryAuthenticationAction[];
    /** Present only when the service advertises more sign-in methods than fit as buttons. */
    overflow: readonly AccountDirectoryAuthenticationAction[];
    /** The one "new here" way to create an account, when the service offers it. */
    create: AccountDirectoryAuthenticationAction | null;
}>;

/**
 * Arranges a service's advertised actions for an inline sign-in strip, in the service's own order.
 * One button per way in: an OAuth provider that offers both sign-in and account creation is one
 * "Continue with …" (its sign-in action). The primary is the first OAuth sign-in, else email and
 * password (the way most people already know), else the first other way in. Creating a fresh
 * account is the quiet "new here" action: by email when the service offers it, since that account
 * can be recovered by mail; otherwise a generated key, otherwise an OAuth creation.
 */
export function projectAccountServiceMethodStrip(
    actions: readonly AccountDirectoryAuthenticationAction[],
): AccountServiceMethodStrip {
    const loginProviders = new Set(actions.flatMap(({ action, execution }) => (
        execution.kind === 'oauth' && action.id === 'login' ? [execution.providerId] : []
    )));
    const signIns = actions.filter(({ action, execution }) => (
        action.id === 'login' || (execution.kind === 'oauth' && !loginProviders.has(execution.providerId))
    ));
    const primary = signIns.find(({ execution }) => execution.kind === 'oauth')
        ?? signIns.find(({ execution }) => execution.kind === 'email_password')
        ?? signIns[0]
        ?? null;
    const others = signIns.filter((entry) => entry !== primary);
    const fits = signIns.length <= VISIBLE_SIGN_IN_METHODS;
    const create = actions.find(({ action, execution }) => action.id === 'provision' && execution.kind === 'email_password')
        ?? actions.find(({ action, execution }) => action.id === 'provision' && execution.kind === 'generated_key')
        ?? actions.find(({ action, execution }) => (
            action.id === 'provision' && execution.kind === 'oauth' && loginProviders.has(execution.providerId)
        ))
        ?? actions.find(({ action, execution }) => action.id === 'provision' && execution.kind === 'mtls')
        ?? null;
    return {
        primary,
        secondary: fits ? others : [],
        overflow: fits ? [] : others,
        create,
    };
}
