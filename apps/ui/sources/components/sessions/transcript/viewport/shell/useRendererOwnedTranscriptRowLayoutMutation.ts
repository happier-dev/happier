import * as React from 'react';

import type {
    TranscriptRowLayoutMutation,
    TranscriptRowLayoutMutationHandler,
} from '@/components/sessions/transcript/measurement/TranscriptRowLayoutMutationContext';

import { prepareListForRowLayoutMutation } from './rowLayoutMutationViewportOwnership';
import type { TranscriptListShellRef } from './TranscriptListShell';

export function useRendererOwnedTranscriptRowLayoutMutation<TItem>(): Readonly<{
    listRef: React.RefObject<TranscriptListShellRef<TItem> | null>;
    prepareRowLayoutMutation: TranscriptRowLayoutMutationHandler;
}> {
    const listRef = React.useRef<TranscriptListShellRef<TItem> | null>(null);
    const prepareRowLayoutMutation = React.useCallback((mutation: TranscriptRowLayoutMutation): void => {
        prepareListForRowLayoutMutation(listRef.current, mutation.reason);
    }, []);

    return {
        listRef,
        prepareRowLayoutMutation,
    };
}
