import * as React from 'react';
import { Platform, View } from 'react-native';
import {
    readWorkspacePluginAppPageAddress, resolveDestinationRefFromHref, useCompactAppDestinationCatalog, type CompactAppDestination,
} from '../destinations/compactAppDestinationCatalog';
import { WorkspaceProvider } from './WorkspaceProvider';
import { WorkspaceLocalChromeContext, WorkspaceShellWillHostRoutesContext } from './WorkspaceRouteHostingContext';
import { useWorkspacePresentation } from './useWorkspaceShellEnabled';
import { isLinkQuestionRoute } from './workspacePageOverlayRoutes';
import { useOptionalWorkspaceNavigation, type WorkspaceNavigationContextValue } from './WorkspaceNavigationContext';
import { useStorage, useActiveServerAccountScope, useActiveServerAccountScopeLifetime, useIsDataReady } from '@/sync/domains/state/storage';
import { resolveDesktopWindowContext } from '@/desktop/window/isDesktopAuxiliaryWindowContext';
import { AppWindowWorkspace } from '@/desktop/window/AppWindowWorkspace';
import { revealHomeRetryAfterPaint } from '@/components/ui/motion/stepMotion/StepMotionStage';
import { HomeStartupReachabilityGate } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { AppLaunchState } from './AppLaunchState';
import { markLaunchDestinationBodyMounted } from '@/boot/launchCurtain';
import type { AppWindowRecord } from '@/desktop/window/appWindowBoot';
import { readCurrentRouteAddress, useCurrentRoutePathname, useCurrentRouteSegments } from './currentRouteLocation';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { isUserFacingSession } from '@/sync/domains/session/listing/isUserFacingSession';
import { readLocalAccountPresentation, subscribeLocalAccountPresentation } from '@/sync/domains/scope/activeServerAccountScope';
import { isPublicRouteForUnauthenticated, isWelcomeRoute } from '@/auth/routing/authRouting';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { selectHomeAdmission } from '@/sync/runtime/connectivity/homeAdmissionReadiness';
import { readWebServerUrlOverrideFromLocation } from '@/sync/domains/server/url/webServerUrlOverride';
import { matchWorkspaceDestinationRoute } from './workspaceRoutes';

const workspacePresentationStyle = { flex: 1 } as const;

const selectLaunchPathname = (workspace: WorkspaceNavigationContextValue | null) => workspace?.launchPathname;

const EMPTY_RETAINED_ROWS_SCOPE = Object.freeze({ sessionListRowsByServerId: Object.freeze([]) });

/** Above the palette and rail so every workspace launcher reaches the same owner. */
export function WorkspaceAppShellProvider(props: Readonly<{ children: React.ReactNode; browserWindow?: AppWindowRecord | null }>) {
    const { destinations: catalog, ready, accountLifetime } = useCompactAppDestinationCatalog();
    const requestedPresentation = useWorkspacePresentation();
    const hasWorkspace = requestedPresentation !== null;
    const [hadWorkspace, setHadWorkspace] = React.useState(hasWorkspace);
    // Give the live public route its credential-publication layout before the workspace
    // takes its place. The route can then capture the outgoing workflow at its own commit.
    const committedPresentation = hadWorkspace || requestedPresentation === 'entry' ? requestedPresentation : null;
    React.useLayoutEffect(() => { setHadWorkspace(hasWorkspace); }, [hasWorkspace]);
    const accountScope = useActiveServerAccountScope();
    const dataReady = useIsDataReady();
    const appliedLifetime = useActiveServerAccountScopeLifetime();
    const admittedLifetime = React.useRef<NonNullable<typeof accountLifetime> | undefined>(undefined);
    const earlyHomeLifetime = React.useRef<typeof accountLifetime>(null);
    const prepaintedAccount = React.useRef<(Pick<NonNullable<ReturnType<typeof readLocalAccountPresentation>>, 'target' | 'profileScope'>
        & Readonly<{ catalog: readonly CompactAppDestination[] }>) | null>(null);
    const pathname = useCurrentRoutePathname();
    const accountWithdrawn = (accountLifetime !== null && !accountLifetime.isCurrent())
        || (!ready && admittedLifetime.current !== undefined && admittedLifetime.current !== accountLifetime);
    // A link's question isn't the withdrawn Account's content: it stays, on its own, until the next catalog is admitted.
    const presentation = accountWithdrawn && committedPresentation !== null && isLinkQuestionRoute({ pathname, platformOs: Platform.OS })
        ? 'entry' : committedPresentation;
    const routeSegments = useCurrentRouteSegments();
    const requestedHome = useActiveServerSnapshot();
    const localPresentation = React.useSyncExternalStore(
        subscribeLocalAccountPresentation, readLocalAccountPresentation, () => null,
    );
    const allowsPrepaint = presentation !== null && presentation !== 'entry' && props.browserWindow == null
        && resolveDesktopWindowContext().role === 'primary'
        && (Platform.OS !== 'web' || ((localPresentation !== null || prepaintedAccount.current !== null)
            && matchWorkspaceDestinationRoute(pathname)?.routeKey === 'session/[id]'));
    const localScope = allowsPrepaint && localPresentation?.target.serverId === requestedHome.serverId
        && localPresentation.target.generation === requestedHome.generation
        && localPresentation.target.serverUrl === requestedHome.serverUrl
        ? localPresentation.profileScope : null;
    const localChrome = React.useMemo(() => localScope && localPresentation ? {
        profileId: localPresentation.profile.id,
        avatarThumbhash: localPresentation.profile.avatarThumbhash,
        displayName: localPresentation.profile.displayName,
        settings: {
            tabBarSize: localPresentation.settings.tabBarSize,
            tabBarShowLabels: localPresentation.settings.tabBarShowLabels,
        },
    } : null, [localScope, localPresentation]);
    const painted = prepaintedAccount.current;
    // Verification and the destination catalog publish separately. Keep the same
    // display pane until both are current for the Account that painted it.
    const reconcilingPrepaint = allowsPrepaint && !localScope && appliedLifetime?.isCurrent() === true
        && (!dataReady || !ready || accountLifetime !== appliedLifetime)
        && painted?.target.serverId === requestedHome.serverId
        && painted.target.generation === requestedHome.generation
        && painted.target.serverUrl === requestedHome.serverUrl
        && areServerAccountScopesEqual(painted.profileScope, appliedLifetime.scope);
    const displayScope = localScope ?? (reconcilingPrepaint ? painted?.profileScope ?? null : null);
    const displaying = displayScope !== null;
    const builtinCatalog = React.useMemo(() => displaying
        ? catalog.filter(destination => destination.kind === 'builtin') : undefined, [catalog, displaying]);
    const presentationCatalog = reconcilingPrepaint && !builtinCatalog?.length ? painted?.catalog : builtinCatalog;
    React.useLayoutEffect(() => {
        if (localScope && localPresentation && builtinCatalog) prepaintedAccount.current = {
            target: localPresentation.target,
            profileScope: localPresentation.profileScope,
            catalog: builtinCatalog,
        };
        else if (!reconcilingPrepaint) prepaintedAccount.current = null;
    }, [builtinCatalog, localScope, localPresentation, reconcilingPrepaint]);

    const retainColdRefusal = Platform.OS === 'web' && requestedPresentation === null
        && admittedLifetime.current === undefined && resolveDesktopWindowContext().role === 'primary'
        && (isWelcomeRoute(routeSegments) || !isPublicRouteForUnauthenticated([...routeSegments]));
    // The presentation is null when signed out and 'entry' on public pages, so only the open workspace
    // whose Account was withdrawn reads its Home's typed admission result.
    // A native restart reaches the same withdrawal before this provider admits an Account.
    const retainWarmRefusal = presentation !== null && presentation !== 'entry'
        && resolveDesktopWindowContext().role === 'primary'
        && (Platform.OS === 'web' ? admittedLifetime.current?.isCurrent() === false : accountLifetime?.isCurrent() !== true);
    const readsHomeAdmission = retainColdRefusal || retainWarmRefusal || displaying
        || (presentation !== null && presentation !== 'entry' && admittedLifetime.current === undefined);
    const homeAdmission = useStorage(state => readsHomeAdmission ? selectHomeAdmission(state.homeAdmission, requestedHome) : null,
        { homeAdmission: true });
    // Native has a page to open from every card (this device's Homes page), so its navigator outlives any failed verdict.
    const homeRefusal = (retainColdRefusal || retainWarmRefusal || (presentation !== null && presentation !== 'entry' && !accountLifetime))
        && homeAdmission !== null
        && (Platform.OS === 'web' ? homeAdmission.verdict.kind === 'auth_failed' : 'retryable' in homeAdmission.verdict);
    // The verified Home and the new-session editor can render while core Settings load.
    // They still need the exact current Account before mounting scoped content.
    const mayRestoreVerifiedWorkspace = Platform.OS === 'web' && !dataReady && presentation !== null
        && presentation !== 'entry' && props.browserWindow == null && resolveDesktopWindowContext().role === 'primary'
        && typeof window !== 'undefined' && window.location.pathname === pathname
        && ready && accountScope !== null && accountLifetime !== null && accountLifetime.isCurrent()
        && areServerAccountScopesEqual(accountScope, accountLifetime.scope);
    const mayRestoreVerifiedRoot = mayRestoreVerifiedWorkspace && pathname === '/' && !window.location.hash;
    const mayRestoreNewSession = mayRestoreVerifiedWorkspace && pathname === '/new';
    // The admitted App can retain a supplied Home in the URL. Its bootstrap hint is not a destination.
    const mayRestoreShellHome = mayRestoreVerifiedRoot && presentation === 'shell'
        && (!window.location.search || readWebServerUrlOverrideFromLocation()?.cleanedRelativeUrl === '/');
    // A compact Web root is still the Sessions tab unless its first-run model chooses Home.
    const mayRestorePhoneSessions = mayRestoreVerifiedRoot && presentation === 'phone' && !window.location.search;
    const retainedRowsScope = React.useMemo(
        () => (mayRestorePhoneSessions && accountScope
            ? {
                settingsScope: true as const,
                sessionListRowsByServerId: [accountScope.serverId] as readonly string[],
                ordinarySessionListMembershipByServerId: [accountScope.serverId] as readonly string[],
            }
            : EMPTY_RETAINED_ROWS_SCOPE),
        [mayRestorePhoneSessions, accountScope?.serverId],
    );
    const hasRetainedRows = useStorage(state => {
        if (!mayRestorePhoneSessions || !accountScope || !areServerAccountScopesEqual(accountScope, state.settingsScope)) return false;
        const rows = state.sessionListRowsByServerId[accountScope.serverId];
        return Boolean(rows && state.ordinarySessionListMembershipByServerId[accountScope.serverId]?.some(id => {
            const row = rows[id];
            return row?.metadata != null && isUserFacingSession(row);
        }));
    }, retainedRowsScope);
    const restoreRetainedHome = !dataReady && accountLifetime !== null && accountLifetime.isCurrent()
        && (mayRestoreShellHome || hasRetainedRows || mayRestoreNewSession
            || earlyHomeLifetime.current === accountLifetime);
    React.useLayoutEffect(() => {
        earlyHomeLifetime.current = restoreRetainedHome ? accountLifetime : null;
    }, [accountLifetime, restoreRetainedHome]);
    // A descriptive unscoped catalog is not the authenticated Account's initial
    // workspace. Registering its navigator before core restoration can lose the
    // parsed deep link when the supplied-Home refresh withdraws that first scope.
    const firstWorkspace = presentation !== null && presentation !== 'entry' && admittedLifetime.current === undefined;
    // Core readiness can precede the first catalog. Keep the compact launch handoff alive
    // so the retained workspace can protect the addressed plugin page from Expo's index mirror.
    let pendingPhonePluginHref: string | null = null;
    if (firstWorkspace && Platform.OS === 'web' && presentation === 'phone' && !ready) {
        const address = readCurrentRouteAddress();
        if (address) {
            const href = address.pathname + address.search;
            const destination = resolveDestinationRefFromHref(catalog, href);
            if (destination && readWorkspacePluginAppPageAddress(destination)) pendingPhonePluginHref = href;
        }
    }
    const pendingFirstAccount = homeRefusal || (firstWorkspace
        && ((!displayScope && !reconcilingPrepaint && (!accountScope || (!dataReady && !restoreRetainedHome))) || pendingPhonePluginHref !== null));
    React.useLayoutEffect(() => {
        // A public route's descriptive catalog has not admitted an Account. Marking it here
        // would skip the first workspace's restoring state after inline authentication.
        if (presentation !== null && presentation !== 'entry' && !displayScope && !pendingFirstAccount
            && ready && accountLifetime?.isCurrent()) admittedLifetime.current = accountLifetime;
    }, [accountLifetime, displayScope, pendingFirstAccount, presentation, ready]);
    // The first URL and restored tabs must see this exact source before their state initializes.
    // Once admitted, a current Account keeps its workspace and editors through source refreshes.
    // A mounted unscoped catalog has no previous Account content to withdraw. Keep its navigator
    // through the first Account publication: unmounting it resets an authenticated cold deep link
    // to Expo's initial route. Public entry owns an in-flight authentication or
    // exact-Home arrival, so it also keeps that navigator while the Account
    // runtime is readmitted. Private workspace surfaces still withdraw with
    // their retired Account; public entry hosts no retained private destination.
    // Native's stack owns recovery navigation before the workspace can restore private tabs.
    // Web retains its initial navigator gate so a transient first scope cannot consume its deep link.
    // While it waits, the person sees the startup state, or the Home's Retry once it is unreachable.
    const restoring = Platform.OS === 'web' && pendingFirstAccount;
    const openPage = retainWarmRefusal ? readCurrentRouteAddress() : null;
    const openPageHref = openPage ? openPage.pathname + openPage.search : null;
    // Native keeps its navigator under the card. Sign in and Manage Homes push their route there, so a public
    // page is shown instead of the card; leaving it brings the card back. Signed in, `/` is the workspace.
    const nativeRefusal = Platform.OS !== 'web' && homeRefusal;
    // Web has no navigator under its card: `useWorkspacePresentation` already leaves such a page without a workspace.
    const publicPage = (nativeRefusal || (Platform.OS === 'web' && requestedPresentation === null))
        && !isWelcomeRoute(routeSegments) && isPublicRouteForUnauthenticated([...routeSegments]);
    const refused = nativeRefusal && !publicPage;
    // The saved view waits for its Account; a public page is the live one and its links work.
    const shownScope = publicPage ? null : displayScope;
    const inputPending = shownScope !== null || refused;
    if (!restoring && !inputPending && !publicPage && presentation !== 'entry' && accountWithdrawn) return null;
    if (!restoring && resolveDesktopWindowContext().role === 'secondary') {
        return <AppWindowWorkspace catalog={catalog} browserRecord={props.browserWindow}>{props.children}</AppWindowWorkspace>;
    }
    // Reserve private routes during restoration, after the live public route has
    // committed its auth landing in the presentation handoff above.
    const deferred = pendingFirstAccount;
    return <WorkspaceProvider enabled={presentation === 'shell' && !pendingFirstAccount} phone={presentation === 'phone'}
        entry={presentation === 'entry'} deferred={deferred} restoreRetainedHome={restoreRetainedHome} displayScope={shownScope}
        inputPending={shownScope !== null} presentationCatalog={presentationCatalog}
        waitForLaunchBody={Platform.OS === 'web' && !restoring && presentation !== 'entry'} catalog={catalog}>
        <WorkspaceStartupSurface restoring={restoring} prepaint={inputPending} refused={refused}
            admission={homeAdmission} returnTo={pendingPhonePluginHref ?? openPageHref ?? pathname}>
            <WorkspaceShellWillHostRoutesContext.Provider value={Platform.OS === 'web' && requestedPresentation === 'shell'}>
                <View style={workspacePresentationStyle} pointerEvents={inputPending ? 'none' : 'auto'}
                    accessibilityElementsHidden={inputPending}
                    importantForAccessibility={inputPending ? 'no-hide-descendants' : 'auto'}
                    {...(Platform.OS === 'web' && inputPending ? { inert: true } : {})}>
                    <WorkspaceLocalChromeContext.Provider value={localChrome}>{props.children}</WorkspaceLocalChromeContext.Provider>
                </View>
            </WorkspaceShellWillHostRoutesContext.Provider>
        </WorkspaceStartupSurface>
    </WorkspaceProvider>;
}

function WorkspaceStartupSurface({ restoring, prepaint, refused, admission, returnTo, children }: Readonly<{
    restoring: boolean;
    prepaint: boolean;
    refused: boolean;
    admission: Parameters<typeof HomeStartupReachabilityGate>[0]['admission'];
    returnTo: string;
    children: React.ReactNode;
}>) {
    const launchPathname = useOptionalWorkspaceNavigation(selectLaunchPathname);
    const revealCard = React.useCallback(() => {
        revealHomeRetryAfterPaint();
        if (prepaint) markLaunchDestinationBodyMounted(launchPathname);
    }, [launchPathname, prepaint]);
    return <HomeStartupReachabilityGate stage={restoring ? 'restoring' : refused ? 'refused' : prepaint ? 'prepaint' : 'settled'}
        admission={admission} returnTo={returnTo} onUnavailable={revealCard}>
        {restoring ? <AppLaunchState testID="workspace-account-restoring" /> : children}
    </HomeStartupReachabilityGate>;
}
