import { createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';

/** The page of an experiment, open at one of its tries. */
export function createExperimentRoute(runId: string, serverId: string | undefined, tryId?: string): string {
    const route = createWorkflowRunRoute(runId, serverId);
    return tryId === undefined ? route : `${route}${route.includes('?') ? '&' : '?'}try=${encodeURIComponent(tryId)}`;
}
