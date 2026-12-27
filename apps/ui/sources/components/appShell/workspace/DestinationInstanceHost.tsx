import * as React from 'react';
import { DestinationContentRegion } from '@/components/appShell/panes/DestinationContentRegion';
import { useGlobalSearchParams, useLocalSearchParams, usePathname, useRouter } from 'expo-router';
import { resolveHref } from 'expo-router/build/link/href';

import type { DestinationRef } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { useOptionalWorkspaceNavigation, useWorkspaceFocusedPathname, useWorkspaceFocusedRoute, useWorkspaceFocusedRouteSelector, useWorkspaceRouterOperations, type WorkspaceFocusedRoute, type WorkspaceNavigationContextValue } from './WorkspaceNavigationContext';
import { sameDestinationRef } from './workspaceState';
import { ModalRoutePresentationContext } from '@/modal/context/ModalRoutePresentationContext';
import { qualifyPaneScopeId } from '@/components/appShell/panes/paneScopeIdentity';
import { PluginSurfaceFocusEligibilityProvider, useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useRetainedPresentationEntryRetirement } from '@/components/ui/presentation/retainedPresentationEntryLifetime';
import type { NativeStackNavigationOptions } from 'expo-router/build/react-navigation/native-stack/index';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { DefaultBackButton, Header, NavigationHeaderTitle, PageHeaderActionsHost } from '@/components/navigation/Header';
import { HeaderActionsScope, useEnclosingHeaderActionsScope } from '@/components/navigation/stackHeaderActions';
import { NavigationTitleChromeProvider, useNavigationChromeShowsBack, useNavigationPageTopOpen, useNavigationTitleChromePublisher, useNavigationTitleChromeShowsTitle } from '@/components/ui/layout/navigationTitleChrome';
import { useRootStackRouteOptions } from '@/components/navigation/root/useRootStackRouteOptions';
import { resolveRootStackRouteOptions } from '@/components/navigation/root/rootStackRouteOptions';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { matchWorkspaceDestinationRoute, workspaceRouteFiles } from './workspaceRoutes';
import { HostedSessionRouteQualification } from '@/components/sessions/shell/HostedSessionRouteQualification';

const LazySessionViewerDestinationScope = retryableLazy<React.ComponentProps<typeof import('@/components/sessions/viewer/SessionViewerDestinationScope')['SessionViewerDestinationScope']>>(
    () => import('@/components/sessions/viewer/SessionViewerDestinationScope').then((module) => ({ default: module.SessionViewerDestinationScope })),
);
import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { DestinationInstanceContext, DestinationHeaderOptionsContext, useDestinationFocus, useDestinationInstance, useDestinationInstanceIdentity, useDestinationInstanceKey, useHasDestinationRoute, type DestinationInstanceContextValue, type DestinationNavigation } from './destinationInstanceContext';
export { useDestinationInstanceKey, useDestinationNavigation, type DestinationNavigation } from './destinationInstanceContext';

export type DestinationScreenOptions = NativeStackNavigationOptions & Readonly<{
    /** A route's leading control until its content publishes Back. */
    headerFallbackLeft?: NativeStackNavigationOptions['headerLeft'];
}>;

const EMPTY_SCREEN_OPTIONS: DestinationScreenOptions = {};

type DestinationRouter = ReturnType<typeof useRouter> & {
    redirect: ReturnType<typeof useRouter>['replace'];
    replaceAdmitted: ReturnType<typeof useRouter>['replace'];
    pushRetainingCurrent: ReturnType<typeof useRouter>['push'];
    canReturnToRetained?: () => boolean;
    returnToRetained?: () => boolean;
    returnTo?: DestinationNavigation['returnTo'];
    retainCurrent: () => void;
};

type DestinationFocusIdentity = Pick<DestinationInstanceContextValue, 'tabId' | 'ref' | 'navigation'>;

/** Delayed work keeps its identity while reading the current committed owner's focus query. */
function useCurrentDestinationFocus(identity: DestinationFocusIdentity | null, query: () => boolean): () => boolean {
    const current = React.useRef<(DestinationFocusIdentity & Readonly<{ query: () => boolean }>) | null>(null);
    React.useLayoutEffect(() => {
        current.current = identity ? { tabId: identity.tabId, ref: identity.ref, navigation: identity.navigation, query } : null;
        return () => { current.current = null; };
    });
    const tabId = identity?.tabId;
    const ref = identity?.ref;
    const navigation = identity?.navigation;
    return React.useCallback(() => {
        const latest = current.current;
        return latest !== null && latest.tabId === tabId && ref !== undefined && sameDestinationRef(latest.ref, ref)
            && latest.navigation === navigation && latest.query();
    }, [navigation, ref, tabId]);
}

function RetainedDestinationContext(props: Readonly<{
    captured: DestinationInstanceContextValue | null;
    children: React.ReactNode;
}>): React.ReactElement {
    const presented = useLayoutPresentationActive();
    const retire = useRetainedPresentationEntryRetirement();
    // The portal remains under the live workspace owner even after its route/binder leaves.
    // Only actual destination removal ends this lifetime; inactive workspaces still own their tabs.
    // Membership alone: a tab's target or title write does not render this retained portal.
    // A stack-owned body is no workspace tab: its native screen ends its lifetime.
    const capturedTabId = props.captured?.stackOwned ? null : props.captured?.tabId ?? null;
    const present = useOptionalWorkspaceNavigation(React.useCallback((workspace: WorkspaceNavigationContextValue | null) =>
        capturedTabId === null || workspace === null || Object.hasOwn(workspace.state.tabs, capturedTabId), [capturedTabId]));
    React.useLayoutEffect(() => {
        if (!present) retire?.();
    }, [present, retire]);
    const active = present && presented;
    const canonicalQuery = props.captured?.isFocused;
    const query = React.useCallback(() => active && canonicalQuery?.() === true, [active, canonicalQuery]);
    const isFocused = useCurrentDestinationFocus(props.captured, query);
    const value = React.useMemo(() => props.captured ? {
        ...props.captured,
        visible: props.captured.visible && presented,
        focused: props.captured.focused && presented,
        isFocused,
    } : null, [isFocused, presented, props.captured]);
    return <DestinationInstanceContext.Provider value={value}>{props.children}</DestinationInstanceContext.Provider>;
}

/** Retain this destination's identity/navigation without mounting a second destination or chrome. */
export function useRetainedDestinationNode(children: React.ReactNode): React.ReactElement {
    const captured = useDestinationInstance();
    return React.useMemo(() => <RetainedDestinationContext captured={captured}>{children}</RetainedDestinationContext>,
        [captured, children]);
}

export function DestinationInstanceHost(props: Readonly<{
    tabId: string;
    ref: DestinationRef;
    pathname: string;
    focused: boolean;
    visible: boolean;
    navigation?: DestinationInstanceContextValue['navigation'];
    phone?: boolean;
    /**
     * One of several bodies a native stack screen keeps mounted: the instance supplies params, focus and
     * visibility, while the screen keeps its router, Back, chrome and pane state (no hosted tab identity).
     */
    stackOwned?: boolean;
    children: React.ReactNode;
}>): React.ReactNode {
    const rootOptions = useRootStackRouteOptions();
    const match = matchWorkspaceDestinationRoute(props.pathname);
    const sessionRoute = props.ref.kind === 'session' || props.ref.kind === 'sessionDetails'
        || match?.routeKey.startsWith('session/[id]/') === true;
    const sessionId = sessionRoute ? normalizeSessionId(props.ref.params.id) || null : null;
    // A bare address gets its Home later. The page is drawn in the same place either way, so it stays when that happens.
    const sessionServerId = props.ref.params.serverId?.trim() || null;
    const baseOptions = resolveRootStackRouteOptions(rootOptions, match ? workspaceRouteFiles[match.routeKey] : undefined) ?? EMPTY_SCREEN_OPTIONS;
    const focused = props.focused && props.visible;
    const readWorkspaceFocus = props.stackOwned ? undefined : props.navigation?.isFocusedDestination;
    const query = React.useCallback(() => focused && (readWorkspaceFocus?.(props.ref) ?? true),
        [focused, props.ref, readWorkspaceFocus]);
    const isFocused = useCurrentDestinationFocus(props, query);
    const value = React.useMemo<DestinationInstanceContextValue>(() => ({
        tabId: props.tabId,
        ref: props.ref,
        pathname: props.pathname,
        focused,
        visible: props.visible,
        isFocused,
        ...(props.navigation ? { navigation: props.navigation } : {}),
        ...(props.stackOwned ? { stackOwned: true as const } : {}),
    }), [focused, isFocused, props.navigation, props.pathname, props.ref, props.stackOwned, props.tabId, props.visible]);
    const qualify = props.navigation?.replace;
    // A tab switch moves only focus and visibility: they reach readers through the contexts above, so the
    // chrome, the Session scope and the body below keep their elements and do not render.
    const body = React.useMemo(() => {
        const scope = sessionId !== null ? (
            <React.Suspense fallback={null}>
                <LazySessionViewerDestinationScope sessionId={sessionId} serverId={sessionServerId}>
                    {props.children}
                </LazySessionViewerDestinationScope>
            </React.Suspense>
        ) : props.children;
        // Outside the scope, so an unclear Home starts neither the page nor its Board. It stays once the Home is
        // known, so the page below it does too.
        const scoped = sessionId !== null && qualify ? (
            <HostedSessionRouteQualification params={props.ref.params} pathname={props.pathname} replace={qualify}>
                {scope}
            </HostedSessionRouteQualification>
        ) : scope;
        const content = props.stackOwned ? scoped : (
            <DestinationNavigationChrome scopeKey={`destination:${props.tabId}`} phone={props.phone === true} navigation={props.navigation} baseOptions={baseOptions}
                identityKey={props.pathname}>
                {scoped}
            </DestinationNavigationChrome>
        );
        return <DestinationContentRegion>{content}</DestinationContentRegion>;
    }, [baseOptions, props.children, props.navigation, props.pathname, props.phone, props.ref.params, props.stackOwned, props.tabId,
        qualify, sessionId, sessionServerId]);
    return <DestinationInstanceContext.Provider value={value}>
        <PluginSurfaceFocusEligibilityProvider active={value.focused} presentationActive={value.visible} currentUiContextActive={value.focused}>
            {body}
        </PluginSurfaceFocusEligibilityProvider>
    </DestinationInstanceContext.Provider>;
}

const selectChromeIdentity = (value: DestinationInstanceContextValue | null) => value ? { ref: value.ref, tabId: value.tabId } : null;

function DestinationNavigationChrome(props: Readonly<{
    scopeKey: string;
    phone: boolean;
    navigation?: DestinationNavigation;
    baseOptions?: NativeStackNavigationOptions;
    /** Native scenes keep their own router and visual chrome; collect only identity. */
    publicationOnly?: Readonly<{ tabId: string; ref: DestinationRef }> | null;
    /**
     * The destination this chrome titles (a hosted tab's pathname). Route-param writes move the target object
     * without changing it, so title state and setters keep their identity; absent, the target object is the key.
     */
    identityKey?: string;
    children: React.ReactNode;
}>) {
    const { theme } = useUnistyles();
    // The chrome names its destination: focus and visibility do not render it.
    const hostedInstance = useDestinationInstance(selectChromeIdentity);
    const publicationOnly = props.publicationOnly !== undefined;
    const instance = publicationOnly ? props.publicationOnly : hostedInstance;
    const nativeShowsTitle = useNavigationTitleChromeShowsTitle();
    const nativeShowsBack = useNavigationChromeShowsBack();
    const nativePageTopOpen = useNavigationPageTopOpen();
    const ref = instance?.ref;
    const tabId = instance?.tabId;
    const publishTitle = useOptionalWorkspaceNavigation(value => value?.publishDestinationTitle);
    // The publication owner changes with the Account even when a retained
    // route happens to reuse the same target object. The destination key is
    // the hosted pathname: a route-param write (a Store query keystroke) moves
    // the target object, never the destination, so title state, setters and the
    // publication keep their identity and only the held title follows the target.
    const identityKey: unknown = props.identityKey ?? ref;
    const identity = React.useRef({ ref, publishTitle });
    identity.current = { ref, publishTitle };
    type TitleIdentity = Readonly<{ key: unknown; owner: typeof publishTitle }>;
    const [declared, setDeclared] = React.useState<TitleIdentity & Readonly<{ options: DestinationScreenOptions }>>({ key: identityKey, owner: publishTitle, options: {} });
    const [chromeTitle, setChromeTitle] = React.useState<TitleIdentity & Readonly<{ title: string | null | undefined }>>({ key: identityKey, owner: publishTitle, title: undefined });
    const isCurrent = (current: TitleIdentity) => Object.is(current.key, identityKey) && current.owner === publishTitle;
    const overrides = isCurrent(declared) ? declared.options : EMPTY_SCREEN_OPTIONS;
    const options = React.useMemo<DestinationScreenOptions>(() => ({
        ...props.baseOptions,
        // Withdrawing a leaf declaration restores the inherited layout option.
        ...Object.fromEntries(Object.entries(overrides).filter(([, value]) => value !== undefined)),
    }), [overrides, props.baseOptions]);
    const title = isCurrent(chromeTitle) ? chromeTitle.title : undefined;
    // Page identity goes straight to its workspace owner. Staging each keystroke
    // in chrome state adds another passive update before title readers settle.
    const titlePublication = React.useMemo(() => {
        let pageTitle: string | null | undefined;
        let fallbackTitle: string | null | undefined;
        let mounted = false;
        let dispose: (() => void) | undefined;
        const publish = () => {
            const target = identity.current.ref;
            if (!mounted || !publishTitle || !tabId || !target) return;
            const title = pageTitle !== undefined ? pageTitle : fallbackTitle;
            if (title !== undefined) dispose = publishTitle(tabId, target, title?.trim() ? title : null, pageTitle !== undefined ? 'page' : 'fallback');
        };
        return {
            mount: () => {
                mounted = true;
                return () => { mounted = false; dispose?.(); };
            },
            /** Same destination, moved target: the held title names the new target (the owner keys titles by it). */
            retarget: publish,
            setPageTitle: (title: string | null | undefined) => { pageTitle = title; publish(); },
            setFallbackTitle: (title: string | null | undefined) => {
                fallbackTitle = title;
                if (pageTitle === undefined) publish();
            },
        };
    // The target is read at call time; only a new destination, tab or owner starts a new publication.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [publishTitle, tabId, identityKey]);
    // Close publication before descendant effect cleanup withdraws its page
    // declaration, preserving the owner's last-known title through host removal.
    React.useLayoutEffect(titlePublication.mount, [titlePublication]);
    const publishedRef = React.useRef({ ref, titlePublication });
    React.useLayoutEffect(() => {
        const previous = publishedRef.current;
        publishedRef.current = { ref, titlePublication };
        if (previous.titlePublication === titlePublication && previous.ref !== ref) titlePublication.retarget();
    }, [ref, titlePublication]);
    const fallbackTitle = Object.hasOwn(options, 'title') ? options.title ?? null : undefined;
    React.useEffect(() => { titlePublication.setFallbackTitle(fallbackTitle); }, [fallbackTitle, titlePublication]);
    const [back, setBack] = React.useState<React.ReactNode>(null);
    const updateOptions = React.useCallback((next: DestinationScreenOptions) => {
        setDeclared(previous => {
            const current = Object.is(previous.key, identityKey) && previous.owner === publishTitle;
            const options = current ? previous.options : {};
            return current && Object.entries(next).every(([key, value]) => options[key as keyof DestinationScreenOptions] === value)
                ? previous : { key: identityKey, owner: publishTitle, options: { ...options, ...next } };
        });
    }, [identityKey, publishTitle]);
    const publisher = React.useMemo(() => ({
        setTitle: (title: string | null | undefined) => setChromeTitle(previous => Object.is(previous.key, identityKey)
            && previous.owner === publishTitle && previous.title === title ? previous : { key: identityKey, owner: publishTitle, title }),
        setPageTitle: titlePublication.setPageTitle,
        setBack,
    }), [identityKey, publishTitle, titlePublication]);
    const identityPublisher = React.useMemo(() => publicationOnly ? { setPageTitle: publisher.setPageTitle } : publisher, [publicationOnly, publisher]);
    const canGoBack = props.navigation?.canGoBack?.() ?? false;
    const showsDefaultBack = canGoBack && options.headerBackVisible !== false;
    const tintColor = options.headerTintColor ?? theme.colors.chrome.header.foreground;
    const chromeShown = props.phone && options.headerShown !== false;
    // Only the trailing actions are lent: `headerLeft` is the hidden header's way back, which the page header's
    // own Back (or the page's crumb) already is. Lent, it would stand a second Back among the actions.
    const renderActions = React.useMemo(() => !chromeShown && options.headerRight
        ? () => options.headerRight?.({ tintColor, canGoBack }) ?? null
        : null, [canGoBack, chromeShown, options.headerRight, tintColor]);
    // Hosted inside a pane that lends its controls (a Work peek, the Inbox's detail), a route with no
    // actions of its own hands the pane's scope through, so the page's header draws those controls.
    const enclosingScope = useEnclosingHeaderActionsScope();
    const declaredTitle = typeof options.headerTitle === 'string' ? options.headerTitle : options.title;
    const titleNode = title !== undefined
        ? (title === null ? null : <NavigationHeaderTitle title={title} tintColor={tintColor} />)
        : typeof options.headerTitle === 'function' ? options.headerTitle({ children: declaredTitle ?? '', tintColor })
            : declaredTitle ? <NavigationHeaderTitle title={declaredTitle} tintColor={tintColor} style={options.headerTitleStyle} /> : null;
    const hasChrome = title !== undefined || titleNode !== null || options.headerLeft || options.headerRight || back || options.headerFallbackLeft;
    if (publicationOnly) return <DestinationHeaderOptionsContext.Provider value={updateOptions}>
        <NavigationTitleChromeProvider showsTitle={nativeShowsTitle} showsBack={nativeShowsBack} pageTopOpen={nativePageTopOpen} publisher={identityPublisher}>
            {props.children}
        </NavigationTitleChromeProvider>
    </DestinationHeaderOptionsContext.Provider>;
    return <DestinationHeaderOptionsContext.Provider value={updateOptions}>
        <NavigationTitleChromeProvider showsTitle={chromeShown} pageTopOpen={props.phone && !chromeShown}
            showsBack={chromeShown && Boolean(hasChrome) && Boolean(options.headerLeft || back || options.headerFallbackLeft || showsDefaultBack)} publisher={publisher}>
            {chromeShown && hasChrome ? <View testID="workspace-destination-header">
                <Header title={titleNode}
                    subtitle={(options as Readonly<{ headerSubtitle?: string }>).headerSubtitle}
                    headerLeft={options.headerLeft ? () => options.headerLeft!({ tintColor, canGoBack }) : () => back ?? options.headerFallbackLeft?.({ tintColor, canGoBack }) ?? (showsDefaultBack
                        ? <DefaultBackButton tintColor={tintColor} onPress={() => props.navigation?.back()} /> : null)}
                    headerRight={options.headerRight ? () => options.headerRight!({ tintColor, canGoBack }) : undefined} />
            </View> : null}
            <HeaderActionsScope scopeKey={chromeShown ? null : renderActions === null && typeof enclosingScope === 'string' ? enclosingScope : props.scopeKey}>
                <PageHeaderActionsHost scopeKey={props.scopeKey} render={renderActions} />
                {props.children}
            </HeaderActionsScope>
        </NavigationTitleChromeProvider>
    </DestinationHeaderOptionsContext.Provider>;
}

/** Publish a native scene's identity without lending its params, router or chrome to the workspace. */
export function DestinationTitlePublication(props: Readonly<{ instance: Readonly<{ tabId: string; ref: DestinationRef }> | null; children: React.ReactNode }>): React.ReactNode {
    return <DestinationNavigationChrome scopeKey={`destination:${props.instance?.tabId ?? ''}`} phone={false} publicationOnly={props.instance}>
        {props.children}
    </DestinationNavigationChrome>;
}

/** A screen without a PageHeader supplies the same plain-text title at its existing title owner. */
export function useDestinationPageTitle(title: string | null | undefined): void {
    const setPageTitle = useNavigationTitleChromePublisher()?.setPageTitle;
    React.useEffect(() => {
        setPageTitle?.(title === undefined ? undefined : title?.trim() ? title : null);
    }, [setPageTitle, title]);
    React.useEffect(() => () => setPageTitle?.(undefined), [setPageTitle]);
}

/** Screen declarations target this retained destination; named layout declarations remain inventory. */
export function useDestinationScreenOptions(options: NativeStackNavigationOptions | undefined) {
    const setOptions = React.useContext(DestinationHeaderOptionsContext);
    React.useEffect(() => {
        if (!setOptions || !options) return;
        setOptions(options);
        return () => setOptions(Object.fromEntries(Object.keys(options).map(key => [key, undefined])));
    }, [options, setOptions]);
}

const selectDestinationParams = (instance: DestinationInstanceContextValue | null) => instance ? instance.ref.params : null;
const selectDestinationPathname = (instance: DestinationInstanceContextValue | null) => instance ? instance.pathname : null;
const sameValue = <T,>(left: T, right: T) => Object.is(left, right);

/** A hosted body's params: a focus or visibility flip of its tab (a tab switch) does not render this reader. */
export function useDestinationParams<T extends Record<string, string | string[] | undefined>>(): T {
    const params = useDestinationInstance(selectDestinationParams, sameValue);
    // A mounted body never moves between the Expo and workspace owners.
    // eslint-disable-next-line react-hooks/rules-of-hooks -- ownership is stable for this mounted body.
    return (params ?? useLocalSearchParams()) as T;
}

/** A hosted reader follows only its selected params; the Expo owner keeps its existing fallback. */
export function useDestinationParamsSelector<T>(selector: (params: Readonly<Record<string, string | string[] | undefined>>) => T,
    equal?: (left: T | null, right: T | null) => boolean): T {
    const hosted = useHasDestinationRoute();
    const select = React.useCallback((instance: DestinationInstanceContextValue | null) => instance ? selector(instance.ref.params) : null, [selector]);
    const selected = useDestinationInstance(select, equal);
    if (hosted) return selected as T;
    // eslint-disable-next-line react-hooks/rules-of-hooks -- a mounted body keeps its route owner.
    return selector(useLocalSearchParams());
}

export function useDestinationGlobalParams<T extends Record<string, string | string[] | undefined>>(): T {
    const hostedParams = useDestinationInstance(selectDestinationParams, sameValue);
    // A hosted body's own params: the focused route is another tab's fact (see useDestinationPathname).
    if (hostedParams) return hostedParams as T;
    // eslint-disable-next-line react-hooks/rules-of-hooks -- ownership is stable for this mounted body.
    const focused = useWorkspaceFocusedRoute();
    // eslint-disable-next-line react-hooks/rules-of-hooks -- ownership is stable for this mounted body.
    const params = focused ? null : useGlobalSearchParams();
    if (focused) return focused.target.params as T;
    return params as T;
}

type DestinationRouteParams = Readonly<Record<string, string | string[] | undefined>>;
/**
 * A selected fact of the params `useDestinationGlobalParams` returns. A hosted body selects its own tab's
 * params; a shell reader selects the focused tab's, rendering only when its selection changes. `select`
 * must keep its identity (a module-level function).
 */
export function useDestinationGlobalParamsSelector<T>(select: (params: DestinationRouteParams) => T): T {
    const hosted = useHasDestinationRoute();
    // eslint-disable-next-line react-hooks/rules-of-hooks -- ownership is stable for this mounted body.
    if (hosted) return useDestinationParamsSelector(select);
    // eslint-disable-next-line react-hooks/rules-of-hooks -- ownership is stable for this mounted body.
    const focused = useWorkspaceFocusedRouteSelector(React.useCallback((route: WorkspaceFocusedRoute | null) =>
        route ? select(route.target.params) : NO_FOCUSED_SELECTION, [select]));
    // Without a focused tab Expo's route is current (no workspace leads it); it moves only on Expo navigation.
    // eslint-disable-next-line react-hooks/rules-of-hooks -- ownership is stable for this mounted body.
    const params = focused === NO_FOCUSED_SELECTION ? useGlobalSearchParams() : null;
    return focused === NO_FOCUSED_SELECTION ? select(params!) : focused as T;
}
const NO_FOCUSED_SELECTION: unique symbol = Symbol('no focused route');

export function useDestinationPathname(): string {
    const hostedPathname = useDestinationInstance(selectDestinationPathname, sameValue);
    // A hosted body names its own path. The focused pathname is another tab's fact (on a phone, the shown
    // Session's): following it rendered every hosted path reader on each tab or Session switch.
    if (hostedPathname !== null) return hostedPathname;
    // eslint-disable-next-line react-hooks/rules-of-hooks -- ownership is stable for this mounted body.
    const focused = useWorkspaceFocusedPathname();
    // eslint-disable-next-line react-hooks/rules-of-hooks -- ownership is stable for this mounted body.
    const pathname = focused !== null ? null : usePathname();
    // The shell column follows the same tab owner as its body. Expo mirrors that route after
    // navigation and must not retain a previous tab's selection in the meantime.
    if (focused !== null) return focused;
    return pathname!;
}

export { useDestinationFocus, useDestinationVisibility } from './destinationInstanceContext';

export function useDestinationPaneScopeId(resourceScopeId: string): string {
    return qualifyPaneScopeId(resourceScopeId, useDestinationInstanceKey());
}

/** Explicit section navigation is distinct from opening a page inside the selected section. */
export function useOpenAppSection(): (href: string, replace?: boolean, onOpened?: () => void) => void {
    const workspace = useWorkspaceRouterOperations();
    const router = useDestinationRouter();
    return React.useCallback((href, replace = false, onOpened) => {
        if (workspace?.openHref(href, { section: true, replace, ...(onOpened ? { onOpened } : {}) })) return;
        if (onOpened && workspace?.read().inputPending) return;
        const navigate = () => {
            if (replace) router.replace(href as never);
            // The root screen holds Sessions, Inbox and Projects as peer tabs: a section returns to it (popping what
            // was pushed over it) instead of stacking a second root screen and a history entry.
            else if (href === '/') router.dismissTo(href as never);
            else router.navigate(href as never);
            onOpened?.();
        };
        if (onOpened) void runGuardedNavigation(navigate);
        else navigate();
    }, [router, workspace]);
}

export function useDestinationRouter(): DestinationRouter {
    const router = useOwnedDestinationRouter();
    const willNavigate = React.useContext(ModalRoutePresentationContext)?.willNavigate;
    return React.useMemo(() => {
        if (!willNavigate) return router;
        const bind = (navigate: DestinationRouter['push']): DestinationRouter['push'] => (href, options) => {
            willNavigate(resolveHref(href));
            navigate(href, options);
        };
        return {
            ...router,
            push: bind(router.push),
            pushRetainingCurrent: bind(router.pushRetainingCurrent),
            navigate: bind(router.navigate),
            replace: bind(router.replace),
            replaceAdmitted: bind(router.replaceAdmitted),
            redirect: bind(router.redirect),
            dismissTo: bind(router.dismissTo),
        };
    }, [router, willNavigate]);
}

function useOwnedDestinationRouter(): DestinationRouter {
    // A router binds the tab's navigation owner, not its focus or visibility.
    const instance = useDestinationInstanceIdentity();
    // eslint-disable-next-line react-hooks/rules-of-hooks -- ownership is stable for this mounted body.
    if (!instance) return useWorkspaceOrExpoRouter();
    // eslint-disable-next-line react-hooks/rules-of-hooks -- ownership is stable for this mounted body.
    return React.useMemo(() => {
        const navigation = instance.navigation;
        if (!navigation) throw new Error('A hosted destination requires workspace navigation');
        const unsupported = () => { throw new Error('The workspace navigation owner did not supply this operation'); };
        return {
            navigate: navigation.push,
            canGoBack: () => false,
            canDismiss: () => false,
            dismissTo: navigation.replace,
            dismissAll: navigation.back,
            setParams: unsupported,
            reload: unsupported,
            prefetch: () => {},
            ...navigation,
            dismiss: navigation.dismiss ?? (() => navigation.back()),
            setTransitionMode: navigation.setTransitionMode ?? (() => {}),
            redirect: navigation.redirect ?? navigation.replace,
            replaceAdmitted: navigation.replace,
            pushRetainingCurrent: navigation.pushRetainingCurrent ?? unsupported,
            retainCurrent: navigation.retainCurrent ?? unsupported,
        };
    }, [instance.navigation]);
}

function useWorkspaceOrExpoRouter() {
    // Workspace publications include titles, history and focus. Those are
    // invocation-time facts, not a new navigation owner for every consumer.
    const workspace = useWorkspaceRouterOperations();
    const router = useRouter();
    return React.useMemo(() => {
        if (!workspace) return { ...router, redirect: router.replace, replaceAdmitted: router.replace, pushRetainingCurrent: router.push, retainCurrent: () => {} };
        const { active, openHref, navigationForTab, back, read, deferUntilAdmitted } = workspace;
        const navigate: typeof router.push = (href, options) => {
            if (!read().inputPending && !openHref(resolveHref(href))) {
                void runGuardedNavigation(() => router.push(href, options));
            }
        };
        const replace: typeof router.replace = (href, options) => {
            if (!read().inputPending && !openHref(resolveHref(href), { replace: true })) router.replace(href, options);
        };
        // A programmatic redirect (a route qualifying or forwarding itself) waits for admission; input stays refused.
        const redirect: typeof router.replace = (href, options) => {
            if (read().inputPending) deferUntilAdmitted(() => redirect(href, options));
            else replace(href, options);
        };
        const replaceAdmitted: typeof router.replace = (href, options) => {
            const current = read();
            if (current.inputPending) return;
            const resolved = resolveHref(href);
            if (!current.active && resolved !== '/' && current.openHref(resolved, { replace: true, admittedEntry: true })) return;
            if (!current.openHref(resolved, { replace: true })) router.replace(href, options);
        };
        const pushRetainingCurrent: typeof router.push = (href, options) => {
            const workspace = read();
            if (workspace.inputPending) return;
            if (!workspace.active) { router.push(href, options); return; }
            const group = workspace.state.groups[workspace.state.focusedGroupId];
            const navigation = navigationForTab(group.activeTabId);
            if (!navigation.pushRetainingCurrent) throw new Error('The workspace navigation owner did not supply draft retention');
            navigation.pushRetainingCurrent(href, options);
        };
        const retainCurrent = () => {
            const workspace = read();
            if (!workspace.active) return;
            const group = workspace.state.groups[workspace.state.focusedGroupId];
            const navigation = navigationForTab(group.activeTabId);
            if (!navigation.retainCurrent) throw new Error('The workspace navigation owner did not supply pane retention');
            navigation.retainCurrent();
        };
        return { ...router, push: navigate, navigate, replace, redirect, replaceAdmitted, pushRetainingCurrent, retainCurrent,
            back: () => { if (!read().inputPending) (active ? back : router.back)(); },
            canGoBack: () => !read().inputPending && (active ? read().canGoBack === true : router.canGoBack()) };
    }, [router, workspace]);
}

export function useDestinationFocusEffect(effect: React.EffectCallback): void {
    const focused = useDestinationFocus();
    React.useEffect(() => focused ? effect() : undefined, [effect, focused]);
}
