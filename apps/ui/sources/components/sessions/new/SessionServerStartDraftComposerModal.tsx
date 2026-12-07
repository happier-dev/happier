import * as React from 'react';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import type { SessionServerStartDraftComposerModalProps } from './SessionServerStartDraftComposerModalContent';

const LazySessionServerStartDraftComposerModalContent = retryableLazy(() =>
    import('./SessionServerStartDraftComposerModalContent').then((module) => ({
        default: module.SessionServerStartDraftComposerModalContent,
    })),
);

/** Returning recipe selector; inline hosts use its model and body without modal chrome. */
export function SessionServerStartDraftComposerModal(
    props: SessionServerStartDraftComposerModalProps,
): React.ReactElement {
    return (
        <React.Suspense fallback={null}>
            <LazySessionServerStartDraftComposerModalContent {...props} />
        </React.Suspense>
    );
}
