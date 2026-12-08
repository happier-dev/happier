import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import type { HttpRequestRecordingProxy, RecordedHttpProxyRequest } from './httpRequestRecordingProxy';

export const p03WorkflowStoragePath = WORKFLOW_RUN_STORAGE_HTTP_PATH;

function workflowOperation(request: RecordedHttpProxyRequest, runId: string) {
  if (request.path !== p03WorkflowStoragePath || !request.body?.complete || request.body.truncated) return null;
  const body: unknown = JSON.parse(request.body.text);
  if (!body || typeof body !== 'object' || !('runId' in body) || body.runId !== runId
    || !('operation' in body) || typeof body.operation !== 'string') return null;
  const state = 'state' in body && body.state === 'running' ? 'running' : undefined;
  const prepareAdmission = 'prepareAdmission' in body;
  return { operation: body.operation, state, prepareAdmission };
}

function routeFamily(path: string): string {
  const segments = path.split('?')[0].split('/').slice(1);
  if (segments[1] === 'deployments') {
    if (segments[2] === 'environments' && segments[3]) segments[3] = ':environment';
    if (segments[4] === 'deployments' && segments[5]) segments[5] = ':receipt';
    return segments.slice(0, 7).join('/');
  }
  if (segments[1] === 'automations' && segments[2] === 'runs') return segments.slice(0, 4).join('/');
  return segments.slice(0, 2).join('/');
}

export function reportP03HomeJourney(proxy: HttpRequestRecordingProxy | undefined, phase: string,
  startedAt: number, workflowRunId?: string): void {
  if (process.env.HAPPIER_P03_JOURNEY_COST !== '1' || !proxy) return;
  const finishedAt = Date.now();
  const requests = proxy.entries().filter(request => !request.upgraded && request.startedAtMs >= startedAt
    && request.startedAtMs < finishedAt && request.endedAtMs !== null && request.endedAtMs <= finishedAt);
  const routes: Record<string, number> = {};
  const workflow = [];
  for (const request of requests) {
    const route = request.method + ' ' + routeFamily(request.path);
    routes[route] = (routes[route] ?? 0) + 1;
    const operation = workflowRunId ? workflowOperation(request, workflowRunId) : null;
    if (operation) workflow.push({ ...operation, startedMs: request.startedAtMs - startedAt,
      endedMs: request.endedAtMs! - startedAt, status: request.statusCode });
  }
  console.log('P03_HOME_JOURNEY_COST ' + JSON.stringify({ phase, wallMs: finishedAt - startedAt,
    homeHttp: requests.length, responseWireBytes: requests.reduce((total, request) => total + request.responseBodyWireBytes, 0),
    routes, workflow }));
}
