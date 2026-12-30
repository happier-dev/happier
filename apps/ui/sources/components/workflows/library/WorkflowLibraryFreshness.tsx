import * as React from 'react';

import { useActiveHomeUnavailable } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { t } from '@/text';

import type { SummaryRead, WorkflowLibraryRunSummary } from './useWorkflowLibrarySummaries';
import type { WorkflowDefinitionLibrary } from './workflowLibraryReads';

/** Show the Library's most immediate failure together with its owner's recovery. */
export function WorkflowLibraryFreshness(props: Readonly<{
    library: WorkflowDefinitionLibrary;
    hasRows: boolean;
    sourceSummaries: SummaryRead<WorkflowLibraryRunSummary>;
    retryContinuation?: boolean;
    hasHomeStatus?: boolean;
}>): React.ReactElement | null {
    const homeUnavailable = useActiveHomeUnavailable();
    const { library, sourceSummaries } = props;
    if (props.hasHomeStatus && homeUnavailable) return null;
    if (library.status === 'failed') {
        return props.hasRows ? <SurfaceFreshnessLine testID="workflow-library:refresh-failed" tone="warning"
            reason={library.failure?.message ?? t('workflows.loadFailedBody')}
            action={library.failure?.repairLabel ? {
                label: library.failure.repairLabel, onPress: library.retry,
            } : undefined} /> : null;
    }
    if (props.retryContinuation && library.loadMoreFailed) {
        return <SurfaceFreshnessLine testID="workflow-library:continuation-failed" tone="warning"
            reason={t('workflows.loadFailedBody')} action={{ label: t('workflows.retry'), onPress: library.loadMore }} />;
    }
    const summaryFailure = sourceSummaries.failuresById.values().next().value;
    if (summaryFailure === undefined) return null;
    return <SurfaceFreshnessLine testID="workflow-library:summaries-failed" tone="warning"
        reason={summaryFailure.message}
        action={summaryFailure.repairLabel ? {
            label: summaryFailure.repairLabel, onPress: sourceSummaries.retry,
        } : undefined} />;
}
