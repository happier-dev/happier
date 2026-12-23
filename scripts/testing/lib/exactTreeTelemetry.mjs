import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';

const focusedRoute = 'routed-focused';
const auditStackDir = env => env.HAPPIER_EXEC_CONFIG_PATH ? dirname(env.HAPPIER_EXEC_CONFIG_PATH) : undefined;
export const exactMonotonicMs = () => Number(process.hrtime.bigint() / 1_000_000n);

// The scoped worker's native exit status rides the existing broker settlement.
// Generic nonzero exits from older runners carry no assertion classification.
const focusedWorkerResults = [
  { status: 0, verdict: 'green' },
  { status: 80, verdict: 'setup-failure', code: 'exact-tree-test-setup-failed' },
  { status: 81, verdict: 'assertion-failure', code: 'exact-tree-test-assertion-failure' },
  { status: 82, verdict: 'not-run', code: 'exact-tree-test-not-run' },
  { status: 83, verdict: 'unrelated-failure', code: 'exact-tree-test-unrelated-failure' },
];

export function readFocusedWorkerResult(status) {
  return focusedWorkerResults.find(result => result.status === status);
}

export function focusedWorkerFailureStatus(error) {
  return focusedWorkerResults.find(result => result.code && result.code === error?.code)?.status ?? 80;
}

export function exactRouteFields({ route, arrivedAt }) {
  return route ? ` route=${route} arrivedAt=${arrivedAt}` : '';
}

export async function recordFocusedExactEvent(context, phase, fields, after) {
  if (!context.auditStackDir) return;
  const { auditStackDir, arrivedAt, submittedAt, submittedTick } = context;
  // Use elapsed time to join cohort rows even when the audit's receipt clock jumps.
  const elapsedMs = Math.max(0, submittedAt - arrivedAt) + exactMonotonicMs() - submittedTick;
  const timestamp = Date.now();
  try {
    if (after) await after;
    const { appendExecutionProvenance } = await import('../../../apps/stack/scripts/utils/dev_targets/execution_provenance.mjs');
    await appendExecutionProvenance(auditStackDir, { ...fields, route: context.route, phase, timestamp, elapsedMs,
      executionId: context.id, arrivedAt, className: context.request?.resourceClass ?? context.resourceClass });
  } catch (error) {
    const code = /^[a-z0-9_-]+$/iu.test(error?.code ?? '') ? error.code : 'append-failed';
    console.error(`[exact-tree] request=${context.id} audit=${phase} error=${code}`);
  }
}

export async function writeExactSettlement(context, result,
  { emit = console.log, diagnostic = '', stage } = {}) {
  const { id, request, submittedAt, submittedTick, route, arrivedAt } = context;
  const resourceClass = request?.resourceClass ?? context.resourceClass;
  const settledAt = Date.now();
  const durationMs = submittedTick === undefined ? settledAt - submittedAt : exactMonotonicMs() - submittedTick;
  const resource = resourceClass ? ` class=${resourceClass}` : '';
  emit(`[exact-tree] request=${id}${resource} result=${result} settledAt=${settledAt} durationMs=${durationMs}`
    + exactRouteFields({ route, arrivedAt }) + (stage ? ` stage=${stage}` : '') + diagnostic);
  if (route) await recordFocusedExactEvent(context, 'terminal', { result: String(result), stage, durationMs });
}

export async function reportExactPreflight(context, run, signal) {
  try {
    signal?.throwIfAborted();
    return await run();
  }
  catch (error) {
    const code = /^[a-z0-9_-]+$/iu.test(error?.code ?? '') ? error.code : 'preflight-failed';
    await writeExactSettlement(context, signal?.aborted ? 'cancelled' : code, { emit: console.error, stage: 'preflight' });
    throw error;
  }
}

export async function reportFocusedWorktreeCapture(resourceClass, capture, signal) {
  const { admissionArrival } = await import('../../../apps/stack/scripts/utils/proc/admission_client.mjs');
  const context = { id: randomUUID(), route: focusedRoute, resourceClass, arrivedAt: admissionArrival(process.env),
    auditStackDir: auditStackDir(process.env), submittedAt: Date.now(), submittedTick: exactMonotonicMs() };
  console.error(`[exact-tree] arrival request=${context.id} class=${resourceClass}${exactRouteFields(context)}`);
  await recordFocusedExactEvent(context, 'arrival');
  const captured = await reportExactPreflight(context, capture, signal);
  return { context, captured };
}
