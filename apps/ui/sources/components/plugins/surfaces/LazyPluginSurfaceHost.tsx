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

export function PluginSurfacePlacementHost(
    props: React.ComponentProps<typeof PluginSurfacePlacementHostImpl>,
): React.ReactElement | null {
    return (
        <React.Suspense fallback={null}>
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
