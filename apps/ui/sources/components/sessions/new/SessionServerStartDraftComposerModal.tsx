import * as React from 'react';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { createAnchoredSheetChrome } from '@/modal/components/card/anchoredSheetChrome';
import { t } from '@/text';
import type { SessionServerStartDraftComposerModalProps } from './SessionServerStartDraftComposerModalContent';

const LazySessionServerStartDraftComposerModalContent = retryableLazy(() =>
    import('./SessionServerStartDraftComposerModalContent').then((module) => ({
        default: module.SessionServerStartDraftComposerModalContent,
    })),
);

export function createSessionServerStartDraftComposerChrome({
    anchor,
    seed,
}: Pick<SessionServerStartDraftComposerModalProps, 'anchor' | 'seed'>) {
    return createAnchoredSheetChrome({
        title: t('newSession.recipeComposerTitle'),
        subtitle: seed.subjectLabel,
        anchor,
    });
}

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
