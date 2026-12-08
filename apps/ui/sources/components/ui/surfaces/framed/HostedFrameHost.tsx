import * as React from 'react';

import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import type { PluginHostedWebFrame } from '@/components/plugins/hostedWeb/PluginHostedWebFrame';

const LazyPluginHostedWebFrame = retryableLazy(() =>
    import('@/components/plugins/hostedWeb/PluginHostedWebFrame').then((module) => ({
        default: module.PluginHostedWebFrame,
    })),
);

/**
 * Shared physical hosted-frame leaf. Installed Artifact policy and caller HTML
 * approval remain in outer adapters; this host owns only the selected frame
 * implementation and its mount props.
 */
export function HostedFrameHost(
    props: React.ComponentProps<typeof PluginHostedWebFrame>,
): React.ReactElement {
    return (
        <React.Suspense fallback={null}>
            <LazyPluginHostedWebFrame {...props} />
        </React.Suspense>
    );
}
