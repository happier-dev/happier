import * as React from 'react';
import { Animated, Platform, StyleSheet, View } from 'react-native';
import { NavigationRouteContext } from 'expo-router/build/react-navigation/native/index';

import { useAuth } from '@/auth/context/AuthContext';
import { useCurrentRoutePathname } from '@/components/appShell/workspace/currentRouteLocation';
import { isHomePathname } from '@/components/appShell/workspace/workspaceRoutes';
import {
    beginHomeArrival,
    cancelHomeArrival,
    finishHomeArrival,
    HOME_ARRIVAL_MOVE_MS,
    HOME_ARRIVAL_PAGE_DISSOLVE,
    HOME_ARRIVAL_STILL_MS,
    setWelcomeInFront,
    useArrivalWithoutHome,
    useHomeArrival,
} from '@/components/hub/homeArrival';
import { HorizontalSafeAreaRoot } from '@/components/navigation/safeArea/HorizontalSafeArea';
import { WizardAuthReturnRouteContext } from '@/components/onboarding/state/wizardResume';
import { useArrivalFade, WelcomeArrivalFadeContext } from '@/components/onboarding/unauthShell/useArrivalFade';
import { PersonalHomeBootstrapRequestContext } from '@/components/personalHome/bootstrap/personalHomeBootstrapRequest';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { UpdatesSummaryProvider } from '@/updates/updatesSummaryContext';
import { useRouteContextBridge, type RouteContextBridge } from '@/utils/navigation/routeContextBridge';

const LazyPreAuthOnboardingWizardEntry = retryableLazy<React.ComponentProps<typeof import('./PreAuthOnboardingWizardEntry')['PreAuthOnboardingWizardEntry']>>(
    () => import('./PreAuthOnboardingWizardEntry').then((module) => ({ default: module.PreAuthOnboardingWizardEntry })),
);

const STILL_DISSOLVE = { delayMs: 0, durationMs: HOME_ARRIVAL_STILL_MS } as const;
// Keep the full-motion arrival live while the planet finishes gliding after Welcome has vanished.
const PAGE_DISSOLVE = {
    ...HOME_ARRIVAL_PAGE_DISSOLVE,
    holdMs: HOME_ARRIVAL_MOVE_MS - HOME_ARRIVAL_PAGE_DISSOLVE.delayMs - HOME_ARRIVAL_PAGE_DISSOLVE.durationMs,
};

type Welcome = Readonly<{
    /** Its route is the one on screen. A route opened over it hides Welcome and keeps what was typed. */
    shown: boolean;
    returnedFromPasswordRecovery?: boolean;
    recovery?: React.ReactNode;
    onRecoveryBack?: () => void;
    authReturn: React.ContextType<typeof WizardAuthReturnRouteContext>;
    personalHomeRequest: React.ContextType<typeof PersonalHomeBootstrapRequestContext>;
    bridge: RouteContextBridge;
    /** The route that asked for the Home step (`openAddHome`). Its page starts there, whatever a Welcome underneath shows. */
    homeStepRoute: string | undefined;
}>;

const listeners = new Set<() => void>();
let welcome: Welcome | null = null;
function publish(next: Welcome | null): void {
    welcome = next;
    setWelcomeInFront(next?.shown === true && next.recovery === undefined);
    for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
};
const read = () => welcome;

/** A signed-out route whose page is Welcome. `WelcomeHost` draws it above the app shell, so signing in never unmounts it. */
export function WelcomeRoute({ shown = true, recovery, onRecoveryBack, returnedFromPasswordRecovery }: Readonly<{
    shown?: boolean;
    returnedFromPasswordRecovery?: boolean;
    recovery?: React.ReactNode;
    onRecoveryBack?: () => void;
}>): null {
    const authReturn = React.useContext(WizardAuthReturnRouteContext);
    const personalHomeRequest = React.useContext(PersonalHomeBootstrapRequestContext);
    const bridge = useRouteContextBridge();
    const route = React.useContext(NavigationRouteContext);
    const params: Readonly<{ step?: unknown }> | undefined = route?.params;
    const homeStepRoute = params?.step === 'home' ? route?.key : undefined;
    const mine = React.useRef<Welcome | null>(null);
    React.useLayoutEffect(() => {
        mine.current = { shown, recovery, onRecoveryBack, returnedFromPasswordRecovery, authReturn, personalHomeRequest, bridge, homeStepRoute };
        publish(mine.current);
    }, [authReturn, bridge, homeStepRoute, onRecoveryBack, personalHomeRequest, recovery, returnedFromPasswordRecovery, shown]);
    React.useLayoutEffect(() => () => { if (welcome === mine.current) publish(null); }, []);
    return null;
}

/**
 * The signed-out Welcome, above everything signing in replaces (the workspace, its routes and its restoring state).
 * Once someone signs in it stays in front while Home loads behind it, then dissolves into Home (`homeArrival`).
 */
export function WelcomeHost({ children }: React.PropsWithChildren) {
    const { isAuthenticated } = useAuth();
    const pathname = useCurrentRoutePathname();
    const arrival = useHomeArrival();
    const route = React.useSyncExternalStore(subscribe, read, read);
    // Signing in ends Welcome's route, whether or not it has left yet; from there the arrival keeps its page. A password
    // recovery finishes on its own page.
    const registered = isAuthenticated && route?.recovery === undefined ? null : route;
    const [kept, setKept] = React.useState(registered);
    if (registered !== null && registered !== kept) setKept(registered);
    const onWelcome = route?.shown === true && route.recovery === undefined;
    const signedIn = React.useRef(isAuthenticated);
    // The commit that signs in already keeps Welcome; `StartArrivalOnSignIn` starts the arrival in it.
    const arriving = arrival.phase !== 'none' || (isAuthenticated && !signedIn.current && onWelcome);
    const page = registered ?? (arriving ? kept : null);
    const moving = arrival.phase === 'moving' ? arrival : null;

    // An address that is not Home owns its own page: Welcome dissolves into it.
    const elsewhere = isAuthenticated && !isHomePathname(pathname);
    useArrivalWithoutHome(elsewhere);
    const visible = arriving || page?.shown === true;
    // A phone slides the next screen in beneath: Welcome cross-fades into it instead of leaving a bare page there.
    const leavesUnderPush = Platform.OS !== 'web' && page !== null && !visible;
    const host = React.useRef<View>(null);
    const opacity = useArrivalFade(
        host,
        moving ? (moving.reduced ? STILL_DISSOLVE : PAGE_DISSOLVE) : leavesUnderPush ? STILL_DISSOLVE : null,
        moving?.epoch,
        moving ? finishHomeArrival : undefined,
    );
    const covered = arriving && !moving;
    const inert = moving !== null || !visible;
    return (
        <View style={styles.root}>
            {/* First in order: it starts the arrival before any route acts on the new Account. */}
            <StartArrivalOnSignIn signedIn={isAuthenticated} committed={signedIn} onWelcome={onWelcome} />
            <View style={styles.app} accessibilityElementsHidden={covered}
                importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}
                {...(Platform.OS === 'web' && covered ? { inert: true } : {})}>
                {children}
            </View>
            {page ? (
                <Animated.View ref={host} testID="welcome-host" pointerEvents={inert ? 'none' : 'auto'}
                    accessibilityElementsHidden={inert} importantForAccessibility={inert ? 'no-hide-descendants' : 'auto'}
                    {...(Platform.OS === 'web' && inert ? { inert: true } : {})}
                    style={[StyleSheet.absoluteFill, styles.welcome, visible || leavesUnderPush ? null : styles.hidden, { opacity }]}>
                    {page.bridge(
                        <WizardAuthReturnRouteContext.Provider value={page.authReturn}>
                            <PersonalHomeBootstrapRequestContext.Provider value={page.personalHomeRequest}>
                                <UpdatesSummaryProvider enabled={false}>
                                    <WelcomeArrivalFadeContext.Provider value>
                                        <HorizontalSafeAreaRoot>
                                            <React.Suspense fallback={null}>
                                                <LazyPreAuthOnboardingWizardEntry key={page.homeStepRoute} presented={!inert} recovery={page.recovery} onRecoveryBack={page.onRecoveryBack}
                                                    returnedFromPasswordRecovery={page.returnedFromPasswordRecovery} />
                                            </React.Suspense>
                                        </HorizontalSafeAreaRoot>
                                    </WelcomeArrivalFadeContext.Provider>
                                </UpdatesSummaryProvider>
                            </PersonalHomeBootstrapRequestContext.Provider>
                        </WizardAuthReturnRouteContext.Provider>,
                    )}
                </Animated.View>
            ) : null}
        </View>
    );
}

/** A step of Welcome that signs in without a button of its own on the page (a scan, an approval, a form) starts here. */
function StartArrivalOnSignIn({ signedIn, committed, onWelcome }: Readonly<{
    signedIn: boolean;
    /** Whether someone was signed in at the last commit. */
    committed: React.RefObject<boolean>;
    onWelcome: boolean;
}>): null {
    React.useLayoutEffect(() => {
        if (signedIn && !committed.current && onWelcome) beginHomeArrival({ onButton: false });
        // The Home withdrew the Account before it arrived: Welcome is an ordinary page again.
        else if (!signedIn && committed.current) cancelHomeArrival();
        committed.current = signedIn;
    }, [committed, onWelcome, signedIn]);
    return null;
}

const styles = StyleSheet.create({
    root: { flex: 1 },
    // Its own stacking context, so nothing the shell raises (its loading states) climbs over Welcome.
    app: { flex: 1, position: 'relative', zIndex: 0 },
    welcome: { zIndex: 1 },
    hidden: { display: 'none' },
});
