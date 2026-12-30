import type { WorkflowRunSummaryV1 } from './workflowProgressV1.js';

export const WORKFLOWS_ROUTE = '/workflows';

export type WorkflowRunRouteTarget = Readonly<
  | { kind: 'managed'; runId: string }
  | { kind: 'occurrence'; automationId: string; runId: string }
>;

export function appendWorkflowRunHome(route: `/workflows/runs/${string}`, serverId?: string | null): `/workflows/runs/${string}` {
  if (!serverId) return route;
  return `${route}${route.includes('?') ? '&' : '?'}serverId=${encodeURIComponent(serverId)}`;
}

export function createWorkflowRunRoute(target: string | WorkflowRunRouteTarget, serverId?: string | null): `/workflows/runs/${string}` {
  const runId = typeof target === 'string' ? target : target.runId;
  const route: `/workflows/runs/${string}` = `${WORKFLOWS_ROUTE}/runs/${encodeURIComponent(runId)}`;
  return appendWorkflowRunHome(typeof target !== 'string' && target.kind === 'occurrence'
    ? `${route}?target=occurrence&automationId=${encodeURIComponent(target.automationId)}` : route, serverId);
}

/** Address one exact invocation while retaining the Run as the route owner. */
export function createWorkflowInvocationRoute(
  target: string | WorkflowRunRouteTarget, invocationId: string, serverId?: string | null, invocationAttempt?: string,
): `/workflows/runs/${string}` {
  const route = createWorkflowRunRoute(target);
  const attemptQuery = invocationAttempt === undefined ? '' : `&invocationAttempt=${encodeURIComponent(invocationAttempt)}`;
  return appendWorkflowRunHome(`${route}${route.includes('?') ? '&' : '?'}invocationId=${encodeURIComponent(invocationId)}${attemptQuery}`, serverId);
}

/** An Automation occurrence uses the owner-scoped reader. Shared Runs use the managed reader. */
export function resolveWorkflowRunOccurrenceTarget(
  runId: string,
  run: Readonly<{
    origin: Readonly<{ kind: 'automation'; automationId: string } | { kind: Exclude<WorkflowRunSummaryV1['origin']['kind'], 'automation'> }>;
    ownerAccountId: string;
  }>,
  viewerAccountId: string | null | undefined,
): Extract<WorkflowRunRouteTarget, { kind: 'occurrence' }> | null {
  return run.origin.kind === 'automation' && run.ownerAccountId === viewerAccountId
    ? { kind: 'occurrence', automationId: run.origin.automationId, runId }
    : null;
}
