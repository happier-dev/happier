import * as React from 'react';
import { ConnectedHomePane } from '@/components/homes/add/ConnectedHomePane';
import { View } from 'react-native';

import type { AuthEntryOptions } from '@/components/account/auth/useAuthEntryOptions';
import type { AccountServiceEntryOptions } from '@/components/account/auth/useAccountServiceEntryOptions';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { StepFieldGroup, StepFieldHelp, StepForm } from '@/components/onboarding/unauthShell/StepFormParts';
import { t } from '@/text';

import { normalizeServerUrl } from '@/sync/domains/server/activeServerSwitch';

import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { ServerReachabilityRemediationCard } from '@/components/settings/server/sections/ServerReachabilityRemediationCard';
import type {
    EndpointReachabilityRemediation,
    EndpointReachabilityRemediationAction,
} from '@/components/serverReachability/remediation';
import type { RelayAccessProviderId } from '@happier-dev/cli-common/relayAccess/catalog';
import type { RelayAccessTaskTarget } from '@happier-dev/cli-common/systemTasks';
import type { RelayAccessControlOptions } from '@/components/settings/server/relayAccess/useRelayAccessControl';
import { RelayAccessPrerequisitesStep } from '@/components/onboarding/steps/relayAccess/RelayAccessPrerequisitesStep';
import type { SystemTaskRunState } from '@/components/systemTasks/types';

import { SecretKeyLoginEmbedded } from '@/components/onboarding/restore/SecretKeyLoginEmbedded';
import { WelcomeDecisionPanel } from '../preAuth/WelcomeDecisionPanel';
import { HomeAddForm } from '@/components/homes/add/HomeAddForm';
import { SecretKeyLoginForm } from '@/components/account/restore/SecretKeyLoginForm';
import { EmailPasswordAuthStep, type EmailPasswordAuthStepRequest } from '@/components/account/auth/emailPassword/EmailPasswordAuthStep';
import { CertificateAuthenticationProblem } from '@/components/account/auth/CertificateAuthenticationProblem';
import type { CertificateAuthenticationFailure } from '@/auth/flows/executeHomeAuthentication';
import { OAuthBrowserWaitStep, type OAuthBrowserWait } from '@/components/account/auth/OAuthBrowserWaitStep';
import { resolveHomeAuthenticationTarget } from '@/auth/flows/resolveHomeAuthenticationTarget';
import { AccountServiceSelectionForm, type AccountServiceSelectionFormProps } from '@/components/account/auth/AccountServiceSelectionForm';
import { readAccountServiceDisplayName } from '@/components/account/auth/accountServiceDisplayName';
import { AccountDirectoryKeyLoginForm, type AccountDirectoryKeyLoginOutcome } from '@/components/account/auth/AccountDirectoryKeyLoginForm';
import { AccountServiceHomeAuthenticationAdapter } from '@/components/account/auth/AccountServiceHomeAuthenticationAdapter';
import { AccountServiceContinuation } from '@/components/account/auth/AccountServiceContinuation';
import type { AccountPostAuthInput, AccountPostAuthResult } from '@/sync/ops/accountDirectory/completeAccountServicePostAuth';
import { AUTHENTICATED_ACCOUNT_ENTRY_ROUTE } from '@/components/navigation/accountEntry/authenticatedAccountEntryRoute';
import type { AccountContinuationIntent } from '@happier-dev/cli-common/accountService';
import type { WelcomeAuthenticationMethod } from '../preAuth/composeWelcomeEntryModel';

import type { RemoteSshChecklistMode } from '../checklists/remoteSsh/types';
import type { WizardStepId } from '../state/wizardTypes';
import { ConfirmSwitchRelayStep, type RelaySwitchDecision } from '../steps/ConfirmSwitchRelayStep';

import type { OnboardingWizardSurfaceStyles } from './OnboardingWizardSurface.styles';

const LazyLocalRelayAccessControlSection = retryableLazy(() =>
    import('@/components/settings/server/localControl/LocalRelayAccessControlSection').then((module) => ({
        default: module.LocalRelayAccessControlSection,
    })),
);
const LazyRelayHostLocalChecklistStep = retryableLazy(() =>
    import('../checklists/relayHostLocal/RelayHostLocalChecklistStep').then((module) => ({
        default: module.RelayHostLocalChecklistStep,
    })),
);
const LazyRemoteSshChecklistStep = retryableLazy(() =>
    import('../checklists/remoteSsh/RemoteSshChecklistStep').then((module) => ({
        default: module.RemoteSshChecklistStep,
    })),
);
const LazyWebDesktopRelayHostHandoffContent = retryableLazy(() =>
    import('@/components/onboarding/steps/webDesktop/WebDesktopRelayHostHandoffContent').then((module) => ({
        default: module.WebDesktopRelayHostHandoffContent,
    })),
);
const LazyRestoreIndexEmbedded = retryableLazy(() =>
    import('@/components/onboarding/restore/RestoreIndexEmbedded').then((module) => ({
        default: module.RestoreIndexEmbedded,
    })),
);
const LazyLostAccessEmbedded = retryableLazy(() =>
    import('@/components/onboarding/restore/LostAccessEmbedded').then((module) => ({
        default: module.LostAccessEmbedded,
    })),
);
const LazyBackgroundServiceHandoff = retryableLazy(() =>
    import('./OnboardingWizardBackgroundServiceHandoff').then((module) => ({
        default: module.OnboardingWizardBackgroundServiceHandoff,
    })),
);

type WizardPrimaryOverride = Readonly<{
    label: string;
    disabled: boolean;
    onPress: (() => void) | (() => Promise<void>);
}>;

type WizardBackOverride = Readonly<{
    hidden?: boolean;
    label?: React.ReactNode;
    onPress?: () => void;
}>;

type WizardSkipOverride = Readonly<{
    hidden?: boolean;
    label?: React.ReactNode;
    disabled?: boolean;
    onPress?: () => void;
}>;

export function renderOnboardingWizardStepBody(params: Readonly<{
    stepId: WizardStepId;
    testIDPrefix: string;
    styles: OnboardingWizardSurfaceStyles;
    theme: Readonly<{ colors: Readonly<{ text: Readonly<{ secondary: string }> }> }>;

    layout: 'portrait' | 'landscape';
    isDesktopShell: boolean;
    authEntryOptions: AuthEntryOptions;
    accountServiceEntry?: AccountServiceEntryOptions;
    accountContinuationIntent: AccountContinuationIntent;
    accountEntryReturnTo?: string;
    accountDirectoryKeyRequest: WelcomeAuthenticationMethod | null;
    emailPasswordRequest: EmailPasswordAuthStepRequest | null;
    oauthBrowserWait: OAuthBrowserWait | null;
    certificateOutcome?: CertificateAuthenticationFailure;
    onRetryCertificate: () => void;
    onRestoreCertificateAccount: () => void;
    onEmailPasswordClose: () => void;
    accountDirectoryHomeRecovery: Readonly<{
        kind: 'home_auth' | 'continuation';
        input: AccountPostAuthInput;
        previous: AccountPostAuthResult;
        homeServerIdentityId: string;
    }> | null;

    canScanQr: boolean;
    welcomeHasKnownRelay: boolean;
    welcomeHasAuthActions: boolean;
    allowRelaySelection: boolean;
    canCreatePersonalHome: boolean;

    relaySelectBody: React.ReactNode;

    urlDraft: string;
    onUrlDraftChange: (next: string) => void;
    onHomeAddressSubmit?: () => Promise<void>;
    homeAddressChecking: boolean;
    homeAddressError: string | null;

    relaySelectionServerUrl: string | null;
    confirmRelayUrl: string | null;
    serverProfileId: string | null;
    relayAccessTarget: RelayAccessTaskTarget;
    runWithRelayAccessTarget?: RelayAccessControlOptions['runWithTarget'];
    relayAccessRemoteHost?: RelayAccessControlOptions['remoteHost'];
    lastKnownSnapshotRelayUrl: string;
    reachabilityRemediation: EndpointReachabilityRemediation | null;
    reachabilityRemediationTaskSnapshot: SystemTaskRunState | null;
    reachabilityRemediationError: string | null;
    onReachabilityRemediationAction: (actionId: EndpointReachabilityRemediationAction['id']) => Promise<void>;
    onRelayAccessShareUrlChange: (shareUrl: string | null) => void;

    relaySwitchDecision: RelaySwitchDecision;
    onRelaySwitchDecisionChange: (next: RelaySwitchDecision) => void;


    onWizardPrimaryChange: (next: WizardPrimaryOverride | null) => void;
    onWizardBackChange: (next: WizardBackOverride | null) => void;
    onWizardSkipChange: (next: WizardSkipOverride | null) => void;

    relayAccessProviderId: RelayAccessProviderId | null;
    onRelayAccessProviderIdChange: (next: RelayAccessProviderId | null) => void;
    onRelayAccessProviderDetailsRequested: (providerId: RelayAccessProviderId) => void;

    onContinueWithAccountServiceProvider?: (request: WelcomeAuthenticationMethod) => Promise<void> | void;
    onContinueWithAccountServiceKey?: (request: WelcomeAuthenticationMethod) => Promise<void> | void;
    onAccountDirectoryKeyResult: (result: AccountDirectoryKeyLoginOutcome) => Promise<void> | void;
    onAccountServiceReauthenticate: (input: AccountPostAuthInput) => Promise<void> | void;
    onChooseAccountService?: () => Promise<void> | void;
    onContinueWithHomeAuthentication?: (request: WelcomeAuthenticationMethod, emailProvision?: WelcomeAuthenticationMethod) => Promise<void> | void;
    onSelectAccountService: AccountServiceSelectionFormProps['onSelect'];
    onAccountServiceSelectionBack: () => void;
    onAccountDirectoryKeyBack: () => void;
    onOpenAccountDirectoryHomeAuthentication: (input: AccountPostAuthInput, homeServerIdentityId: string, previous: AccountPostAuthResult) => void;
    onAccountDirectoryHomeAuthenticationResult: (result: AccountPostAuthResult, input?: AccountPostAuthInput) => Promise<void> | void;
    onAccountDirectoryHomeAuthenticationBack: () => void;


    onOpenRelaySelectionFromWelcome: () => void;
    /** Absent when setup policy does not allow adding a Home by its address. */
    onOpenConnectHome?: () => void;
    onBackToWelcome: () => void;
    /** A supplied Home address the connect step starts with, and who learns that it was reached. */
    connectHomeInitialAddress?: string;
    onConnectHomeReached?: () => void;
    onConnectHomeFocused?: () => void;
    onOpenRelaySelectionFromAuth: () => void;
    onCreatePersonalHome?: () => void;
    preparedHome?: React.ComponentProps<typeof ConnectedHomePane>;

    onOpenRestore: () => void;
    onOpenLostAccess: () => void;
    onOpenSecretKeyLogin: () => void;
    onRestoreBackToAuth: () => void;
    onRestoreNavigationLockChange: (locked: boolean) => void;
    restoreInitialView?: 'qr' | 'scanner' | 'paste';
    restoreTargetProfileId?: string;

    onRelayAccessAdvance: () => void;
    onHostRelayRemoteAdvance: () => void;
    onHostRelayRemoteCancel: () => void;

    onRemoteRelayRuntimeCompleted: (payload: Readonly<{
        machineId: string | null;
        relayRuntimeUrl: string | null;
        relayAccessTarget: RelayAccessTaskTarget | null;
        relayAccessRemoteHost?: RelayAccessControlOptions['remoteHost'];
        runWithRelayAccessTarget?: RelayAccessControlOptions['runWithTarget'];
        mode: RemoteSshChecklistMode;
    }>) => void;
}>): React.ReactNode {
    if (params.stepId === 'welcome') {
        return (
            <WelcomeDecisionPanel
                authEntryOptions={params.authEntryOptions}
                accountServiceEntry={params.accountServiceEntry}
                onContinueWithAccountServiceProvider={params.onContinueWithAccountServiceProvider}
                onContinueWithAccountServiceKey={params.onContinueWithAccountServiceKey}
                onChooseAccountService={params.onChooseAccountService}
                onContinueWithHomeAuthentication={params.onContinueWithHomeAuthentication}
                onOpenRestore={params.onOpenRestore}
                onOpenSecretKeyLogin={params.onOpenSecretKeyLogin}
                onChangeRelay={params.allowRelaySelection ? params.onOpenRelaySelectionFromWelcome : () => {}}
                canChangeHome={params.allowRelaySelection}
                canScanQr={params.canScanQr}
                canCreatePersonalHome={params.canCreatePersonalHome}
                onCreatePersonalHome={params.canCreatePersonalHome ? params.onCreatePersonalHome : undefined}
                onConnectHomeDirectly={params.onOpenConnectHome}
            />
        );
    }

    if (params.stepId === 'connect_home') {
        // The add-a-Home owner, in page: its sign-in pane takes the wizard's back control to return to
        // the address; from the address pane the wizard's own back returns to the welcome.
        return (
            <HomeAddForm
                layout="step"
                testID={`${params.testIDPrefix}-connect-home`}
                initialPath="direct"
                initialAddress={params.connectHomeInitialAddress}
                onClose={params.onBackToWelcome}
                onBackChange={params.onWizardBackChange}
                onHomeConnected={params.onConnectHomeReached}
                onFocusedHome={params.onConnectHomeFocused}
            />
        );
    }

    if (params.stepId === 'auth_oauth_browser_wait') {
        return params.oauthBrowserWait ? <OAuthBrowserWaitStep wait={params.oauthBrowserWait} /> : null;
    }

    if (params.stepId === 'auth_certificate') {
        return params.certificateOutcome ? <CertificateAuthenticationProblem
            outcome={params.certificateOutcome}
            onRetry={params.onRetryCertificate}
            onRestore={params.onRestoreCertificateAccount}
        /> : null;
    }

    if (params.stepId === 'auth_email_password') {
        // The pane's back chevron is this step's way back; the panel keeps its own
        // Back only for the escapes that leave the surface (recovery key).
        return params.emailPasswordRequest ? (
            <EmailPasswordAuthStep
                {...params.emailPasswordRequest}
                showBackAction={false}
                onClose={params.onEmailPasswordClose}
            />
        ) : null;
    }

    if (params.stepId === 'auth_service_select') {
        return (
            <AccountServiceSelectionForm
                currentEndpoint={params.accountServiceEntry?.endpoint ?? null}
                onBack={params.onAccountServiceSelectionBack}
                onSelect={params.onSelectAccountService}
            />
        );
    }

    if (params.stepId === 'relay_select') {
        return (
            <View testID="relay-select-route-content" style={params.styles.relaySelectRouteContent}>
                {params.relaySelectBody}
            </View>
        );
    }

    if (params.stepId === 'relay_enter_url') {
        // The step's heading names the field, so the field carries that name for assistive technology only and
        // the line under it says what happens next (the shared signed-out form anatomy).
        return (
            <StepForm>
                <StepFieldGroup>
                    <FieldTextInput
                        testID={`${params.testIDPrefix}-relay-url-input`}
                        monospace
                        placeholderIsValue
                        textAlign="center"
                        placeholder={t('homesJourneys.homeAddressPlaceholder')}
                        autoCapitalize="none"
                        keyboardType="url"
                        value={params.urlDraft}
                        editable={!params.homeAddressChecking}
                        onChangeText={params.onUrlDraftChange}
                        returnKeyType="go"
                        onSubmitEditing={() => { void params.onHomeAddressSubmit?.(); }}
                        accessibilityLabel={t('setupOnboarding.homeAddressStep.title')}
                    />
                    {params.homeAddressError || params.reachabilityRemediationError ? (
                        <StepFieldHelp tone="error">{params.homeAddressError ?? params.reachabilityRemediationError}</StepFieldHelp>
                    ) : (
                        <StepFieldHelp>{t('setupOnboarding.homeAddressStep.pairingHelp')}</StepFieldHelp>
                    )}
                </StepFieldGroup>
                {params.reachabilityRemediation ? (
                    <ServerReachabilityRemediationCard
                        remediation={params.reachabilityRemediation}
                        taskSnapshot={params.reachabilityRemediationTaskSnapshot}
                        onAction={params.onReachabilityRemediationAction}
                    />
                ) : null}
            </StepForm>
        );
    }

    if (params.stepId === 'background_service_handoff') {
        return (
            <React.Suspense fallback={null}>
                <LazyBackgroundServiceHandoff testIDPrefix={params.testIDPrefix} serverUrl={params.relaySelectionServerUrl ?? ''} />
            </React.Suspense>
        );
    }

    if (params.stepId === 'host_relay_local') {
        return (
            <React.Suspense fallback={null}>
                <LazyRelayHostLocalChecklistStep
                    testID={`${params.testIDPrefix}-relay-host-local`}
                    onStart={params.onCreatePersonalHome}
                    onWizardPrimaryChange={params.onWizardPrimaryChange}
                />
            </React.Suspense>
        );
    }

    if (params.stepId === 'relay_access') {
        const upstreamUrl = params.relaySelectionServerUrl ? normalizeServerUrl(params.relaySelectionServerUrl.trim()) : null;
        return (
            <React.Suspense fallback={null}>
                <LazyLocalRelayAccessControlSection
                    upstreamUrl={upstreamUrl}
                    serverProfileId={params.serverProfileId}
                    target={params.relayAccessTarget}
                    runWithTarget={params.runWithRelayAccessTarget}
                    remoteHost={params.relayAccessRemoteHost}
                    presentation="wizard"
                    onShareUrlChange={params.onRelayAccessShareUrlChange}
                    onWizardPrimaryChange={params.onWizardPrimaryChange}
                    onRequestAdvance={params.onRelayAccessAdvance}
                    onWizardSelectedProviderIdChange={params.onRelayAccessProviderIdChange}
                    onWizardRequestProviderDetails={params.onRelayAccessProviderDetailsRequested}
                    wizardSelectedProviderId={params.relayAccessProviderId}
                />
            </React.Suspense>
        );
    }

    if (params.stepId === 'relay_access_prereqs') {
        const upstreamUrl = params.relaySelectionServerUrl ? normalizeServerUrl(params.relaySelectionServerUrl.trim()) : null;
        return (
            <RelayAccessPrerequisitesStep
                testID={`${params.testIDPrefix}-relay-access-prereqs`}
                providerId={params.relayAccessProviderId}
                upstreamUrl={upstreamUrl}
                serverProfileId={params.serverProfileId}
                target={params.relayAccessTarget}
                runWithTarget={params.runWithRelayAccessTarget}
                remoteHost={params.relayAccessRemoteHost}
                onWizardPrimaryChange={params.onWizardPrimaryChange}
                onRequestAdvance={params.onRelayAccessAdvance}
            />
        );
    }

    if (params.stepId === 'host_relay_remote') {
        const relayUrl = params.relaySelectionServerUrl ?? '';
        const fallbackRelayUrl = params.lastKnownSnapshotRelayUrl || '';
        return (
            <React.Suspense fallback={null}>
                <LazyRemoteSshChecklistStep
                    testID={`${params.testIDPrefix}-remote-ssh`}
                    mode="remoteRelayHost"
                    relayUrl={relayUrl || fallbackRelayUrl}
                    webappUrl={relayUrl || fallbackRelayUrl || undefined}
                    initialInstallRelayRuntime={true}
                    onWizardPrimaryChange={params.onWizardPrimaryChange}
                    onWizardBackChange={params.onWizardBackChange}
                    onWizardSkipChange={params.onWizardSkipChange}
                    onCompleted={params.onRemoteRelayRuntimeCompleted}
                    onRequestAdvance={params.onHostRelayRemoteAdvance}
                    onCancel={params.onHostRelayRemoteCancel}
                />
            </React.Suspense>
        );
    }

    if (params.stepId === 'confirm_switch_relay') {
        return (
            <>
                <ConfirmSwitchRelayStep
                    testIDPrefix={params.testIDPrefix}
                    relayUrl={params.confirmRelayUrl ?? ''}
                    decision={params.relaySwitchDecision}
                    onDecisionChange={params.onRelaySwitchDecisionChange}
                />
                {params.reachabilityRemediation ? (
                    <ServerReachabilityRemediationCard
                        remediation={params.reachabilityRemediation}
                        taskSnapshot={params.reachabilityRemediationTaskSnapshot}
                        onAction={params.onReachabilityRemediationAction}
                    />
                ) : null}
                {params.reachabilityRemediationError ? (
                    <Text style={params.styles.urlHint}>{params.reachabilityRemediationError}</Text>
                ) : null}
            </>
        );
    }

    if (params.stepId === 'auth') {
        if (params.preparedHome) return <ConnectedHomePane {...params.preparedHome} />;
        return (
            <>
                <View style={params.styles.authEntryWrapper}>
                    <WelcomeDecisionPanel
                        showGreeting={false}
                        authEntryOptions={params.authEntryOptions}
                        accountServiceEntry={params.accountServiceEntry}
                        onContinueWithAccountServiceProvider={params.onContinueWithAccountServiceProvider}
                        onContinueWithAccountServiceKey={params.onContinueWithAccountServiceKey}
                        onChooseAccountService={params.onChooseAccountService}
                        onContinueWithHomeAuthentication={params.onContinueWithHomeAuthentication}
                        onOpenRestore={params.onOpenRestore}
                        onOpenSecretKeyLogin={params.onOpenSecretKeyLogin}
                        onChangeRelay={params.onOpenRelaySelectionFromAuth}
                        canChangeHome={params.allowRelaySelection}
                        canScanQr={params.canScanQr}
                        canCreatePersonalHome={params.canCreatePersonalHome}
                        onCreatePersonalHome={params.canCreatePersonalHome ? params.onCreatePersonalHome : undefined}
                        onConnectHomeDirectly={params.onOpenConnectHome}
                    />
                </View>
                <View style={params.styles.scanCtaBlock}>
                    <RoundButton
                        testID={`${params.testIDPrefix}-lost-access`}
                        size="small"
                        display="inverted"
                        title={t('setupOnboarding.authLostAccessTitle')}
                        onPress={params.onOpenLostAccess}
                    />
                </View>
            </>
        );
    }

    if (params.stepId === 'desktop_handoff') {
        return (
            <React.Suspense fallback={null}>
                <LazyWebDesktopRelayHostHandoffContent testID={`${params.testIDPrefix}-desktop-handoff`} />
            </React.Suspense>
        );
    }

    if (params.stepId === 'auth_restore') {
        return (
            <View testID="restore-route-content">
                <React.Suspense fallback={null}>
                    <LazyRestoreIndexEmbedded
                        entryIntent="enter_home"
                        onBack={params.onRestoreBackToAuth}
                        onOpenSecretKeyLogin={params.onOpenSecretKeyLogin}
                        initialView={params.restoreInitialView}
                        reverseTargetProfileId={params.restoreTargetProfileId}
                        onNavigationLockChange={params.onRestoreNavigationLockChange}
                        onOpenLostAccess={params.onOpenLostAccess}
                        renderAdditionalSignInWays={(onLeave, leading, onOpenTerminalLink, approvalVisible) => <WelcomeDecisionPanel
                            showGreeting={false}
                            restoreWays
                            restoreApprovalVisible={approvalVisible}
                            waysLeading={leading}
                            onLeaveRestore={onLeave}
                            onOpenTerminalLink={onOpenTerminalLink}
                            authEntryOptions={params.authEntryOptions}
                            accountServiceEntry={params.accountServiceEntry}
                            onContinueWithAccountServiceProvider={params.onContinueWithAccountServiceProvider}
                            onContinueWithAccountServiceKey={params.onContinueWithAccountServiceKey}
                            onChooseAccountService={params.onChooseAccountService}
                            onContinueWithHomeAuthentication={params.onContinueWithHomeAuthentication}
                            onOpenRestore={params.onOpenRestore}
                            onChangeRelay={params.onOpenRelaySelectionFromAuth}
                        />}
                    />
                </React.Suspense>
            </View>
        );
    }

    if (params.stepId === 'auth_secret_key') {
        const homeRecovery = params.accountDirectoryHomeRecovery;
        if (homeRecovery?.kind === 'home_auth') {
            return <AccountServiceHomeAuthenticationAdapter
                input={homeRecovery.input}
                previous={homeRecovery.previous}
                homeServerIdentityId={homeRecovery.homeServerIdentityId}
                returnTo={AUTHENTICATED_ACCOUNT_ENTRY_ROUTE}
                accountEntryReturnTo={params.accountEntryReturnTo}
                onResult={params.onAccountDirectoryHomeAuthenticationResult}
                onBack={params.onAccountDirectoryHomeAuthenticationBack}
            />;
        }
        if (homeRecovery?.kind === 'continuation') {
            return <AccountServiceContinuation
                input={homeRecovery.input}
                result={homeRecovery.previous}
                onResult={params.onAccountDirectoryHomeAuthenticationResult}
                onReauthenticate={params.onAccountServiceReauthenticate}
                onOpenHomeAuthentication={params.onOpenAccountDirectoryHomeAuthentication}
                onBack={params.onAccountDirectoryHomeAuthenticationBack}
            />;
        }
        const request = params.accountDirectoryKeyRequest;
        if (request?.authority.purpose === 'account_service') {
            const service = request.authority.service;
            const accountServiceEntry = params.accountServiceEntry;
            const discovery = accountServiceEntry?.status === 'ready'
                ? accountServiceEntry.discovery
                : null;
            const serviceName = readAccountServiceDisplayName({
                url: service.endpointUrl,
                serverIdentityId: service.serverIdentityId,
                savedName: accountServiceEntry?.endpoint.displayName,
                advertisedName: discovery?.accountServiceDisplayName,
            }) ?? t('welcome.yourSignInService');
            return (
                <AccountDirectoryKeyLoginForm
                    returnTo={params.accountEntryReturnTo}
                    service={service}
                    serviceName={serviceName}
                    intent={params.accountContinuationIntent}
                    mode={request.execution.kind === 'generated_key' ? 'provision' : 'login'}
                    transport={accountServiceEntry?.transport}
                    onResult={params.onAccountDirectoryKeyResult}
                    onBack={params.onAccountDirectoryKeyBack}
                    onReauthenticate={params.onAccountServiceReauthenticate}
                    onOpenHomeAuthentication={params.onOpenAccountDirectoryHomeAuthentication}
                    isCurrent={() => (
                        discovery != null
                        && discovery.endpointUrl === service.endpointUrl
                        && discovery.serverIdentityId === service.serverIdentityId
                    )}
                />
            );
        }
        if (request?.authority.purpose === 'home' && request.execution.kind === 'key_entry') {
            const target = resolveHomeAuthenticationTarget(request.authority.target);
            if (target) {
                return <SecretKeyLoginForm embedded returnTo={params.accountEntryReturnTo}
                    verifiedServerFeatures={params.authEntryOptions.verifiedServerFeatures} target={{
                    ...target,
                    ...(params.authEntryOptions.homeTransport?.runtimeOrigin
                        ? { runtimeOrigin: params.authEntryOptions.homeTransport.runtimeOrigin }
                        : {}),
                    ...(params.authEntryOptions.homeTransport?.homeCarrier
                        ? { homeCarrier: params.authEntryOptions.homeTransport.homeCarrier }
                        : {}),
                    requireKeyChallengeV2: params.authEntryOptions.keyChallengeV2Available === true,
                }} onAuthenticated={() => {}} />;
            }
        }
        return <SecretKeyLoginEmbedded onLostKey={params.onOpenLostAccess}
            verifiedServerFeatures={params.authEntryOptions.verifiedServerFeatures} />;
    }

    if (params.stepId === 'auth_lost_access') {
        return (
            <React.Suspense fallback={null}>
                <LazyLostAccessEmbedded />
            </React.Suspense>
        );
    }

    return null;
}
