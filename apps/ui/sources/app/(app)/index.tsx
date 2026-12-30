import { useAuth } from '@/auth/context/AuthContext';
import { useLaunchUsable, useMarkLaunchDestinationBodyMounted } from '@/boot/launchCurtain';
import { Platform, View } from 'react-native';
import * as React from 'react';
import { StyleSheet } from 'react-native-unistyles';
import { useRouter, useLocalSearchParams, useIsFocused } from '@/components/appShell/workspace/destinationRoute';
import { MainView } from '@/components/navigation/shell/MainView';
import { useDestinationInstanceKey } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useDestinationVisibility } from '@/components/appShell/workspace/destinationInstanceContext';
import { WorkspaceShellWillHostRoutesContext } from '@/components/appShell/workspace/WorkspaceRouteHostingContext';
import { clearPendingSetupIntent } from '@/sync/domains/pending/pendingSetupIntent';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { HostedSignedOutRouteContext } from '@/components/onboarding/preAuth/SignedOutRecoveryWorkflow';
import { FirstOpenOwnsWelcomePaint, WELCOME_WITHOUT_PLANET } from '@/components/onboarding/firstOpen/FirstOpenWelcomeModelContext';
import { WelcomeRoute } from '@/components/onboarding/preAuth/WelcomeHost';

// Personal Home setup signs in and continues on its own page; every other Welcome is drawn by `WelcomeHost`.
const LazyPreAuthOnboardingWizardEntry = retryableLazy<React.ComponentProps<typeof import('@/components/onboarding/preAuth/PreAuthOnboardingWizardEntry')['PreAuthOnboardingWizardEntry']>>(
    () => import('@/components/onboarding/preAuth/PreAuthOnboardingWizardEntry').then((module) => ({ default: module.PreAuthOnboardingWizardEntry })),
);
import { usePendingSetupIntent } from '@/components/onboarding/state/usePendingSetupIntent';
import { isAuthenticatedRootDeepLinkRedirectAllowed } from '@/auth/routing/authenticatedRootDeepLinkRedirectAllowed';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { readLegacySessionDeepLinkFromWebLocation, resolveLegacySessionDeepLinkRoute } from '@/sync/domains/server/url/consumeLegacySessionDeepLinkFromWebLocation';
import { resolveNewSessionAuthContinuation } from '@/components/sessions/new/navigation/newSessionAuthContinuation';
import { PersonalHomeBootstrapContent, usePersonalHomeBootstrapActive } from '@/components/personalHome/bootstrap/PersonalHomeBootstrapGate';
import { useFirstRunPersonalHome } from '@/components/personalHome/bootstrap/personalHomeBootstrapRequest';
import { buildMachineAddHref } from '@/components/settings/machines/collection/machineCollectionModel';
import { shouldKeepDesktopPersonalHomeShell } from '@/components/personalHome/bootstrap/personalHomeIndexRoutePolicy';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { useAskHappierStarter } from '@/components/sessions/bots/useAskHappierOffer';
import { useAccountPqSelfEnrollment } from '@/auth/flows/accountPqSelfEnrollment';
import { resolveTerminalConnectPostAuthResume } from '@/auth/terminal/terminalConnectContinuation';
import { resolvePostAuthLanding } from '@/components/onboarding/state/resolvePostAuthLanding';
import { useArrivalOnAnotherPage } from '@/components/ui/motion/stepMotion/StepMotionStage';
import { useMcpOAuthConsent } from '@/auth/routing/useMcpOAuthConsent';
import { McpOAuthConsentSheet } from '@/components/auth/mcpOAuth/McpOAuthConsentSheet';

const stylesheet = StyleSheet.create({
    root: {
        flex: 1,
        position: 'relative',
    },
    behind: {
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
    },
});

/** The page an assistant's question stands over (lab mcp-connect-1212): seen behind the sheet's scrim, never reached.
 * The question is what the launch waits for, so its page joins once the curtain leaves. */
function PageBehindQuestion(props: React.PropsWithChildren) {
    const launchUsable = useLaunchUsable();
    return (
        <View testID="mcp-oauth-consent-page-behind" style={stylesheet.behind} pointerEvents="none" accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants" {...(Platform.OS === 'web' ? { inert: true } : {})}>
            {launchUsable ? props.children : null}
        </View>
    );
}

function firstParam(value?: string | string[]): string | null {
    return (Array.isArray(value) ? value[0] : value) ?? null;
}

export function Home() {
    const { isAuthenticated } = useAuth();
    const router = useRouter();
    const focused = useIsFocused();
    const destinationInstance = useDestinationInstanceKey();
    const shownInPane = useDestinationVisibility() && destinationInstance !== null;
    const signedOutHosted = React.useContext(HostedSignedOutRouteContext) === '/';
    const workspaceWillHostHome = React.useContext(WorkspaceShellWillHostRoutesContext);
    const params = useLocalSearchParams<{
        id?: string | string[];
        messageId?: string | string[];
        jumpChildId?: string | string[];
        prompt?: string | string[];
        serverId?: string | string[];
        newSessionAuthContinuation?: string | string[];
        spawnServerId?: string | string[];
        draftId?: string | string[];
    }>();
    const home = useActiveServerSnapshot();
    const { serverId } = home;
    const scope = useActiveServerAccountScope(serverId);
    const pendingSetup = usePendingSetupIntent();
    const askHappierEnrollmentPending = useAccountPqSelfEnrollment(
        isAuthenticated && pendingSetup?.branch === 'askHappier' ? scope : null,
    )?.status === 'enrolling';
    const firstRun = useFirstRunPersonalHome();
    const mcpConsent = useMcpOAuthConsent({
        enabled: focused && !firstRun && !signedOutHosted,
        accountId: isAuthenticated ? scope?.accountId ?? null : null,
        home,
    });
    const mcpConsentKind = mcpConsent.kind;
    const framedConsent = mcpConsent.kind === 'problem' && mcpConsent.cause.kind === 'framed';
    // Signed out, the request's own sheet asks first; its Sign in opens Welcome.
    const [signingInForConsent, setSigningInForConsent] = React.useState(false);
    const showMcpConsent = !framedConsent && mcpConsent.kind !== 'idle' && !(mcpConsent.kind === 'sign_in' && signingInForConsent);
    useArrivalOnAnotherPage(isAuthenticated && showMcpConsent);
    const { start: startAskHappier, ready: askHappierReady } = useAskHappierStarter();
    const keepBootstrapShell = shouldKeepDesktopPersonalHomeShell({
        isAuthenticated,
        isPersonalHomeBootstrapActive: usePersonalHomeBootstrapActive(),
    });
    const [homeVisible, setHomeVisible] = React.useState(false);
    const interactive = React.useRef(!isAuthenticated && !keepBootstrapShell);
    const applying = React.useRef(false);
    // Onboarding and an assistant's consent stand where Home would: either is the launch's first destination.
    useMarkLaunchDestinationBodyMounted(focused && (Boolean(firstRun) || showMcpConsent));

    // Only the focused root completes inline auth. A separate auth route owns its
    // explicit continuation and arrives here already authenticated if it chose Home.
    React.useLayoutEffect(() => {
        if (firstRun) {
            interactive.current = true;
            return;
        }
        if (!isAuthenticated) {
            applying.current = false;
            interactive.current = focused && !keepBootstrapShell;
            setHomeVisible(false);
            return;
        }
        if (!focused) {
            interactive.current = false;
            applying.current = false;
            // A visible pane beside the focused one shows its page, also when it never had focus.
            if (shownInPane) setHomeVisible(true);
            return;
        }
        if (mcpConsentKind !== 'idle') return;
        if (Platform.OS === 'web' && !isAuthenticatedRootDeepLinkRedirectAllowed()) {
            interactive.current = false;
            setHomeVisible(true);
            return;
        }
        if (applying.current) return;
        const apply = (continuation?: Parameters<typeof resolvePostAuthLanding>[0]['continuation']) => {
            applying.current = true;
            resolvePostAuthLanding({
                replace: router.replace, continuation,
                revealHome: () => {
                    interactive.current = false;
                    applying.current = false;
                    setHomeVisible(true);
                },
            });
        };
        const terminal = resolveTerminalConnectPostAuthResume();
        if (terminal) {
            // Custody is only claimed by its Home Account. Leave the entry in place
            // while that binding hydrates, without showing Home or a lower-priority route.
            if (terminal.kind === 'ready') apply(terminal.href);
            return;
        }

        const continuation = resolveNewSessionAuthContinuation({ activeServerId: serverId, routeParams: params })
            ?? (Platform.OS === 'web' ? readLegacySessionDeepLinkFromWebLocation() : null)
            ?? resolveLegacySessionDeepLinkRoute({
                sessionId: firstParam(params.id), serverId: params.serverId,
                messageId: firstParam(params.messageId), jumpChildId: firstParam(params.jumpChildId), prompt: params.prompt,
            });
        if (continuation) {
            apply(continuation);
            return;
        }

        if (pendingSetup && (pendingSetup.phase === 'awaiting_auth' || pendingSetup.phase === 'post_auth')) {
            if (pendingSetup.branch === 'askHappier') {
                // Enrollment begins after Home can appear. Keep the wish until the Account can seal its guide.
                if (askHappierEnrollmentPending) {
                    if (!homeVisible) apply('/');
                    return;
                }
                const lifetime = captureActiveServerAccountScopeLifetime();
                if (!askHappierReady || !lifetime) return;
                clearPendingSetupIntent();
                if (!homeVisible) apply('/');
                fireAndForget(startAskHappier({
                    lifetime, context: pendingSetup.context, currentUiContext: pendingSetup.currentUiContext,
                }), { tag: 'Home.askHappierAuthContinuation' });
                return;
            }
            // Discard the old implicit Machine Add written by the wizard.
            clearPendingSetupIntent();
            if (pendingSetup.branch === 'remoteMachine') {
                apply(buildMachineAddHref({ path: 'ssh' }));
                return;
            }
        }

        if (!homeVisible) {
            if (interactive.current) apply();
            else setHomeVisible(true);
        }
    }, [askHappierEnrollmentPending, askHappierReady, firstRun, focused, homeVisible, isAuthenticated, keepBootstrapShell, mcpConsentKind, params, pendingSetup,
        router, scope, serverId, shownInPane, startAskHappier]);

    if (signedOutHosted) return null;
    if (firstRun) {
        return (
            <PersonalHomeBootstrapContent>
                <React.Suspense fallback={null}>
                    <LazyPreAuthOnboardingWizardEntry />
                </React.Suspense>
            </PersonalHomeBootstrapContent>
        );
    }
    if (framedConsent) return null;
    if (showMcpConsent) {
        return (
            <View style={stylesheet.root}>
                <PageBehindQuestion>
                    {isAuthenticated ? workspaceWillHostHome && destinationInstance === null ? null : (
                        <PersonalHomeBootstrapContent>
                            <MainView variant="phone" />
                        </PersonalHomeBootstrapContent>
                    ) : (
                        <React.Suspense fallback={null}>
                            {/* The sheet's own planet is the one on screen, so Welcome behind it draws none. */}
                            <FirstOpenOwnsWelcomePaint.Provider value={WELCOME_WITHOUT_PLANET}>
                                <LazyPreAuthOnboardingWizardEntry presented={false} />
                            </FirstOpenOwnsWelcomePaint.Provider>
                        </React.Suspense>
                    )}
                </PageBehindQuestion>
                <McpOAuthConsentSheet state={mcpConsent} accountScope={scope} onSignIn={() => setSigningInForConsent(true)} />
            </View>
        );
    }
    if (!keepBootstrapShell && (!isAuthenticated || !homeVisible)) {
        return isAuthenticated ? null : <WelcomeRoute shown={focused} />;
    }
    // Expo keeps the public step long enough to capture it. The retained workspace owns the next Home.
    if (!keepBootstrapShell && workspaceWillHostHome && destinationInstance === null) return null;
    return (
        <View style={stylesheet.root}>
            <PersonalHomeBootstrapContent>
                <MainView variant="phone" />
            </PersonalHomeBootstrapContent>
        </View>
    );
}
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
export { Home as WorkspaceRouteBody };
export default function RouteEntry() { return <WorkspaceRouteEntry Body={Home} />; }
