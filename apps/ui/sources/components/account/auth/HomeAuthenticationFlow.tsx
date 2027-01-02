import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { AccountCredentialJourney } from './AccountCredentialJourney';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import type { HomeTargetInput } from '@happier-dev/cli-common/homeTarget';
import type { NativeAccountAdmissionV1 } from '@happier-dev/protocol/auth/nativeAuthEmailRoutes';

import type { AccountDirectoryAuthTransport } from '@/auth/accountDirectory/accountDirectoryAuthClient';
import { omitChosenCertificateSignUp, omitRepeatedCertificateSignUp, selectOAuthEntryActions, type HomeAuthenticationAction } from '@/auth/capabilities/authMethodCapabilities';
import { useAuth } from '@/auth/context/AuthContext';
import { executeHomeAuthentication, type AuthenticationProblem, type ExecuteHomeAuthenticationOptions } from '@/auth/flows/executeHomeAuthentication';
import { resolveHomeAuthenticationTarget } from '@/auth/flows/resolveHomeAuthenticationTarget';
import { getAuthProvider } from '@/auth/providers/registry';
import type { HomeCertificateSignInSource } from '@/auth/flows/homeCertificateSignIn';
import { describeHomeAuthenticationAction, type HomeAuthenticationCertificate } from '@/components/account/auth/homeAuthenticationActionPresentation';
import type { AccountHomeAuthenticationContinuation, AuthCredentials } from '@/auth/storage/tokenStorage';
import { SecretKeyLoginForm } from '@/components/account/restore/SecretKeyLoginForm';
import { EmailPasswordAuthPanel } from '@/components/account/auth/emailPassword/EmailPasswordAuthPanel';
import { completeEmailPasswordAuthentication } from '@/components/account/auth/emailPassword/completeEmailPasswordAuthentication';
import type { WelcomeAuthenticationMethod } from '@/components/onboarding/preAuth/composeWelcomeEntryModel';
import { WelcomeActionCard, WelcomeWays } from '@/components/onboarding/preAuth/WelcomeActionCard';
import { AuthenticationProblemStep, shouldOfferAnotherHomeCertificate } from './AuthenticationProblemStep';
import { useHomeAuthenticationCertificate } from './useHomeAuthenticationCertificate';
import { StepOrDivider } from '@/components/onboarding/unauthShell/StepFormParts';
import { UNAUTH_BACK_TEST_ID, useStepBackOverride } from '@/components/onboarding/unauthShell/stepBack';
import { WelcomeActionList } from '@/components/onboarding/preAuth/WelcomeActionList';
import { ExactHomeDestinationNotice } from '@/components/account/auth/ExactHomeDestinationNotice';
import { useExactHomeArrival } from '@/components/account/auth/useExactHomeDestination';
import type { HostedStepPrimary } from '@/components/onboarding/unauthShell/StepFormParts';
import { OAuthBrowserWaitStep, type OAuthBrowserWait } from './OAuthBrowserWaitStep';
import { StepMotionLayer } from '@/components/ui/motion/stepMotion/StepMotionLayer';
import { runStepMove } from '@/components/ui/motion/stepMotion/StepMotionStage';
import { NativeBackLayerBoundary } from '@/components/ui/overlays/NativeBackLayerBoundary';
import { ESCAPE_LAYER_PRIORITIES, useEscapeLayer } from '@/keyboard/escape';
import { t } from '@/text';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import {
    ACCOUNT_SECURITY_EMAIL_PASSWORD_CONNECT_INTENT,
    openAccountSecurityForHome,
} from '@/components/settings/account/openAccountSecurityForHome';

const homeActionTestId = ({ method, action }: HomeAuthenticationAction): string => `home-auth-${method.id}-${action.id}-${action.mode}`;
const methodPresentationOf = (homeAction: HomeAuthenticationAction, certificate?: HomeAuthenticationCertificate | null) => {
    const providerName = homeAction.method.presentation?.displayName ?? getAuthProvider(homeAction.method.id)?.displayName ?? homeAction.method.id;
    return describeHomeAuthenticationAction({
        execution: homeAction.execution, providerName, providerPresentation: homeAction.method.presentation, certificate,
    });
};
const methodLayer = 'home-auth-method';

type HomeAuthenticationFlowProps = Readonly<{
    target: HomeTargetInput;
    actions: readonly HomeAuthenticationAction[];
    emailProvision?: WelcomeAuthenticationMethod;
    transport?: AccountDirectoryAuthTransport;
    verifiedServerFeatures?: ExecuteHomeAuthenticationOptions['verifiedServerFeatures'];
    returnTo: string;
    /** Optional Team entry context carried into the existing Home OAuth owner. */
    teamAdmission?: ExecuteHomeAuthenticationOptions['teamAdmission'];
    accountContinuation?: AccountHomeAuthenticationContinuation;
    /** A host notice shown alongside OAuth in the method cards. */
    oauthReturnNotice?: React.ReactNode;
    /** Human label for the selected Home, used in native auth failure copy. */
    homeLabel?: string;
    /** Server-validated bounded admission bearer for native Account creation. */
    nativeAdmission?: NativeAccountAdmissionV1;
    /** Server-previewed transferable invitation; native creation must prove its submitted mailbox separately. */
    invitationEmailVerificationRequired?: boolean;
    /** Mailbox this journey already proved, so the panel never asks for it a second time. */
    initialEmail?: string;
    signal?: AbortSignal;
    /**
     * The caller's own page already chose this single action. A method with a
     * form opens it directly and a one-tap method runs on arrival. Certificate
     * sign-in can ask which certificate source to use. Leaving the form
     * leaves the flow. The step that chose it owns the way back, so the flow
     * draws no Back control of its own.
     */
    openChosenAction?: boolean;
    /** A host that already rendered this certificate method can supply its display and chosen source. */
    certificate?: HomeAuthenticationCertificate | null;
    chosenCertificateSource?: HomeCertificateSignInSource;
    onAuthenticated: (authenticatedHome: Readonly<{
        homeServerIdentityId: string;
        credentials: AuthCredentials;
        /** Present when native provisioning atomically completed Team admission. */
        teamId?: string | null;
    }>) => void | Promise<void>;
    onExternalAuthStarted?: () => void | Promise<void>;
    onBack: () => void;
    /** `false`: the hosting step's own back control leaves the method list, so the list draws no Back card. */
    showBackAction?: boolean;
    /**
     * `doorAndWays`: a signed-out step's chooser (lab direction A "Sign in to … again"): the first method as the step's
     * door, the others as round ways behind a centred "or". `cards` (default): one card per method.
     */
    methodsLayout?: 'cards' | 'doorAndWays';
    /**
     * With `openChosenAction`: a host with its own footer (the Add a Home sheet's Sign in) draws the chosen way's
     * primary there. A form publishes its submit; a one-tap way publishes its run (under `primaryLabel`) instead of
     * running on arrival, and draws nothing until it waits on a browser or fails.
     */
    onPrimaryChange?: (primary: HostedStepPrimary | null) => void;
    /** The chosen way's primary as the host names it ("Sign in with key", "Continue with GitHub"). */
    primaryLabel?: string;
}>;

export function HomeAuthenticationFlow(props: HomeAuthenticationFlowProps): React.ReactElement {
    const target = resolveHomeAuthenticationTarget(props.target);
    return <AccountCredentialJourney request={target && !props.accountContinuation && !props.nativeAdmission ? {
        kind: 'home', profileRef: target.serverId, returnTo: props.returnTo,
    } : null}><HomeAuthenticationFlowBody {...props} /></AccountCredentialJourney>;
}

function HomeAuthenticationFlowBody(props: HomeAuthenticationFlowProps): React.ReactElement {
    const auth = useAuth();
    const router = useRouter();
    const toRequest = (
        { method, action, execution }: HomeAuthenticationAction,
        certificateSource?: HomeCertificateSignInSource,
    ): WelcomeAuthenticationMethod => ({
        method,
        action,
        execution,
        authority: { purpose: 'home', target: props.target },
        intendedHome: props.target,
        ...(certificateSource === undefined ? {} : { certificateSource }),
    });
    const chosenAction = props.openChosenAction && props.actions.length === 1 ? props.actions[0]! : null;
    const [enteredSignedOut] = React.useState(!auth.isAuthenticated);
    const movesMethods = enteredSignedOut && !chosenAction;
    const moveMethod = (kind: 'step' | 'back', commit: () => void) => {
        if (movesMethods) runStepMove({ kind, layer: methodLayer, commit });
        else commit();
    };
    const [showKeyEntry, setShowKeyEntry] = React.useState(chosenAction?.execution.kind === 'key_entry');
    const [passwordRequest, setPasswordRequest] = React.useState<WelcomeAuthenticationMethod | null>(() => (
        chosenAction?.execution.kind === 'email_password' ? toRequest(chosenAction) : null
    ));
    const [problem, setProblem] = React.useState<Readonly<{
        action: HomeAuthenticationAction;
        outcome: AuthenticationProblem;
        home: typeof resolvedTarget;
        source?: HomeCertificateSignInSource;
    }> | null>(null);
    const [certificateChoice, setCertificateChoice] = React.useState<string | null>(null);
    const [browserWait, setBrowserWait] = React.useState<OAuthBrowserWait | null>(null);
    const [pendingActionId, setPendingActionId] = React.useState<string | null>(null);
    const inFlightRef = React.useRef(false);
    const [abortRef] = React.useState(() => ({ current: new AbortController() }));
    React.useEffect(() => () => abortRef.current.abort(), []);
    const cancellation = React.useMemo(() => mergeAbortSignals([abortRef.current.signal, props.signal]), [props.signal]);
    React.useEffect(() => () => cancellation.dispose(), [cancellation]);
    const resolvedTarget = resolveHomeAuthenticationTarget(props.target, props);
    const observesCertificate = !chosenAction || props.onPrimaryChange !== undefined;
    const observedCertificate = useHomeAuthenticationCertificate(props.target, props.certificate === undefined && observesCertificate
        && !props.chosenCertificateSource && !showKeyEntry && !passwordRequest && !problem && !browserWait
        && props.actions.some(({ execution, action }) => execution.kind === 'mtls' && action.id !== 'connect'), props);
    const certificate = certificateChoice !== null
        ? { label: certificateChoice, browserAvailable: true }
        : props.certificate === undefined ? observedCertificate : props.certificate;
    // Connect mounts Account Security on the exact Home it just authenticated
    // against, and that opener can genuinely fail to get there. Discarding its
    // answer would leave the sign-in form mounted over a Home this device is not
    // on, where the only thing left to press re-submits a credential that already
    // committed. The shared arrival owner holds that state and its retry instead.
    const arrival = useExactHomeArrival();
    const backToMethods = () => moveMethod('back', () => {
        setShowKeyEntry(false);
        setPasswordRequest(null);
        setBrowserWait(null);
        setProblem(null);
    });
    const leave = () => { abortRef.current.abort(); props.onBack(); };
    const backFromBrowser = async () => {
        if (!browserWait) return;
        await browserWait.cancel();
        const certificateMethodRemains = chosenAction?.execution.kind === 'mtls'
            && (certificateChoice !== null || props.onPrimaryChange !== undefined);
        if (chosenAction && !certificateMethodRemains) leave();
        else backToMethods();
    };
    const backFromMethod = browserWait ? () => { void backFromBrowser(); } : backToMethods;
    const openedMethod = chosenAction === null && resolvedTarget !== null && arrival.state.kind === 'idle'
        && (showKeyEntry || passwordRequest !== null || browserWait !== null || problem !== null);
    const methodHasBack = movesMethods && openedMethod;
    // A hosting step's one Back leads from an opened method to the ways in, so the method draws none beside it.
    const stepBack = useStepBackOverride(openedMethod ? backFromMethod : undefined);
    useEscapeLayer({
        enabled: methodHasBack,
        priority: ESCAPE_LAYER_PRIORITIES.pane,
        allowEditableTarget: true,
        onEscape: backFromMethod,
    });
    const showMethod = (stepKey: string, content: React.ReactElement, backTestID?: string) => movesMethods ? (
        <NativeBackLayerBoundary active={methodHasBack} onRequestClose={backFromMethod}>
            <StepMotionLayer layerKey={methodLayer} stepKey={stepKey} backTestID={backTestID}>{content}</StepMotionLayer>
        </NativeBackLayerBoundary>
    ) : content;
    const admission = React.useMemo(() => ({
        pendingActionId,
        run: async (actionId: string, action: () => Promise<void> | void) => {
            if (inFlightRef.current || cancellation.signal.aborted) return;
            inFlightRef.current = true;
            setPendingActionId(actionId);
            try { await action(); }
            finally {
                inFlightRef.current = false;
                if (!cancellation.signal.aborted) setPendingActionId(null);
            }
        },
    }), [cancellation.signal, pendingActionId]);

    // The one method-card -> action decision: a method with a form opens it, anything else runs now.
    const runHomeAction = async (
        homeAction: HomeAuthenticationAction,
        requestedSource?: HomeCertificateSignInSource,
        offerCertificateSourceChoice?: true,
        chooseAnotherCertificate?: true,
    ): Promise<void> => {
        const { execution } = homeAction;
        const certificateSource = execution.kind === 'mtls' && homeAction.action.id !== 'connect'
            ? requestedSource ?? (certificate ? 'device' : undefined)
            : undefined;
        const request = toRequest(homeAction, certificateSource);
        if (execution.kind === 'key_entry') {
            moveMethod('step', () => setShowKeyEntry(true));
            return;
        }
        if (execution.kind === 'email_password') {
            moveMethod('step', () => setPasswordRequest(request));
            return;
        }
        const outcome = await executeHomeAuthentication({
            request,
            offerCertificateSourceChoice,
            chooseAnotherCertificate,
            confirmCertificateGateway: true,
            loginWithCredentials: auth.loginWithCredentials,
            returnTo: props.returnTo,
            transport: props.transport,
            verifiedServerFeatures: props.verifiedServerFeatures,
            accountContinuation: props.accountContinuation,
            teamAdmission: props.teamAdmission,
            signal: cancellation.signal,
            onAuthenticated: props.onAuthenticated,
            onExternalAuthStarted: props.onExternalAuthStarted,
            onBrowserHandoff: (handoff) => moveMethod('step', () => {
                setProblem(null);
                setBrowserWait({
                    ...handoff,
                    destination: { kind: 'home', label: props.teamAdmission ? undefined : props.homeLabel },
                });
            }),
        });
        if (outcome.kind === 'certificate_source_choice' && !cancellation.signal.aborted) {
            setCertificateChoice(outcome.label);
        }
        if ((outcome.kind === 'certificate_failed' || outcome.kind === 'sign_in_failed') && !cancellation.signal.aborted) {
            moveMethod('step', () => setProblem({ action: homeAction, outcome, home: resolvedTarget, source: certificateSource }));
        }
    };
    // Chosen methods use the same admission on arrival and from their card.
    const arrivalRunRef = React.useRef(false);
    const hostedOneTap = props.onPrimaryChange !== undefined && chosenAction !== null && !showKeyEntry && !passwordRequest;
    React.useEffect(() => {
        if (!chosenAction || showKeyEntry || passwordRequest || arrivalRunRef.current || hostedOneTap) return;
        arrivalRunRef.current = true;
        void admission.run(homeActionTestId(chosenAction), () => runHomeAction(chosenAction, props.chosenCertificateSource, true));
        // eslint-disable-next-line react-hooks/exhaustive-deps -- arrival runs once for the chosen action
    }, []);

    // A host's footer draws the one-tap way's run while it is the step's next press (not while a browser or a
    // problem holds the row).
    const { onPrimaryChange } = props;
    const oneTapId = chosenAction ? homeActionTestId(chosenAction) : '';
    const runChosenRef = React.useRef(() => {});
    runChosenRef.current = () => {
        if (chosenAction) void admission.run(oneTapId, () => runHomeAction(chosenAction));
    };
    const oneTapLabel = hostedOneTap && arrival.state.kind === 'idle' && !browserWait && !problem && chosenAction
        ? props.primaryLabel ?? methodPresentationOf(chosenAction).title
        : null;
    const oneTapLoading = pendingActionId !== null;
    React.useLayoutEffect(() => {
        if (!hostedOneTap) return;
        onPrimaryChange?.(oneTapLabel === null ? null
            : { label: oneTapLabel, loading: oneTapLoading, onPress: () => runChosenRef.current() });
    }, [hostedOneTap, onPrimaryChange, oneTapLabel, oneTapLoading]);
    React.useLayoutEffect(() => (hostedOneTap && onPrimaryChange ? () => onPrimaryChange(null) : undefined),
        [hostedOneTap, onPrimaryChange]);

    if (arrival.state.kind !== 'idle') {
        const arrivalState = arrival.state;
        return showMethod('destination', <WelcomeActionList admission={admission}>
            <ExactHomeDestinationNotice testID="home-auth-destination-home" state={arrivalState} />
            <WelcomeActionCard testID="home-auth-destination-back" title={t('common.back')} iconName="arrow-left" escape
                onPress={() => { abortRef.current.abort(); props.onBack(); }} />
        </WelcomeActionList>, 'home-auth-destination-back');
    }

    if (problem) {
        const { action, outcome, home, source } = problem;
        return showMethod('problem', <AuthenticationProblemStep
            outcome={outcome}
            onRetry={() => { void admission.run(homeActionTestId(action), () => runHomeAction(action, source)); }}
            onChooseAnotherCertificate={shouldOfferAnotherHomeCertificate(outcome) ? () => {
                const previous = home?.certificateTarget;
                const current = resolvedTarget?.certificateTarget;
                if (home?.serverIdentityId !== resolvedTarget?.serverIdentityId || previous?.status === 'unavailable'
                    || current?.status === 'unavailable' || previous?.status !== current?.status
                    || previous?.applicationUrl !== current?.applicationUrl) return;
                void admission.run(homeActionTestId(action), () => runHomeAction(action, 'device', undefined, true));
            } : undefined}
            onRestore={() => {
                if (cancellation.signal.aborted || !home || !resolvedTarget
                    || home.serverIdentityId !== resolvedTarget.serverIdentityId
                    || home.canonicalServerUrl !== resolvedTarget.canonicalServerUrl) return;
                moveMethod('step', () => {
                    setProblem(null);
                    setShowKeyEntry(true);
                });
            }}
            retryDisabled={pendingActionId !== null}
            onBack={chosenAction ? undefined : backToMethods}
        />, UNAUTH_BACK_TEST_ID);
    }

    if (browserWait) {
        return showMethod('oauth-browser-wait', <OAuthBrowserWaitStep wait={browserWait} onBack={backFromBrowser} />,
            'oauth-browser-wait-back');
    }

    if (showKeyEntry && resolvedTarget) {
        return showMethod('key', <WelcomeActionList admission={admission}>
            <SecretKeyLoginForm embedded returnTo={props.returnTo} target={{
                ...resolvedTarget,
                ...(props.transport?.runtimeOrigin ? { runtimeOrigin: props.transport.runtimeOrigin } : {}),
                ...(props.transport?.homeCarrier ? { homeCarrier: props.transport.homeCarrier } : {}),
                ...(props.transport?.certificateEndpoint ? { certificateEndpoint: props.transport.certificateEndpoint } : {}),
                signal: cancellation.signal,
            }} provisioningAdmission={props.nativeAdmission?.kind === 'team_invitation' ? props.nativeAdmission : undefined}
                onAuthenticated={async (credentials) => {
                if (cancellation.signal.aborted) return;
                await props.onAuthenticated({ homeServerIdentityId: resolvedTarget.serverIdentityId, credentials });
            }} onSuccess={() => {}} {...(props.onPrimaryChange ? {
                onPrimaryChange: props.onPrimaryChange,
                ...(props.primaryLabel ? { submitTitle: props.primaryLabel } : {}),
            } : {})} />
            {chosenAction || stepBack ? null : (
                <WelcomeActionCard testID="home-auth-key-back" title={t('common.back')} iconName="arrow-left" escape
                    onPress={backToMethods} />
            )}
        </WelcomeActionList>, stepBack ? UNAUTH_BACK_TEST_ID : 'home-auth-key-back');
    }

    if (passwordRequest && resolvedTarget && passwordRequest.execution.kind === 'email_password') {
        const execution = passwordRequest.execution;
        const { emailProvision } = props;
        return showMethod('password', <WelcomeActionList admission={admission}>
            <EmailPasswordAuthPanel
                returnTo={props.returnTo}
                target={{
                    ...resolvedTarget,
                    ...(props.transport?.runtimeOrigin ? { runtimeOrigin: props.transport.runtimeOrigin } : {}),
                    ...(props.transport?.homeCarrier ? { homeCarrier: props.transport.homeCarrier } : {}),
                    ...(props.transport?.certificateEndpoint ? { certificateEndpoint: props.transport.certificateEndpoint } : {}),
                }}
                recoveryTarget={resolvedTarget.serverIdentityId}
                action={execution.action}
                mode={execution.mode}
                {...(execution.recommendedProvisionMode ? { recommendedProvisionMode: execution.recommendedProvisionMode } : {})}
                {...(execution.passwordReset ? { passwordReset: execution.passwordReset } : {})}
                {...(props.homeLabel ? { homeLabel: props.homeLabel } : {})}
                {...(props.nativeAdmission ? { admission: props.nativeAdmission } : {})}
                {...(props.initialEmail ? { initialEmail: props.initialEmail } : {})}
                invitationEmailVerificationRequired={props.invitationEmailVerificationRequired === true}
                signal={cancellation.signal}
                onAuthenticated={async (outcome) => {
                    await completeEmailPasswordAuthentication({
                        outcome,
                        target: {
                            serverUrl: resolvedTarget.canonicalServerUrl,
                            serverId: resolvedTarget.serverId ?? resolvedTarget.serverIdentityId,
                        },
                        signal: cancellation.signal,
                        loginWithCredentials: auth.loginWithCredentials,
                        onCompleted: async () => {
                            if (execution.action === 'connect') {
                                const serverId = resolvedTarget.serverId ?? resolvedTarget.serverIdentityId;
                                await arrival.continueThrough(async () => await openAccountSecurityForHome({
                                    serverId,
                                    router,
                                    refreshAuth: auth.refreshFromActiveServer,
                                    intent: ACCOUNT_SECURITY_EMAIL_PASSWORD_CONNECT_INTENT,
                                }));
                                return;
                            }
                            await props.onAuthenticated({
                                homeServerIdentityId: resolvedTarget.serverIdentityId,
                                credentials: outcome.credentials,
                                ...(outcome.teamId !== undefined ? { teamId: outcome.teamId } : {}),
                            });
                        },
                    });
                }}
                {...(emailProvision && execution.action === 'login' ? {
                    onOpenEmailProvision: () => moveMethod('step', () => setPasswordRequest(emailProvision)),
                } : {})}
                onBack={chosenAction ? leave : backToMethods}
                // The caller's step already carries the way back, so the form adds none of its own.
                showBackAction={chosenAction === null && !stepBack}
                {...(props.onPrimaryChange ? {
                    onPrimaryChange: props.onPrimaryChange,
                    ...(props.primaryLabel ? { submitTitle: props.primaryLabel } : {}),
                } : {})}
            />
        </WelcomeActionList>, stepBack ? UNAUTH_BACK_TEST_ID : 'email-password-back');
    }

    const methodPresentation = (action: HomeAuthenticationAction) => methodPresentationOf(action, certificate);
    const browserChoice = (action: HomeAuthenticationAction, title: string | undefined) => title ? {
        testID: `${homeActionTestId(action)}-browser`,
        title,
        onPress: () => runHomeAction(action, 'browser'),
    } : undefined;
    // The host owns the chosen method's primary. Its browser choice remains with the method.
    if (hostedOneTap && chosenAction) {
        const secondary = browserChoice(chosenAction, methodPresentation(chosenAction).browserChoice);
        return secondary ? <WelcomeActionList admission={admission}>
            <WelcomeActionCard {...secondary} presentation="link" />
        </WelcomeActionList> : <></>;
    }
    // Joining a Team by certificate has no choice of Account on its way back, so there each way stays named.
    const listCertificates = props.teamAdmission ? omitRepeatedCertificateSignUp : omitChosenCertificateSignUp;
    const actions = listCertificates(selectOAuthEntryActions(props.actions), ({ method, action }) => (
        { methodId: method.id, actionId: action.id, mode: action.mode }));
    if (props.methodsLayout === 'doorAndWays' && !chosenAction && actions.length > 0) {
        const [door, ...ways] = actions;
        const doorPresentation = methodPresentation(door!);
        const secondary = browserChoice(door!, doorPresentation.browserChoice);
        return showMethod('methods', <WelcomeActionList admission={admission}>
            <View style={styles.doorAndWays}>
                <WelcomeActionCard testID={homeActionTestId(door!)} title={doorPresentation.title} primary
                    subtitle={doorPresentation.description} iconName={doorPresentation.iconName}
                    accentColor={door!.method.presentation?.connectButtonColor} onPress={() => runHomeAction(door!)} />
                {secondary ? <WelcomeActionCard {...secondary} presentation="link" /> : null}
                {ways.length > 0 ? (
                    <>
                        <StepOrDivider label={t('common.or')} />
                        <WelcomeWays ways={ways.map((homeAction) => {
                            const presentation = methodPresentation(homeAction);
                            return { testID: homeActionTestId(homeAction), title: presentation.title,
                                subtitle: presentation.description, iconName: presentation.iconName,
                                secondary: browserChoice(homeAction, presentation.browserChoice),
                                onPress: () => runHomeAction(homeAction) };
                        })} />
                    </>
                ) : null}
            </View>
        </WelcomeActionList>);
    }

    return showMethod('methods', <WelcomeActionList admission={admission}>
        {actions.map((homeAction) => {
            const { method } = homeAction;
            const testID = homeActionTestId(homeAction);
            const presentation = methodPresentation(homeAction);
            const secondary = browserChoice(homeAction, presentation.browserChoice);
            // A chosen action is the one thing this step is for.
            return <React.Fragment key={testID}>
                <WelcomeActionCard testID={testID} title={presentation.title} primary={chosenAction !== null}
                    subtitle={presentation.description} iconName={presentation.iconName} accentColor={method.presentation?.connectButtonColor}
                    onPress={() => runHomeAction(homeAction)} />
                {secondary ? <WelcomeActionCard {...secondary} presentation="link" /> : null}
            </React.Fragment>;
        })}
        {props.oauthReturnNotice && props.actions.some(({ execution }) => execution.kind === 'oauth')
            ? props.oauthReturnNotice : null}
        {chosenAction || props.showBackAction === false ? null : (
            <WelcomeActionCard testID="home-auth-back" title={t('common.back')} iconName="arrow-left" escape
                onPress={() => { abortRef.current.abort(); props.onBack(); }} />
        )}
    </WelcomeActionList>, props.showBackAction === false ? undefined : 'home-auth-back');
}

const styles = StyleSheet.create((theme) => ({
    // The door on the step's text edge, as wide as its heading, then the ways a section below it (lab direction A).
    doorAndWays: {
        width: '100%',
        gap: theme.space.s24,
    },
}));
