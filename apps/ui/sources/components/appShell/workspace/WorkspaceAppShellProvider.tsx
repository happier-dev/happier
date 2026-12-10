import * as React from 'react';
import { Platform, View } from 'react-native';
import {
    readWorkspacePluginAppPageAddress, resolveDestinationRefFromHref, useCompactAppDestinationCatalog, type CompactAppDestination,
} from '../destinations/compactAppDestinationCatalog';
import { WorkspaceProvider } from './WorkspaceProvider';
import { WorkspaceLocalChromeContext, WorkspacePhoneHomeArrivalContext, WorkspaceShellWillHostRoutesContext } from './WorkspaceRouteHostingContext';
import { useWorkspacePresentation } from './useWorkspaceShellEnabled';
import { useStorage, useActiveServerAccountScope, useActiveServerAccountScopeLifetime, useIsDataReady } from '@/sync/domains/state/storage';
import { resolveDesktopWindowContext } from '@/desktop/window/isDesktopAuxiliaryWindowContext';
import { AppWindowWorkspace } from '@/desktop/window/AppWindowWorkspace';
import { revealHomeRetryAfterPaint } from '@/components/ui/motion/stepMotion/StepMotionStage';
import { HomeReachabilityGate } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { AppLaunchState } from './AppLaunchState';
import type { AppWindowRecord } from '@/desktop/window/appWindowBoot';
import { readCurrentRouteAddress, useCurrentRoutePathname, useCurrentRouteSegments } from './currentRouteLocation';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { isUserFacingSession } from '@/sync/domains/session/listing/isUserFacingSession';
import { readLocalAccountPresentation, subscribeLocalAccountPresentation } from '@/sync/domains/scope/activeServerAccountScope';
import { isPublicRouteForUnauthenticated, isWelcomeRoute } from '@/auth/routing/authRouting';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { selectHomeAdmission } from '@/sync/runtime/connectivity/homeAdmissionReadiness';
import { matchWorkspaceDestinationRoute } from './workspaceRoutes';

const workspacePresentationStyle = { flex: 1 } as const;

/** Above the palette and rail so every workspace launcher reaches the same owner. */
const EMPTY_RETAINED_ROWS_SCOPE = Object.freeze({ sessionListRowsByServerId: Object.freeze([]) });

export function WorkspaceAppShellProvider(props: Readonly<{ children: React.ReactNode; browserWindow?: AppWindowRecord | null }>) {
    const { destinations: catalog, ready, accountLifetime } = useCompactAppDestinationCatalog();
    const requestedPresentation = useWorkspacePresentation();
    const hasWorkspace = requestedPresentation !== null;
    const [hadWorkspace, setHadWorkspace] = React.useState(hasWorkspace);
    // Give the live public route its credential-publication layout before the workspace
    // takes its place. The route can then capture the outgoing workflow at its own commit.
    const presentation = hadWorkspace || requestedPresentation === 'entry' ? requestedPresentation : null;
    React.useLayoutEffect(() => { setHadWorkspace(hasWorkspace); }, [hasWorkspace]);
    const accountScope = useActiveServerAccountScope();
    const dataReady = useIsDataReady();
    const appliedLifetime = useActiveServerAccountScopeLifetime();
    const admittedLifetime = React.useRef<typeof accountLifetime | undefined>(undefined);
    const warmHomeLifetime = React.useRef<typeof accountLifetime>(null);
    const prepaintedAccount = React.useRef<(Pick<NonNullable<ReturnType<typeof readLocalAccountPresentation>>, 'target' | 'profileScope'>
        & Readonly<{ catalog: readonly CompactAppDestination[] }>) | null>(null);
    const pathname = useCurrentRoutePathname();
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
    const coldAuthRefusal = useStorage(state => (retainColdRefusal || (presentation !== null && presentation !== 'entry' && !accountLifetime))
        && selectHomeAdmission(state.homeAdmission, requestedHome)?.verdict.kind === 'auth_failed');
    // The existing post-admission Home path can paint retained rows before core acquisition.
    const mayRestoreWarmHome = Platform.OS === 'web' && !dataReady && presentation !== null
        && presentation !== 'entry' && props.browserWindow == null && resolveDesktopWindowContext().role === 'primary'
        && pathname === '/' && typeof window !== 'undefined'
        && window.location.pathname === '/' && !window.location.search && !window.location.hash
        && ready && accountScope !== null && accountLifetime !== null && accountLifetime.isCurrent()
        && areServerAccountScopesEqual(accountScope, accountLifetime.scope);
    const retainedRowsScope = React.useMemo(
        () => (mayRestoreWarmHome && accountScope
            ? {
                settingsScope: true as const,
                sessionListRowsByServerId: [accountScope.serverId] as readonly string[],
                ordinarySessionListMembershipByServerId: [accountScope.serverId] as readonly string[],
            }
            : EMPTY_RETAINED_ROWS_SCOPE),
        [mayRestoreWarmHome, accountScope?.serverId],
    );
    const hasRetainedRows = useStorage(state => {
        if (!mayRestoreWarmHome || !accountScope || !areServerAccountScopesEqual(accountScope, state.settingsScope)) return false;
        const rows = state.sessionListRowsByServerId[accountScope.serverId];
        return Boolean(rows && state.ordinarySessionListMembershipByServerId[accountScope.serverId]?.some(id => {
            const row = rows[id];
            return row?.metadata != null && isUserFacingSession(row);
        }));
    }, retainedRowsScope);
    const restoreRetainedHome = !dataReady && accountLifetime !== null && accountLifetime.isCurrent()
        && (hasRetainedRows || warmHomeLifetime.current === accountLifetime);
    React.useLayoutEffect(() => {
        warmHomeLifetime.current = restoreRetainedHome ? accountLifetime : null;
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
    const pendingFirstAccount = coldAuthRefusal || (firstWorkspace
        && ((!displayScope && !reconcilingPrepaint && (!accountScope || (!dataReady && !restoreRetainedHome))) || pendingPhonePluginHref !== null));
    React.useLayoutEffect(() => {
        if (!displayScope && !pendingFirstAccount && ready && (!accountLifetime || accountLifetime.isCurrent())) admittedLifetime.current = accountLifetime;
    }, [accountLifetime, displayScope, pendingFirstAccount, ready]);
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
    const [pendingPhoneHome, setPendingPhoneHome] = React.useState<'/home' | null>(null);
    // A descriptive catalog can be ready before Sync publishes the new Account. An Expo-only leaf
    // can replace its route once the Account is ready and its navigator will stay mounted.
    const restoring = Platform.OS === 'web' && (pendingFirstAccount || (pendingPhoneHome !== null && (!ready || !dataReady)));
    const inputPending = displayScope !== null;
    const canNavigate = presentation !== null && !inputPending && !restoring && ready && dataReady;
    React.useLayoutEffect(() => {
        if (!hasWorkspace) setPendingPhoneHome(null);
    }, [hasWorkspace]);
    const phoneHomeArrival = React.useMemo(() => ({
        defer(href: '/home') {
            if (canNavigate || requestedPresentation !== 'phone') return false;
            setPendingPhoneHome(href);
            return true;
        },
        take() {
            if (!canNavigate || !pendingPhoneHome) return null;
            setPendingPhoneHome(null);
            return pendingPhoneHome;
        },
    }), [canNavigate, pendingPhoneHome, requestedPresentation]);
    if (!restoring && !inputPending && (presentation !== 'entry' && ((accountLifetime && !accountLifetime.isCurrent())
        || (!ready && admittedLifetime.current !== null && admittedLifetime.current !== accountLifetime)))) return null;
    if (!restoring && resolveDesktopWindowContext().role === 'secondary') {
        return <AppWindowWorkspace catalog={catalog} browserRecord={props.browserWindow}>{props.children}</AppWindowWorkspace>;
    }
    // Reserve private routes during restoration, after the live public route has
    // committed its auth landing in the presentation handoff above.
    const deferred = pendingFirstAccount;
    return <WorkspaceProvider enabled={presentation === 'shell' && !pendingFirstAccount} phone={presentation === 'phone'}
        entry={presentation === 'entry'} deferred={deferred} restoreRetainedHome={restoreRetainedHome} displayScope={displayScope}
        inputPending={inputPending} presentationCatalog={presentationCatalog}
        waitForLaunchBody={Platform.OS === 'web' && !restoring && presentation !== 'entry'} catalog={catalog}>
        {restoring
            ? <HomeReachabilityGate variant="pane" accountRestoring={{ returnTo: pendingPhonePluginHref ?? pathname }} onUnavailable={revealHomeRetryAfterPaint}>
                <AppLaunchState testID="workspace-account-restoring" />
            </HomeReachabilityGate>
            : <WorkspaceShellWillHostRoutesContext.Provider value={Platform.OS === 'web' && requestedPresentation === 'shell'}>
                <WorkspacePhoneHomeArrivalContext.Provider value={Platform.OS === 'web' ? phoneHomeArrival : null}>
                    {inputPending ? <HomeReachabilityGate variant="line" accountRestoring={{ returnTo: pathname }}
                        onUnavailable={revealHomeRetryAfterPaint}>{null}</HomeReachabilityGate> : null}
                    <View style={workspacePresentationStyle} pointerEvents={inputPending ? 'none' : 'auto'}
                        accessibilityElementsHidden={inputPending}
                        importantForAccessibility={inputPending ? 'no-hide-descendants' : 'auto'}
                        {...(Platform.OS === 'web' && inputPending ? { inert: true } : {})}>
                        <WorkspaceLocalChromeContext.Provider value={localChrome}>{props.children}</WorkspaceLocalChromeContext.Provider>
                    </View>
                </WorkspacePhoneHomeArrivalContext.Provider>
            </WorkspaceShellWillHostRoutesContext.Provider>}
    </WorkspaceProvider>;
}
