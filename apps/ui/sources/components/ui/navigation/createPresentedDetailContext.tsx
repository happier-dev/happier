import * as React from 'react';
import { useDestinationFocusSignal, useDestinationVisibilitySignal } from '@/components/appShell/workspace/destinationInstanceContext';
import { allSignals, followSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { usePaneRegion } from '@/components/appShell/panes/paneRegionContext';

/** A focused detail lends its existing model to shell chrome; no selection or body state is copied. */
export function createPresentedDetailContext<T>() {
    const Model = React.createContext<T | null>(null);
    const Depth = React.createContext(0);
    function Boundary(props: Readonly<{ children: React.ReactNode }>) {
        const depth = React.useContext(Depth);
        return <Depth.Provider value={depth + 1}>{props.children}</Depth.Provider>;
    }
    type Publisher = Readonly<{ publish: (owner: object, model: T, depth: number) => void; withdraw: (owner: object) => void }>;
    const Publication = React.createContext<Publisher>({ publish: () => {}, withdraw: () => {} });
    function Provider(props: Readonly<{ children: React.ReactNode }>) {
        const [model, setModel] = React.useState<T | null>(null);
        // Embedded detail pages borrow chrome from their containing detail and return it on close.
        const [presentations] = React.useState(() => ({ current: new Map<object, { model: T; depth: number }>() }));
        const update = React.useCallback(() => {
            let selected: { model: T; depth: number } | undefined;
            for (const entry of presentations.current.values()) {
                if (!selected || entry.depth >= selected.depth) selected = entry;
            }
            setModel(() => selected?.model ?? null);
        }, []);
        const publish = React.useCallback((owner: object, next: T, depth: number) => {
            presentations.current.delete(owner);
            presentations.current.set(owner, { model: next, depth });
            update();
        }, [update]);
        const withdraw = React.useCallback((owner: object) => {
            presentations.current.delete(owner);
            update();
        }, [update]);
        const publisher = React.useMemo(() => ({ publish, withdraw }), [publish, withdraw]);
        return <Publication.Provider value={publisher}><Model.Provider value={model}>{props.children}</Model.Provider></Publication.Provider>;
    }
    function usePublish(model: T, presented: boolean) {
        // The destination's focus and visibility start and stop the publication by subscription: a tab
        // switch does not render the publishing page.
        const focus = useDestinationFocusSignal();
        const visibility = useDestinationVisibilitySignal();
        const shown = React.useMemo(() => allSignals(focus, visibility), [focus, visibility]);
        // The page chrome belongs to the page: a detail drawn in the side column (a companion's embedded Session)
        // is beside the page, not nested in it, so it never takes the page's chrome.
        const region = usePaneRegion();
        const eligible = presented && region !== 'side';
        const depth = React.useContext(Depth);
        const publisher = React.useContext(Publication);
        const owner = React.useRef({});
        const latestModel = React.useRef(model);
        latestModel.current = model;
        // Settle shell chrome before the page that supplies it is painted or withdrawn.
        React.useLayoutEffect(() => {
            if (!eligible) return;
            return followSignal(shown, (active) => active ? () => { publisher.withdraw(owner.current); } : undefined);
        }, [eligible, publisher, shown]);
        React.useLayoutEffect(() => {
            if (!eligible) return;
            return followSignal(shown, (active) => { if (active) publisher.publish(owner.current, latestModel.current, depth); });
        }, [model, eligible, publisher, depth, shown]);
    }
    return { Provider, Boundary, usePublish, useValue: () => React.useContext(Model) };
}
