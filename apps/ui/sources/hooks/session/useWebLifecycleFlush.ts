import * as React from 'react';

export type WebLifecycleFlushReason = 'documentHidden' | 'windowBlur' | 'pageHide' | 'pageFreeze';

type BrowserEventTarget = Readonly<{
    addEventListener?: (eventName: string, listener: () => void) => void;
    removeEventListener?: (eventName: string, listener: () => void) => void;
}>;

function addListener(
    target: BrowserEventTarget | null,
    eventName: string,
    listener: () => void,
): (() => void) {
    try {
        target?.addEventListener?.(eventName, listener);
    } catch {
        return () => {};
    }

    return () => {
        try {
            target?.removeEventListener?.(eventName, listener);
        } catch {
            // ignore lifecycle cleanup failures
        }
    };
}

const subscribers = new Set<(reason: WebLifecycleFlushReason) => void>();
let stopListening: (() => void) | undefined;

export function subscribeWebLifecycleFlush(flush: (reason: WebLifecycleFlushReason) => void): () => void {
    const subscriber = (reason: WebLifecycleFlushReason) => flush(reason);
    subscribers.add(subscriber);
    if (!stopListening) {
        const doc = typeof document === 'undefined' ? null : document;
        const browser = globalThis as BrowserEventTarget;
        const flushFor = (reason: WebLifecycleFlushReason) => {
            for (const listener of [...subscribers]) listener(reason);
        };
        const disposers = [
            addListener(doc, 'visibilitychange', () => {
                if (doc?.visibilityState === 'hidden') flushFor('documentHidden');
            }),
            addListener(browser, 'blur', () => flushFor('windowBlur')),
            addListener(browser, 'pagehide', () => flushFor('pageHide')),
            addListener(browser, 'freeze', () => flushFor('pageFreeze')),
        ];
        stopListening = () => disposers.forEach(dispose => dispose());
    }
    return () => {
        subscribers.delete(subscriber);
        if (subscribers.size > 0) return;
        stopListening?.();
        stopListening = undefined;
    };
}

export function useWebLifecycleFlush(
    enabled: boolean,
    flush: (reason: WebLifecycleFlushReason) => void,
) {
    const flushRef = React.useRef(flush);
    flushRef.current = flush;
    React.useEffect(() => enabled ? subscribeWebLifecycleFlush(reason => flushRef.current(reason)) : undefined, [enabled]);
}
