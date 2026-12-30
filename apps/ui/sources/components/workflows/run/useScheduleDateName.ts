import * as React from 'react';

import { useWorkflowRunSourceTitles } from '@/components/workflows/presentation/useWorkflowRunSourceTitles';
import { formatWorkflowRunDisplayName, resolveWorkflowRunDisplayName } from '@/components/workflows/presentation/workflowRunDisplayName';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowRunRow } from '@/sync/store/domains/workflowRuns';

/** What the schedule of a date is called: the Run's own title, else its Workflow's or its task's. */
export function useScheduleDateName(row: WorkflowRunRow, demanded = true, accountLifetime?: ServerAccountScopeLifetime | null): string {
    const rows = React.useMemo(() => [row], [row]);
    const sourceTitle = useWorkflowRunSourceTitles(rows, demanded, accountLifetime)(row);
    const ownName = resolveWorkflowRunDisplayName(row.metadata);
    return ownName.kind === 'name' ? ownName.value : sourceTitle ?? formatWorkflowRunDisplayName({ kind: 'unknown' });
}
