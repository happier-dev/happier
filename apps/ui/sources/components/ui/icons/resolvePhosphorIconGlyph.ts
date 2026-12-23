import * as React from 'react';
import type { Icon as PhosphorIcon } from 'phosphor-react-native';

import type { IconName } from './iconRegistry.generated';

type PhosphorIconRegistry = typeof import('./iconRegistry.generated').ICON_REGISTRY;

let registry: PhosphorIconRegistry | undefined;
let pending: Promise<PhosphorIconRegistry> | undefined;
const listeners = new Set<() => void>();

/**
 * Demand-load the Phosphor fallback icon registry (`iconRegistry.generated`).
 * HugeIcons is the default family (`iconFamily.tsx`), so the ~798 KB Phosphor
 * component table stays off the initial boot bundle and loads only when a
 * surface switches to `'phosphor'`, requests `weight="fill"`, or renders one
 * of the handful of Phosphor-only/pinned concepts.
 */
export function preloadPhosphorIconRegistry(): Promise<PhosphorIconRegistry> {
    if (registry) return Promise.resolve(registry);
    return pending ??= import('./iconRegistry.generated').then(({ ICON_REGISTRY }) => {
        registry = ICON_REGISTRY;
        for (const listener of listeners) listener();
        return registry;
    }).catch((error: unknown) => {
        pending = undefined;
        console.warn('[Icon] Unable to load Phosphor icon registry', error);
        throw error;
    });
}

const readRegistry = () => registry;
const readDisabledRegistry = () => undefined;
const noopSubscribe = () => () => {};
const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
};

/** Icon and CSS-mask consumers share one demand, readiness and retry owner for Phosphor fallback. */
export function usePhosphorIconRegistry(enabled: boolean): PhosphorIconRegistry | undefined {
    const read = enabled ? readRegistry : readDisabledRegistry;
    const loaded = React.useSyncExternalStore(enabled ? subscribe : noopSubscribe, read, read);
    React.useEffect(() => {
        if (enabled && !loaded) void preloadPhosphorIconRegistry().catch(() => { /* The loader reports the failure. */ });
    }, [enabled, loaded]);
    return loaded;
}

export function resolvePhosphorIconGlyph(name: IconName): PhosphorIcon | undefined {
    return registry?.[name];
}
