import * as React from 'react';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import type {
    PluginInlineSurfaceHostProps,
    PluginSettingsPageHost as PluginSettingsPageHostImpl,
    PluginSurfaceHost as PluginSurfaceHostImpl,
    PluginSurfacePlacementHost as PluginSurfacePlacementHostImpl,
} from './PluginSurfaceHost';

export type { PluginInlineSurfaceHostProps };

const LazyPluginSurfaceHostComponent = retryableLazy(() =>
    import('./PluginSurfaceHost').then((module) => ({ default: module.PluginSurfaceHost })),
);
const LazyPluginSurfacePlacementHostComponent = retryableLazy(() =>
    import('./PluginSurfaceHost').then((module) => ({ default: module.PluginSurfacePlacementHost })),
);
const LazyPluginInlineSurfaceHostComponent = retryableLazy(() =>
    import('./PluginSurfaceHost').then((module) => ({ default: module.PluginInlineSurfaceHost })),
);
const LazyPluginSettingsPageHostComponent = retryableLazy(() =>
    import('./PluginSurfaceHost').then((module) => ({ default: module.PluginSettingsPageHost })),
);

export function PluginSurfaceHost(
    props: React.ComponentProps<typeof PluginSurfaceHostImpl>,
): React.ReactElement | null {
    return (
        <React.Suspense fallback={null}>
            <LazyPluginSurfaceHostComponent {...props} />
        </React.Suspense>
    );
}

export function PluginSurfacePlacementHost({ codeFallback = null, ...props }: React.ComponentProps<typeof PluginSurfacePlacementHostImpl> & Readonly<{
    /** What a whole page shows while this host's own code loads; a pane or row stays empty for that moment. */
    codeFallback?: React.ReactNode;
}>): React.ReactElement | null {
    return (
        <React.Suspense fallback={codeFallback}>
            <LazyPluginSurfacePlacementHostComponent {...props} />
        </React.Suspense>
    );
}

export function PluginInlineSurfaceHost(
    props: PluginInlineSurfaceHostProps,
): React.ReactElement | null {
    return (
        <React.Suspense fallback={null}>
            <LazyPluginInlineSurfaceHostComponent {...props} />
        </React.Suspense>
    );
}

export function PluginSettingsPageHost(
    props: React.ComponentProps<typeof PluginSettingsPageHostImpl>,
): React.ReactElement | null {
    return (
        <React.Suspense fallback={null}>
            <LazyPluginSettingsPageHostComponent {...props} />
        </React.Suspense>
    );
}
