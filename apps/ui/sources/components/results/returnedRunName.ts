import * as React from 'react';
import type { ArtifactReturnedV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';

import { useWorkflowRunWindow } from '@/components/workflows/library/workflowLibraryReads';
import { resolveWorkflowRunDisplayName } from '@/components/workflows/presentation/workflowRunDisplayName';
import { useWorkflowRun } from '@/sync/domains/state/storage';
import { exactWorkflowRunWindowId } from '@/sync/domains/workflows/workflowRunListActions';

const runIdOf = (returned: Pick<ArtifactReturnedV1, 'by'> | null | undefined): string | null => returned?.by.kind === 'workflow_run' ? returned.by.id : null;

/** Reads the Runs that gave these results back, in one request for a whole list, so each row can name its own. */
export function useReturnedRunsRead(results: readonly Readonly<{ returned: ArtifactReturnedV1 | null }>[], enabled: boolean): void {
    const runIds = React.useMemo(() => results.flatMap(({ returned }) => runIdOf(returned) ?? []), [results]);
    useWorkflowRunWindow(exactWorkflowRunWindowId(runIds), { enabled: enabled && runIds.length > 0, readMode: 'complete', includeFailureDetails: false });
}

/** The Automation or Workflow that made a result, by the name its Run has everywhere. Null when none did or it can't be named. */
export function useReturnedRunName(returned: Pick<ArtifactReturnedV1, 'by'> | null | undefined): string | null {
    const name = resolveWorkflowRunDisplayName(useWorkflowRun(runIdOf(returned))?.metadata);
    return name.kind === 'name' ? name.value : null;
}
