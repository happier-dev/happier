import * as React from 'react';

import { AppPaneContext, type AppPaneContextSubscription } from '@/components/appShell/panes/AppPaneContext';
import { findSelectedPaneSlot, isSelectedPaneDestinationTabKey } from '@/components/appShell/panes/model/selectedPaneDestination';
import { useRetainedPresentationEntryRetirement } from '@/components/ui/presentation/retainedPresentationEntryLifetime';
import { getOwnDetailsWorkspaceRecordEntry } from './detailsWorkspaceTypes';

type DetailsTabBinding = Readonly<{
    pane: AppPaneContextSubscription;
    scopeId: string;
    tabKey: string | null;
}>;

const DetailsTabLifetimeContext = React.createContext<DetailsTabBinding | null>(null);
const subscribeToNothing = () => () => {};
const mountedTabClosers = new Map<string, () => Promise<boolean>>();

export function detailsTabNavigationKey(scopeId: string, tabKey: string): string {
    return JSON.stringify(['details', scopeId, tabKey]);
}

/** A mounted resource can settle an explicit close before Details removes its presentation. */
export function useMountedDetailsTabCloser(close: (() => Promise<boolean>) | null): void {
    const binding = React.useContext(DetailsTabLifetimeContext);
    const key = binding?.tabKey ? detailsTabNavigationKey(binding.scopeId, binding.tabKey) : null;
    React.useLayoutEffect(() => {
        if (!key || !close) return;
        mountedTabClosers.set(key, close);
        return () => {
            if (mountedTabClosers.get(key) === close) mountedTabClosers.delete(key);
        };
    }, [close, key]);
}

export function closeMountedDetailsTabs(keys: readonly string[], finish: () => void | boolean | Promise<void | boolean>): void | boolean | Promise<void | boolean> {
    const closers = keys.flatMap(key => {
        const close = mountedTabClosers.get(key);
        return close ? [close] : [];
    });
    if (closers.length === 0) return finish();
    return Promise.all(closers.map(close => close())).then(closed => closed.every(Boolean) && finish());
}

/** The mounted tab supplies the exact pane identity to its existing departure guard. */
export function useDetailsTabNavigationKey(fallbackTabKey: string): string {
    const binding = React.useContext(DetailsTabLifetimeContext);
    return binding?.tabKey ? detailsTabNavigationKey(binding.scopeId, binding.tabKey) : fallbackTabKey;
}

/** Read one ephemeral presentation field from the tab's existing state owner. Closing the tab clears it. */
export function useDetailsTabPresentationField(fieldId: string | null) {
    const incumbent = React.useContext(DetailsTabLifetimeContext);
    const binding = fieldId !== null && incumbent?.tabKey != null ? incumbent : null;
    const readValue = React.useCallback(() => {
        if (!binding || binding.tabKey === null || fieldId === null) return undefined;
        const scope = getOwnDetailsWorkspaceRecordEntry(binding.pane.getSnapshot().state.scopes, binding.scopeId);
        const state = scope && getOwnDetailsWorkspaceRecordEntry(scope.details.tabState, binding.tabKey);
        return state && typeof state === 'object' && !Array.isArray(state)
            ? getOwnDetailsWorkspaceRecordEntry(state as Readonly<Record<string, unknown>>, fieldId) : undefined;
    }, [binding, fieldId]);
    const value = React.useSyncExternalStore(binding?.pane.subscribe ?? subscribeToNothing, readValue, readValue);
    const setValue = React.useCallback((next: unknown) => {
        if (!binding || binding.tabKey === null || fieldId === null) return;
        binding.pane.getSnapshot().dispatch({
            type: 'patchDetailsTabState', scopeId: binding.scopeId, tabKey: binding.tabKey,
            patch: { [fieldId]: next }, persist: false,
        });
    }, [binding, fieldId]);
    return React.useMemo(() => binding ? { value, setValue } : null, [binding, value, setValue]);
}

/** The tab's canonical membership survives a temporary presentation/route unmount. */
export function DetailsTabLifetimeScope(props: React.PropsWithChildren<Readonly<{
    scopeId: string;
    tabKey: string;
}>>): React.ReactElement {
    const pane = React.useContext(AppPaneContext);
    const binding = React.useMemo(() => pane ? { pane, scopeId: props.scopeId, tabKey: props.tabKey } : null,
        [pane, props.scopeId, props.tabKey]);
    return <DetailsTabLifetimeContext.Provider value={binding}>{props.children}</DetailsTabLifetimeContext.Provider>;
}

/** A surface always carries membership, including presenters without the workspace chrome.
 * Controlled destinations retain their incumbent selected-slot membership. */
export function DetailsSurfaceTabLifetimeScope(props: React.PropsWithChildren<Readonly<{
    scopeId: string;
    tabKey: string | null;
}>>): React.ReactElement {
    const incumbent = React.useContext(DetailsTabLifetimeContext);
    const pane = React.useContext(AppPaneContext);
    const binding = React.useMemo(() => incumbent ?? (pane ? { pane, scopeId: props.scopeId, tabKey: props.tabKey } : null),
        [incumbent, pane, props.scopeId, props.tabKey]);
    return <DetailsTabLifetimeContext.Provider value={binding}>{props.children}</DetailsTabLifetimeContext.Provider>;
}

function RetainedDetailsTab(props: React.PropsWithChildren<Readonly<{
    binding: DetailsTabBinding | null;
}>>): React.ReactElement {
    const { binding } = props;
    const retire = useRetainedPresentationEntryRetirement();
    const readMembership = React.useCallback(() => {
        if (!binding) return true;
        const scopes = binding.pane.getSnapshot().state.scopes;
        const scope = Object.hasOwn(scopes, binding.scopeId) ? scopes[binding.scopeId] : undefined;
        // An empty-group presentation has no stored tab. Its lifetime ends when the
        // first real tab replaces it, rather than immediately on its initial absence.
        if (binding.tabKey === null) return !scope || Object.keys(scope.details.tabsByKey).length === 0;
        return scope !== undefined && (isSelectedPaneDestinationTabKey(binding.tabKey)
            ? findSelectedPaneSlot(scope, binding.tabKey) !== null
            : Object.hasOwn(scope.details.tabsByKey, binding.tabKey));
    }, [binding]);
    // Subscribe to one boolean from the existing pane owner, not all tab state. Hide, focus,
    // group moves and route handoff do not remove membership; tab/group removal does.
    const present = React.useSyncExternalStore(binding?.pane.subscribe ?? subscribeToNothing, readMembership, readMembership);
    React.useLayoutEffect(() => {
        if (!present) retire?.();
    }, [present, retire]);
    return <DetailsTabLifetimeContext.Provider value={binding}>
        {props.children}
    </DetailsTabLifetimeContext.Provider>;
}

/** Carry the incumbent Details lifetime into the existing retained portal, without another registry. */
export function useRetainedDetailsTabNode(
    node: React.ReactNode,
): React.ReactNode {
    const binding = React.useContext(DetailsTabLifetimeContext);
    // Keep the same component topology when a source moves between Details and another presenter.
    return React.useMemo(() => <RetainedDetailsTab binding={binding}>{node}</RetainedDetailsTab>, [binding, node]);
}
