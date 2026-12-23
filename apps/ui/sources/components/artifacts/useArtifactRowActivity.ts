import * as React from 'react';

type RowActivity = Readonly<{
    subscribe: (key: string, listener: () => void) => () => void;
    isBusy: (key: string) => boolean;
}>;

const noop = () => {};

/** The rows one command is running on. A second start on the same row is refused; other rows run alongside it. */
export function usePendingRows() {
    const pendingRef = React.useRef<ReadonlySet<string>>(new Set());
    const [pending, setPending] = React.useState(pendingRef.current);
    return React.useMemo(() => {
        const publish = (next: ReadonlySet<string>) => {
            pendingRef.current = next;
            setPending(next);
        };
        return {
            pending,
            has: (key: string) => pendingRef.current.has(key),
            begin: (key: string) => {
                if (pendingRef.current.has(key)) return false;
                publish(new Set(pendingRef.current).add(key));
                return true;
            },
            end: (key: string) => publish(new Set([...pendingRef.current].filter(other => other !== key))),
        };
    }, [pending]);
}

/** Row commands notify only the identities entering or leaving their pending state. */
export function useArtifactRowActivity(pending: ReadonlySet<string>): RowActivity {
    const active = React.useRef(pending);
    const listeners = React.useRef(new Map<string, Set<() => void>>());
    React.useEffect(() => {
        const previous = active.current;
        const next = pending;
        active.current = next;
        for (const key of previous) {
            if (!next.has(key)) listeners.current.get(key)?.forEach(listener => listener());
        }
        for (const key of next) {
            if (!previous.has(key)) listeners.current.get(key)?.forEach(listener => listener());
        }
    }, [pending]);
    return React.useMemo(() => ({
        subscribe(key: string, listener: () => void) {
            const map = listeners.current;
            const bucket = map.get(key) ?? new Set();
            if (!map.has(key)) map.set(key, bucket);
            bucket.add(listener);
            return () => {
                bucket.delete(listener);
                if (bucket.size === 0) map.delete(key);
            };
        },
        isBusy: (key: string) => active.current.has(key),
    }), []);
}

export function useArtifactRowBusy(activity: RowActivity | undefined, rowKey: string | null): boolean {
    const subscribe = React.useCallback((listener: () => void) => (rowKey !== null
        ? activity?.subscribe(rowKey, listener) ?? noop : noop), [activity, rowKey]);
    const read = React.useCallback(() => rowKey !== null && (activity?.isBusy(rowKey) ?? false), [activity, rowKey]);
    return React.useSyncExternalStore(subscribe, read);
}
