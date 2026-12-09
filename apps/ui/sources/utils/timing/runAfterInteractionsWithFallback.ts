import { Platform } from 'react-native';

/** Keeps native microtask and web timer scheduling cancellable after RN removed InteractionManager. */
export function runAfterInteractionsWithFallback(fn: () => void): () => void {
    let cancelled = false;
    const run = () => {
        if (!cancelled) fn();
    };

    if (Platform.OS === 'web') {
        const handle = setTimeout(run, 0);
        return () => {
            cancelled = true;
            clearTimeout(handle);
        };
    }

    queueMicrotask(run);
    return () => { cancelled = true; };
}
