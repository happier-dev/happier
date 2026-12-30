import * as React from 'react';

import { useSessionSurfacePresence } from '@/components/sessions/shell/sessionSurfacePresence';
import { useSessionWorkSources } from '@/components/sessions/work/sessionWorkSources';
import { readWorkSpendingJob } from '@/components/sessions/work/sessionWorkTaskItems';
import { useSessionArchivedReports } from '@/components/sessions/work/useSessionArchivedReports';

import { askForWorkUsed, useSessionWorkUsedAmount } from './SessionWorkUsed';

/** The job's amount in the chat's own head. It stays when a tight head folds its other buttons into the menu. A press shows Work with who used it. */
export function SessionWorkUsedInHead({ onOpenWork }: Readonly<{ onOpenWork: () => void }>) {
    const sources = useSessionWorkSources();
    return !sources?.serverId || !sources.reportIds?.length ? null
        : <JobAmount sources={sources} onOpenWork={onOpenWork} />;
}

function JobAmount({ sources, onOpenWork }: Readonly<{ sources: NonNullable<ReturnType<typeof useSessionWorkSources>>; onOpenWork: () => void }>) {
    const { sessionId, serverId } = sources;
    const { focused } = useSessionSurfacePresence();
    // Archived helpers count too, as they do in Work. A chat in the background keeps the amount it had.
    const archived = useSessionArchivedReports({ sessionId, serverId, enabled: focused });
    const job = React.useMemo(() => readWorkSpendingJob(sources.taskItems), [sources.taskItems]);
    return useSessionWorkUsedAmount({
        job,
        sessionId, reportIds: sources.reportIds, scope: sources.operationBinding?.scope ?? null,
        recordingPrivacyWithheld: sources.recordingPrivacyWithheld === true,
        archivedReports: { coverageComplete: archived.coverageComplete, readingMembership: !focused || archived.readingMembership },
        onPress: () => { askForWorkUsed({ sessionId, serverId: serverId ?? '' }); onOpenWork(); },
    });
}
