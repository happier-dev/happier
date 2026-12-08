import * as React from 'react';

/** One retained surface's hidden state and the effect runs it is keeping connected through it. */
type RetainedActivityLifetime = {
    hidden: boolean;
    readonly held: Set<() => void>;
};

const RetainedActivityLifetimeContext = React.createContext<RetainedActivityLifetime | null>(null);

function endHeldEffects(lifetime: RetainedActivityLifetime): void {
    // Insertion order is cleanup order: each reader's effects end as they would on unmount.
    for (const end of [...lifetime.held]) end();
}

/**
 * `React.Activity` for a surface its shell keeps mounted while another one shows (the Sessions column).
 *
 * Hiding an Activity runs every passive cleanup below it, exactly as an unmount does, so a reader
 * cannot tell the two apart and gives up state it would rebuild unchanged on reveal. This boundary
 * tells them apart for {@link useRetainedActivityEffect}: those effects stay connected while the
 * surface is hidden and end when their reader, or the surface itself, really goes.
 */
export function RetainedActivity(props: Readonly<{ visible: boolean; children: React.ReactNode }>): React.ReactElement {
    const [lifetime] = React.useState<RetainedActivityLifetime>(() => ({ hidden: !props.visible, held: new Set() }));
    // Committed before the hidden subtree's passive effects disconnect.
    React.useLayoutEffect(() => {
        lifetime.hidden = !props.visible;
    }, [lifetime, props.visible]);
    // Children's effects run first: after a reveal every reader still mounted has reconnected, so
    // what remains held belongs to a reader removed while hidden.
    React.useEffect(() => {
        if (props.visible) endHeldEffects(lifetime);
    }, [lifetime, props.visible]);
    React.useEffect(() => () => endHeldEffects(lifetime), [lifetime]);
    return (
        <RetainedActivityLifetimeContext.Provider value={lifetime}>
            <React.Activity mode={props.visible ? 'visible' : 'hidden'}>{props.children}</React.Activity>
        </RetainedActivityLifetimeContext.Provider>
    );
}

function areSameDependencies(left: React.DependencyList, right: React.DependencyList): boolean {
    return left.length === right.length && left.every((value, index) => Object.is(value, right[index]));
}

/**
 * A passive effect whose run survives its {@link RetainedActivity} being hidden, as if the hide had not
 * disconnected it: revealed with the same dependencies, the kept run continues and nothing is set up
 * again. The run ends when its dependencies change, when the reader unmounts while shown, when the
 * surface is revealed without this reader, or when the surface unmounts.
 * Outside a retained Activity this is `React.useEffect`.
 */
export function useRetainedActivityEffect(effect: () => void | (() => void), deps: React.DependencyList): void {
    const lifetime = React.useContext(RetainedActivityLifetimeContext);
    const heldRef = React.useRef<Readonly<{
        deps: React.DependencyList;
        cleanup: void | (() => void);
        end: () => void;
    }> | null>(null);
    React.useEffect(() => {
        const held = heldRef.current;
        let cleanup: void | (() => void);
        if (held && areSameDependencies(held.deps, deps)) {
            lifetime?.held.delete(held.end);
            heldRef.current = null;
            cleanup = held.cleanup;
        } else {
            held?.end();
            cleanup = effect();
        }
        return () => {
            if (!lifetime?.hidden) {
                cleanup?.();
                return;
            }
            const end = () => {
                lifetime.held.delete(end);
                if (heldRef.current?.end === end) heldRef.current = null;
                cleanup?.();
            };
            lifetime.held.add(end);
            heldRef.current = { deps, cleanup, end };
        };
        // The caller's dependency list is this effect's dependency list.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, deps);
}
