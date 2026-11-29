import * as React from 'react';

import { readSessionWorkStateFromMetadata } from '@/sync/domains/session/workState/readSessionWorkState';

import { projectTranscriptPlanSteps, type TranscriptPlanSteps } from './transcriptPlanSteps';

/**
 * The Session's started plan steps from its work state (the one reader, `readSessionWorkState`). Metadata changes
 * that leave every step fact equal keep the previous projection, so the transcript does not regroup.
 */
export function useTranscriptPlanSteps(metadata: unknown): TranscriptPlanSteps | null {
    const previous = React.useRef<TranscriptPlanSteps | null>(null);
    return React.useMemo(() => {
        const next = metadata == null
            ? null
            : projectTranscriptPlanSteps(readSessionWorkStateFromMetadata(metadata), previous.current);
        previous.current = next;
        return next;
    }, [metadata]);
}
