import React from 'react';

import { useDestinationParams } from '@/components/appShell/workspace/DestinationInstanceHost';
import { WorkflowsGate } from '@/components/workflows/gating/WorkflowsGate';
import { WorkflowRunScreen } from '@/components/workflows/screens/WorkflowRunScreen';
import { readWorkflowRunStepsIntent } from '@/sync/domains/workflows/workflowRunRoute';

const WorkflowRunStepsEditorRoute = React.lazy(async () => ({
    default: (await import('@/components/workflows/screens/WorkflowRunStepsEditor')).WorkflowRunStepsEditorRoute,
}));

/**
 * The exact typed Run route: `/workflows/runs/<runId>`.
 *
 * This is the destination a `workflow_run_update` notification tap, a list row
 * and an agent result all address. The declared target selects the managed or
 * occurrence reader before I/O; the optional Home qualifier scopes either one.
 */
export function WorkflowRunDetailRoute() {
    const changesSteps = readWorkflowRunStepsIntent(useDestinationParams<{ changeSteps?: string | string[] }>());
    return (
        <WorkflowsGate surface="run">
            {(workflowsEnabled) => workflowsEnabled && changesSteps
                ? <React.Suspense fallback={null}><WorkflowRunStepsEditorRoute /></React.Suspense>
                : <WorkflowRunScreen workflowsEnabled={workflowsEnabled} />}
        </WorkflowsGate>
    );
}
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
export { WorkflowRunDetailRoute as WorkspaceRouteBody };
export default function RouteEntry() { return <WorkspaceRouteEntry Body={WorkflowRunDetailRoute} />; }
