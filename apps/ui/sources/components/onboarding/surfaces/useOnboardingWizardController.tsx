import type { AuthenticationProblem } from '@/auth/flows/executeHomeAuthentication';
import { resolveHomeAuthenticationTarget } from '@/auth/flows/resolveHomeAuthenticationTarget';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import * as React from 'react';
import { Platform } from 'react-native';
import { router } from 'expo-router';
import { useRouter as useHomeRouter } from '@/components/appShell/workspace/destinationRoute';
import { useUnistyles } from 'react-native-unistyles';

import type { AuthEntryOptions } from '@/components/account/auth/useAuthEntryOptions';
import { createVerifiedAccountServiceAuthority } from '@/auth/accountDirectory/accountDirectoryAuthClient';
import type { AccountServiceEntryOptions } from '@/components/account/auth/useAccountServiceEntryOptions';
import type { AccountServiceSelectionFormProps } from '@/components/account/auth/AccountServiceSelectionForm';
import type { AccountDirectoryKeyLoginOutcome } from '@/components/account/auth/AccountDirectoryKeyLoginForm';
import { shouldDismissAccountPostAuthContinuation, type AccountPostAuthInput, type AccountPostAuthResult } from '@/sync/ops/accountDirectory/completeAccountServicePostAuth';
import type { AccountContinuationIntent } from '@happier-dev/cli-common/accountService';
import type { WelcomeAuthenticationMethod } from '@/components/onboarding/preAuth/composeWelcomeEntryModel';
import { shouldOfferAnotherHomeCertificate } from '@/components/account/auth/AuthenticationProblemStep';
import { Text } from '@/components/ui/text/Text';
import { ActiveRelaySummary } from '@/components/onboarding/ui/ActiveRelaySummary';
import { runStepMove } from '@/components/ui/motion/stepMotion/StepMotionStage';
import type { WizardAction } from '../state/wizardTypes';
import { t } from '@/text';
import { Modal } from '@/modal';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';

import { isSameServerUrl, normalizeServerUrl, setActiveServerAndSwitch } from '@/sync/domains/server/activeServerSwitch';
import { resolveRoutineServerSelectionScope } from '@/sync/domains/server/selection/serverSelectionScope';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { areServerProfileIdentifiersEquivalent, getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { readConfiguredServerUrlEnv } from '@/sync/domains/server/readConfiguredServerUrlEnv';
import { getServerProfileById, listServerProfiles, type ServerProfile } from '@/sync/domains/server/serverProfiles';
import { connectHomeAtAddress } from '@/sync/ops/home/connectHomeAtAddress';
import { resolveHomeClientCertificateOrigin } from '@/sync/domains/server/url/serverUrlCanonical';
import { canPickHomeCertificateForRepair } from '@/components/homes/add/homeCertificateRepairAction';
import { log } from '@/log';
import { cancelHomeClientCertificateAttempt } from '@/sync/runtime/homeClientCertificates/runtime';
import { readHomeCertificateAttempt, type HomeCertificateAttempt } from '@/sync/runtime/homeClientCertificates/selection';
import { homeAddressQuestions, homeConnectFailureMessage } from '@/components/homes/add/homeConnectPresentation';
import type { ServerHomePane } from '@/components/homes/add/ServerHomePane';
import { openAddHome } from '@/components/homes/add/openAddHome';
import { resolveHomeDisplayAddress, resolveHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { describeSignInError } from '@/components/account/auth/accountServiceFailurePresentation';
import { canConnectHomeByAddress, resolveSetupSurfacePolicy } from '@/sync/domains/server/setup/setupSurfacePolicy';
import { useFirstRunPersonalHome, useRequestPersonalHomeBootstrap } from '@/components/personalHome/bootstrap/personalHomeBootstrapRequest';
import { toServerUrlDisplay } from '@/sync/domains/server/url/serverUrlDisplay';
import type { EmailPasswordAuthStepRequest } from '@/components/account/auth/emailPassword/EmailPasswordAuthStep';
import type { OAuthBrowserWait } from '@/components/account/auth/OAuthBrowserWaitStep';
import type { RelayAccessProviderId } from '@happier-dev/cli-common/relayAccess/catalog';
import type { RelayAccessTaskTarget } from '@happier-dev/cli-common/systemTasks';
import type { RelayAccessControlOptions } from '@/components/settings/server/relayAccess/useRelayAccessControl';

import { WebDesktopRelayHostHandoffContent } from '@/components/onboarding/steps/webDesktop/WebDesktopRelayHostHandoffContent';
import { resolveWizardCapabilities } from '../capabilities/resolveWizardCapabilities';
import { canSkipWizardStep, getWizardProgress } from '../state/wizardSelectors';
import { createWizardState, wizardReducer } from '../state/wizardReducer';
import type { WizardPlatform, WizardRelaySelection, WizardStepId } from '../state/wizardTypes';
import { resolveReverseQrTargetProfileId, useLoginLeadsWithLink } from '@/components/onboarding/restore/loginWays';
import { canUseCurrentDeviceQrScanner } from '@/utils/platform/qrScannerSupport';
import { useEndpointReadinessMap } from '../hooks/useEndpointReadinessMap';
import { getWizardStepDefinition, wizardStepRegistry } from '../state/wizardStepRegistry';
import {
    resolveWizardAdvance,
    type WizardAdvanceResolution,
} from '../state/wizardAdvance';
import { renderOnboardingWizardStepBody } from './OnboardingWizardSurface.renderWizardStepBody';
import { onboardingWizardSurfaceStylesheet } from './OnboardingWizardSurface.styles';
import { WideStepColumn } from '../unauthShell/stepBack';
import { isWebMixedContentBlocked } from '@/sync/runtime/connectivity/createEndpointReadinessProbe';
import { SelectionTiles, type SelectionTile } from '@/components/ui/forms/SelectionTiles';
import {
    buildDefaultRelaySelection,
    ensureCanonicalCloudRelayProfile,
    resolveCanonicalCloudRelayProfile,
    resolveTrueLocalRelayRuntimeBindUrl,
} from './relaySelection/relaySelectionHelpers';
import { useWizardChromeOverrides } from '../hooks/useWizardChromeOverrides';
import type { WizardChoice } from './relaySelection/relaySelectionTypes';
import { resolveAddHomePaths } from '@/components/homes/add/addHomeFlowModel';
import { Icon } from '@/components/ui/icons/Icon';
import { isAbortError } from '@/sync/http/abortError';

export type OnboardingWizardSurfaceProps = Readonly<{
    testID?: string;
    layout: 'portrait' | 'landscape';
    isDesktopShell: boolean;
    wizardChromeMode?: 'overlay' | 'embedded' | 'bare';
    wizardLayoutPresentation?: 'auto' | 'card' | 'fullscreen';
    authEntryOptions: AuthEntryOptions;
    isHomeAuthenticated?: boolean;
    /** False while another signed-out page (Restore, password recovery) stands over this one: the person is signing in there. */
    presented?: boolean;
    returnedFromPasswordRecovery?: boolean;
    /**
     * Advertised sign-in methods of the selected sign-in service. Absent for hosts that do not
     * own an unauthenticated entry (the setup wizard reuses this surface while authenticated).
     */
    accountServiceEntry?: AccountServiceEntryOptions;
    accountContinuationIntent?: AccountContinuationIntent;
    accountEntryReturnTo?: string;
    initialStepId?: WizardStepId;
    initialServerUrl?: string;
    onInitialServerUrlConnected?: () => void;
    hasPendingDestination?: boolean;

    /** Provider sign-in on the selected sign-in service. Never touches the focused Home. */
    onContinueWithAccountServiceProvider?: (request: WelcomeAuthenticationMethod, context: WelcomeAuthenticationActionContext) => Promise<void> | void;
    onContinueWithHomeAuthentication?: (request: WelcomeAuthenticationMethod, context: WelcomeAuthenticationActionContext) => Promise<void> | void;
    onAccountDirectoryKeyResult?: (result: AccountDirectoryKeyLoginOutcome) => Promise<void> | void;
    onSelectAccountService?: AccountServiceSelectionFormProps['onSelect'];
}>;

export type WelcomeAuthenticationActionContext = Readonly<{
    signal: AbortSignal;
    automatic?: true;
    chooseAnotherCertificate?: true;
    emailProvision?: WelcomeAuthenticationMethod;
    /** Opens the shared email/password controller as the next step of this workflow. */
    presentEmailPassword: (request: EmailPasswordAuthStepRequest) => void;
    presentOAuthBrowserWait: (wait: OAuthBrowserWait) => void;
    /** Shows why the sign-in did not finish as the next step of this workflow, with one way to try again. */
    presentAuthenticationProblem?: (outcome: AuthenticationProblem) => void;
}>;

export type OnboardingWizardController = Readonly<{
    stepId: WizardStepId;
    currentStepIndex: number;
    stepCount: number;
    showBack: boolean;
    showSkip: boolean | undefined;
    navigationLocked: boolean;
    onBack: (() => void) | null;
    onSkip: (() => Promise<void> | void) | null;
    onPrimary: (() => Promise<void> | void) | null;
    primaryLabel: React.ReactNode;
    primaryDisabled: boolean;
    skipLabel: React.ReactNode | null;
    skipDisabled: boolean;
    title: string;
    subtitle: string | null;
    /** The body draws its own heading; hosts render `title` for naming only. */
    bodyOwnsHeading: boolean;
    footerHint: React.ReactNode | null;
    homeContext: OnboardingWizardHomeContext | null;
    body: React.ReactNode;
    goToStep: (stepId: WizardStepId) => void;
}>;

export type OnboardingWizardHomeContext = Readonly<{
    relayUrl: string;
    status: 'active' | 'selected';
}>;

/** Two choice cards side by side wherever two fit (a computer), one per line on a phone. */
const RELAY_CHOICE_MIN_TILE_WIDTH_PX = 220;

/** One "Where should your Home live?" option: its card, how choosing it applies, and its own operations. */
type RelayChoiceItem = SelectionTile<string> & Readonly<{
    selected: boolean;
    onSelect: () => void;
    secondaryAction?: Readonly<{ testID: string; title: string; onPress: () => void }>;
}>;

export function useOnboardingWizardController(props: OnboardingWizardSurfaceProps): OnboardingWizardController {
    const requestPersonalHomeBootstrap = useRequestPersonalHomeBootstrap();
    const firstRunPersonalHome = useFirstRunPersonalHome();
    const preparedPersonalHome = firstRunPersonalHome?.profile;
    const startPersonalHome = React.useCallback(() => requestPersonalHomeBootstrap?.('first-run'), [requestPersonalHomeBootstrap]);
    const homeRouter = useHomeRouter();
    const { theme } = useUnistyles();
    const styles = onboardingWizardSurfaceStylesheet;
    const activeServerSnapshot = useActiveServerSnapshot();
    const wizardPlatform: WizardPlatform = props.isDesktopShell ? 'desktop' : (Platform.OS === 'web' ? 'web' : 'native');
    const setupPolicy = React.useMemo(() => resolveSetupSurfacePolicy(), []);
    const wizardCapabilities = React.useMemo(
        () => resolveWizardCapabilities({ platform: wizardPlatform, isDesktopShell: props.isDesktopShell }, setupPolicy),
        [props.isDesktopShell, setupPolicy, wizardPlatform],
    );
    const canonicalCloudProfile = resolveCanonicalCloudRelayProfile();
    const canonicalCloudUrl = canonicalCloudProfile?.serverUrl ?? '';
    const snapshotRelayUrl = React.useMemo(() => {
        const serverUrl = activeServerSnapshot.serverUrl ? String(activeServerSnapshot.serverUrl).trim() : '';
        if (serverUrl) return serverUrl;
        const localUrl = activeServerSnapshot.activeLocalRelayUrl ? String(activeServerSnapshot.activeLocalRelayUrl).trim() : '';
        return localUrl;
    }, [activeServerSnapshot.activeLocalRelayUrl, activeServerSnapshot.serverUrl]);
    const lastKnownSnapshotRelayUrlRef = React.useRef<string>(snapshotRelayUrl);
    React.useEffect(() => {
        const url = snapshotRelayUrl;
        if (url) {
            lastKnownSnapshotRelayUrlRef.current = url;
        }
    }, [snapshotRelayUrl]);

    const loginLeadsWithLink = useLoginLeadsWithLink();
    const canScanQr = loginLeadsWithLink && canUseCurrentDeviceQrScanner();

    const [relayAccessTarget, setRelayAccessTarget] = React.useState<RelayAccessTaskTarget | null>(null);
    const relayAccessRunnerRef = React.useRef<RelayAccessControlOptions['runWithTarget']>(undefined);
    const relayAccessRemoteHostRef = React.useRef<RelayAccessControlOptions['remoteHost']>(undefined);
    const [accountDirectoryKeyRequest, setAccountDirectoryKeyRequest] = React.useState<WelcomeAuthenticationMethod | null>(null);
    const [emailPasswordRequest, setEmailPasswordRequest] = React.useState<EmailPasswordAuthStepRequest | null>(null);
    const [authenticationProblem, setAuthenticationProblem] = React.useState<Readonly<{
        outcome: AuthenticationProblem;
        attempt: Readonly<{ request: WelcomeAuthenticationMethod; homeGeneration: number }> | Readonly<{ retryHomeAddress: () => Promise<void> }>;
    }> | null>(null);
    const [oauthBrowserWait, setOAuthBrowserWait] = React.useState<OAuthBrowserWait | null>(null);
    const [accountDirectoryContinuationIntent, setAccountDirectoryContinuationIntent] = React.useState<AccountContinuationIntent | null>(null);
    const [accountDirectoryHomeRecovery, setAccountDirectoryHomeRecovery] = React.useState<Readonly<{
        kind: 'home_auth' | 'continuation';
        input: AccountPostAuthInput;
        previous: AccountPostAuthResult;
        homeServerIdentityId: string;
    }> | null>(null);
    const defaultRelayAccessTarget = React.useMemo<RelayAccessTaskTarget>(() => ({ kind: 'local' }), []);
    const [state, setState] = React.useState(() => {
        const context = {
            mode: 'onboarding',
            platform: props.isDesktopShell ? 'desktop' : (Platform.OS === 'web' ? 'web' : 'native'),
            canRunSystemTasks: props.isDesktopShell,
            allowRelaySelection: setupPolicy.relay.allowRelaySelection,
            relaySelection: buildDefaultRelaySelection(),
            relayAccessProviderId: null,
            authIntent: 'standard',
        } as const;

        const requestedStepId = props.initialStepId ?? 'welcome';
        const requestedStep = getWizardStepDefinition(requestedStepId);
        const isRequestedOpenable = requestedStep.directEntry === true || requestedStep.visibleWhen(context);
        const initialStepId = isRequestedOpenable ? requestedStepId : 'welcome';

        return createWizardState({
            context: {
                ...context,
            },
            currentStepId: initialStepId,
            history: initialStepId === 'connect_home' ? ['welcome'] : [],
            resumeState: null,
        });
    });
    const currentState = React.useRef(state);
    const homeAddressAttempt = React.useRef<AbortController | null>(null);
    React.useEffect(() => () => homeAddressAttempt.current?.abort(), []);
    const { hasPendingDestination } = props;
    const dispatch = React.useCallback((action: WizardAction, kind?: 'back' | 'notice') => {
        const previous = currentState.current;
        const next = wizardReducer(previous, action);
        if (next === previous) return;
        const moveKind = kind ?? (action.type === 'wizard/back' ? 'back' : 'step');
        const commit = () => {
            homeAddressAttempt.current?.abort();
            currentState.current = next;
            setState(next);
        };
        if (next.currentStepId === previous.currentStepId) {
            commit();
            return;
        }
        runStepMove({
            layer: 'workflow',
            kind: moveKind,
            fromWelcome: previous.currentStepId === 'welcome',
            toWelcome: next.currentStepId === 'welcome',
            commit,
        });
    }, []);
    const canCreatePersonalHome = requestPersonalHomeBootstrap != null;
    React.useEffect(() => {
        if (!preparedPersonalHome) return;
        dispatch({
            type: 'wizard/setRelaySelection',
            relaySelection: {
                choiceId: 'thisComputer',
                serverUrl: preparedPersonalHome.serverUrl,
                relayProfileId: preparedPersonalHome.id,
                locked: false,
            },
        });
        dispatch({ type: 'wizard/goToStep', stepId: 'relay_access' });
    }, [dispatch, preparedPersonalHome]);


    const handleSelectAccountService = React.useCallback<AccountServiceSelectionFormProps['onSelect']>(async (url, options) => {
        const result = await props.onSelectAccountService?.(url, options) ?? { kind: 'unavailable' as const };
        if (result.kind === 'selected') {
            dispatch({ type: 'wizard/goToStep', stepId: 'welcome' });
        }
        return result;
    }, [props.onSelectAccountService]);

    const connectAndFocusHomeAddress = React.useCallback(async (
        serverUrl: string,
        retryHomeAddress: () => Promise<void>,
    ): Promise<ServerProfile | null> => {
        homeAddressAttempt.current?.abort();
        const showFailure = (problem: Readonly<{ title: string; body?: string }>) => {
            setAuthenticationProblem({ outcome: { kind: 'sign_in_failed', ...problem }, attempt: { retryHomeAddress } });
            dispatch({ type: 'wizard/goToStep', stepId: 'auth_problem' });
        };
        const saved = listServerProfiles().find((profile) => (
            isSameServerUrl(profile.serverUrl, serverUrl)
            || (profile.canonicalServerUrl != null && isSameServerUrl(profile.canonicalServerUrl, serverUrl))
        ));
        if (saved) {
            const switched = await setActiveServerAndSwitch({ serverId: saved.id, scope: resolveRoutineServerSelectionScope(Platform.OS, isDesktopHost()) });
            if (switched === 'blocked') return null;
            props.onInitialServerUrlConnected?.();
            return saved;
        }

        const attempt = new AbortController();
        homeAddressAttempt.current = attempt;
        const { signal } = attempt;
        try {
            const connect = (certificateAttempt?: HomeCertificateAttempt) => connectHomeAtAddress({
                serverUrl,
                source: 'url',
                ...homeAddressQuestions(signal),
                certificateAttempt, signal,
            });
            let result = await connect();
            signal.throwIfAborted();
            const origin = resolveHomeClientCertificateOrigin(serverUrl);
            if (origin && result.kind === 'unreachable' && result.certificateFailure
                && canPickHomeCertificateForRepair({ address: serverUrl, failure: result.certificateFailure })) {
                const { presentHomeCertificateChoice } = await import('@/components/homes/add/HomeAddressDecisionQuestion');
                const candidate = await presentHomeCertificateChoice({ address: serverUrl, failure: result.certificateFailure, signal });
                if (!candidate) return null;
                try {
                    if (signal.aborted || !readHomeCertificateAttempt(candidate, origin)) return null;
                    result = await connect(candidate);
                    signal.throwIfAborted();
                } finally {
                    await cancelHomeClientCertificateAttempt(serverUrl, candidate).catch(() => {
                        log.log('[homeClientCertificate] Could not release an onboarding certificate trial');
                    });
                }
            }
            if (result.kind === 'connected') {
                const switched = await setActiveServerAndSwitch({ serverId: result.profile.id, scope: resolveRoutineServerSelectionScope(Platform.OS, isDesktopHost()) });
                if (switched === 'blocked') return null;
                props.onInitialServerUrlConnected?.();
                return result.profile;
            }
            const failureMessage = homeConnectFailureMessage(result);
            if (failureMessage) showFailure({ title: failureMessage });
            return null;
        } catch (error) {
            if (isAbortError(error)) return null;
            showFailure(describeSignInError(error));
            return null;
        } finally {
            if (homeAddressAttempt.current === attempt) homeAddressAttempt.current = null;
        }
    }, [dispatch, props.onInitialServerUrlConnected]);

    const applyWizardAdvanceResolution = React.useCallback(async (
        resolution: WizardAdvanceResolution,
    ): Promise<void> => {
        let connectedProfile: ServerProfile | null = null;
        for (const effect of resolution.effects) {
            switch (effect.type) {
                case 'activateServerUrl':
                    connectedProfile = await connectAndFocusHomeAddress(effect.serverUrl, () => applyWizardAdvanceResolution(resolution));
                    if (!connectedProfile) return;
                    break;
                case 'activateServerProfile':
                    if (await setActiveServerAndSwitch({
                        serverId: effect.serverId,
                        scope: resolveRoutineServerSelectionScope(Platform.OS, isDesktopHost()),
                    }) === 'blocked') return;
                    break;
                case 'setRelaySelection':
                    dispatch({
                        type: 'wizard/setRelaySelection',
                        relaySelection: connectedProfile
                            ? {
                                ...effect.relaySelection,
                                serverUrl: connectedProfile.serverUrl,
                                relayProfileId: effect.relaySelection.choiceId === 'customUrl' ? connectedProfile.id : effect.relaySelection.relayProfileId,
                            }
                            : effect.relaySelection,
                    });
                    break;
            }
        }

        if (resolution.nextStepId) {
            dispatch({ type: 'wizard/goToStep', stepId: resolution.nextStepId });
        }
    }, [connectAndFocusHomeAddress, dispatch, state.context.mode]);

    const stepId = state.currentStepId;
    const welcomeAuthenticationRef = React.useRef<{ controller: AbortController; stepId: WizardStepId; automatic?: true } | null>(null);
    React.useEffect(() => () => {
        welcomeAuthenticationRef.current?.controller.abort();
        welcomeAuthenticationRef.current = null;
    }, []);
    /** Homes this page has begun signing in to by itself: it does so once. */
    const attemptedHomes = React.useRef(new Set<string>());
    const runWelcomeAuthenticationAction = React.useCallback(async (
        request: WelcomeAuthenticationMethod,
        action: ((request: WelcomeAuthenticationMethod, context: WelcomeAuthenticationActionContext) => Promise<void> | void) | undefined,
        emailProvision?: WelcomeAuthenticationMethod,
        automatic?: true,
        chooseAnotherCertificate?: true,
    ) => {
        if (!action) return;
        const previous = welcomeAuthenticationRef.current;
        if (previous) {
            if (automatic || !previous.automatic) return;
            previous.controller.abort();
        }
        const controller = new AbortController();
        const active = { controller, stepId, automatic };
        const homeGeneration = getActiveServerSnapshot().generation;
        welcomeAuthenticationRef.current = active;
        try {
            await action(request, {
                signal: controller.signal,
                ...(automatic ? { automatic } : {}),
                ...(chooseAnotherCertificate ? { chooseAnotherCertificate } : {}),
                ...(emailProvision ? { emailProvision } : {}),
                presentAuthenticationProblem: (outcome) => {
                    if (welcomeAuthenticationRef.current !== active || controller.signal.aborted) return;
                    setAuthenticationProblem({ outcome, attempt: { request, homeGeneration } });
                    if (active.stepId !== 'auth_problem') {
                        active.stepId = 'auth_problem';
                        dispatch({ type: 'wizard/goToStep', stepId: 'auth_problem' });
                    }
                },
                presentOAuthBrowserWait: (wait) => {
                    if (welcomeAuthenticationRef.current !== active || controller.signal.aborted) return;
                    active.stepId = 'auth_oauth_browser_wait';
                    setOAuthBrowserWait(wait);
                    dispatch({ type: 'wizard/goToStep', stepId: 'auth_oauth_browser_wait' });
                },
                presentEmailPassword: (emailPassword) => {
                    if (welcomeAuthenticationRef.current !== active || controller.signal.aborted) return;
                    setEmailPasswordRequest(emailPassword);
                    if (active.stepId !== 'auth_email_password') {
                        active.stepId = 'auth_email_password';
                        dispatch({ type: 'wizard/goToStep', stepId: 'auth_email_password' });
                    }
                },
            });
        } finally {
            if (welcomeAuthenticationRef.current === active && active.stepId !== 'auth_email_password') {
                welcomeAuthenticationRef.current = null;
            }
        }
    }, [stepId]);
    const accountServiceEntry = props.accountServiceEntry;
    const automaticService = accountServiceEntry?.status === 'ready'
        && (accountServiceEntry.selectedInWelcome || accountServiceEntry.effectiveSignInService.kind !== 'self')
        ? accountServiceEntry.discovery : null;
    const automaticServiceAction = automaticService?.automaticAuthenticationAction;
    const automaticAvailable = props.presented !== false && props.isHomeAuthenticated === false
        && !props.returnedFromPasswordRecovery && !hasPendingDestination;
    const attemptedServices = React.useRef(new Set<string>());
    const serviceHomeTarget = props.authEntryOptions.requestedHomeTarget ?? props.authEntryOptions.homeTarget;
    React.useEffect(() => {
        if (!automaticAvailable || !automaticService || automaticServiceAction?.execution.kind !== 'mtls'
            || welcomeAuthenticationRef.current || (stepId !== 'welcome' && stepId !== 'auth')
            || !props.onContinueWithAccountServiceProvider) return;
        const serviceKey = JSON.stringify([automaticService.endpointUrl, automaticService.serverIdentityId]);
        if (attemptedServices.current.has(serviceKey)) return;
        const controller = new AbortController();
        void (async () => {
            // Someone who signed out of this Home stays signed out until they choose a way in themselves.
            const target = serviceHomeTarget ? resolveHomeAuthenticationTarget(serviceHomeTarget) : null;
            const intent = target ? await TokenStorage.readHomeAutomaticSignInIntent({
                serverUrl: target.canonicalServerUrl, serverId: target.serverId,
            }) : 'eligible';
            if (intent === 'signed_out' || intent === 'unavailable' || controller.signal.aborted
                || welcomeAuthenticationRef.current || attemptedServices.current.has(serviceKey)) return;
            attemptedServices.current.add(serviceKey);
            await runWelcomeAuthenticationAction({
                ...automaticServiceAction,
                authority: { purpose: 'account_service', service: createVerifiedAccountServiceAuthority(automaticService) },
                intendedHome: props.authEntryOptions.requestedHomeTarget ?? null,
            }, props.onContinueWithAccountServiceProvider, undefined, true);
        })();
        return () => controller.abort();
    }, [automaticAvailable, automaticService, automaticServiceAction, props.authEntryOptions.requestedHomeTarget,
        props.onContinueWithAccountServiceProvider, runWelcomeAuthenticationAction, serviceHomeTarget, stepId]);
    const automaticEntry = props.authEntryOptions.automaticAuthenticationAction;
    const automaticTarget = props.authEntryOptions.requestedHomeTarget ?? (
        automaticEntry?.execution.kind === 'oauth' && wizardPlatform === 'web'
        && isSameServerUrl(activeServerSnapshot.serverUrl, readConfiguredServerUrlEnv())
            ? props.authEntryOptions.homeTarget
            : undefined
    );
    const authoritativeEntry = props.authEntryOptions.serverAvailability === 'ready' && !props.authEntryOptions.authEntryUnavailable;
    const automaticSelectedHome = props.authEntryOptions.observedHomeServerIdentityId;
    const automaticEntryAvailable = automaticAvailable && authoritativeEntry && !automaticServiceAction
        && !accountServiceEntry?.selectedInWelcome;
    React.useEffect(() => {
        if (stepId !== 'auth_oauth_browser_wait') setOAuthBrowserWait(null);
        if (stepId !== 'auth_problem') setAuthenticationProblem(null);
        const current = welcomeAuthenticationRef.current;
        if (current && current.stepId !== stepId) {
            current.controller.abort();
            welcomeAuthenticationRef.current = null;
        }
        if (!automaticEntryAvailable || !props.onContinueWithHomeAuthentication || !automaticEntry
            || automaticTarget?.kind !== 'saved_profile' || (stepId !== 'welcome' && stepId !== 'auth')
            || (automaticEntry.execution.kind !== 'oauth' && automaticEntry.execution.kind !== 'mtls')) return;
        const home = resolveHomeAuthenticationTarget(automaticTarget);
        if (!home || home.serverIdentityId !== automaticSelectedHome
            || !areServerProfileIdentifiersEquivalent(activeServerSnapshot.serverId, home.serverId)
            || attemptedHomes.current.has(home.serverIdentityId)) return;
        const controller = new AbortController();
        const generation = activeServerSnapshot.generation;
        const canStart = () => !controller.signal.aborted && getActiveServerSnapshot().generation === generation
            && !welcomeAuthenticationRef.current && !attemptedHomes.current.has(home.serverIdentityId);
        const showStorageUnavailable = () => {
            attemptedHomes.current.add(home.serverIdentityId);
            Modal.alert(t('appBoot.storageUnavailableTitle'), t('settingsAccount.accountServiceCustodyBody'));
        };
        void (async () => {
            const scope = { serverUrl: home.canonicalServerUrl, serverId: home.serverId };
            const storageReadFailure = 'surface' as const;
            const [intent, credentials, pending] = await Promise.all([
                TokenStorage.readHomeAutomaticSignInIntent(scope),
                TokenStorage.getCredentialsForServerUrl(scope.serverUrl, { ...scope, storageReadFailure, requireConfirmedAbsence: true }),
                TokenStorage.readPendingExternalAuthStateForServerUrl(home.endpointUrl, { serverId: home.serverIdentityId, storageReadFailure }),
            ]).catch(() => {
                if (canStart()) showStorageUnavailable();
                return ['unavailable', null, null] as const;
            });
            if (!canStart() || credentials || (pending?.value && !pending.serverMismatch)) return;
            if (intent === 'unavailable') {
                showStorageUnavailable();
                return;
            }
            if (intent === 'signed_out') return;
            attemptedHomes.current.add(home.serverIdentityId);
            await runWelcomeAuthenticationAction({
                ...automaticEntry, authority: { purpose: 'home', target: automaticTarget }, intendedHome: automaticTarget,
            }, props.onContinueWithHomeAuthentication, undefined, true);
        })().catch(() => {
            if (!controller.signal.aborted) attemptedHomes.current.add(home.serverIdentityId);
        });
        return () => controller.abort();
    }, [activeServerSnapshot.generation, activeServerSnapshot.serverId, automaticEntry, automaticEntryAvailable, automaticSelectedHome, automaticTarget,
        props.onContinueWithHomeAuthentication, runWelcomeAuthenticationAction, stepId]);
    const [restoreNavigationLocked, setRestoreNavigationLocked] = React.useState(false);
    React.useEffect(() => {
        if (stepId !== 'auth_restore') setRestoreNavigationLocked(false);
    }, [stepId]);
    const {
        activePrimaryOverride,
        activeBackOverride,
        activeSkipOverride,
        setWizardPrimaryOverride: handleWizardPrimaryChange,
        setWizardBackOverride: handleWizardBackChange,
        setWizardSkipOverride: handleWizardSkipChange,
    } = useWizardChromeOverrides(stepId);

    const progress = getWizardProgress(state.context, stepId);
    const currentStepIndex = Math.max(0, progress.current - 1);
    const welcomeHasExplicitRelaySelection = stepId === 'welcome'
        && (
            state.history.length > 0
            || Boolean(readConfiguredServerUrlEnv())
            || state.context.relaySelection.choiceId !== 'cloud'
            || state.context.relaySelection.relayProfileId != null
        );
    const welcomeRelayUrl = React.useMemo(() => {
        if (!welcomeHasExplicitRelaySelection) {
            return '';
        }
        const selectedRelayUrl = state.context.relaySelection.serverUrl ? String(state.context.relaySelection.serverUrl).trim() : '';
        if (selectedRelayUrl) {
            return selectedRelayUrl;
        }

        const activeRelayUrl = activeServerSnapshot.serverUrl ? String(activeServerSnapshot.serverUrl).trim() : '';
        if (activeRelayUrl) {
            return activeRelayUrl;
        }

        const configuredRelayUrl = String(readConfiguredServerUrlEnv() ?? '').trim();
        if (configuredRelayUrl) {
            return configuredRelayUrl;
        }

        return '';
    }, [
        activeServerSnapshot.serverUrl,
        state.context.relaySelection.relayProfileId,
        state.context.relaySelection.choiceId,
        state.context.relaySelection.serverUrl,
        state.history.length,
        welcomeHasExplicitRelaySelection,
    ]);
    const welcomeHasKnownRelay = stepId === 'welcome' && Boolean(welcomeRelayUrl);
    const welcomeHasAuthActions = welcomeHasKnownRelay && (
        props.authEntryOptions.serverAvailability === 'ready'
        || props.authEntryOptions.serverAvailability === 'legacy'
    );

    // Note: capability is captured at init time; if device size changes, we tolerate it until reload.

    const addHomePaths = React.useMemo(() => resolveAddHomePaths({
        entry: 'signed_out',
        cloudAvailable: canonicalCloudUrl !== '',
        localAvailable: props.isDesktopShell ? canCreatePersonalHome : setupPolicy.relay.allowLocalRelayHost,
        sshAvailable: wizardCapabilities.allowRemoteSshRelayChoice,
        directAvailable: canConnectHomeByAddress(setupPolicy),
    }), [canCreatePersonalHome, canonicalCloudUrl, props.isDesktopShell, setupPolicy, wizardCapabilities.allowRemoteSshRelayChoice]);

    const { relayProfileId, locked: isWhereLocked } = state.context.relaySelection;
    const selectedSavedRelayProfile = stepId === 'relay_select' && relayProfileId && relayProfileId !== 'active'
        ? getServerProfileById(relayProfileId)
        : null;
    const selectedProfileUrl = relayProfileId === 'active'
        ? snapshotRelayUrl
        : selectedSavedRelayProfile?.serverUrl;
    const lockedRelayUrl = isWhereLocked ? state.context.relaySelection.serverUrl : null;

    const canonicalCloudReadinessEndpoint = React.useMemo(() => {
        if (!canonicalCloudUrl) return null;
        return normalizeServerUrl(canonicalCloudUrl) ?? canonicalCloudUrl;
    }, [canonicalCloudUrl]);

    const activeServerSnapshotForLocalBind = getActiveServerSnapshot();
    const trueLocalRelayRuntimeBindUrl = React.useMemo(() => {
        return resolveTrueLocalRelayRuntimeBindUrl({
            activeServerUrl: activeServerSnapshotForLocalBind.serverUrl ?? null,
            activeLocalRelayUrl: activeServerSnapshotForLocalBind.activeLocalRelayUrl ?? null,
        });
    }, [activeServerSnapshotForLocalBind.activeLocalRelayUrl, activeServerSnapshotForLocalBind.serverUrl]);

    const { readinessByEndpoint: relayReadinessByEndpoint, retryEndpoint } = useEndpointReadinessMap({
        endpoints: [
            ...(stepId === 'relay_select'
                ? [
                    ...(lockedRelayUrl ? [lockedRelayUrl] : []),
                    ...(canonicalCloudReadinessEndpoint ? [canonicalCloudReadinessEndpoint] : []),
                    ...(trueLocalRelayRuntimeBindUrl ? [trueLocalRelayRuntimeBindUrl] : []),
                ]
                : []),
        ],
        enabled: stepId === 'relay_select',
    });

    const selectRelayChoice = React.useCallback((choiceId: WizardChoice['id']) => {
        const next: WizardRelaySelection = {
            choiceId,
            serverUrl: choiceId === 'cloud' ? (canonicalCloudUrl || null) : null,
            relayProfileId: null,
            locked: choiceId === 'customUrl' ? state.context.relaySelection.locked : false,
        };
        relayAccessRunnerRef.current = undefined;
        relayAccessRemoteHostRef.current = undefined;
        setRelayAccessTarget(null);
        dispatch({ type: 'wizard/setRelaySelection', relaySelection: next });
    }, [canonicalCloudUrl, state.context.relaySelection]);

    const buildRelayChoiceItem = (fixed: WizardChoice): RelayChoiceItem => {
        const selected = state.context.relaySelection.choiceId === fixed.id;
        const cloudReadinessEndpoint = fixed.id === 'cloud' ? canonicalCloudReadinessEndpoint : null;
        const cloudBlocked =
            fixed.id === 'cloud'
                && Boolean(cloudReadinessEndpoint)
                && relayReadinessByEndpoint.get(cloudReadinessEndpoint!)?.status === 'blocked';
        const cloudUnavailable =
            fixed.id === 'cloud'
                && Boolean(cloudReadinessEndpoint)
                && relayReadinessByEndpoint.get(cloudReadinessEndpoint!)?.status === 'unavailable';
        const disabled = Boolean(fixed.disabled)
            || state.context.relaySelection.locked
            || (fixed.id === 'cloud' && (cloudUnavailable || cloudBlocked) && !selected);
        return {
            id: fixed.id,
            testID: `${props.testID ?? 'onboarding-wizard'}-relay:${fixed.id}`,
            selected,
            disabled,
            onSelect: () => {
                selectRelayChoice(fixed.id);
            },
            icon: fixed.icon,
            title: fixed.title,
            subtitle: fixed.subtitle,
            status: cloudBlocked ? t('common.blocked') : cloudUnavailable ? t('common.unreachable') : undefined,
            secondaryAction: (cloudUnavailable || cloudBlocked) ? {
                testID: `${props.testID ?? 'onboarding-wizard'}-relay:${fixed.id}-retry`,
                title: t('common.retry'),
                onPress: () => retryEndpoint(cloudReadinessEndpoint!),
            } : undefined,
        };
    };

    const buildManualRelayChoiceItem = (): RelayChoiceItem => {
        const rawServerUrl = state.context.relaySelection.serverUrl
            ? String(state.context.relaySelection.serverUrl).trim()
            : '';
        const selected = state.context.relaySelection.choiceId === 'customUrl'
            && !state.context.relaySelection.relayProfileId;

        return {
            id: 'customUrl',
            testID: `${props.testID ?? 'onboarding-wizard'}-relay:customUrl`,
            selected,
            disabled: state.context.relaySelection.locked && !selected,
            onSelect: () => {
                relayAccessRunnerRef.current = undefined;
                relayAccessRemoteHostRef.current = undefined;
                setRelayAccessTarget(null);
                dispatch({
                    type: 'wizard/setRelaySelection',
                    relaySelection: {
                        choiceId: 'customUrl',
                        serverUrl: rawServerUrl || null,
                        relayProfileId: null,
                        locked: state.context.relaySelection.locked,
                    },
                });
            },
            icon: 'link',
            title: t('setupOnboarding.relayCustomUrlTitle'),
            subtitle: t('setupOnboarding.relayCustomUrlSubtitle'),
        };
    };

    const resolveStateForAdvance = React.useCallback(() => {
        const selection = state.context.relaySelection;
        if (stepId !== 'relay_select' || selection.choiceId !== 'customUrl' || !selection.relayProfileId) {
            return state;
        }

        // The default active selection deliberately keeps `serverUrl` dynamic so an
        // external relay change is reflected until the user commits. Materialize the
        // currently selected profile URL at that commit boundary; otherwise a valid
        // preselected profile is mistaken for manual URL entry and S1 immediately
        // synchronizes the resulting relay-enter step back to relay selection.
        const selectedServerUrlRaw = selection.serverUrl
            ? String(selection.serverUrl).trim()
            : String(selectedProfileUrl ?? '').trim();
        const resolved = selectedServerUrlRaw ? normalizeServerUrl(selectedServerUrlRaw) : null;
        return {
            ...state,
            context: {
                ...state.context,
                relaySelection: {
                    ...selection,
                    serverUrl: resolved,
                },
            },
        };
    }, [selectedProfileUrl, state, stepId]);

    const handleAdvance = React.useCallback(async () => {
        const stateForAdvance = resolveStateForAdvance();
        const selection = stateForAdvance.context.relaySelection;
        const selectedServerUrl = selection.serverUrl ? String(selection.serverUrl).trim() : '';
        const ensuredCloudProfile = stepId === 'relay_select' && selection.choiceId === 'cloud'
            ? await ensureCanonicalCloudRelayProfile()
            : null;
        const cloudRelay = ensuredCloudProfile
            ?? (canonicalCloudProfile?.serverId
                ? { serverId: canonicalCloudProfile.serverId, serverUrl: canonicalCloudProfile.serverUrl }
                : null);
        const activeSnapshot = getActiveServerSnapshot();
        const activeServerMatchesSelectedRelay = selectedServerUrl
            ? isSameServerUrl(activeSnapshot.serverUrl, selectedServerUrl)
            : cloudRelay
                ? isSameServerUrl(activeSnapshot.serverUrl, cloudRelay.serverUrl)
                : undefined;

        await applyWizardAdvanceResolution(resolveWizardAdvance(
            stateForAdvance,
            wizardStepRegistry,
            {
                type: 'primary',
                isDesktopShell: props.isDesktopShell,
                activeServerMatchesSelectedRelay,
                cloudRelay,
            },
        ));
    }, [
        applyWizardAdvanceResolution,
        canonicalCloudProfile?.serverId,
        canonicalCloudProfile?.serverUrl,
        props.isDesktopShell,
        resolveStateForAdvance,
        stepId,
    ]);

    const handleServerHomeReady = React.useCallback<React.ComponentProps<typeof ServerHomePane>['onHomeReady']>((home, completion) => {
        relayAccessRunnerRef.current = completion.runWithRelayAccessTarget;
        relayAccessRemoteHostRef.current = completion.relayAccessRemoteHost;
        setRelayAccessTarget(completion.relayAccessTarget);
        dispatch({
            type: 'wizard/setRelaySelection',
            relaySelection: { choiceId: 'remoteComputer', serverUrl: home.serverUrl, relayProfileId: home.id, locked: false },
        });
    }, [dispatch]);

    const handleBack = React.useCallback(() => {
        if (stepId === 'auth_oauth_browser_wait' && oauthBrowserWait) {
            void oauthBrowserWait.cancel();
        }
        dispatch({ type: 'wizard/back' });
    }, [dispatch, oauthBrowserWait, stepId]);

    const handleBackToWelcome = React.useCallback(() => {
        dispatch({ type: 'wizard/goToStep', stepId: 'welcome' }, 'back');
    }, []);

    const handleConnectHomeFocused = React.useCallback(() => {
        // The root gate completes a pending destination after the Home is focused.
        if (!hasPendingDestination) handleBackToWelcome();
    }, [handleBackToWelcome, hasPendingDestination]);

    const handleOpenConnectHome = React.useCallback(() => {
        dispatch({ type: 'wizard/goToStep', stepId: 'connect_home' });
    }, []);

    const handleOpenRelaySelectionFromWelcome = React.useCallback(() => {
        openAddHome(homeRouter, { onWelcomeHomeStep: () => {
            if (!setupPolicy.relay.allowRelaySelection) {
                return;
            }
            if (!state.context.relaySelection.locked) {
                dispatch({ type: 'wizard/setRelaySelection', relaySelection: buildDefaultRelaySelection({
                    preselectCurrentHome: false,
                    ownHomeAvailable: addHomePaths.some((path) => path.id === 'server_home' && path.place === 'thisComputer'),
                }) });
            }
            dispatch({ type: 'wizard/goToStep', stepId: 'relay_select' });
        } });
    }, [addHomePaths, homeRouter, setupPolicy.relay.allowRelaySelection, state.context.relaySelection.locked]);

    const handleOpenRelaySelectionPreservingSelection = React.useCallback(() => {
        if (!setupPolicy.relay.allowRelaySelection) {
            return;
        }
        dispatch({ type: 'wizard/goToStep', stepId: 'relay_select' });
    }, [setupPolicy.relay.allowRelaySelection]);

    const showBack = stepId !== 'welcome';
    const showSkip = stepId !== 'relay_select'
        && (stepId !== 'welcome' || welcomeHasAuthActions || state.context.allowRelaySelection)
        && canSkipWizardStep(state.context, stepId)
        && !(
            stepId === 'welcome'
            && welcomeHasKnownRelay
            && (
                props.authEntryOptions.serverAvailability === 'loading'
                || props.authEntryOptions.serverAvailability === 'unavailable'
                || props.authEntryOptions.serverAvailability === 'incompatible'
            )
        );

    const stepDefinition = getWizardStepDefinition(stepId);
    const title = t(stepDefinition.titleKey);
    const subtitle = stepDefinition.subtitleKey ? t(stepDefinition.subtitleKey) : null;

    const primaryLabel =
        stepId === 'welcome'
            ? t('setupOnboarding.letsStart')
            : t('common.continue');

    const selectedRelayFooterUrl = React.useMemo(() => {
        if (stepId !== 'relay_select') return null;
        if (state.context.relaySelection.choiceId === 'cloud') {
            return canonicalCloudUrl || null;
        }
        if (
            state.context.relaySelection.choiceId === 'customUrl'
            && state.context.relaySelection.relayProfileId === 'active'
        ) {
            return snapshotRelayUrl || null;
        }
        const rawRelayUrl = state.context.relaySelection.serverUrl ? String(state.context.relaySelection.serverUrl).trim() : '';
        if (rawRelayUrl) {
            return rawRelayUrl;
        }
        return selectedProfileUrl ?? null;
    }, [
        canonicalCloudUrl,
        selectedProfileUrl,
        snapshotRelayUrl,
        state.context.relaySelection.choiceId,
        state.context.relaySelection.relayProfileId,
        state.context.relaySelection.serverUrl,
        stepId,
    ]);

    // The Home a step acts on (or, while choosing, the one selected). Hosts present it their own
    // way: a footer summary in the card, one quiet line in the welcome pane's header.
    const homeContext = React.useMemo((): OnboardingWizardHomeContext | null => {
        // These steps present their own Home or sign-in service context.
        if (stepId === 'auth_email_password' || stepId === 'auth_oauth_browser_wait' || stepId === 'auth_problem' || stepId === 'connect_home') return null;
        if (stepId === 'relay_select') {
            const resolvedRelayUrl = selectedRelayFooterUrl || lastKnownSnapshotRelayUrlRef.current;
            if (!resolvedRelayUrl) return null;
            const status = snapshotRelayUrl && isSameServerUrl(snapshotRelayUrl, resolvedRelayUrl)
                ? 'active'
                : 'selected';
            return { relayUrl: resolvedRelayUrl, status };
        }
        if (stepId === 'welcome' && !welcomeHasKnownRelay) return null;
        const rawRelayUrl = state.context.relaySelection.serverUrl ? String(state.context.relaySelection.serverUrl).trim() : '';
        const fallbackRelayUrl = welcomeRelayUrl || lastKnownSnapshotRelayUrlRef.current;
        const resolvedRelayUrl = stepId === 'welcome'
            ? (welcomeRelayUrl || rawRelayUrl || lastKnownSnapshotRelayUrlRef.current)
            : (rawRelayUrl || fallbackRelayUrl);
        if (!resolvedRelayUrl) return null;
        return { relayUrl: resolvedRelayUrl, status: 'active' };
    }, [
        selectedRelayFooterUrl,
        snapshotRelayUrl,
        state.context.relaySelection.choiceId,
        state.context.relaySelection.serverUrl,
        stepId,
        welcomeHasKnownRelay,
        welcomeRelayUrl,
    ]);
    const footerHint = React.useMemo(() => (
        homeContext ? (
            <ActiveRelaySummary
                idPrefix={`${props.testID ?? 'onboarding-wizard'}-relay-hint`}
                relayUrl={homeContext.relayUrl}
                status={homeContext.status}
            />
        ) : null
    ), [homeContext, props.testID]);

    const selectedRelayEndpointForReadiness = React.useMemo(() => {
        if (stepId !== 'relay_select') return null;
        if (state.context.relaySelection.choiceId === 'cloud') {
            const normalizedCloud = canonicalCloudUrl ? normalizeServerUrl(canonicalCloudUrl) : null;
            return normalizedCloud ?? null;
        }
        if (state.context.relaySelection.choiceId === 'customUrl' && !state.context.relaySelection.relayProfileId) {
            // Manual entry mode ("Existing relay"): Continue should always open the URL entry step.
            // Reachability gating applies only to concrete selections (saved profiles / cloud).
            return null;
        }
        if (
            state.context.relaySelection.choiceId === 'thisComputer'
            || state.context.relaySelection.choiceId === 'remoteComputer'
        ) {
            return null;
        }
        const raw = state.context.relaySelection.serverUrl ? String(state.context.relaySelection.serverUrl).trim() : '';
        const endpoint = raw || selectedProfileUrl;
        return endpoint ? normalizeServerUrl(endpoint) : null;
    }, [
        canonicalCloudUrl,
        selectedProfileUrl,
        state.context.relaySelection.choiceId,
        state.context.relaySelection.relayProfileId,
        state.context.relaySelection.serverUrl,
        stepId,
    ]);

    // Saved Homes are chosen in the Account Service continuation. A managed Home may be policy-locked here.
    const relaySelectionHasNoCard = state.context.relaySelection.choiceId === 'customUrl'
        && relayProfileId != null
        && !lockedRelayUrl;
    const primaryDisabled =
        (stepId === 'relay_select' && (
            state.context.relaySelection.choiceId == null
            || relaySelectionHasNoCard
            || (
                selectedRelayEndpointForReadiness != null
                && (
                    relayReadinessByEndpoint.get(selectedRelayEndpointForReadiness)?.status === 'unavailable'
                    || relayReadinessByEndpoint.get(selectedRelayEndpointForReadiness)?.status === 'blocked'
                    || isWebMixedContentBlocked(selectedRelayEndpointForReadiness)
                )
            )
        ));

    const handleWelcomeAdvance = React.useCallback(() => {
        const selection = state.context.relaySelection;
        const relayUrl = selection.serverUrl ? String(selection.serverUrl).trim() : '';
        if (selection.choiceId === 'customUrl' && relayUrl.length > 0) {
            dispatch({ type: 'wizard/goToStep', stepId: state.context.authIntent === 'restore' ? 'auth_restore' : 'auth' });
            return;
        }
        if (state.context.allowRelaySelection) {
            dispatch({ type: 'wizard/goToStep', stepId: 'relay_select' });
        }
    }, [state.context.allowRelaySelection, state.context.authIntent, state.context.relaySelection]);

    const ensureActiveServerForAuth = React.useCallback(async (retry: () => Promise<void>): Promise<boolean> => {
        const rawRelayUrl = state.context.relaySelection.serverUrl ? String(state.context.relaySelection.serverUrl).trim() : '';
        const fallbackRelayUrl = welcomeRelayUrl ? String(welcomeRelayUrl).trim() : '';
        const candidate = rawRelayUrl || fallbackRelayUrl;
        if (!candidate) return true;
        // Signing in to the Home already in use chooses no Home. Re-selecting it would mark the
        // selection explicit and turn the welcome corner into that Home's address.
        if (activeServerSnapshot.serverUrl && isSameServerUrl(candidate, activeServerSnapshot.serverUrl)) return true;

        if (canonicalCloudProfile && isSameServerUrl(canonicalCloudProfile.serverUrl, candidate)) {
            const ensuredCloudProfile = canonicalCloudProfile.serverId
                ? { serverId: canonicalCloudProfile.serverId, serverUrl: canonicalCloudProfile.serverUrl }
                : await ensureCanonicalCloudRelayProfile();
            if (ensuredCloudProfile) {
                const switched = await setActiveServerAndSwitch({ serverId: ensuredCloudProfile.serverId, scope: resolveRoutineServerSelectionScope(Platform.OS, isDesktopHost()) });
                return switched !== 'blocked';
            }
        }

        return (await connectAndFocusHomeAddress(candidate, retry)) != null;
    }, [activeServerSnapshot.serverUrl, canonicalCloudProfile, connectAndFocusHomeAddress, state.context.relaySelection.serverUrl, welcomeRelayUrl]);

    const handleWelcomeLogin = React.useCallback(async (): Promise<void> => {
        if (!await ensureActiveServerForAuth(handleWelcomeLogin)) return;
        dispatch({ type: 'wizard/goToStep', stepId: 'auth_restore' });
    }, [dispatch, ensureActiveServerForAuth]);
    const handleOpenRestore = handleWelcomeLogin;

    const handleOpenLostAccess = React.useCallback(() => {
        dispatch({ type: 'wizard/goToStep', stepId: 'auth_lost_access' });
    }, []);

    const handleOpenSecretKeyLogin = React.useCallback(() => {
        setAccountDirectoryHomeRecovery(null);
        setAccountDirectoryKeyRequest(null);
        if (!activeServerSnapshot.serverUrl && canConnectHomeByAddress(setupPolicy)) {
            handleOpenConnectHome();
            return;
        }
        dispatch({ type: 'wizard/goToStep', stepId: 'auth_secret_key' });
    }, [activeServerSnapshot.serverUrl, handleOpenConnectHome, setupPolicy]);

    const handleOpenAccountDirectoryKeyLogin = React.useCallback((request: WelcomeAuthenticationMethod) => {
        welcomeAuthenticationRef.current?.controller.abort();
        welcomeAuthenticationRef.current = { controller: new AbortController(), stepId: 'auth_secret_key' };
        setAccountDirectoryHomeRecovery(null);
        setAccountDirectoryKeyRequest(request);
        setAccountDirectoryContinuationIntent(props.accountContinuationIntent ?? null);
        dispatch({ type: 'wizard/goToStep', stepId: 'auth_secret_key' });
    }, [props.accountContinuationIntent]);

    const handleContinueWithHomeAuthentication = React.useCallback(async (request: WelcomeAuthenticationMethod, emailProvision?: WelcomeAuthenticationMethod) => {
        if (request.authority.purpose !== 'home') return;
        if (request.execution.kind === 'key_entry') {
            setAccountDirectoryKeyRequest(request);
            dispatch({ type: 'wizard/goToStep', stepId: 'auth_secret_key' });
            return;
        }
        await runWelcomeAuthenticationAction(request, props.onContinueWithHomeAuthentication, emailProvision);
    }, [dispatch, props.onContinueWithHomeAuthentication, runWelcomeAuthenticationAction]);

    const handleContinueWithAccountServiceProvider = React.useCallback(async (request: WelcomeAuthenticationMethod) => {
        await runWelcomeAuthenticationAction(request, props.onContinueWithAccountServiceProvider);
    }, [props.onContinueWithAccountServiceProvider, runWelcomeAuthenticationAction]);

    const handleAccountDirectoryKeyResult = React.useCallback(async (result: AccountDirectoryKeyLoginOutcome) => {
        await props.onAccountDirectoryKeyResult?.(result);
    }, [props.onAccountDirectoryKeyResult]);

    const handleAccountServiceReauthenticate = React.useCallback((input: AccountPostAuthInput) => {
        setAccountDirectoryHomeRecovery(null);
        setAccountDirectoryKeyRequest(null);
        setAccountDirectoryContinuationIntent(input.intent);
        dispatch({ type: 'wizard/goToStep', stepId: 'welcome' });
    }, []);

    const handleOpenAccountDirectoryHomeAuthentication = React.useCallback((
        input: AccountPostAuthInput,
        homeServerIdentityId: string,
        previous: AccountPostAuthResult,
    ) => {
        setAccountDirectoryHomeRecovery({ kind: 'home_auth', input, previous, homeServerIdentityId });
    }, []);

    const handleAccountDirectoryHomeAuthenticationResult = React.useCallback(async (
        result: AccountPostAuthResult,
        input?: AccountPostAuthInput,
    ) => {
        await props.onAccountDirectoryKeyResult?.(result);
        // Shared host rule: Done / Open {Home} results keep their card here exactly as in the account-entry route.
        if (shouldDismissAccountPostAuthContinuation(result)) {
            setAccountDirectoryHomeRecovery(null);
            return;
        }
        setAccountDirectoryHomeRecovery((current) => current ? {
            ...current,
            kind: 'continuation',
            input: input ?? current.input,
            previous: result,
        } : current);
    }, [props.onAccountDirectoryKeyResult]);

    const handleAccountDirectoryHomeAuthenticationBack = React.useCallback(() => {
        setAccountDirectoryHomeRecovery(null);
        setAccountDirectoryKeyRequest(null);
        handleBackToWelcome();
    }, [handleBackToWelcome]);

    const handleOpenAccountServiceSelection = React.useCallback(() => {
        dispatch({ type: 'wizard/goToStep', stepId: 'auth_service_select' });
    }, []);

    const selection = state.context.relaySelection;
    // A Home made here or over SSH is saved already and opens next, by its identity: its loopback address may be another Home's too.
    const handleRelayAccessAdvance = React.useCallback(async (): Promise<void> => {
        const madeHomeId = preparedPersonalHome?.id
            ?? (selection.choiceId === 'remoteComputer' ? selection.relayProfileId : null);
        if (madeHomeId) {
            if (await setActiveServerAndSwitch({
                serverId: madeHomeId,
                scope: resolveRoutineServerSelectionScope(Platform.OS, isDesktopHost()),
            }) === 'blocked') return;
            props.onInitialServerUrlConnected?.();
            dispatch({ type: 'wizard/goToStep', stepId: 'auth' });
            return;
        }
        handleOpenConnectHome();
    }, [dispatch, handleOpenConnectHome, preparedPersonalHome, props.onInitialServerUrlConnected, selection]);

    const handleRelayAccessProviderIdChange = React.useCallback((providerId: RelayAccessProviderId | null) => {
        dispatch({ type: 'wizard/setRelayAccessProviderId', providerId });
    }, [dispatch]);

    const handleRelayAccessProviderDetailsRequested = React.useCallback((providerId: RelayAccessProviderId) => {
        dispatch({ type: 'wizard/setRelayAccessProviderId', providerId });
        dispatch({
            type: 'wizard/goToStep',
            stepId: 'relay_access_prereqs',
        });
    }, [dispatch]);

    const skipLabel = React.useMemo(() => {
        if (stepId === 'welcome') return welcomeHasAuthActions ? t('common.login') : t('common.start');
        return t('common.skip');
    }, [stepId, welcomeHasAuthActions]);

    const onSkip = React.useMemo(() => {
        if (activeSkipOverride) {
            if (activeSkipOverride.hidden) return undefined;
            return activeSkipOverride.onPress ?? (() => undefined);
        }
        if (!showSkip) return undefined;
        if (stepId === 'welcome') {
            return welcomeHasAuthActions
                ? () => handleWelcomeLogin()
                : () => handleWelcomeAdvance();
        }
        // Reaching the new Home from other devices is optional; the Home itself still opens next.
        if (stepId === 'relay_access' || stepId === 'relay_access_prereqs') return handleRelayAccessAdvance;
        return () => dispatch({ type: 'wizard/advance' });
    }, [
        handleRelayAccessAdvance,
        handleWelcomeAdvance,
        handleWelcomeLogin,
        showSkip,
        stepId,
        welcomeHasAuthActions,
        activeSkipOverride,
    ]);

    const skipDisabled = restoreNavigationLocked || (activeSkipOverride?.disabled ?? (
        showSkip && stepId === 'welcome'
            ? primaryDisabled
            : false
    ));

    const onPrimary =
        activePrimaryOverride
            ? activePrimaryOverride.onPress
            : stepId === 'welcome'
                ? (welcomeHasKnownRelay || !state.context.allowRelaySelection ? undefined : handleWelcomeAdvance)
                : stepId === 'auth_secret_key'
                    ? undefined
                : stepId === 'relay_select'
                    ? handleAdvance
                        : stepId === 'relay_access'
                            ? handleRelayAccessAdvance
                        : stepId === 'relay_access_prereqs'
                            ? handleRelayAccessAdvance
                    : undefined;

    const onBack =
        activeBackOverride?.hidden
            ? undefined
            : (activeBackOverride?.onPress ?? (showBack ? handleBack : undefined));

    let body: React.ReactNode = null;
    const relaySelectionServerUrl = typeof state.context.relaySelection.serverUrl === 'string'
        ? state.context.relaySelection.serverUrl.trim()
        : null;
    const relayChoices: RelayChoiceItem[] = lockedRelayUrl
        ? [{
            id: `profile:${relayProfileId}`,
            testID: `${props.testID ?? 'onboarding-wizard'}-relay:profile:${relayProfileId}`,
            selected: true,
            disabled: true,
            onSelect: () => {},
            icon: 'link',
            title: selectedSavedRelayProfile && relayProfileId
                ? resolveHomeDisplayLabel(selectedSavedRelayProfile, relayProfileId)
                : t('setupOnboarding.currentRelayTitle'),
            subtitle: selectedSavedRelayProfile ? resolveHomeDisplayAddress(selectedSavedRelayProfile) : toServerUrlDisplay(lockedRelayUrl),
            subtitleTruncation: 'middle',
        }]
        : addHomePaths.map((path) => {
            if (path.id === 'direct') return buildManualRelayChoiceItem();
            if (path.id === 'service') return buildRelayChoiceItem({
                id: 'cloud', title: t('setupOnboarding.relayCloudTitle'),
                subtitle: t('setupOnboarding.relayCloudSubtitle'), icon: 'cloud',
            });
            if (path.place === 'ssh') return buildRelayChoiceItem({
                id: 'remoteComputer', title: t('addFlows.pathSshTitle'),
                subtitle: t('setupOnboarding.relayOnRemoteComputerSubtitle'), icon: 'desktop',
            });
            const isYourComputer = wizardCapabilities.thisComputerLabelVariant === 'your';
            return buildRelayChoiceItem({
                id: 'thisComputer',
                title: t(isYourComputer ? 'setupOnboarding.relayOnYourComputerTitle' : 'setupOnboarding.relayOnThisComputerTitle'),
                subtitle: t(isYourComputer ? 'setupOnboarding.relayOnYourComputerSubtitle' : 'setupOnboarding.relayOnThisComputerSubtitle'),
                icon: 'laptop',
            });
        });
    // Where should your Home live? Option F cards: two columns where they fit, one on a phone (plan 03 shared
    // components 1); a choice's own operations stand beside its card, outside the choice.
    const relaySelectBody = (
        <WideStepColumn>
            <SelectionTiles
                variant="card"
                // The comfortable card with its mark column, as every selection grid reads (lab deploy-target-step-1129
                // dt12 onboarding "after"): the mark beside the title, the description and footer on the text edge.
                accessibilityLabel={t('setupOnboarding.preAuthTitle')}
                options={relayChoices as Array<SelectionTile<string>>}
                value={relayChoices.find((choice) => choice.selected)?.id ?? null}
                onChange={(id) => {
                    if (id !== null) relayChoices.find((choice) => choice.id === id)?.onSelect();
                }}
                maximumColumns={2}
                minimumTileWidth={RELAY_CHOICE_MIN_TILE_WIDTH_PX}
                footerPlacement="trailing"
                renderOptionFooter={({ option }) => {
                    const choice = relayChoices.find((candidate) => candidate.id === option.id);
                    return choice?.secondaryAction ? (
                        <RoundButton
                            testID={choice.secondaryAction.testID}
                            size="small"
                            display="inverted"
                            title={choice.secondaryAction.title}
                            onPress={choice.secondaryAction.onPress}
                        />
                    ) : null;
                }}
            />
        </WideStepColumn>
    );
    const restoreTargetProfileId = stepId === 'auth_restore'
        ? resolveReverseQrTargetProfileId(activeServerSnapshot.serverId)
        : undefined;
    const selectedProfile = preparedPersonalHome?.id === activeServerSnapshot.serverId && props.isHomeAuthenticated && stepId === 'auth'
        ? preparedPersonalHome
        : null;
    body = renderOnboardingWizardStepBody({
        stepId,
        testIDPrefix: props.testID ?? 'onboarding-wizard',
        styles,
        theme,
        layout: props.layout,
        isDesktopShell: props.isDesktopShell,
        authEntryOptions: props.authEntryOptions,
        accountServiceEntry: props.accountServiceEntry,
        accountContinuationIntent: accountDirectoryContinuationIntent
            ?? props.accountContinuationIntent
            ?? { kind: 'enter', target: { kind: 'automatic' } },
        accountDirectoryKeyRequest,
        accountDirectoryKeySignal: welcomeAuthenticationRef.current?.controller.signal,
        accountDirectoryHomeRecovery,
        emailPasswordRequest,
        oauthBrowserWait,
        authenticationProblem: authenticationProblem?.outcome,
        onRetryAuthenticationProblem: () => {
            const attempt = authenticationProblem?.attempt;
            if (!attempt) return;
            if ('retryHomeAddress' in attempt) void attempt.retryHomeAddress();
            else if (attempt.request.authority.purpose === 'account_service') void handleContinueWithAccountServiceProvider(attempt.request);
            else void handleContinueWithHomeAuthentication(attempt.request);
        },
        onChooseAnotherCertificate: authenticationProblem && shouldOfferAnotherHomeCertificate(authenticationProblem.outcome) ? () => {
            const attempt = authenticationProblem.attempt;
            if (!('request' in attempt) || attempt.request.authority.purpose !== 'home'
                || getActiveServerSnapshot().generation !== attempt.homeGeneration) return;
            void runWelcomeAuthenticationAction(attempt.request, props.onContinueWithHomeAuthentication, undefined, undefined, true);
        } : undefined,
        onRestoreCertificateAccount: () => {
            const attempt = authenticationProblem?.attempt;
            if (!attempt || !('request' in attempt) || attempt.request.authority.purpose !== 'home') return;
            const current = getActiveServerSnapshot();
            const home = resolveHomeAuthenticationTarget(attempt.request.authority.target);
            if (current.generation !== attempt.homeGeneration || !home
                || !areServerProfileIdentifiersEquivalent(current.serverId, home.serverId)) return;
            dispatch({ type: 'wizard/goToStep', stepId: 'auth_restore' });
        },
        onEmailPasswordClose: () => {
            setEmailPasswordRequest(null);
            dispatch({ type: 'wizard/back' });
        },
        accountEntryReturnTo: props.accountEntryReturnTo,
        restoreInitialView: canScanQr ? 'scanner' : !loginLeadsWithLink && restoreTargetProfileId ? 'qr' : 'paste',
        restoreTargetProfileId,
        canScanQr,
        welcomeHasKnownRelay,
        welcomeHasAuthActions,
        allowRelaySelection: setupPolicy.relay.allowRelaySelection,
        canCreatePersonalHome,
        relaySelectBody,
        relaySelectionServerUrl,
        serverProfileId: state.context.relaySelection.relayProfileId ?? null,
        relayAccessTarget: relayAccessTarget ?? defaultRelayAccessTarget,
        runWithRelayAccessTarget: relayAccessTarget ? relayAccessRunnerRef.current : undefined,
        relayAccessRemoteHost: relayAccessTarget ? relayAccessRemoteHostRef.current : undefined,
        onWizardPrimaryChange: handleWizardPrimaryChange,
        onWizardBackChange: handleWizardBackChange,
        onWizardSkipChange: handleWizardSkipChange,
        relayAccessProviderId: state.context.relayAccessProviderId,
        onRelayAccessProviderIdChange: handleRelayAccessProviderIdChange,
        onRelayAccessProviderDetailsRequested: handleRelayAccessProviderDetailsRequested,
        // Deliberately not preceded by `ensureActiveServerForAuth()`: sign-in-service
        // authentication is targeted at the selected service and must not touch the focused Home.
        onContinueWithAccountServiceProvider: handleContinueWithAccountServiceProvider,
        onContinueWithAccountServiceKey: props.accountContinuationIntent && props.onAccountDirectoryKeyResult
            ? handleOpenAccountDirectoryKeyLogin
            : undefined,
        onAccountDirectoryKeyResult: handleAccountDirectoryKeyResult,
        onAccountServiceReauthenticate: handleAccountServiceReauthenticate,
        onChooseAccountService: props.onSelectAccountService ? handleOpenAccountServiceSelection : undefined,
        onContinueWithHomeAuthentication: handleContinueWithHomeAuthentication,
        onSelectAccountService: handleSelectAccountService,
        onAccountServiceSelectionBack: handleBack,
        onAccountDirectoryKeyBack: () => {
            setAccountDirectoryHomeRecovery(null);
            setAccountDirectoryKeyRequest(null);
            dispatch({ type: 'wizard/back' });
        },
        onOpenAccountDirectoryHomeAuthentication: handleOpenAccountDirectoryHomeAuthentication,
        onAccountDirectoryHomeAuthenticationResult: handleAccountDirectoryHomeAuthenticationResult,
        onAccountDirectoryHomeAuthenticationBack: handleAccountDirectoryHomeAuthenticationBack,
        onOpenRelaySelectionFromWelcome: handleOpenRelaySelectionFromWelcome,
        onOpenConnectHome: canConnectHomeByAddress(setupPolicy) ? handleOpenConnectHome : undefined,
        onBackToWelcome: handleBackToWelcome,
        connectHomeInitialAddress: props.initialServerUrl,
        onConnectHomeReached: props.onInitialServerUrlConnected,
        onConnectHomeFocused: handleConnectHomeFocused,
        onOpenRelaySelectionFromAuth: handleOpenRelaySelectionPreservingSelection,
        onCreatePersonalHome: canCreatePersonalHome ? startPersonalHome : undefined,
        preparedHome: selectedProfile && firstRunPersonalHome ? { profile: selectedProfile, onOpened: firstRunPersonalHome.finish } : undefined,
        onOpenRestore: handleOpenRestore,
        onOpenLostAccess: handleOpenLostAccess,
        onOpenSecretKeyLogin: handleOpenSecretKeyLogin,
        onRestoreBackToAuth: handleBack,
        onRestoreNavigationLockChange: setRestoreNavigationLocked,
        onRelayAccessAdvance: handleRelayAccessAdvance,
        onServerHomeReady: handleServerHomeReady,
        onServerHomeAdvance: () => dispatch({ type: 'wizard/goToStep', stepId: 'relay_access' }),
    });

    const resolvedOnBack = onBack ?? null;

    return {
        stepId,
        currentStepIndex,
        stepCount: Math.max(1, progress.total),
        showBack: Boolean(resolvedOnBack),
        showSkip: activeSkipOverride ? !activeSkipOverride.hidden : undefined,
        navigationLocked: restoreNavigationLocked,
        onBack: restoreNavigationLocked ? null : resolvedOnBack,
        onSkip: onSkip ?? null,
        onPrimary: onPrimary ?? null,
        primaryLabel: activePrimaryOverride?.label ?? primaryLabel,
        primaryDisabled: activePrimaryOverride?.disabled ?? primaryDisabled,
        skipLabel: activeSkipOverride?.label ?? skipLabel,
        skipDisabled,
        title,
        subtitle,
        bodyOwnsHeading: stepDefinition.bodyOwnsHeading === true,
        footerHint,
        homeContext,
        body,
        goToStep: (nextStepId: WizardStepId) => {
            dispatch({ type: 'wizard/goToStep', stepId: nextStepId });
        },
    };
}
