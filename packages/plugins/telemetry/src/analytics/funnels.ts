import { PluginError } from '@happier-dev/plugin-sdk';
import { hasUniqueDeploymentTelemetryFunnelIdsV1, resolveDeploymentTelemetryFunnelsV1 } from '@happier-dev/plugin-sdk/database';
import type { ProtocolSchemaInput } from '@happier-dev/plugin-sdk/protocol';
import type { AnalyticsFunnelDefinitionV1, TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/database-protocol';
import type { AnalyticsStore } from './types.js';
import type { VersionComparisonQuery } from './versionComparison.js';

type Funnel = ReturnType<typeof resolveDeploymentTelemetryFunnelsV1>[number];
type FunnelWrite = ProtocolSchemaInput<typeof TELEMETRY_ANALYTICS_SCHEMAS_V1.funnelSet.input>;
type FunnelEdit = Pick<FunnelWrite, 'steps' | 'name' | 'delete'> & { funnelId: string };

export function resolveFunnelPatch(
    { expectedRevision, funnelId, steps: suppliedSteps, name, delete: remove, funnels: suppliedFunnels }:
        Omit<FunnelWrite, 'serverId' | 'environmentId'>,
    definition: AnalyticsFunnelDefinitionV1 | null,
) {
    const funnels = suppliedFunnels ?? (funnelId ? editFunnelList(definition, { funnelId, steps: suppliedSteps, name, delete: remove }) : undefined);
    if (funnels && !hasUniqueDeploymentTelemetryFunnelIdsV1(funnels)) {
        throw new PluginError({ code: 'duplicate_funnel_id' });
    }
    const steps = funnels?.[0]?.steps ?? suppliedSteps;
    if (!steps) throw new PluginError({ code: 'funnel_steps_required' });
    return { expectedRevision, steps, ...(funnels ? { funnels } : {}) };
}

export function selectFunnel(funnels: readonly Funnel[], funnelId?: string): Funnel | undefined {
    return funnelId === undefined ? funnels[0] : funnels.find(funnel => funnel.id === funnelId);
}

type FunnelSteps = Funnel['steps'];

function findWayToGoal(steps: FunnelSteps, goalEvent: string | undefined) {
    const end = steps.findIndex(step => step.event === goalEvent);
    return end === -1 ? null : { steps, end };
}

export function selectVersionWayFunnel(definition: AnalyticsFunnelDefinitionV1 | null, goalEvent: string | undefined) {
    for (const { steps } of resolveDeploymentTelemetryFunnelsV1(definition)) {
        const way = findWayToGoal(steps, goalEvent);
        if (way) return way;
    }
    return null;
}

export function readVersionAnalytics(store: Pick<AnalyticsStore, 'queryVersionComparison' | 'queryVersionBreakdown' | 'queryVersionWay'>,
    input: VersionComparisonQuery, definition: AnalyticsFunnelDefinitionV1 | null, openedSteps?: FunnelSteps | null) {
    if (!input.detail) return store.queryVersionComparison(input);
    if (input.detail.kind === 'breakdown') return store.queryVersionBreakdown({ ...input, ...input.detail });
    const goalEvent = input.goal.step?.event;
    const way = openedSteps === undefined ? selectVersionWayFunnel(definition, goalEvent)
        : openedSteps && findWayToGoal(openedSteps, goalEvent);
    if (way) return store.queryVersionWay({ ...input, steps: way.steps.slice(0, way.end + 1) });
    return Promise.resolve({ kind: 'way' as const, status: 'no-funnel' as const });
}

type MeasuredStep = Pick<Awaited<ReturnType<AnalyticsStore['queryFunnel']>>['steps'][number], 'actors' | 'conversionFromStart'>;

export function funnelConversionRate(
    steps: readonly MeasuredStep[] | undefined,
    step = steps?.at(-1),
): number | null {
    return steps?.[0]?.actors ? step?.conversionFromStart ?? null : null;
}

export async function readAnalyticsFunnel(
    store: Pick<AnalyticsStore, 'queryFunnel'>,
    { comparisonBucketMs, ...input }: Parameters<AnalyticsStore['queryFunnel']>[0] & { comparisonBucketMs?: number },
) {
    if (input.rollingWindowDays !== undefined) {
        return store.queryFunnel({ ...input, bucketMs: input.bucketMs ?? comparisonBucketMs });
    }
    if (comparisonBucketMs === undefined) return store.queryFunnel(input);
    const previousWindow = { ...input, since: input.since - (input.until - input.since), until: input.since };
    const [current, previous, trend, previousTrend] = await Promise.all([
        store.queryFunnel(input),
        store.queryFunnel(previousWindow),
        store.queryFunnel({ ...input, bucketMs: comparisonBucketMs }),
        store.queryFunnel({ ...previousWindow, bucketMs: comparisonBucketMs }),
    ]);
    return {
        ...current,
        previousConversionFromStart: funnelConversionRate(previous.steps),
        conversionBuckets: trend.conversionBuckets ?? [],
        previousConversionBuckets: previousTrend.conversionBuckets ?? [],
        previousStepConversions: previous.steps.map(step => funnelConversionRate(previous.steps, step)),
    };
}

export function editFunnelList(definition: AnalyticsFunnelDefinitionV1 | null, edit: FunnelEdit): Funnel[] {
    const funnels = resolveDeploymentTelemetryFunnelsV1(definition);
    const current = selectFunnel(funnels, edit.funnelId);
    if (edit.delete) {
        if (!current) throw new PluginError({ code: 'funnel_not_found' });
        if (funnels.length === 1) throw new PluginError({ code: 'last_funnel_required' });
        return funnels.filter(funnel => funnel !== current);
    }

    const steps = edit.steps ?? current?.steps;
    if (!steps) throw new PluginError({ code: 'funnel_steps_required' });
    const updated = { id: edit.funnelId, name: edit.name ?? current?.name ?? edit.funnelId, steps };
    return current ? funnels.map(funnel => funnel === current ? updated : funnel) : [...funnels, updated];
}
