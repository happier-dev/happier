import * as React from 'react';

/** Bind an existing physical owner to React without treating layout detachment as retirement. */
export function useUiSurfaceOwnerLifetime(owner: Readonly<{
    isCurrent(): boolean;
    retire(): void;
    dispose(): void;
}> | null): void {
    const attached = React.useRef<typeof owner>(null);
    React.useInsertionEffect(() => () => owner?.retire(), [owner]);
    React.useLayoutEffect(() => () => {
        if (owner && !owner.isCurrent()) owner.dispose();
    }, [owner]);
    React.useEffect(() => {
        if (!owner) return;
        attached.current = owner;
        return () => {
            if (attached.current === owner) attached.current = null;
            if (!owner.isCurrent()) { owner.dispose(); return; }
            // Fabric can omit insertion/layout cleanup for an already-hidden
            // subtree. StrictMode reconnects passive effects synchronously;
            // only a still-detached exact owner is finalized one microtask later.
            queueMicrotask(() => {
                if (attached.current === owner) return;
                owner.retire();
                owner.dispose();
            });
        };
    }, [owner]);
}

/**
 * A layout effect of a page that outlives a hidden tab: a suspended tab neither ends it nor starts it a second time. It
 * ends when the page does, before its DOM goes, so a last message still arrives. A screen React puts away whole
 * (Activity) can't be told from a closed one: there it ends, and starts again when the screen returns.
 */
export function useUiSurfaceLifetimeEffect(start: () => void | (() => void), deps: React.DependencyList): void {
    const owner = React.useMemo(() => {
        let phase: 'idle' | 'running' | 'retired' = 'idle';
        let end: void | (() => void);
        return {
            start() {
                if (phase === 'running') return;
                phase = 'running';
                end = start();
            },
            isCurrent: () => phase !== 'retired',
            retire() { phase = 'retired'; },
            dispose() {
                const ending = end;
                end = undefined;
                phase = 'idle';
                ending?.();
            },
        };
    }, deps);
    useUiSurfaceOwnerLifetime(owner);
    React.useLayoutEffect(() => owner.start(), [owner]);
}

/** An element ref that keeps its element while a hidden tab takes plain refs away. */
export function useUiSurfaceElementRef<T>(): readonly [React.RefObject<T | null>, (element: T | null) => void] {
    const ref = React.useRef<T | null>(null);
    const attach = React.useCallback((element: T | null) => {
        if (element) ref.current = element;
    }, []);
    return [ref, attach];
}
