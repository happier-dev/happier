import * as React from 'react';
import { Platform, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { StepMotionLayer } from '@/components/ui/motion/stepMotion/StepMotionLayer';
import { revealFirstArrivalHome } from '@/components/onboarding/state/resolvePostAuthLanding';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';

import { useAtmosphereMoment } from '@/components/atmosphere/atmosphereMoments';
import { useHomeLoadingMoment } from '@/components/atmosphere/moments/homeLoadingMoment';
import { PersonalHomeSetupBackdrop, PersonalHomeSetupSurface } from '../setup/PersonalHomeSetupSurface';
import { derivePersonalHomeSetupProgress } from '../setup/personalHomeSetupProgress';
import { PersonalHomeRecoveryStrip } from './PersonalHomeRecoveryStrip';
import { resolveHomeNameOrHost } from '@/components/settings/server/homeDisplayName';
import { presentPersonalHomeStartSheet } from '@/components/settings/server/localControl/presentPersonalHomeStartSheet';
import { isPersonalHomeBootstrapRuntimeHost } from '@/utils/platform/personalHomeBootstrapHost';
import type { ServerProfile } from '@/sync/domains/server/serverProfiles';
import { useFirstRunPersonalHome } from './personalHomeBootstrapRequest';
import type {
    PersonalHomeBootstrapOperation,
    PersonalHomeBootstrapSnapshot,
    PersonalHomeFacts,
} from './personalHomeBootstrapTypes';
import {
    usePersonalHomeBootstrapController,
    type PersonalHomeBootstrapOperationRunner,
} from './usePersonalHomeBootstrapController';

export type PersonalHomeBootReadiness = Readonly<{
    /** False when this Home bypasses bootstrap, even in an eligible Tauri main window. */
    active: boolean;
    kind: 'starting' | 'ready';
    /** True only after this Home's endpoint, identity, auth and signup state are verified. */
    homeReady: boolean;
}>;

const BOOT_BYPASSED: PersonalHomeBootReadiness = Object.freeze({ active: false, kind: 'ready', homeReady: true });
const BOOT_STARTING: PersonalHomeBootReadiness = Object.freeze({ active: true, kind: 'starting', homeReady: false });
const BOOT_READY: PersonalHomeBootReadiness = Object.freeze({ active: true, kind: 'ready', homeReady: true });
const PersonalHomeBootReadinessContext = React.createContext<PersonalHomeBootReadiness>(BOOT_BYPASSED);

/** The bootstrap owner's per-surface readiness, without a second daemon or Home probe. */
export function usePersonalHomeBootReadiness(): PersonalHomeBootReadiness {
    return React.useContext(PersonalHomeBootReadinessContext);
}

type PersonalHomeBootstrapPresentation = Readonly<{
    gating: boolean;
    firstArrival: boolean;
    setupProps: React.ComponentProps<typeof PersonalHomeSetupSurface>;
    setupSurface?: PersonalHomeBootstrapGateProps['setupSurface'];
}>;
const PersonalHomeBootstrapPresentationContext = React.createContext<PersonalHomeBootstrapPresentation | null>(null);
const PersonalHomeBootstrapCoverContext = React.createContext(false);

type BootstrapProjection = Readonly<{
    readiness: PersonalHomeBootReadiness;
    presentation: PersonalHomeBootstrapPresentation;
    recovery: React.ReactNode;
}>;
const PublishBootstrapProjectionContext = React.createContext<React.Dispatch<BootstrapProjection | null> | null>(null);

/** The shell always occupies the same slot. Only the sibling runtime owns bootstrap work. */
export function PersonalHomeBootstrapFrame(props: Readonly<{
    runtime: React.ReactElement | null;
    children: React.ReactNode;
}>): React.ReactElement {
    const [projection, publish] = React.useState<BootstrapProjection | null | undefined>(
        props.runtime ? undefined : null,
    );
    const current = props.runtime ? projection : null;
    return (
        <PublishBootstrapProjectionContext.Provider value={publish}>
            {props.runtime}
            <PersonalHomeBootReadinessContext.Provider value={current?.readiness ?? BOOT_BYPASSED}>
                <PersonalHomeBootstrapPresentationContext.Provider value={current?.presentation ?? null}>
                    <View style={shellStyle}>
                        {current === undefined ? null : props.children}
                        {current?.recovery}
                    </View>
                </PersonalHomeBootstrapPresentationContext.Provider>
            </PersonalHomeBootReadinessContext.Provider>
        </PublishBootstrapProjectionContext.Provider>
    );
}

const shellStyle = { flex: 1 };

function BootstrapProjectionPublisher({ value }: Readonly<{ value: BootstrapProjection | null }>): null {
    const publish = React.useContext(PublishBootstrapProjectionContext);
    // Publish before the shell paints. On first launch the shell waits for the first projection.
    React.useLayoutEffect(() => { publish?.(value); }, [publish, value]);
    React.useLayoutEffect(() => () => { publish?.(null); }, [publish]);
    return null;
}

export function PersonalHomeBootstrapBypass(): React.ReactElement {
    return <BootstrapProjectionPublisher value={null} />;
}

/** The held setup frame stays in front until the bootstrap content owner releases it. */
export function usePersonalHomeBootstrapCovered(): boolean {
    return React.useContext(PersonalHomeBootstrapCoverContext);
}

/** The mounted bootstrap owner, not Tauri host eligibility, decides who owns signed-out Home. */
export function usePersonalHomeBootstrapActive(): boolean {
    return React.useContext(PersonalHomeBootReadinessContext).active;
}

/** Home's content boundary; the shell and other routes retain their own viewport. */
export function PersonalHomeBootstrapContent(props: Readonly<{ children: React.ReactNode }>): React.ReactElement {
    const presentation = React.useContext(PersonalHomeBootstrapPresentationContext);
    const gating = presentation?.gating === true;
    const snapshot = presentation?.setupProps.snapshot ?? null;
    const reducedMotion = useReducedMotionPreference();
    const { theme } = useUnistyles();
    const [held, setHeld] = React.useState(gating ? snapshot : null);
    if (gating && snapshot !== held) setHeld(snapshot);
    const frameSnapshot = gating ? snapshot : held;
    const covered = frameSnapshot !== null;
    const firstArrivalPlayed = React.useRef(false);
    React.useLayoutEffect(() => {
        if (gating || !held) return;
        const commit = () => setHeld(null);
        const firstArrival = presentation?.firstArrival === true && !firstArrivalPlayed.current;
        if (firstArrival) firstArrivalPlayed.current = true;
        if (firstArrival) revealFirstArrivalHome('personal-home-setup', commit);
        else commit();
    }, [gating, held, presentation?.firstArrival]);
    const setupProps = presentation && frameSnapshot ? { ...presentation.setupProps, snapshot: frameSnapshot } : null;
    const customSurface = presentation?.setupSurface;
    const setupSurface = setupProps
        ? customSurface ? customSurface(setupProps) : <PersonalHomeSetupSurface {...setupProps} backdrop={false} />
        : null;

    // Loading (plan R-11): the cloud gathers in the setup's mark, between the setup's page and its copy,
    // and keeps resolving onto Home's planet after the frame lifts. Home below reports when it is ready.
    const rootRef = React.useRef<View>(null);
    const [pane, setPane] = React.useState({ width: 0, height: 0 });
    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        const { width, height } = event.nativeEvent.layout;
        setPane(current => current.width === width && current.height === height ? current : { width, height });
    }, []);
    const working = frameSnapshot ? derivePersonalHomeSetupProgress(frameSnapshot).working : true;
    const loadingMoment = useAtmosphereMoment('loading');
    const moment = useHomeLoadingMoment({
        waiting: gating && loadingMoment.on, start: 'first-wait', paused: gating && !working, reducedMotion,
        // Failure and recovery have their own glyph and copy to read; the cloud does not stay behind them.
        abort: gating && frameSnapshot?.phase === 'blocked',
        theme: theme.dark ? 'dark' : 'light', pane, rootRef,
    });
    return <>{moment.provide(
        <View ref={rootRef} style={{ flex: 1 }} onLayout={onLayout} collapsable={false}>
            <View
                testID="personal-home-bootstrap-backdrop"
                style={{ flex: 1 }}
                pointerEvents={covered ? 'none' : 'auto'}
                accessibilityElementsHidden={covered}
                importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}
                {...(Platform.OS === 'web' && covered ? { inert: true } : {})}
            >
                <PersonalHomeBootstrapCoverContext.Provider value={covered}>{props.children}</PersonalHomeBootstrapCoverContext.Provider>
            </View>
            {setupSurface && !customSurface ? (
                <View pointerEvents="none" style={StyleSheet.absoluteFill}>
                    <PersonalHomeSetupBackdrop />
                </View>
            ) : null}
            {moment.layer}
            {setupSurface ? (
                <StepMotionLayer layerKey="personal-home-setup" style={StyleSheet.absoluteFill}>
                    {setupSurface}
                </StepMotionLayer>
            ) : null}
        </View>,
    )}</>;
}

export type PersonalHomeBootstrapGateProps = Readonly<{
    children: React.ReactNode;
    /** Fact collection is supplied by the runtime/profile/auth owners. */
    readFacts?: () => Promise<PersonalHomeFacts>;
    /** Live progress can arrive before the first authoritative facts read settles. */
    activeTask?: PersonalHomeFacts['activeTask'];
    operations?: Partial<Record<PersonalHomeBootstrapOperation, PersonalHomeBootstrapOperationRunner>>;
    initialFacts?: PersonalHomeFacts | null;
    isDesktopHost?: boolean;
    isDesktopMainWindow?: boolean;
    /** Explicit recovery/callback routes must remain reachable before setup completes. */
    bypass?: boolean;
    onUseExisting?: () => void;
    useExistingRuntimeOperation?: PersonalHomeBootstrapOperationRunner;
    onUseAnotherHome?: () => void;
    /** R10 D4: keep the Home the user is already signed in to, making that selection explicit. */
    onKeepSignedInHome?: (serverId: string) => void | Promise<void>;
    /** S18: sign in to an existing local Home whose credentials this app cannot verify. */
    onSignInToExistingRuntime?: () => void;
    onOpenDetails?: () => void;
    /** Releases a one-shot creation request after the lifecycle owner finishes. */
    onReady?: (profile?: ServerProfile) => void;
    setupSurface?: (props: React.ComponentProps<typeof PersonalHomeSetupSurface>) => React.ReactNode;
}>;

function passThroughFacts(): Promise<PersonalHomeFacts> {
    return Promise.resolve({
        hostIsDesktop: false,
        isDesktopMainWindow: false,
        explicitlySelectedOtherHome: false,
        completedPersonalHomeProfile: null,
        candidateLocalProfile: null,
        relayRuntime: null,
        localHomeReachability: 'unknown',
        localHomeIdentity: null,
        localHomeAuth: 'unknown',
        anonymousSignup: 'unknown',
        daemon: null,
        activeTask: null,
    });
}

/**
 * Desktop main-window-only bootstrap lifecycle. It projects setup into Home content while the
 * shell/navigation stays mounted. Overlay/callback windows and mobile/web hosts bypass setup.
 */
export function PersonalHomeBootstrapGate({ children, ...props }: PersonalHomeBootstrapGateProps): React.ReactElement {
    return (
        <PersonalHomeBootstrapFrame runtime={<PersonalHomeBootstrapGateRuntime {...props} />}>
            {children}
        </PersonalHomeBootstrapFrame>
    );
}

export function PersonalHomeBootstrapGateRuntime(props: Omit<PersonalHomeBootstrapGateProps, 'children'>): React.ReactElement {
    const firstRun = useFirstRunPersonalHome();
    const runtimeHost = isPersonalHomeBootstrapRuntimeHost();
    const isDesktop = props.isDesktopHost ?? runtimeHost;
    const isMainWindow = props.isDesktopMainWindow ?? runtimeHost;
    const enabled = isDesktop && isMainWindow && props.bypass !== true && props.readFacts != null;
    // R10 D4: "Set up a Personal Home" is the user's answer for this app session. It releases the
    // signed-in-Home question so the ordinary bootstrap (with its progress) runs; once a Personal
    // Home runtime exists the facts themselves stop asking.
    const personalHomeChosenRef = React.useRef(false);
    const sourceReadFacts = props.readFacts;
    const readFacts = React.useMemo(() => {
        if (!sourceReadFacts) return passThroughFacts;
        return async (): Promise<PersonalHomeFacts> => {
            const facts = await sourceReadFacts();
            return personalHomeChosenRef.current && facts.signedInOtherHome
                ? { ...facts, signedInOtherHome: null }
                : facts;
        };
    }, [sourceReadFacts]);
    const controller = usePersonalHomeBootstrapController({
        readFacts,
        operations: props.operations,
        initialFacts: props.initialFacts,
        enabled,
    });
    const existingRuntimeNeedsSignIn = controller.snapshot.detail?.code === 'existing_runtime_credentials';
    const onReady = props.onReady;
    const completedProfile = controller.facts?.completedPersonalHomeProfile;
    const readyForHandoff = firstRun
        ? controller.snapshot.homeReady && completedProfile != null
        : controller.snapshot.phase === 'ready' && !controller.isOperating;
    React.useEffect(() => {
        if (enabled && readyForHandoff) {
            onReady?.(completedProfile ?? undefined);
        }
    }, [completedProfile, enabled, readyForHandoff, onReady]);
    const onSignInToExistingRuntime = props.onSignInToExistingRuntime;
    const handleUseExisting = React.useCallback(() => {
        if (existingRuntimeNeedsSignIn && onSignInToExistingRuntime) {
            onSignInToExistingRuntime();
            return;
        }
        if (props.useExistingRuntimeOperation) {
            void controller.execute(props.useExistingRuntimeOperation);
            return;
        }
        props.onUseExisting?.();
    }, [controller.execute, existingRuntimeNeedsSignIn, onSignInToExistingRuntime, props.onUseExisting, props.useExistingRuntimeOperation]);
    const signedInHomeServerId = controller.facts?.signedInOtherHome?.serverId ?? null;
    const onKeepSignedInHome = props.onKeepSignedInHome;
    const handleKeepSignedInHome = React.useCallback(() => {
        if (!signedInHomeServerId || !onKeepSignedInHome) return;
        void Promise.resolve(onKeepSignedInHome(signedInHomeServerId)).then(controller.refresh);
    }, [controller.refresh, onKeepSignedInHome, signedInHomeServerId]);
    const handleCreatePersonalHome = React.useCallback(() => {
        personalHomeChosenRef.current = true;
        controller.refresh();
    }, [controller.refresh]);

    const gating = enabled && (firstRun ? firstRun.profile === null : controller.snapshot.shouldGateShell);
    const creatingFirstHome = React.useRef(false);
    const facts = controller.facts;
    if (!firstRun && gating && facts && !facts.explicitlySelectedOtherHome && !facts.completedPersonalHomeProfile
        && !facts.candidateLocalProfile && !facts.relayRuntime?.installed && !facts.relayRuntime?.dataPresent) {
        creatingFirstHome.current = true;
    }
    const firstArrival = !firstRun && enabled && controller.snapshot.homeReady && creatingFirstHome.current
        && facts?.explicitlySelectedOtherHome !== true;

    const factTask = controller.facts?.activeTask ?? null;
    // Keep completed task diagnostics after live work ends, but never revive stale progress
    // from an earlier facts read when the subscribed runtime explicitly reports no task.
    const activeTask = props.activeTask ?? (props.activeTask === undefined || factTask?.result ? factTask : null);
    const setupProps = React.useMemo<React.ComponentProps<typeof PersonalHomeSetupSurface>>(() => ({
        snapshot: controller.snapshot,
        activeTask,
        onRetry: controller.retry,
        onOpenDetails: props.onOpenDetails,
        onUseExisting: props.useExistingRuntimeOperation || props.onUseExisting
            ? handleUseExisting
            : undefined,
        onUseAnotherHome: props.onUseAnotherHome,
        ...(props.onKeepSignedInHome
            ? { onKeepSignedInHome: handleKeepSignedInHome, onCreatePersonalHome: handleCreatePersonalHome }
            : {}),
    }), [
        activeTask,
        controller.retry,
        controller.snapshot,
        handleCreatePersonalHome,
        handleKeepSignedInHome,
        handleUseExisting,
        props.onKeepSignedInHome,
        props.onOpenDetails,
        props.onUseAnotherHome,
        props.onUseExisting,
        props.useExistingRuntimeOperation,
    ]);
    const presentationValue = React.useMemo<PersonalHomeBootstrapPresentation>(
        () => ({ gating, firstArrival, setupProps, setupSurface: props.setupSurface }),
        [firstArrival, gating, props.setupSurface, setupProps],
    );
    // Recovery after Home readiness stays secondary; pre-ready setup belongs only to Home content.
    const showPostShell = enabled && !gating && controller.snapshot.homeReady && !controller.snapshot.shouldGateShell;
    const showPostShellPending = showPostShell
        && controller.error == null
        && controller.isOperating;
    const showPostShellRecovery = showPostShell && controller.error != null;
    const stoppedProfile = facts?.relayRuntime?.status === 'stopped' ? completedProfile : null;
    const startHome = React.useMemo(() => stoppedProfile
        ? () => { presentPersonalHomeStartSheet({ homeLabel: resolveHomeNameOrHost(stoppedProfile), onRunning: controller.retry }); }
        : undefined, [controller.retry, stoppedProfile]);
    const recovery = showPostShellPending ? (
        <PersonalHomeRecoveryStrip key="pending" pending kind={completedProfile ? 'computer' : 'profile'} />
    ) : showPostShellRecovery ? (
        <PersonalHomeRecoveryStrip
            key="recovery"
            kind={completedProfile ? 'computer' : 'profile'}
            activeTask={activeTask}
            detail={controller.snapshot.detail}
            onOpenDetails={props.onOpenDetails}
            onRetry={controller.snapshot.action === 'choose-existing-runtime' ? handleUseExisting : controller.retry}
            onStartHome={startHome}
        />
    ) : null;
    return <BootstrapProjectionPublisher value={enabled ? {
        readiness: controller.snapshot.homeReady ? BOOT_READY : BOOT_STARTING,
        presentation: presentationValue,
        recovery,
    } : null} />;
}
