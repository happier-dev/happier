import * as React from 'react';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { SurfaceStateContainerSize } from '@/components/ui/surfaces/surfaceStateSize';
import { t } from '@/text';
import type { WorkflowRunWindow } from './workflowLibraryReads';

/** The Run window's failure and scoped recovery, shared by its page and navigation lists. */
export function WorkflowRunsReadFailure(props: Readonly<{
    runs: Pick<WorkflowRunWindow, 'failure' | 'retry'>;
    testID: string;
    size: SurfaceStateContainerSize;
}>) {
    return <SurfaceStateCard
        testID={props.testID}
        size={props.size}
        kind="error"
        title={props.runs.failure?.title ?? t('workflows.destination.history.loadFailedTitle')}
        reason={props.runs.failure?.message ?? t('workflows.destination.history.loadFailedBody')}
        diagnosticCode={props.runs.failure?.code}
        action={props.runs.failure?.repairLabel ? {
            label: props.runs.failure.repairLabel, onPress: props.runs.retry, testID: `${props.testID}:retry`,
        } : undefined}
        accessibilitySemantics="alert"
    />;
}
