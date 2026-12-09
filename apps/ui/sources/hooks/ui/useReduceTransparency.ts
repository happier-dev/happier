import * as React from 'react';
import { AccessibilityInfo, Platform } from 'react-native';

type MediaChangeEvent = Readonly<{ matches: boolean }>;
type TransparencyMediaQuery = Readonly<{
    matches: boolean;
    addEventListener?: (event: 'change', listener: (event: MediaChangeEvent) => void) => void;
    removeEventListener?: (event: 'change', listener: (event: MediaChangeEvent) => void) => void;
    addListener?: (listener: (event: MediaChangeEvent) => void) => void;
    removeListener?: (listener: (event: MediaChangeEvent) => void) => void;
}>;

let reduceTransparencyPreferred = false;
let stopReduceTransparencyWatch: (() => void) | null = null;
const reduceTransparencyListeners = new Set<() => void>();

function publishReduceTransparency(next: boolean): void {
    if (reduceTransparencyPreferred === next) return;
    reduceTransparencyPreferred = next;
    for (const listener of reduceTransparencyListeners) {
        listener();
    }
}

function readWebReduceTransparencyQuery(): TransparencyMediaQuery | null {
    const maybeWindow = (globalThis as {
        window?: { matchMedia?: (query: string) => TransparencyMediaQuery };
    }).window;
    if (typeof maybeWindow?.matchMedia !== 'function') return null;
    try {
        return maybeWindow.matchMedia('(prefers-reduced-transparency: reduce)');
    } catch {
        // An unavailable preference is not a request to reduce transparency.
        return null;
    }
}

function startReduceTransparencyWatch(): () => void {
    if (Platform.OS === 'web') {
        // react-native-web does not expose Reduce Transparency through AccessibilityInfo.
        const query = readWebReduceTransparencyQuery();
        if (!query) {
            reduceTransparencyPreferred = false;
            return () => {};
        }
        reduceTransparencyPreferred = query.matches === true;
        let active = true;
        const onChange = (event: MediaChangeEvent) => {
            if (active) publishReduceTransparency(event.matches === true);
        };
        if (typeof query.addEventListener === 'function') {
            query.addEventListener('change', onChange);
            return () => {
                active = false;
                query.removeEventListener?.('change', onChange);
            };
        }
        query.addListener?.(onChange);
        return () => {
            active = false;
            query.removeListener?.(onChange);
        };
    }

    reduceTransparencyPreferred = false;
    let active = true;
    AccessibilityInfo.isReduceTransparencyEnabled?.()
        .then((enabled) => {
            if (active) {
                publishReduceTransparency(enabled === true);
            }
        })
        .catch(() => {
            // Setting is unavailable on this platform; keep the safe default.
        });

    const subscription = AccessibilityInfo.addEventListener(
        'reduceTransparencyChanged',
        (enabled) => {
            if (active) publishReduceTransparency(enabled === true);
        },
    );

    return () => {
        active = false;
        subscription?.remove?.();
    };
}

function subscribeReduceTransparency(listener: () => void): () => void {
    if (reduceTransparencyListeners.size === 0) {
        stopReduceTransparencyWatch = startReduceTransparencyWatch();
    }
    reduceTransparencyListeners.add(listener);
    return () => {
        reduceTransparencyListeners.delete(listener);
        if (reduceTransparencyListeners.size === 0) {
            stopReduceTransparencyWatch?.();
            stopReduceTransparencyWatch = null;
            reduceTransparencyPreferred = false;
        }
    };
}

function readReduceTransparencySnapshot(): boolean {
    if (stopReduceTransparencyWatch === null && Platform.OS === 'web') {
        return readWebReduceTransparencyQuery()?.matches === true;
    }
    return reduceTransparencyPreferred;
}

/**
 * Tracks the OS "Reduce Transparency" accessibility setting. When enabled the
 * user has asked the system to avoid translucency, so chrome that would otherwise
 * use Liquid Glass / blur must fall back to an opaque surface.
 *
 * Returns `false` on platforms that do not expose the setting.
 */
export function useReduceTransparency(): boolean {
    return React.useSyncExternalStore(
        subscribeReduceTransparency,
        readReduceTransparencySnapshot,
        () => false,
    );
}
