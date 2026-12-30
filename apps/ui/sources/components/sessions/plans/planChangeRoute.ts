import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';

/** Which offered plan a change comes from, in the words its saved job keeps. */
export type PlanChangeSource = Readonly<{ kind: 'plan_run' | 'native_exit_plan'; id: string }>;

/** A plan's own request still owns the answer. Its first request owns the saved Tasks. */
export function nativePlanTaskSource(request: Readonly<{ id: string; revisesPlanRequestId?: string }>): PlanChangeSource {
    return { kind: 'native_exit_plan', id: request.revisesPlanRequestId ?? request.id };
}

/** The page that says what a plan's new version does to its saved job. */
export function buildPlanChangeRoute(input: Readonly<{ sessionId: string; serverId?: string | null; source: PlanChangeSource }>): string {
    return buildScopedSessionRouteHref({ sessionId: input.sessionId, serverId: input.serverId, suffix: '/plan-change',
        query: { from: input.source.kind, plan: input.source.id } });
}

export function readPlanChangeSource(params: Readonly<{ from?: string | string[]; plan?: string | string[] }>): PlanChangeSource | null {
    const { from: kind, plan: id } = params;
    return (kind === 'plan_run' || kind === 'native_exit_plan') && typeof id === 'string' && id ? { kind, id } : null;
}
