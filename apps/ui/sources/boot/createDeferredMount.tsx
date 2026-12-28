import * as React from 'react';
import { useLaunchUsable } from '@/boot/launchCurtain';

export type CreateDeferredMountOptions = Readonly<{
    /**
     * When `true` (default), waits until the launch curtain has started leaving (`useLaunchUsable()`)
     * before dynamically loading and mounting the subtree so background runtimes do not contend with
     * first paint. Set `false` only for primary route wrappers, embed roots, or frame-1 layout publishers.
     */
    waitForLaunchUsable?: boolean;
    /** Optional synchronous gate checked on render; when false, the deferred subtree stays unloaded and unmounted. */
    isEnabled?: () => boolean;
    /** A required subtree reports import failure to its nearest error boundary. */
    required?: boolean;
}>;

type DeferredMountCache<TProps> = {
    current: React.ComponentType<TProps> | null;
};

function useDeferredMountComponent<TProps extends object>(
    load: () => Promise<React.ComponentType<TProps>>,
    enabled: boolean,
    cache: DeferredMountCache<TProps>,
    required: boolean,
): React.ComponentType<TProps> | null {
    const [Loaded, setLoaded] = React.useState<React.ComponentType<TProps> | null>(() => (enabled ? cache.current : null));

    const [failure, setFailure] = React.useState<{ cause: unknown } | null>(null);

    React.useEffect(() => {
        if (!enabled) {
            setLoaded(null);
            setFailure(null);
            return;
        }
        if (Loaded !== null) return;
        if (cache.current !== null) {
            setLoaded(() => cache.current);
            return;
        }
        let mounted = true;
        void load().then(
            (Component) => {
                cache.current = Component;
                if (mounted) setLoaded(() => Component);
            },
            (cause: unknown) => {
                if (mounted && required) setFailure({ cause });
                // Leave cache unset on failure so a subsequent mount can retry.
            },
        );
        return () => {
            mounted = false;
        };
    }, [Loaded, cache, enabled, load, required]);

    if (enabled && failure) {
        throw failure.cause instanceof Error ? failure.cause : new Error('Failed to load required view', { cause: failure.cause });
    }

    return enabled ? Loaded : null;
}

/**
 * Loads a non-first-paint React subtree asynchronously so Metro does not emit its transitive
 * chunks as eager `<link rel="preload">` scripts on cold boot, and by default gates loading and
 * mounting behind `useLaunchUsable()` so background runtimes do not contend with first paint.
 */
export function createDeferredMount<TProps extends object = Record<never, never>>(
    load: () => Promise<React.ComponentType<TProps>>,
    options?: CreateDeferredMountOptions,
): React.MemoExoticComponent<(props: TProps) => React.ReactElement | null> {
    const waitForLaunchUsable = options?.waitForLaunchUsable ?? true;
    const isEnabled = options?.isEnabled;
    const required = options?.required ?? false;
    const cache: DeferredMountCache<TProps> = { current: null };

    if (waitForLaunchUsable) {
        return React.memo(function DeferredLaunchUsableMount(props: TProps): React.ReactElement | null {
            const launchUsable = useLaunchUsable();
            const enabled = launchUsable && (isEnabled ? isEnabled() : true);
            const Loaded = useDeferredMountComponent(load, enabled, cache, required);
            return Loaded ? <Loaded {...props} /> : null;
        });
    }

    return React.memo(function DeferredImmediateMount(props: TProps): React.ReactElement | null {
        const enabled = isEnabled ? isEnabled() : true;
        const Loaded = useDeferredMountComponent(load, enabled, cache, required);
        return Loaded ? <Loaded {...props} /> : null;
    });
}
