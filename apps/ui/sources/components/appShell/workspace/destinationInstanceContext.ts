import * as React from 'react';
import * as ExpoRouter from 'expo-router';
import type { useRouter } from 'expo-router';
import { NavigationContext } from 'expo-router/build/react-navigation/native/index';
import { useOptionalScreenFocusSignal, useOptionalScreenIsFocused } from '@/utils/navigation/useOptionalScreenIsFocused';
import type { NativeStackNavigationOptions } from 'expo-router/build/react-navigation/native-stack/index';
import { allSignals, useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { shallow } from 'zustand/shallow';

import type { DestinationRef } from '@/components/appShell/destinations/compactAppDestinationCatalog';

export type MountedTemporaryWorkspacePage = Readonly<{
    tabId: string;
    finish: () => Promise<boolean>;
}>;

export type OpenTemporaryWorkspacePage = (href: string,
    stage: (page: MountedTemporaryWorkspacePage) => boolean) => boolean;

export type DestinationNavigation = Pick<ReturnType<typeof useRouter>, 'push' | 'replace' | 'back'>
    & Omit<Partial<ReturnType<typeof useRouter>>, 'setParams'> & {
        setParams?: (values: Parameters<ReturnType<typeof useRouter>['setParams']>[0], history?: 'push') => void;
        /** Read whether this destination still owns navigation in the focused tab. */
        isFocusedDestination?: (ref: DestinationRef) => boolean;
        /** Commit params only while this tab still addresses the expected destination. */
        setCurrentParams?: (ref: DestinationRef, values: Readonly<Record<string, string>>) => void;
        /** Automatic route selection, distinct from an explicit replacement chosen by the user. */
        redirect?: ReturnType<typeof useRouter>['replace'];
        /** Open another destination without retiring the caller's mounted draft. */
        pushRetainingCurrent?: ReturnType<typeof useRouter>['push'];
        /** The preceding entry still owns the retained destination. */
        canReturnToRetained?: () => boolean;
        /** Return through history to that retained destination. */
        returnToRetained?: () => boolean;
        /** Go Back when that shows this address in this tab. `false` navigates nowhere: the caller opens it. */
        returnTo?: (href: Parameters<ReturnType<typeof useRouter>['replace']>[0]) => boolean;
        /** Read the Back destination for this exact addressed Window page, when it stays in this tab. */
        readBackTarget?: (current: DestinationRef) => DestinationRef | undefined;
        /** Where Back leads from this exact destination, by its own name. `undefined` when this history can't tell. */
        readBackPlace?: (current: DestinationRef) => Readonly<{ target: DestinationRef; title: string | null }> | undefined;
        openTemporaryPage?: OpenTemporaryWorkspacePage;
        /** Retain this pane before acquiring work that outlives its preview. */
        retainCurrent?: () => void;
        /** Persist a preview's local tab identity when its editor has a device draft. */
        persistDraftPreview?: () => void;
    };

export type DestinationInstanceContextValue = Readonly<{
    tabId: string;
    ref: DestinationRef;
    pathname: string;
    focused: boolean;
    visible: boolean;
    /** Query the current committed destination owner when delayed work settles. */
    isFocused: () => boolean;
    navigation?: DestinationNavigation;
    /**
     * A native stack screen keeps several of these mounted (a phone's presented Sessions). The instance supplies
     * its params, focus and visibility; the screen keeps its router, Back, chrome and pane state, so identity
     * readers (`useDestinationInstanceKey`) see no hosted tab.
     */
    stackOwned?: true;
}>;

/**
 * What a destination's content reads for focus, visibility, identity and navigation. It keeps its
 * identity when only the destination's route (params, pathname) moves, so a consumer of these
 * facts does not render for a params-only update.
 */
type DestinationInstanceFacts = Readonly<Pick<DestinationInstanceContextValue, 'tabId' | 'focused' | 'visible' | 'navigation'>>;

// Identity consumers share the host's contexts without loading destination composition.
const DestinationInstanceFactsContext = React.createContext<DestinationInstanceFacts | null>(null);
type DestinationInstanceIdentity = Readonly<Pick<DestinationInstanceContextValue, 'tabId' | 'navigation'>>;
/** Tab identity and its navigation owner alone: focus and visibility changes do not reach these readers. */
const DestinationInstanceIdentityContext = React.createContext<DestinationInstanceIdentity | null>(null);
/** A native Stack scene can lend its exact Workspace tab without changing its router or chrome. */
export const NativeDestinationIdentityContext = React.createContext<(DestinationInstanceIdentity & Readonly<{ focused: boolean }>) | null>(null);
type DestinationRouteSubscription = Readonly<{
    getSnapshot: () => DestinationInstanceContextValue | null;
    subscribe: (listener: () => void) => () => void;
}>;
const DestinationRouteContext = React.createContext<DestinationRouteSubscription | null>(null);

/** The one publisher of a destination instance: facts for identity readers, the full value for route readers. */
export const DestinationInstanceContext = {
    Provider(props: Readonly<{ value: DestinationInstanceContextValue | null; children?: React.ReactNode }>): React.ReactElement {
        const { value } = props;
        const current = React.useRef(value);
        current.current = value;
        const [route] = React.useState(() => {
            const listeners = new Set<() => void>();
            return {
                getSnapshot: () => current.current,
                subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
                notify: () => { for (const listener of listeners) listener(); },
            };
        });
        React.useLayoutEffect(route.notify, [route, value]);
        const tabId = value?.tabId;
        const stackOwned = value?.stackOwned === true;
        const focused = value?.focused;
        const visible = value?.visible;
        const navigation = value?.navigation;
        const facts = React.useMemo<DestinationInstanceFacts | null>(() => tabId === undefined ? null
            : { tabId, focused: focused === true, visible: visible === true, ...(navigation ? { navigation } : {}) },
            [focused, navigation, tabId, visible]);
        const identity = React.useMemo<DestinationInstanceIdentity | null>(() => tabId === undefined || stackOwned ? null
            : { tabId, ...(navigation ? { navigation } : {}) }, [navigation, stackOwned, tabId]);
        return React.createElement(DestinationInstanceIdentityContext.Provider, { value: identity },
            React.createElement(DestinationInstanceFactsContext.Provider, { value: facts },
                React.createElement(DestinationRouteContext.Provider, { value: route }, props.children)));
    },
};

const readDestinationInstance = (value: DestinationInstanceContextValue | null) => value;
const subscribeToNothing = () => () => {};

/** Select only the route facts this reader renders; commands may still read the full instance. */
export function useDestinationInstance<T>(selector: (value: DestinationInstanceContextValue | null) => T, equal?: (left: T, right: T) => boolean): T;
export function useDestinationInstance(): DestinationInstanceContextValue | null;
export function useDestinationInstance<T>(selector?: (value: DestinationInstanceContextValue | null) => T,
    equal?: (left: T, right: T) => boolean,
): T | DestinationInstanceContextValue | null {
    const route = React.useContext(DestinationRouteContext);
    const select = selector ?? readDestinationInstance;
    const getSnapshot = React.useMemo(() => {
        let previous: Readonly<{ value: T | DestinationInstanceContextValue | null }> | undefined;
        return () => {
            const next = select(route?.getSnapshot() ?? null);
            // The overload permits an equality function only alongside its T-producing selector.
            if (!previous || !(equal ? equal(previous.value as T, next as T) : shallow(previous.value, next))) previous = { value: next };
            return previous.value;
        };
    }, [equal, route, select]);
    return React.useSyncExternalStore(route?.subscribe ?? subscribeToNothing, getSnapshot, getSnapshot);
}

/** Focus, visibility, identity and navigation readers; params-only updates do not reach them. */
export function useDestinationInstanceFacts(): DestinationInstanceFacts | null {
    return React.useContext(DestinationInstanceFactsContext);
}
export const DestinationHeaderOptionsContext = React.createContext<((options: NativeStackNavigationOptions) => void) | null>(null);

/** The hosted tab and its navigation owner, without following focus or visibility. */
export function useDestinationInstanceIdentity(): DestinationInstanceIdentity | null {
    return React.useContext(DestinationInstanceIdentityContext);
}

export function useDestinationInstanceKey(): string | null {
    return useDestinationInstanceIdentity()?.tabId ?? null;
}

/** Whether a destination instance supplies this body's params (a hosted tab, or a stack-owned retained body). */
export function useHasDestinationRoute(): boolean {
    return React.useContext(DestinationRouteContext) !== null;
}

const selectNavigationFacts = (value: DestinationInstanceContextValue | null) => value
    ? { navigation: value.navigation, isFocused: value.isFocused, stackOwned: value.stackOwned === true } : null;

/** The retained host owns its chrome options; Back still belongs to the same tab owner. */
export function useDestinationNavigation() {
    // Navigation and its focus query keep their identity across a tab switch, so a switch does not render this reader.
    const instance = useDestinationInstance(selectNavigationFacts);
    const nativeNavigation = React.useContext(NavigationContext);
    const setOptions = React.useContext(DestinationHeaderOptionsContext);
    return React.useMemo(() => instance?.stackOwned
        // The screen's own navigator, answering focus for this retained body rather than for the whole screen.
        ? nativeNavigation && { ...nativeNavigation, isFocused: instance.isFocused }
        : instance ? {
        canGoBack: () => instance.navigation?.canGoBack?.() ?? false,
        goBack: () => instance.navigation?.back(),
        setOptions: setOptions ?? ((_options: NativeStackNavigationOptions) => {}),
        isFocused: instance.isFocused,
        addListener: (_event: string, _listener: () => void) => () => {},
        getParent: () => undefined,
    } : nativeNavigation, [instance, nativeNavigation, setOptions]);
}

/** Hosted destinations publish to retained chrome; native destinations keep their stack navigator. */
export function useDestinationRouteNavigation() {
    const hosted = useDestinationInstanceKey() !== null;
    const navigation = useDestinationNavigation();
    // eslint-disable-next-line react-hooks/rules-of-hooks -- ownership stays fixed for a mounted body.
    if (!hosted) return ExpoRouter.useNavigation();
    if (!navigation) throw new Error('A hosted destination requires navigation');
    return navigation;
}

/** Whether this mounted body is the focused one: its workspace pane's, or its Stack screen's. */
export function useDestinationFocus(): boolean {
    const instance = useDestinationInstanceFacts();
    // eslint-disable-next-line react-hooks/rules-of-hooks -- ownership is stable for this mounted body.
    return instance ? instance.focused : useOptionalScreenIsFocused();
}

export type DestinationFocusSignal = Readonly<{ get: () => boolean; subscribe: (listener: () => void) => () => void }>;

/**
 * {@link useDestinationFocus} as a subscription, for work that only starts or stops with focus and draws
 * nothing from it: a tab switch does not render the reader. Listeners run after the destination commits.
 */
export function useDestinationFocusSignal(): DestinationFocusSignal {
    const route = React.useContext(DestinationRouteContext);
    // A Stack screen's focus arrives as its focus/blur events; reading them renders nothing.
    const screen = useOptionalScreenFocusSignal();
    return React.useMemo<DestinationFocusSignal>(() => route ? {
        get: () => route.getSnapshot()?.focused === true,
        subscribe: route.subscribe,
    } : screen, [route, screen]);
}

/** Visibility belongs to the same retained destination context, without loading shell composition. */
export function useDestinationVisibility(): boolean {
    return useDestinationInstanceFacts()?.visible ?? true;
}

export function useDestinationPresentationSignal(): DestinationFocusSignal {
    const route = React.useContext(DestinationRouteContext);
    const screen = useOptionalScreenFocusSignal();
    const layout = useLayoutPresentationSignal();
    return React.useMemo(() => allSignals(layout, route ? {
        get: () => route.getSnapshot()?.visible ?? screen.get(),
        subscribe: (listener) => {
            const stopRoute = route.subscribe(listener);
            const stopScreen = screen.subscribe(listener);
            return () => { stopScreen(); stopRoute(); };
        },
    } : screen), [route, screen, layout]);
}

export function useDestinationPresentation(): boolean {
    const presentation = useDestinationPresentationSignal();
    return React.useSyncExternalStore(presentation.subscribe, presentation.get, presentation.get);
}

const ALWAYS_VISIBLE: DestinationFocusSignal = Object.freeze({ get: () => true, subscribe: () => () => {} });

/** {@link useDestinationVisibility} as a subscription: a tab switch does not render the reader. */
export function useDestinationVisibilitySignal(): DestinationFocusSignal {
    const route = React.useContext(DestinationRouteContext);
    return React.useMemo<DestinationFocusSignal>(() => route ? {
        get: () => route.getSnapshot()?.visible ?? true,
        subscribe: route.subscribe,
    } : ALWAYS_VISIBLE, [route]);
}
