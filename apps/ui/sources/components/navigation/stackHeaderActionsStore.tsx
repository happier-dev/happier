import * as React from 'react';
import * as ReactNavigationNative from 'expo-router/build/react-navigation/native/index';
import { useDestinationInstanceKey } from '@/components/appShell/workspace/destinationInstanceContext';
import type { IconName } from '@/components/ui/icons/Icon';

/** One row a pane lends to the header of what it shows, drawn in that header's `⋯`. */
export type LentHeaderMenuRow = Readonly<{
    id: string;
    title: string;
    testID: string;
    iconName: IconName;
    disabled?: boolean;
    onSelect: () => void;
    /** `close`: the row closes the page the header shows (its tab), so that page's own close goes with it. */
    role?: 'close';
}>;

/**
 * A hosted page's primary, lent to the header above it as data: the header draws it as its own `+`, named by
 * `title`, pressing `onPress` or opening `menu` when the action needs one choice first (Run workflow).
 */
export type LentHeaderPrimary = Readonly<{ title: string; disabled?: boolean } & (
    | { onPress: () => void; menu?: undefined }
    | { menu: readonly LentHeaderMenuRow[]; onPress?: undefined }
)>;

type StackHeaderActionsClaimant = Readonly<{ yields: boolean }>;

/**
 * `claimants` in drawing order: the first draws the actions, so two headers never both draw them. Claim order decides
 * between equals; a `yields` claimant always stands behind the others, so a remount never moves the actions to it.
 */
export type StackHeaderActionsEntry = Readonly<{
    render: () => React.ReactNode;
    menuRows: readonly LentHeaderMenuRow[] | null;
    primary?: LentHeaderPrimary | null;
    claimants: readonly StackHeaderActionsClaimant[];
}>;

type RouteIdentity = Readonly<{ key?: string }> | undefined;
const NO_ROUTE_CONTEXT = React.createContext<RouteIdentity>(undefined);
/**
 * The screen's route (React Navigation's own route context). A navigation boundary stub without it
 * leaves pages unkeyed, so they claim nothing.
 */
const RouteContext: React.Context<RouteIdentity> = (() => {
    try {
        return (ReactNavigationNative as unknown as { NavigationRouteContext?: React.Context<RouteIdentity> }).NavigationRouteContext
            ?? NO_ROUTE_CONTEXT;
    } catch {
        return NO_ROUTE_CONTEXT;
    }
})();

const entries = new Map<string, StackHeaderActionsEntry>();
const NO_ACTIONS = () => null;
const listeners = new Set<() => void>();
function emit() {
    for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

const useClaimEffect = typeof window === 'undefined' ? React.useEffect : React.useLayoutEffect;

/** Publishes the actions of the route whose stack header is hidden (and a pane's lent menu rows); `null` withdraws them. */
export function useStackHeaderActionsPublisher(
    routeKey: string,
    render: (() => React.ReactNode) | null,
    menuRows: readonly LentHeaderMenuRow[] | null = null,
    primary: LentHeaderPrimary | null = null,
) {
    // A scope resolves before paint, so its pane never shows a bar that the content then takes over.
    useClaimEffect(() => {
        if (!render) return undefined;
        const published = { render, menuRows, primary };
        entries.set(routeKey, { ...published, claimants: entries.get(routeKey)?.claimants ?? [] });
        emit();
        return () => {
            const current = entries.get(routeKey);
            if (current?.render === render && current.menuRows === menuRows && (current.primary ?? null) === primary) {
                if (current.claimants.length > 0) {
                    entries.set(routeKey, { render: NO_ACTIONS, menuRows: null, claimants: current.claimants });
                } else {
                    entries.delete(routeKey);
                }
                emit();
            }
        };
    }, [menuRows, primary, render, routeKey]);
}

/** Whether a page header on this route has taken its actions (the stack header then draws nothing). */
export function useStackHeaderActionsClaimed(routeKey: string): boolean {
    return React.useSyncExternalStore(subscribe, () => (entries.get(routeKey)?.claimants.length ?? 0) > 0, () => false);
}

/**
 * `undefined`: no pane lends actions here, so a page header falls back to its route. `null`: a pane
 * is in charge and lends nothing (several tabs share its strip). A string: the pane's claim key.
 */
const HeaderActionsScopeContext = React.createContext<string | null | undefined>(undefined);

/**
 * The scope an enclosing pane lends its controls through (`undefined` when none does). A destination
 * hosted inside such a pane passes it on when its route has no actions of its own, so the page's header
 * still draws the pane's controls rather than leaving them on a bar above it.
 */
export function useEnclosingHeaderActionsScope(): string | null | undefined {
    return React.useContext(HeaderActionsScopeContext);
}

/** The menu rows the enclosing pane lends with its controls, for a header that draws them in its own `⋯`; null when none. */
export function useLentHeaderMenuRows(options?: Readonly<{ claimKey: string | null }>): readonly LentHeaderMenuRow[] | null {
    const contextKey = React.useContext(HeaderActionsScopeContext);
    const scopeKey = options === undefined ? contextKey : options.claimKey;
    return React.useSyncExternalStore(subscribe, () => (scopeKey ? entries.get(scopeKey)?.menuRows ?? null : null), () => null);
}

/**
 * The other direction: a header that stands above the pages it hosts (a Project's header over its plugin
 * tab) claims what the shown page lends, its primary and its `⋯` rows, so the page draws neither in its own
 * row and the header has one `+` and one `⋯`. The header claims by this key (`claimKey`); the page lends
 * through `usePageActionsLendKey`. A page with no claiming header draws its actions where it always did.
 */
const PageActionsLendContext = React.createContext<string | null>(null);

export function PageActionsLendScope(props: Readonly<{ scopeKey: string; children: React.ReactNode }>) {
    return <PageActionsLendContext.Provider value={props.scopeKey}>{props.children}</PageActionsLendContext.Provider>;
}

/** The key the enclosing header claims a hosted page's actions under; null where no header does. */
export function usePageActionsLendKey(): string | null {
    return React.useContext(PageActionsLendContext);
}

/** The primary the shown page lends to the header claiming `claimKey` (`PageActionsLendScope`); null when none. */
export function useLentHeaderPrimary(options: Readonly<{ claimKey: string | null }>): LentHeaderPrimary | null {
    const key = options.claimKey;
    return React.useSyncExternalStore(subscribe, () => (key ? entries.get(key)?.primary ?? null : null), () => null);
}

/** A pane that lends its controls to the header of what it shows; pair it with the publisher hooks above. */
export function HeaderActionsScope(props: Readonly<{ scopeKey: string | null; children: React.ReactNode }>) {
    return <HeaderActionsScopeContext.Provider value={props.scopeKey}>{props.children}</HeaderActionsScopeContext.Provider>;
}

/** Internal claimant hook shared with `stackHeaderActions.tsx` so Header never imports `PageHeaderMenu`. */
export function useClaimedStackHeaderActionsEntry(options?: Readonly<{
    scopeOnly?: boolean;
    release?: boolean;
    yields?: boolean;
    claimKey?: string | null;
}>): StackHeaderActionsEntry | null {
    const route = React.useContext(RouteContext);
    const scopeKey = React.useContext(HeaderActionsScopeContext);
    const hosted = useDestinationInstanceKey() !== null;
    // Hosted pages own their actions; the inherited Expo context belongs to a retained route.
    const routeKey = options?.release ? null : options?.claimKey !== undefined ? options.claimKey : scopeKey !== undefined
        ? scopeKey
        : hosted || options?.scopeOnly ? null : route?.key ?? null;
    const yields = options?.yields === true;
    const claimant = React.useMemo<StackHeaderActionsClaimant>(() => ({ yields }), [yields]);
    useClaimEffect(() => {
        if (!routeKey) return undefined;
        const current = entries.get(routeKey);
        const claimants = current?.claimants ?? [];
        entries.set(routeKey, {
            render: current?.render ?? NO_ACTIONS,
            menuRows: current?.menuRows ?? null,
            primary: current?.primary ?? null,
            claimants: yields ? [...claimants, claimant]
                : [...claimants.filter(entry => !entry.yields), claimant, ...claimants.filter(entry => entry.yields)],
        });
        emit();
        return () => {
            const latest = entries.get(routeKey);
            if (!latest) return;
            const claimants = latest.claimants.filter((entry) => entry !== claimant);
            if (claimants.length === 0 && latest.render === NO_ACTIONS) entries.delete(routeKey);
            else entries.set(routeKey, { ...latest, claimants });
            emit();
        };
    }, [claimant, routeKey, yields]);
    return React.useSyncExternalStore(
        subscribe,
        () => {
            const current = routeKey ? entries.get(routeKey) : undefined;
            return current && current.claimants[0] === claimant ? current : null;
        },
        () => null,
    );
}
