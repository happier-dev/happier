import * as React from 'react';

type RowActivity = Readonly<{
    subscribe: (key: string, listener: () => void) => () => void;
    isBusy: (key: string) => boolean;
}>;

const noop = () => {};

/** Row commands notify only the identities entering or leaving their pending state. */
export function useArtifactRowActivity(primary: string | null, secondary: string | null = null, tertiary: string | null = null): RowActivity {
    const active = React.useRef(new Set([primary, secondary, tertiary]));
    const listeners = React.useRef(new Map<string, Set<() => void>>());
    React.useEffect(() => {
        const previous = active.current;
        const next = new Set([primary, secondary, tertiary]);
        active.current = next;
        for (const key of previous) {
            if (key !== null && !next.has(key)) listeners.current.get(key)?.forEach(listener => listener());
        }
        for (const key of next) {
            if (key !== null && !previous.has(key)) listeners.current.get(key)?.forEach(listener => listener());
        }
    }, [primary, secondary, tertiary]);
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
