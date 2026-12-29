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
