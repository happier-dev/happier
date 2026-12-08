import * as React from 'react';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';

type ToolInlineBodyProps = React.ComponentProps<typeof import('./ToolInlineBody').ToolInlineBody>;

const ToolInlineBodyLazy = retryableLazy(async () => ({
    default: (await import('./ToolInlineBody')).ToolInlineBody,
}));

/**
 * Demand-loads ToolInlineBody (and the full tool renderer registry) only when a prompt card
 * actually renders an inline tool body, keeping the renderer registry off the cold-boot entry.
 */
export const LazyToolInlineBody = React.memo(function LazyToolInlineBody(props: ToolInlineBodyProps) {
    return (
        <React.Suspense fallback={null}>
            <ToolInlineBodyLazy {...props} />
        </React.Suspense>
    );
});
