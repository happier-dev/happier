import * as React from 'react';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowRunRow } from '@/sync/store/domains/workflowRuns';
import { useWorkflowRunSourceTitles } from './useWorkflowRunSourceTitles';

type NamedRun = Pick<WorkflowRunRow, 'metadata' | 'summary'>;

/** A Run that never started sealed no name of its own: only the Workflow it belongs to can name it. */
export function isWorkflowRunNamedBySource(run: NamedRun): boolean {
    return run.metadata?.kind !== 'available' && run.summary?.availability.inspectExecution === false;
}

/** Reads that Workflow's name for one such row, so a row with its own name subscribes to nothing. */
export function WorkflowRunSourceName(props: Readonly<{
    run: NamedRun;
    accountLifetime?: ServerAccountScopeLifetime | null;
    children: (sourceTitle: string | null) => React.ReactElement;
}>): React.ReactElement {
    const rows = React.useMemo(() => [props.run], [props.run]);
    return props.children(useWorkflowRunSourceTitles(rows, true, props.accountLifetime)(props.run));
}
