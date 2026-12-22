import { randomUUID } from 'node:crypto';

const focusedRoute = 'routed-focused';

export function exactRouteFields({ route, arrivedAt }) {
  return route ? ` route=${route} arrivedAt=${arrivedAt}` : '';
}

export function writeExactSettlement(context, result,
  { emit = console.log, diagnostic = '', stage } = {}) {
  const { id, request, submittedAt, submittedTick, route, arrivedAt } = context;
  const resourceClass = request?.resourceClass ?? context.resourceClass;
  const settledAt = Date.now();
  const durationMs = submittedTick === undefined ? settledAt - submittedAt : Math.round(performance.now() - submittedTick);
  const resource = resourceClass ? ` class=${resourceClass}` : '';
  emit(`[exact-tree] request=${id}${resource} result=${result} settledAt=${settledAt} durationMs=${durationMs}`
    + exactRouteFields({ route, arrivedAt }) + (stage ? ` stage=${stage}` : '') + diagnostic);
}

export async function reportExactPreflight(context, run, signal) {
  try {
    signal?.throwIfAborted();
    return await run();
  }
  catch (error) {
    const code = /^[a-z0-9_-]+$/iu.test(error?.code ?? '') ? error.code : 'preflight-failed';
    writeExactSettlement(context, signal?.aborted ? 'cancelled' : code, { emit: console.error, stage: 'preflight' });
    throw error;
  }
}

export async function reportFocusedWorktreeCapture(resourceClass, capture, signal) {
  const { admissionArrival } = await import('../../../apps/stack/scripts/utils/proc/admission_client.mjs');
  const context = { id: randomUUID(), route: focusedRoute, resourceClass, arrivedAt: admissionArrival(process.env),
    submittedAt: Date.now(), submittedTick: performance.now() };
  console.error(`[exact-tree] arrival request=${context.id} class=${resourceClass}${exactRouteFields(context)}`);
  const captured = await reportExactPreflight(context, capture, signal);
  return { context, captured };
}
