import { Redirect, router } from 'expo-router';
import { CUSTOMER_REFERRAL_LINK_PARAM, CustomerReferralCodeV1Schema } from '@happier-dev/protocol/plans/accountPlanV1';
import { useCurrentRouteParams, useCurrentRoutePathname, useCurrentRouteSegments } from '@/components/appShell/workspace/currentRouteLocation';
import { AppLaunchState } from '@/components/appShell/workspace/AppLaunchState';
import * as React from 'react';
import { Platform } from 'react-native';
import { useAuth } from '@/auth/context/AuthContext';
import { isPublicRouteForUnauthenticated, PROTECTED_DESTINATION_PARAM, readProtectedSignInDestinationParam } from '@/auth/routing/authRouting';
import { resolveSignInRouteReturningTo } from '@/auth/routing/signInRouteReturningTo';
import { useDestinationRouter } from '@/components/appShell/workspace/DestinationInstanceHost';
import { readDiscussionRouteDraftId } from '@/components/discussions/discussionRoutes';
import {
    isSessionRouteInAuthRecoverySubtree,
    resolveSessionRouteAuthRecoveryState,
    shouldNormalizeSessionRouteToAuthRecoveryBase,
} from '@/hooks/session/sessionRouteAuthRecovery';
import { useEndpointConnectivity, useSyncError } from '@/sync/domains/state/storage';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { getPendingTerminalConnect } from '@/sync/domains/pending/pendingTerminalConnect';
import { resolveWebServerUrlOverrideAction } from '@/sync/domains/server/url/resolveAuthenticatedWebServerUrlOverrideAction';
import {
    commitWebServerUrlOverride,
    consumeWebServerUrlOverrideFromLocation,
    readWebDestinationServerIdFromLocation,
    resolveWebServerEntrySignInRoute,
} from '@/sync/domains/server/url/bootstrapActiveServerFromWebLocation';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { areServerProfileIdentifiersEquivalent, resolveUniqueServerProfileByUrl } from '@/sync/domains/server/serverProfiles';
import { HomeUnreachablePane } from '@/components/navigation/connectionStatus/HomeUnreachablePane';
import { presentHomesChooserSheet } from '@/components/navigation/accountPopover/presentHomesChooserSheet';
import { resolveHomeNameOrHost } from '@/components/settings/server/homeDisplayName';
import type { ConnectHomeAtAddressResult } from '@/sync/ops/home/connectHomeAtAddress';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { t } from '@/text';
import { resolveRoutineServerSelectionScope } from '@/sync/domains/server/selection/serverSelectionScope';
import { desktopHostKind, isDesktopHost } from '@/utils/platform/desktopHost';
import { useDesktopMainWindowContentReady } from '@/desktop/window/useDesktopMainWindowContentReady';
import { WizardAuthReturnRouteContext } from '@/components/onboarding/state/wizardResume';
import { admitOpaqueInternalReturnPath, tryAdmitInternalRouteHref, withInternalRouteQueryParams } from '@/utils/path/routeUtils';
import { parseToken } from '@/utils/auth/parseToken';
import { PASSWORD_RECOVERY_ROUTE, SignedOutRecoveryWorkflow } from '@/components/onboarding/preAuth/SignedOutRecoveryWorkflow';
import { firstRouteParam } from '@/components/settings/teams/teamRouteParams';
import { PROJECT_SOURCES_ROUTE, readProjectSourcesRouteParam } from '@/components/projects/sources/projectSourceNavigation';
import { isArtifactThreadDestination, readArtifactThreadRouteParam } from '@/components/artifacts/artifactViewRoute';
import { readMachineAddRoutePath } from '@/components/machines/add/machineAddPaths';
import { MACHINES_ADD_ROUTE } from '@/components/settings/machines/collection/machineCollectionModel';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { holdWorkflowImportLink, WORKFLOW_IMPORT_LINK_PARAM } from '@/components/workflows/preview/workflowImportLink';

const LazyKnownHomeGate = retryableLazy<React.ComponentProps<typeof import('@/components/sessions/access/KnownHomeGate')['KnownHomeGate']>>(
    () => import('@/components/sessions/access/KnownHomeGate').then((module) => ({ default: module.KnownHomeGate })),
);

class HomeConnectRequiresDraft extends Error {}
class HomeConnectRefusal extends Error {
    constructor(readonly result: ConnectHomeAtAddressResult) { super(); }
}

function matchesSignedInAccount(expectedAccountId: string | null, token: string | undefined): boolean {
    if (expectedAccountId === null) return true;
    try {
        return Boolean(token && parseToken(token) === expectedAccountId);
    } catch {
        return false;
    }
}

function admitProtectedPath(value: unknown): string | null {
    const path = admitOpaqueInternalReturnPath(value);
    if (!path || path === '/' || path.includes('?') || path.includes('#')) return null;
    return path;
}

/** The one query value a protected destination keeps through sign-in; every other one is dropped. */
const PROTECTED_DESTINATION_VALUES: Readonly<Record<string, Readonly<{ param: string; admits: (value: unknown) => boolean }>>> = {
    [MACHINES_ADD_ROUTE]: { param: 'path', admits: value => typeof value === 'string' && readMachineAddRoutePath(value) !== undefined },
    [PROJECT_SOURCES_ROUTE]: { param: 'source', admits: value => readProjectSourcesRouteParam(value) !== null },
    [SETTINGS_ROUTES.plan]: { param: CUSTOMER_REFERRAL_LINK_PARAM, admits: value => CustomerReferralCodeV1Schema.safeParse(value).success },
    '/discussions/new': { param: 'draftId', admits: value => typeof value === 'string' && typeof readDiscussionRouteDraftId(value) === 'string' },
    '/workflows/new': { param: 'importJson', admits: value => value === WORKFLOW_IMPORT_LINK_PARAM },
};

function admitDestinationValue(path: string | null, read: (param: string) => unknown): Readonly<Record<string, string>> | undefined {
    if (path === null) return undefined;
    if (isArtifactThreadDestination(path)) {
        const thread = readArtifactThreadRouteParam(read('thread'));
        return thread === undefined ? undefined : { thread };
    }
    const kept = Object.hasOwn(PROTECTED_DESTINATION_VALUES, path) ? PROTECTED_DESTINATION_VALUES[path]! : undefined;
    const value = kept && read(kept.param);
    return kept && typeof value === 'string' && kept.admits(value) ? { [kept.param]: value } : undefined;
}

function readProtectedDestination(value: string): Readonly<{
    path: string;
    homeId: string | null;
    explicitHome: boolean;
    accountId: string | null;
    value?: Readonly<Record<string, string>>;
}> | null {
    try {
        const parsed: unknown = JSON.parse(value);
        if (!Array.isArray(parsed) || (parsed.length !== 4 && parsed.length !== 5)) return null;
        const [rawPath, homeId, explicitHome, accountId, rawValue]: unknown[] = parsed;
        const path = admitProtectedPath(rawPath);
        if (!path || typeof explicitHome !== 'boolean') return null;
        if (homeId !== null && (typeof homeId !== 'string' || !homeId)) return null;
        if (explicitHome && homeId === null) return null;
        if (accountId !== null && (typeof accountId !== 'string' || !accountId)) return null;
        return { path, homeId, explicitHome, accountId, value: admitDestinationValue(path, () => rawValue) };
    } catch {
        return null;
    }
}

const WebServerOverrideNavigationContext = React.createContext<Readonly<{
    draftHref: string | null;
    /** The person let go of a supplied Home that did not answer and asked for another one. */
    chooseHome: boolean;
    consumeDraft: () => void;
}> | null>(null);

/**
 * Single navigation-subscribing render owner for the app root layout.
 *
 * It subscribes to `useCurrentRouteSegments()` / `usePathname()` / `useGlobalSearchParams()` (which change per
 * navigation) plus the connectivity/server signals that drive the unauthenticated redirect and the
 * session-route auth-recovery hold. It is the
 * ONLY navigation-subscribing owner in the root-layout render path: when no redirect/hold applies it
 * returns its `children` unchanged. Because the parent (`RootLayout`) never re-renders on navigation,
 * the child element reference is stable and React skips re-rendering the entire Stack subtree — this
 * is what stops every navigation from re-rendering all mounted SceneViews.
 */
export function RootLayoutRedirectGate({ children }: { children: React.ReactNode }): React.ReactElement | null {
    const auth = useAuth();
    const { replaceAdmitted } = useDestinationRouter();
    const isAuthenticated = auth.isAuthenticated;
    const segments = useCurrentRouteSegments();
    const pathname = useCurrentRoutePathname();
    const globalSearchParams = useCurrentRouteParams();
    const endpointConnectivity = useEndpointConnectivity();
    const syncError = useSyncError();
    const activeServerSnapshot = useActiveServerSnapshot();
    const suppliedHomeNavigation = React.useContext(WebServerOverrideNavigationContext);
    React.useEffect(() => {
        if (suppliedHomeNavigation?.draftHref) {
            router.replace(suppliedHomeNavigation.draftHref as never);
            suppliedHomeNavigation.consumeDraft();
            return;
        }
        if (!suppliedHomeNavigation?.chooseHome) return;
        suppliedHomeNavigation.consumeDraft();
        if (!isAuthenticated) {
            router.replace('/');
            return;
        }
        // The link was cut from the address, but the mounted route still carries its `server` param and would write it
        // back; settle the route on the cleaned address so the Home that did not answer is not opened again.
        if (Platform.OS === 'web' && typeof window !== 'undefined') {
            const cleaned = new URL(window.location.href);
            router.replace(`${cleaned.pathname}${cleaned.search}` as never);
        }
        presentHomesChooserSheet();
    }, [isAuthenticated, suppliedHomeNavigation]);
    const sessionRouteAuthRecovery = React.useMemo(
        () => resolveSessionRouteAuthRecoveryState({
            routeParams: globalSearchParams,
            activeServerId: activeServerSnapshot.serverId,
            endpointStatus: endpointConnectivity.status,
            syncError,
        }),
        [activeServerSnapshot.serverId, endpointConnectivity.status, globalSearchParams, syncError],
    );
    const shouldHoldProtectedRouteForAuthRecovery = React.useMemo(
        () => isSessionRouteInAuthRecoverySubtree({
            pathname,
            authRecovery: sessionRouteAuthRecovery,
        }),
        [pathname, sessionRouteAuthRecovery],
    );
    const shouldNormalizeSessionRouteForAuthRecovery = React.useMemo(
        () => !isAuthenticated && shouldNormalizeSessionRouteToAuthRecoveryBase({
            pathname,
            authRecovery: sessionRouteAuthRecovery,
        }),
        [isAuthenticated, pathname, sessionRouteAuthRecovery],
    );

    React.useEffect(() => {
        if (suppliedHomeNavigation?.draftHref || suppliedHomeNavigation?.chooseHome) return;
        if (!shouldNormalizeSessionRouteForAuthRecovery) return;
        if (!sessionRouteAuthRecovery.baseHref) return;
        router.replace(sessionRouteAuthRecovery.baseHref);
    }, [sessionRouteAuthRecovery.baseHref, shouldNormalizeSessionRouteForAuthRecovery, suppliedHomeNavigation?.draftHref, suppliedHomeNavigation?.chooseHome]);

    const shouldRedirect =
        !isAuthenticated
        && !isPublicRouteForUnauthenticated([...segments])
        && !shouldHoldProtectedRouteForAuthRecovery;

    const atSignInEntry = pathname === '/';
    const pending = atSignInEntry || pathname === PASSWORD_RECOVERY_ROUTE
        ? readProtectedSignInDestinationParam(globalSearchParams)
        : '';
    const destination = React.useMemo(() => pending ? readProtectedDestination(pending) : null, [pending]);
    const signInEntry = React.useMemo(() => {
        if (!destination) return null;
        const entry = resolveWebServerEntrySignInRoute();
        return {
            returnTo: withInternalRouteQueryParams(entry, { [PROTECTED_DESTINATION_PARAM]: pending }),
        };
    }, [destination, pending]);
    const finishSignIn = atSignInEntry && isAuthenticated && Boolean(pending) && !suppliedHomeNavigation?.draftHref;
    React.useLayoutEffect(() => {
        if (!finishSignIn) return;
        const activeHomeId = activeServerSnapshot.serverId;
        if (!destination || !activeHomeId
            || (destination.homeId !== null && !areServerProfileIdentifiersEquivalent(destination.homeId, activeHomeId))
            || !matchesSignedInAccount(destination.accountId, auth.credentials?.token)) {
            router.replace('/');
            return;
        }
        const path = withInternalRouteQueryParams(destination.path, {
            ...(destination.explicitHome || destination.path.startsWith('/session/') ? { serverId: activeHomeId } : {}),
            ...destination.value,
        });
        const continuation = tryAdmitInternalRouteHref(path);
        if (!continuation) {
            router.replace('/');
            return;
        }
        let cancelled = false;
        fireAndForget(
            import('@/components/onboarding/state/resolvePostAuthLanding').then(({ resolvePostAuthLanding }) => {
                if (!cancelled) resolvePostAuthLanding({ replace: replaceAdmitted, continuation });
            }),
            { tag: 'RootLayoutRedirectGate.resolvePostAuthLanding' },
        );
        return () => { cancelled = true; };
    }, [activeServerSnapshot.serverId, auth.credentials?.token, destination, finishSignIn, replaceAdmitted]);

    // Avoid rendering protected screens for a frame during redirect.
    if (suppliedHomeNavigation?.draftHref || (!isAuthenticated && suppliedHomeNavigation?.chooseHome) || finishSignIn) {
        return null;
    }
    if (shouldRedirect) {
        const homeIdInPath = segments.includes('[serverId]');
        const routeHomeId = firstRouteParam(globalSearchParams.serverId) || null;
        const queryHomeId = Platform.OS === 'web'
            ? readWebDestinationServerIdFromLocation()
            : homeIdInPath ? null : routeHomeId;
        const accountId = segments.includes('[accountId]') ? null : firstRouteParam(globalSearchParams.accountId) || null;
        // A terminal link in hand is what this sign-in is for: Home resumes it, so no other destination is kept.
        const path = getPendingTerminalConnect() ? null : admitProtectedPath(pathname);
        const activeHomeId = activeServerSnapshot.isSelectionExplicit || activeServerSnapshot.isSelectionPolicyProvided
            ? activeServerSnapshot.serverId || null : null;
        const homeId = queryHomeId ?? (homeIdInPath ? routeHomeId : null) ?? activeHomeId;
        const value = admitDestinationValue(path, param => firstRouteParam(globalSearchParams[param]));
        if (value?.importJson !== undefined) holdWorkflowImportLink();
        // A bare link with only an ambient default awaits the Home chosen in this attempt.
        // The auth operation and the destination's own access policy still own access.
        const href = path
            ? resolveSignInRouteReturningTo({ path, homeId, explicitHome: Boolean(queryHomeId), accountId, value })
            : resolveWebServerEntrySignInRoute();
        return queryHomeId
            ? <UnauthenticatedDestinationHome serverId={queryHomeId} href={href} />
            : <Redirect href={href as never} />;
    }

    return <WizardAuthReturnRouteContext.Provider value={signInEntry}>
        <SignedOutRecoveryWorkflow
            pathname={pathname}
            signedIn={isAuthenticated}
            homeTarget={firstRouteParam(globalSearchParams.target) || null}
            navigation={router}
        >
            {children}
        </SignedOutRecoveryWorkflow>
    </WizardAuthReturnRouteContext.Provider>;
}

/** Boot refuses unknown Home credentials; retain that refusal without mounting the protected route. */
function UnauthenticatedDestinationHome({ serverId, href }: Readonly<{ serverId: string; href: string }>): React.ReactElement {
    // Profile knowledge cannot override boot's credential-adoption decision, including first-key custody.
    return (
        <React.Suspense fallback={null}>
            <LazyKnownHomeGate serverId={serverId} testIDPrefix="root-destination" secondaryAction={{
                label: t('common.back'), testID: 'root-destination.back',
                // This document booted signed out for the named Home; a fresh one opens the Home in use.
                onPress: () => { if (Platform.OS === 'web') window.location.assign('/'); else router.replace('/'); },
            }}><Redirect href={href as never} /></LazyKnownHomeGate>
        </React.Suspense>
    );
}

/** Keep routes registered while withholding protected scenes during a redirect. */
export function renderRootLayoutRedirectGate(props: { children: React.ReactNode }): React.ReactElement {
    return <RootLayoutRedirectGate>{props.children}</RootLayoutRedirectGate>;
}

/** Admit a supplied Home below modal ownership and before shell or cache consumers mount. */
export function WebServerOverrideGate({ children, serverUrlOverride }: Readonly<{
    children: React.ReactNode;
    serverUrlOverride?: string | null;
}>): React.ReactElement | null {
    const onContentLayout = useDesktopMainWindowContentReady();
    const { isAuthenticated, refreshFromActiveServer: refreshAuth } = useAuth();
    const activeServerSnapshot = useActiveServerSnapshot();
    const [bootstrappedHome] = React.useState(() => ({
        bootstrappedServerUrl: activeServerSnapshot.serverUrl,
        bootstrappedAuthenticated: isAuthenticated,
    }));
    const [isApplyingWebServerOverride, setIsApplyingWebServerOverride] = React.useState(() =>
        resolveWebServerUrlOverrideAction({ ...bootstrappedHome, serverUrlOverride }).kind === 'switch_server',
    );
    const webServerOverrideHandledRef = React.useRef(false);
    const [draftHref, setDraftHref] = React.useState<string | null>(null);
    const [chooseHome, setChooseHome] = React.useState(false);
    // A supplied Home that does not answer holds the shell behind the same page as a signed-in Home that does not.
    const [unreachableHome, setUnreachableHome] = React.useState<Readonly<{
        home: string;
        saved: boolean;
        retrying: boolean;
        choose: (choice: 'retry' | 'another') => void;
    }> | null>(null);
    const consumeDraft = React.useCallback(() => { setDraftHref(null); setChooseHome(false); }, []);
    const navigation = React.useMemo(() => ({ draftHref, chooseHome, consumeDraft }), [draftHref, chooseHome, consumeDraft]);
    React.useEffect(() => {
        if (webServerOverrideHandledRef.current) return;
        const overrideAction = resolveWebServerUrlOverrideAction({
            ...bootstrappedHome,
            serverUrlOverride,
        });
        if (overrideAction.kind === 'none') {
            setIsApplyingWebServerOverride(false);
            return;
        }
        // Same-server refresh/URL cleanup holds nothing. Only a real cross-server switch owns a root hold.
        setIsApplyingWebServerOverride(overrideAction.kind === 'switch_server');
        const suppliedNewHome = overrideAction.kind === 'switch_server'
            && !resolveUniqueServerProfileByUrl(overrideAction.serverUrl);
        let cancelled = false;
        const controller = new AbortController();
        fireAndForget((async () => {
            const openUnsavedHomeDraft = () => {
                if (!suppliedNewHome || overrideAction.kind !== 'switch_server') return;
                setDraftHref(`/settings/server/add?address=${encodeURIComponent(overrideAction.serverUrl)}&source=url`);
            };
            while (true) {
                try {
                    await commitWebServerUrlOverride({
                        action: overrideAction,
                        signal: controller.signal,
                        switchServer: async ({ serverUrl, refreshAuth: refreshAfterSwitch }) => {
                            const saved = resolveUniqueServerProfileByUrl(serverUrl);
                            const profile = saved ?? await (async () => {
                                const [
                                    { connectHomeAtAddress },
                                    { homeAddressQuestions },
                                ] = await Promise.all([
                                    import('@/sync/ops/home/connectHomeAtAddress'),
                                    import('@/components/homes/add/homeConnectPresentation'),
                                ]);
                                const connected = await connectHomeAtAddress({
                                    serverUrl,
                                    source: 'url',
                                    signal: controller.signal,
                                    ...homeAddressQuestions(controller.signal),
                                });
                                if (connected.kind === 'connected') return connected.profile;
                                if (connected.kind === 'declined') throw new HomeConnectRequiresDraft();
                                throw new HomeConnectRefusal(connected);
                            })();
                            const { setActiveServerAndSwitch } = await import('@/sync/domains/server/activeServerSwitch');
                            const switched = await setActiveServerAndSwitch({
                                serverId: profile.id,
                                scope: resolveRoutineServerSelectionScope(Platform.OS, isDesktopHost()),
                                refreshAuth: refreshAfterSwitch,
                            });
                            if (switched === 'blocked') throw new Error(t('common.error'));
                        },
                        refreshAuth,
                    });
                    if (cancelled) return;
                    webServerOverrideHandledRef.current = true;
                    setUnreachableHome(null);
                    setIsApplyingWebServerOverride(false);
                    return;
                } catch (error) {
                    if (cancelled) return;
                    if (overrideAction.kind !== 'switch_server') {
                        console.warn('Home link refresh failed:', error instanceof Error ? error.name : 'unexpected');
                        // The link names the Home this app already opens, so its own page shows why the start failed, with Retry.
                        consumeWebServerUrlOverrideFromLocation({ serverUrl: overrideAction.serverUrl, signal: controller.signal, retainSelection: true });
                        webServerOverrideHandledRef.current = true;
                        return;
                    }
                    const dismissOverride = async (next: 'draft' | 'chooseHome' = 'draft') => {
                        consumeWebServerUrlOverrideFromLocation({ serverUrl: overrideAction.serverUrl, signal: controller.signal });
                        webServerOverrideHandledRef.current = true;
                        if (next === 'chooseHome') setChooseHome(true);
                        else openUnsavedHomeDraft();
                        try {
                            await refreshAuth();
                        } finally {
                            if (!cancelled) setIsApplyingWebServerOverride(false);
                        }
                    };
                    if (error instanceof HomeConnectRequiresDraft) {
                        await dismissOverride();
                        return;
                    }
                    const refusal = error instanceof HomeConnectRefusal ? error.result : undefined;
                    console.warn('Supplied Home admission failed:', refusal?.kind ?? 'unexpected',
                        refusal?.kind === 'unreachable' ? refusal.cause?.status : undefined);
                    if (refusal?.kind === 'unreachable') {
                        // The same page as a signed-in Home that does not answer: Retry, or let go of this
                        // link and choose another Home (never back into the Home that did not answer).
                        const profile = resolveUniqueServerProfileByUrl(overrideAction.serverUrl);
                        const home = resolveHomeNameOrHost(profile, overrideAction.serverUrl);
                        const choice = await new Promise<'retry' | 'another'>((choose) => {
                            setUnreachableHome({ home, saved: Boolean(profile), retrying: false, choose });
                        });
                        if (cancelled) return;
                        if (choice === 'retry') {
                            setUnreachableHome((current) => current && { ...current, retrying: true });
                            continue;
                        }
                        setUnreachableHome(null);
                        await dismissOverride('chooseHome');
                        return;
                    }
                    setUnreachableHome(null);
                    const [{ homeConnectFailureMessage }, { Modal }] = await Promise.all([
                        import('@/components/homes/add/homeConnectPresentation'),
                        import('@/modal'),
                    ]);
                    if (cancelled) return;
                    const message = (refusal && homeConnectFailureMessage(refusal)) || t('errors.operationFailed');
                    // The same address can't work a second time.
                    const settled = refusal?.kind === 'invalid_address' || refusal?.kind === 'mixed_content';
                    if (settled) await Modal.alertAsync(t('common.error'), message);
                    const shouldRetry = !settled && await Modal.confirm(
                        t('common.error'),
                        message,
                        { cancelText: t('common.cancel'), confirmText: t('common.retry') },
                    );
                    if (cancelled) return;
                    if (shouldRetry) continue;
                    await dismissOverride();
                    return;
                }
            }
        })(), { tag: 'WebServerOverrideGate' });
        return () => { cancelled = true; controller.abort(); };
    }, [bootstrappedHome, refreshAuth, serverUrlOverride]);

    if (isApplyingWebServerOverride && unreachableHome) {
        return <HomeUnreachablePane presentation="screen" home={unreachableHome.home} retrying={unreachableHome.retrying}
            body={unreachableHome.saved ? undefined : t('homesJourneys.homeUnreachable')}
            onRetry={() => unreachableHome.choose('retry')} onUseAnotherHome={() => unreachableHome.choose('another')} />;
    }
    if (isApplyingWebServerOverride) {
        // The native main window waits for a content layout, and Home discovery waits
        // for visibility. The boot Loading surface can reveal the window while the shell is held.
        return serverUrlOverride === undefined && desktopHostKind() === 'tauri'
            ? <AppLaunchState testID="app-boot-home-admission" onLayout={onContentLayout} />
            : null;
    }

    return <WebServerOverrideNavigationContext.Provider value={navigation}>{children}</WebServerOverrideNavigationContext.Provider>;
}
