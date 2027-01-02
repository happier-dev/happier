import * as React from 'react';
import { Platform, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';

import {
    useAuth,
} from '@/auth/context/AuthContext';
import { accountDirectoryAuthClient } from '@/auth/accountDirectory/accountDirectoryAuthClient';
import type { AccountDirectoryKeyLoginOutcome } from '@/components/account/auth/AccountDirectoryKeyLoginForm';
import { launchAccountServiceCertificateAuthentication, launchAccountServiceOAuthAuthentication, type AccountServiceBrowserHandoff } from '@/components/account/auth/accountServiceAuthenticationActions';
import type { WelcomeAuthenticationMethod } from '@/components/onboarding/preAuth/composeWelcomeEntryModel';
import type { AccountContinuationIntent } from '@happier-dev/cli-common/accountService';
import { useWelcomeAuthEntryOptions } from '@/components/account/auth/useAuthEntryOptions';
import type { AccountServiceSelectionFormProps } from '@/components/account/auth/AccountServiceSelectionForm';
import { selectAccountServiceEndpoint } from '@/sync/ops/accountDirectory/selectAccountServiceEndpoint';
import { useIsLandscape } from '@/utils/platform/responsive';
import { trackAccountCreated } from '@/track';
import { AUTHENTICATED_ACCOUNT_ENTRY_ROUTE } from '@/components/navigation/accountEntry/authenticatedAccountEntryRoute';

import { clearPendingSetupIntent } from '@/sync/domains/pending/pendingSetupIntent';
import { isDesktopHost } from '@/utils/platform/desktopHost';

import { OnboardingWizardSurfacePresentation } from '@/components/onboarding/surfaces/OnboardingWizardSurface';
import { useOnboardingWizardController } from '@/components/onboarding/surfaces/useOnboardingWizardController';
import type { WelcomeAuthenticationActionContext } from '@/components/onboarding/surfaces/useOnboardingWizardController';
import { UnauthenticatedSplitShell } from '@/components/onboarding/unauthShell';
import { SignedOutWindowControls } from '@/components/onboarding/unauthShell/SignedOutWindowControls';
import { UpdatesEntry } from '@/components/updates/UpdatesPopoverButton';
import { resolveAppShellChromeHost } from '@/components/appShell/resolveAppShellChromeHost';
import { resolveWizardAuthReturnToRoute, WizardAuthReturnRouteContext } from '@/components/onboarding/state/wizardResume';
import { getWizardStepDefinition } from '@/components/onboarding/state/wizardStepRegistry';
import type { WizardStepId } from '@/components/onboarding/state/wizardTypes';
import { executeHomeAuthentication } from '@/auth/flows/executeHomeAuthentication';
import { resolveHomeAuthenticationTarget } from '@/auth/flows/resolveHomeAuthenticationTarget';
import { completeEmailPasswordAuthentication } from '@/components/account/auth/emailPassword/completeEmailPasswordAuthentication';
import {
    ACCOUNT_SECURITY_EMAIL_PASSWORD_CONNECT_INTENT,
    openAccountSecurityForHome,
} from '@/components/settings/account/openAccountSecurityForHome';
import { readWebServerEntry } from '@/sync/domains/server/serverProfiles';
import { consumeWebServerUrlOverrideFromLocation, readWebServerUrlOverrideFromLocation } from '@/sync/domains/server/url/bootstrapActiveServerFromWebLocation';
import { canonicalizeServerUrl } from '@/sync/domains/server/url/serverUrlCanonical';
import { beginHomeArrival, cancelHomeArrival, failHomeArrival, whenHomeArrivalEnds } from '@/components/hub/homeArrival';

export type PreAuthOnboardingWizardEntryProps = Readonly<{
    testID?: string;
    clearPendingSetupIntentOnMount?: boolean;
    initialStepId?: WizardStepId;
}>;

function resolveUnauthShellRouteTestId(stepId: WizardStepId): string {
    if (stepId === 'auth_restore') return 'unauth-shell-route-restore';
    if (stepId === 'relay_select') return 'unauth-shell-route-setup-pre-auth';
    return 'unauth-shell-route-welcome';
}

function readDebugWebQueryParam(name: string): string {
    if (!process.env.EXPO_PUBLIC_DEBUG || Platform.OS !== 'web') return '';
    const location =
        typeof window !== 'undefined'
            ? window.location
            : (globalThis as unknown as { location?: { href?: unknown; search?: unknown } }).location;
    const search = typeof location?.search === 'string' ? location.search : '';
    const href = typeof location?.href === 'string' ? location.href : '';
    const query = search || (href.includes('?') ? href.slice(href.indexOf('?')) : '');
    if (!query) return '';
    const value = new URLSearchParams(query).get(name);
    return typeof value === 'string' ? value.trim() : '';
}

export const PreAuthOnboardingWizardEntry = React.memo(function PreAuthOnboardingWizardEntry(props: PreAuthOnboardingWizardEntryProps & Readonly<{
    recovery?: React.ReactNode;
    onRecoveryBack?: () => void;
    presented?: boolean;
    returnedFromPasswordRecovery?: boolean;
}>) {
    const auth = useAuth();
    const router = useRouter();
    const { step, server } = useLocalSearchParams<{ step?: string | string[]; server?: string | string[] }>();
    const homeStepRequested = (Array.isArray(step) ? step[0] : step) === 'home';
    const suppliedHomeAddress = React.useMemo(() => {
        // A page opened inside the App mounts before the web address names its Home, and a phone has no web address.
        const named = homeStepRequested ? canonicalizeServerUrl((Array.isArray(server) ? server[0] : server) ?? '') : null;
        return named && readWebServerUrlOverrideFromLocation()?.serverUrl !== named
            ? { serverUrl: named, isAdmitted: false }
            : readWebServerEntry();
    }, []);
    const clearSuppliedHomeAddress = React.useCallback(() => {
        if (suppliedHomeAddress) consumeWebServerUrlOverrideFromLocation({ serverUrl: suppliedHomeAddress.serverUrl, retainSelection: true });
    }, [suppliedHomeAddress]);
    const isLandscape = useIsLandscape();
    const isDesktopShell = React.useMemo(() => isDesktopHost(), []);
    const { authEntryOptions, accountServiceEntry, showSelectedSignInService } = useWelcomeAuthEntryOptions();
    const selectAccountService = React.useCallback<AccountServiceSelectionFormProps['onSelect']>(async (entered, options) => {
        const result = await selectAccountServiceEndpoint(entered, options);
        if (result.kind === 'selected') showSelectedSignInService();
        return result;
    }, [showSelectedSignInService]);
    const accountContinuationIntent = React.useMemo<AccountContinuationIntent>(() => (
        authEntryOptions.requestedHomeTarget && authEntryOptions.observedHomeServerIdentityId
            ? { kind: 'enter', target: { kind: 'explicit', homeServerIdentityId: authEntryOptions.observedHomeServerIdentityId } }
            : { kind: 'enter', target: { kind: 'automatic' } }
    ), [authEntryOptions.observedHomeServerIdentityId, authEntryOptions.requestedHomeTarget]);
    const shellChromeHost = resolveAppShellChromeHost({
        isAuthenticated: false,
        isDesktopHost: isDesktopShell,
        isTablet: false,
        isTerminalConnectRoute: false,
    });

    React.useEffect(() => {
        if (!props.clearPendingSetupIntentOnMount) {
            return;
        }
        clearPendingSetupIntent();
    }, [props.clearPendingSetupIntentOnMount]);

    const signInEntryReturn = React.useContext(WizardAuthReturnRouteContext);
    /**
     * Unauthenticated Welcome sign-in against the selected sign-in service (A7 / G02-2).
     *
     * Every fact comes from the service's own advertisement: the immutable endpoint URL, its
     * observed stable identity, and its canonical audience. The focused Home is never read, the
     * ordinary Home OAuth custody namespace is never written, and no Home runtime is constructed.
     */
    const continueWithAccountServiceProvider = React.useCallback(async (request: WelcomeAuthenticationMethod, context: WelcomeAuthenticationActionContext) => {
        if (request.authority.purpose !== 'account_service' || (request.execution.kind !== 'oauth' && request.execution.kind !== 'mtls')) return;
        const service = request.authority.service;
        const currentDiscovery = accountServiceEntry.discovery;
        if (accountServiceEntry.status !== 'ready' || !currentDiscovery
            || currentDiscovery.endpointUrl !== service.endpointUrl
            || currentDiscovery.serverIdentityId !== service.serverIdentityId) return;
        const launchInput = {
            authority: service,
            intent: accountContinuationIntent,
            returnTo: AUTHENTICATED_ACCOUNT_ENTRY_ROUTE,
            accountEntryReturnTo: resolveWizardAuthReturnToRoute(signInEntryReturn?.returnTo),
            transport: accountServiceEntry.transport,
            signal: context.signal,
            automatic: context.automatic,
            onBrowserHandoff: (handoff: AccountServiceBrowserHandoff) => context.presentOAuthBrowserWait?.({
                ...handoff,
                destination: { kind: 'find_homes' },
            }),
        };
        const outcome = request.execution.kind === 'mtls'
            ? await launchAccountServiceCertificateAuthentication({ ...launchInput, execution: request.execution,
                authenticationActions: currentDiscovery.authenticationActions })
            : await launchAccountServiceOAuthAuthentication({ ...launchInput, execution: request.execution, presentation: request.method.presentation });
        if (outcome.kind === 'failed') context.presentAuthenticationProblem?.({ kind: 'sign_in_failed', ...outcome.presentation });
    }, [accountContinuationIntent, accountServiceEntry, signInEntryReturn]);

    const continueWithHomeAuthentication = React.useCallback(async function continueWithHomeAuthentication(request: WelcomeAuthenticationMethod, context: WelcomeAuthenticationActionContext) {
        // Creating an account with a new key waits on its own button, then Home takes Welcome's place.
        const onButton = request.execution.kind === 'generated_key';
        let signedIn = false;
        const outcome = await executeHomeAuthentication({
            request,
            loginWithCredentials: async (credentials, options) => {
                const result = await auth.loginWithCredentials(credentials, options);
                signedIn = result.kind === 'completed';
                return result;
            },
            ...(onButton ? { progress: {
                started: () => beginHomeArrival({ onButton: true }),
                failed: async (message) => {
                    context.signal.addEventListener('abort', cancelHomeArrival, { once: true });
                    const again = await failHomeArrival(message);
                    context.signal.removeEventListener('abort', cancelHomeArrival);
                    return again;
                },
            } } : {}),
            returnTo: resolveWizardAuthReturnToRoute(signInEntryReturn?.returnTo),
            ...(authEntryOptions.homeTransport ? { transport: authEntryOptions.homeTransport } : {}),
            ...(authEntryOptions.verifiedServerFeatures ? { verifiedServerFeatures: authEntryOptions.verifiedServerFeatures } : {}),
            signal: context.signal,
            ...(context.automatic ? { automatic: context.automatic } : { confirmCertificateGateway: true }),
            ...(context.chooseAnotherCertificate ? { chooseAnotherCertificate: context.chooseAnotherCertificate } : {}),
            retryServerCheck: authEntryOptions.retryServerCheck,
            onProvisioned: trackAccountCreated,
            onBrowserHandoff: (handoff) => context.presentOAuthBrowserWait?.({
                ...handoff,
                destination: { kind: 'home', label: authEntryOptions.homeLabel ?? undefined },
            }),
        });
        if (onButton) {
            if (!signedIn) cancelHomeArrival();
            // The button stays the one at work until Home is there.
            await whenHomeArrivalEnds();
            return;
        }
        if (outcome.kind === 'certificate_failed' || outcome.kind === 'sign_in_failed') {
            context.presentAuthenticationProblem?.(outcome);
            return;
        }
        // Every native email/password action owns a controller the generic
        // helper deliberately refuses to run. Welcome hosts the same shared
        // controller the auth-entry surface embeds, as its next workflow step.
        if (outcome.kind !== 'no_effect' || outcome.reason !== 'delegated_email_password') return;
        if (request.authority.purpose !== 'home' || request.execution.kind !== 'email_password') return;
        const resolvedTarget = resolveHomeAuthenticationTarget(request.authority.target);
        if (!resolvedTarget || context.signal.aborted) return;
        const execution = request.execution;
        const { emailProvision } = context;
        context.presentEmailPassword({
            target: {
                ...resolvedTarget,
                ...(authEntryOptions.homeTransport?.runtimeOrigin
                    ? { runtimeOrigin: authEntryOptions.homeTransport.runtimeOrigin }
                    : {}),
                ...(authEntryOptions.homeTransport?.homeCarrier
                    ? { homeCarrier: authEntryOptions.homeTransport.homeCarrier }
                    : {}),
            },
            recoveryTarget: resolvedTarget.serverIdentityId,
            action: execution.action,
            mode: execution.mode,
            ...(execution.recommendedProvisionMode ? { recommendedProvisionMode: execution.recommendedProvisionMode } : {}),
            ...(execution.passwordReset ? { passwordReset: execution.passwordReset } : {}),
            ...(authEntryOptions.homeLabel ? { homeLabel: authEntryOptions.homeLabel } : {}),
            signal: context.signal,
            ...(emailProvision ? {
                onOpenEmailProvision: () => continueWithHomeAuthentication(emailProvision, {
                    signal: context.signal,
                    presentEmailPassword: context.presentEmailPassword,
                    presentOAuthBrowserWait: context.presentOAuthBrowserWait,
                }),
            } : {}),
            // Welcome has no other mounted step behind this one, so a Connect
            // whose exact-Home activation is blocked has nowhere to report it.
            // The step owns that arrival: it stays with the shared focus-only
            // retry and leaves only once Account Security is reached.
            ...(execution.action === 'connect'
                ? {
                    reachExactHome: async () => await openAccountSecurityForHome({
                        serverId: resolvedTarget.serverId ?? resolvedTarget.serverIdentityId,
                        router,
                        refreshAuth: auth.refreshFromActiveServer,
                        intent: ACCOUNT_SECURITY_EMAIL_PASSWORD_CONNECT_INTENT,
                    }),
                }
                : {}),
            onAuthenticated: async (result) => {
                return await completeEmailPasswordAuthentication({
                    outcome: result,
                    target: {
                        serverUrl: resolvedTarget.canonicalServerUrl,
                        serverId: resolvedTarget.serverId ?? resolvedTarget.serverIdentityId,
                    },
                    signal: context.signal,
                    loginWithCredentials: auth.loginWithCredentials,
                    onCompleted: async () => {
                        if (execution.action === 'provision') await trackAccountCreated();
                    },
                });
            },
        });
    }, [auth.loginWithCredentials, auth.refreshFromActiveServer, authEntryOptions.homeLabel, authEntryOptions.homeTransport, authEntryOptions.retryServerCheck, authEntryOptions.verifiedServerFeatures, router, signInEntryReturn]);

    const resolvedInitialStepId = React.useMemo((): WizardStepId | undefined => {
        if (props.initialStepId) {
            return props.initialStepId;
        }
        if (suppliedHomeAddress && !suppliedHomeAddress.isAdmitted) return 'connect_home';
        if (homeStepRequested) return 'relay_select';
        const candidate = readDebugWebQueryParam('happier_wizard_step');
        if (!candidate) {
            return undefined;
        }

        try {
            getWizardStepDefinition(candidate as WizardStepId);
            return candidate as WizardStepId;
        } catch {
            return undefined;
        }
    }, [homeStepRequested, props.initialStepId, suppliedHomeAddress]);

    // The Updates entry is the workflow pane's bottom-right footer control (end of the welcome help row, same corner on
    // later steps).
    const shellChrome = shellChromeHost === 'unauth-shell' ? <SignedOutWindowControls /> : null;
    const workflowFooterAccessory = shellChromeHost === 'unauth-shell'
        ? <UpdatesEntry variant="footer" testID="preauth-updates-entry" />
        : null;

    // The password recovery page is drawn here too, in the wizard's place.
    const wizardPresented = props.presented !== false && !props.recovery;
    const wizardSurfaceProps = {
        testID: props.testID ?? 'onboarding-wizard',
        layout: isLandscape ? 'landscape' as const : 'portrait' as const,
        isDesktopShell,
        wizardChromeMode: 'bare' as const,
        wizardLayoutPresentation: isDesktopShell ? 'fullscreen' as const : undefined,
        authEntryOptions,
        isHomeAuthenticated: auth.isAuthenticated,
        presented: wizardPresented,
        returnedFromPasswordRecovery: props.returnedFromPasswordRecovery,
        accountServiceEntry,
        accountContinuationIntent,
        accountEntryReturnTo: resolveWizardAuthReturnToRoute(signInEntryReturn?.returnTo),
        initialStepId: resolvedInitialStepId,
        initialServerUrl: suppliedHomeAddress && !suppliedHomeAddress.isAdmitted ? suppliedHomeAddress.serverUrl : undefined,
        onInitialServerUrlConnected: suppliedHomeAddress ? clearSuppliedHomeAddress : undefined,
        onContinueWithAccountServiceProvider: continueWithAccountServiceProvider,
        onContinueWithHomeAuthentication: continueWithHomeAuthentication,
        hasPendingDestination: signInEntryReturn !== null,
        onAccountDirectoryKeyResult: () => {},
        onSelectAccountService: selectAccountService,
    };

    const controller = useOnboardingWizardController(wizardSurfaceProps);
    const wizardFallback = (
        <OnboardingWizardSurfacePresentation
            {...wizardSurfaceProps}
            controller={controller}
        />
    );
    const stepId = props.recovery ? 'e2ee-password-recovery' : controller.stepId;
    // The Welcome's light dims while the sign-in service, or the Home this page signs in to, cannot be reached.
    const unreachable = accountServiceEntry.status === 'unavailable'
        || (authEntryOptions.homeTarget != null && authEntryOptions.serverAvailability === 'unavailable'
            && accountServiceEntry.selectedInWelcome !== true
            && (authEntryOptions.requestedHomeTarget != null || accountServiceEntry.status === 'not_offered'));
    const planet = props.recovery ? undefined
        : controller.stepId === 'welcome' && unreachable ? 'welcomeDim'
            : getWizardStepDefinition(controller.stepId).planet;
    const shellTestID = props.testID ?? (props.recovery ? 'unauth-shell-e2ee-password-recovery' : resolveUnauthShellRouteTestId(controller.stepId));
    const renderClassicShell = (children: React.ReactNode) => (
        <View style={{ flex: 1 }}>
            <UnauthenticatedSplitShell
                stepId={stepId}
                isWelcomeStep={stepId === 'welcome'}
                planet={planet}
                showMobileWordmark={!!props.recovery}
                onBack={props.recovery ? props.onRecoveryBack : controller.onBack ?? undefined}
                backLocked={!props.recovery && controller.navigationLocked}
                wizardBrowserBack={!props.recovery && !auth.isAuthenticated && wizardPresented}
                footerAccessory={props.recovery ? undefined : workflowFooterAccessory}
                testID={shellTestID}
            >
                {children}
            </UnauthenticatedSplitShell>
            {shellChrome}
        </View>
    );

    return renderClassicShell(props.recovery ?? wizardFallback);
});
