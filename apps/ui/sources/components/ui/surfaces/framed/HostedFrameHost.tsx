import * as React from 'react';

import { BrowserFrameLoading } from '@/components/browser/frame/BrowserFrameLoading';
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
        // The first page of a visit waits for this part of the App; its place says so and never stands empty.
        <React.Suspense fallback={<BrowserFrameLoading testID={props.testID} />}>
            <LazyPluginHostedWebFrame {...props} />
        </React.Suspense>
    );
}
