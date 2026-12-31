import type { WorkflowRunUpdateNotificationV1 } from '@happier-dev/protocol/activity/webhookPayload';
import { WorkflowInvocationRecordIdSchema, WorkflowRunIdV1Schema } from '@happier-dev/protocol/workflows/workflowIdsV1';
import { WorkflowDecimalV1Schema, type WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { createWorkflowInvocationRoute, createWorkflowRunRoute, resolveWorkflowRunOccurrenceTarget, WORKFLOWS_ROUTE, type WorkflowRunRouteTarget } from '@happier-dev/protocol/workflows/workflowRunRouteV1';
export { createWorkflowInvocationRoute, createWorkflowRunRoute, resolveWorkflowRunOccurrenceTarget, WORKFLOWS_ROUTE, type WorkflowRunRouteTarget };

function routeParam(value: unknown): string | null {
    const first = Array.isArray(value) ? value[0] : value;
    return typeof first === 'string' && first.length > 0 ? first : null;
}

/** Select the reader from the declared route identity, never from a failed read. */
export function readWorkflowRunTarget(params: Readonly<Record<string, unknown>>): WorkflowRunRouteTarget | null {
    const runId = readWorkflowRunId(routeParam(params.runId));
    if (!runId) return null;
    const target = routeParam(params.target);
    if (target === 'occurrence') {
        const automationId = routeParam(params.automationId);
        return automationId && automationId === automationId.trim() ? { kind: 'occurrence', automationId, runId } : null;
    }
    return (params.target === undefined || target === 'managed') && params.automationId === undefined
        ? { kind: 'managed', runId } : null;
}

export function createWorkflowFailedStepEditRoute(target: Extract<WorkflowRunRouteTarget, { kind: 'occurrence' }>, serverId: string): `/workflows/runs/${string}` {
    return `${createWorkflowRunRoute(target, serverId)}&editFailedStep=1`;
}

export function createWorkflowRunUpdateRoute(
    target: Pick<WorkflowRunUpdateNotificationV1, 'runId' | 'review'> & Partial<Pick<WorkflowRunUpdateNotificationV1, 'updateKind'>>,
    serverId?: string | null,
): ReturnType<typeof createWorkflowRunRoute> {
    if (target.review) return createWorkflowInvocationRoute(target.runId, target.review.invocationId, serverId, target.review.attempt);
    const route = createWorkflowRunRoute(target.runId, serverId);
    return target.updateKind === 'review_required'
        ? `${route}${route.includes('?') ? '&' : '?'}review=overview`
        : route;
}

export function createWorkflowRunAgainRoute(runId: string, serverId: string): ReturnType<typeof createWorkflowRunRoute> {
    return `${createWorkflowRunRoute(runId, serverId)}&runAgain=1`;
}

/** The Workflow editor on a Run that is going on; a Run's own reader never opens there. */
export function createWorkflowRunStepsRoute(runId: string, serverId?: string | null): ReturnType<typeof createWorkflowRunRoute> {
    const route = createWorkflowRunRoute(runId, serverId);
    return `${route}${route.includes('?') ? '&' : '?'}changeSteps=1`;
}

export function readWorkflowRunStepsIntent(params: Readonly<Record<string, unknown>>): boolean {
    return routeParam(params.changeSteps) === '1';
}

export function readWorkflowRunAgainIntent(params: Readonly<Record<string, unknown>>): boolean {
    return routeParam(params.runAgain) === '1';
}

export function readWorkflowReviewOverviewIntent(params: Readonly<Record<string, unknown>>): boolean {
    const review = routeParam(params.review);
    return review === 'overview' || review === '1';
}

export function readWorkflowFailedStepEditIntent(params: Readonly<Record<string, unknown>>): boolean {
    return routeParam(params.editFailedStep) === '1';
}

export function createWorkflowRunListRowRoute(row: Readonly<{
    id: string;
    summary: Pick<WorkflowRunSummaryV1, 'origin' | 'ownerAccountId'> | null;
    automation: Readonly<{ automationId: string }> | null;
}>, serverId: string | null | undefined, viewerAccountId: string | null | undefined): ReturnType<typeof createWorkflowRunRoute> {
    const target = row.summary
        ? resolveWorkflowRunOccurrenceTarget(row.id, row.summary, viewerAccountId)
        : row.automation && { kind: 'occurrence' as const, automationId: row.automation.automationId, runId: row.id };
    return createWorkflowRunRoute(target ?? row.id, serverId);
}

/**
 * The Run (and invocation) one of this owner's own route strings addresses, or `null` for anything
 * else. A host that shows a Run inside a pane reads its navigation back through this, so opening a
 * step stays in the pane while every other destination leaves it.
 */
export function readWorkflowRunRouteTarget(href: unknown): Readonly<{ runId: string; invocationId: string | null }> | null {
    if (typeof href !== 'string') return null;
    const [path, query = ''] = href.split('?', 2);
    const prefix = `${WORKFLOWS_ROUTE}/runs/`;
    if (!path?.startsWith(prefix)) return null;
    const segment = path.slice(prefix.length);
    if (segment.length === 0 || segment.includes('/')) return null;
    let runId: string;
    try { runId = decodeURIComponent(segment); } catch { return null; }
    const search = new URLSearchParams(query);
    const target = readWorkflowRunTarget({ runId, ...(search.has('target') ? { target: search.get('target') } : {}),
        ...(search.has('automationId') ? { automationId: search.get('automationId') } : {}) });
    // An invocation link in the managed Run peek must not replace its body with a different reader.
    if (target?.kind !== 'managed' || search.has('changeSteps')) return null;
    const invocationId = search.get('invocationId');
    return { runId, invocationId: invocationId && invocationId.length > 0 ? invocationId : null };
}

/** The exact saved workflow's editor route (also the link a document share sheet copies). */
export function createWorkflowDefinitionRoute(definitionId: string, serverId?: string | null): `/workflows/${string}` {
    const route: `/workflows/${string}` = `${WORKFLOWS_ROUTE}/${encodeURIComponent(definitionId)}`;
    return serverId ? `${route}?serverId=${encodeURIComponent(serverId)}` : route;
}

/**
 * The exact managed Run an admission receipt declared, or `null`.
 *
 * `null` is the legacy one-shot Automation answer: the server said nothing
 * about a managed workflow, so there is no managed Run to open and the caller
 * keeps its existing acknowledgement behaviour. The correspondence is never
 * inferred from a recipe shape, and the id still goes through the canonical
 * identity schema so a malformed receipt cannot become navigation.
 */
export function createAdmittedWorkflowRunRoute(
    workflowRun: Readonly<{ recipeKind: 'workflow-v2'; workflowRunId: string }> | undefined,
    serverId?: string | null,
): ReturnType<typeof createWorkflowRunRoute> | null {
    if (workflowRun === undefined) return null;
    const runId = readWorkflowRunId(workflowRun.workflowRunId);
    return runId === null ? null : createWorkflowRunRoute(runId, serverId);
}

/**
 * Link an attached or detached leaf to the existing machine Run inspector.
 *
 * The inspector can identify a daemon Run only from the complete Home +
 * Machine + Run tuple. Callers omit the link when any opaque identity is not
 * exact instead of opening a broader collection that looks like the target.
 */
export function createMachineExecutionRunRoute(serverId: string, machineId: string, runId: string): `/runs?${string}` | null {
    if (!serverId || serverId !== serverId.trim()) return null;
    if (!machineId || machineId !== machineId.trim()) return null;
    if (!runId || runId !== runId.trim()) return null;
    return `/runs?serverId=${encodeURIComponent(serverId)}&machineId=${encodeURIComponent(machineId)}&runId=${encodeURIComponent(runId)}`;
}

/**
 * Validate a Run id supplied by an untrusted payload through the canonical
 * Protocol identity schema. A notification carries an id, never a route: an
 * arbitrary caller-supplied URL must not become navigation.
 */
export function readWorkflowRunId(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    if (value !== value.trim()) return null;
    const parsed = WorkflowRunIdV1Schema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

/** An invocation link can omit the attempt. An invalid supplied attempt makes the address invalid. */
export function readWorkflowInvocationAttempt(value: unknown): string | null | undefined {
    if (value === undefined) return undefined;
    return WorkflowDecimalV1Schema.safeParse(routeParam(value)).data ?? null;
}

export function readWorkflowInvocationId(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    if (value !== value.trim()) return null;
    const parsed = WorkflowInvocationRecordIdSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
}
