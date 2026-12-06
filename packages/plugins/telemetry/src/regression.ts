import { PluginError, type HealthCheckResultV1, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginActionDefinition, PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import { withActionFailureDiagnostic } from '@happier-dev/plugin-sdk/errors';
import { areDeploymentSourceLabelsEqualV1, projectNativeJsonValueForTransport, type ProtocolSchemaOutput } from '@happier-dev/plugin-sdk/protocol';
import { TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1, TELEMETRY_REGRESSIONS_SCHEDULE_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { compareDatabaseEvidenceWindowsV1 } from '@happier-dev/databases/stats-comparisons';
import { databaseActionLocalIdV1, databaseActionMetadata } from '@happier-dev/plugin-sdk/actions';
import type { AnalyticsStore, AnalyticsWindow } from './analytics/types.js';
import { resolveDeploymentTelemetryFunnelsV1 } from '@happier-dev/plugin-sdk/database';
import { selectFunnel } from './analytics/funnels.js';
import { telemetryPartition } from './telemetry/assignments.js';
import { localCaptureBackground } from './background.js';
import { evaluateKeyFlowWindow, keyFlowCapabilityDisabledReason, readKeyFlowWindows } from './health.js';
import { regressionCompareInputSchema, regressionCompareResultSchema, regressionScheduleInputSchema,
    regressionScheduleResultSchema } from './regressionSchemas.js';

type Receipt = Extract<PluginActionResultById['deployments.receipts.list'], { ok: true }>['items'][number];
type SettledReceipt = Pick<Receipt, 'id'> & { settledAtMs: number };
type EnvironmentAddress = { serverId: string; environmentId: string };

function metadata(id: typeof TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1 | typeof TELEMETRY_REGRESSIONS_SCHEDULE_ACTION_ID_V1) {
    const declaration = databaseActionMetadata[id];
    return { ...declaration, scopes: ['global', 'machine'] as const, surfaces: ['ui', 'cli', 'agent', 'mcp', 'plugin'] as const,
        execution: { target: 'daemon' as const } };
}

/** History is read at firing. Receipt ids are display evidence, never metric cohort identities. */
async function* successfulDeployments(context: PluginInvocationContext, input: EnvironmentAddress): AsyncGenerator<SettledReceipt, void> {
    let cursor: string | undefined;
    do {
        const result = await context.services.actions.execute('deployments.receipts.list', { ...input, state: 'succeeded', orderBy: 'settledAt',
            ...(cursor ? { cursor } : {}) }, { signal: context.signal });
        if (!('ok' in result) || !result.ok) throw withActionFailureDiagnostic(new PluginError({
            code: 'ok' in result ? result.error : 'approval_required',
        }), { phase: 'telemetry.regressions.history', causeKind: 'native_failure', error: result });
        for (const item of result.items) {
            if (item.operation !== 'teardown' && item.settledAtMs !== undefined) yield { id: item.id, settledAtMs: item.settledAtMs };
        }
        cursor = result.nextCursor ?? undefined;
    } while (cursor);
}

async function readDeploymentSourceLabel(context: PluginInvocationContext, address: EnvironmentAddress, deploymentId: string) {
    const result = await context.services.actions.execute('deployments.receipts.get', { ...address, deploymentId,
        projection: 'investigation' }, { signal: context.signal });
    if (!('ok' in result) || !result.ok) throw withActionFailureDiagnostic(new PluginError({
        code: 'ok' in result ? result.error : 'approval_required',
    }), { phase: 'telemetry.regressions.receipt', causeKind: 'native_failure', error: result });
    return result.investigation?.sourceLabel;
}

type ComparisonInput = ProtocolSchemaOutput<typeof regressionCompareInputSchema>;
type AnalyticsMeasure = 'events' | 'funnelConversion' | 'product';
function isAnalyticsComparison(input: ComparisonInput): input is Extract<ComparisonInput, { measure: { kind: AnalyticsMeasure } }> {
    return input.measure.kind === 'events' || input.measure.kind === 'funnelConversion' || input.measure.kind === 'product';
}

async function readProductWindows(store: AnalyticsStore, context: PluginInvocationContext, input: EnvironmentAddress & { serviceName?: string },
    kind: Exclude<AnalyticsMeasure, 'product'>, funnel: ReturnType<typeof selectFunnel>,
    windows: readonly [Pick<AnalyticsWindow, 'since' | 'until'>, Pick<AnalyticsWindow, 'since' | 'until'>]) {
    const { environmentId, serviceName } = input;
    const partition = telemetryPartition(environmentId);

    async function read(window: typeof windows[number]) {
        const scope = { ...window, partition, serviceName };
        let value: number | undefined;
        let reason: string | undefined;
        if (kind === 'events') {
            const result = await store.queryTrend({ ...scope, bucketMs: window.until - window.since });
            value = result.totalEvents;
            if (value === 0) reason = 'observation_window_empty';
        } else if (funnel) {
            const { steps } = await store.queryFunnel({ ...scope, steps: funnel.steps });
            if (steps[0]?.actors) value = steps.at(-1)?.conversionFromStart;
            else reason = 'observation_window_empty';
        } else {
            reason = 'funnel_definition_required';
        }
        const measurements = {
            measure: kind, unit: kind === 'events' ? '{event}' : '1', basis: 'product_events' as const,
            ...(value === undefined ? {} : { value }), producers: serviceName ? [{ serviceName }] : [], window,
            completeness: reason ? 'unknown' as const : 'complete' as const, reasons: reason ? [reason] : [],
        };
        const evidence = { status: reason ? 'unknown' : 'up', observedAt: context.invokedAtMs, measurements,
            evidence: { v: 1, items: [{ source: { kind: 'entry', label: 'Product analytics' },
                author: { kind: 'process' }, text: reason ?? String(value) }] },
        } satisfies HealthCheckResultV1;
        return { measurements, evidence };
    }
    return await Promise.all([read(windows[0]), read(windows[1])]);
}

function compareWindows(
    basis: { liveDeploymentId: string; previousDeploymentId: string },
    [before, after]: readonly { measurements: NonNullable<HealthCheckResultV1['measurements']>; evidence: HealthCheckResultV1 }[],
) {
    const comparison = compareDatabaseEvidenceWindowsV1(before!.measurements, after!.measurements);
    const evidence = { ...basis, before: before!.evidence, after: after!.evidence };
    return comparison.status === 'comparable'
        ? { ...evidence, status: comparison.status, change: comparison.change, changePercent: comparison.changePercent }
        : { ...evidence, ...comparison };
}

export const telemetryRegressionActions = {
    [databaseActionLocalIdV1(TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1)]: {
        ...metadata(TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1), inputSchema: regressionCompareInputSchema,
        resultSchema: regressionCompareResultSchema,
        async run(value: unknown, context: PluginInvocationContext) {
            // The registered Action has already admitted the operand against inputSchema.
            const input = value as ProtocolSchemaOutput<typeof regressionCompareInputSchema>;
            const admit = context.services.deploymentDatabases?.admitTelemetryRead;
            if (!admit) throw new PluginError({ code: 'deployment_target_role_unavailable' });
            const admitted = await admit({ serverId: input.serverId, environmentId: input.environmentId });
            const inconclusive = (reason: string) => ({ status: 'inconclusive' as const, reasons: [reason] });
            const product = isAnalyticsComparison(input);
            const analytics = product ? await admitted.readProductAnalytics?.() : undefined;
            const disabled = product ? (analytics?.eventsEnabled ?? admitted.capabilities.events) === true ? undefined : 'events_disabled'
                : keyFlowCapabilityDisabledReason(input.measure, admitted.capabilities);
            if (disabled) return inconclusive(disabled);
            const runtime = localCaptureBackground.readRuntime();
            if (!product && !runtime) return inconclusive('collector_unavailable');
            const address = { serverId: input.serverId, environmentId: input.environmentId };
            const history = successfulDeployments(context, address);
            const first = await history.next();
            if (first.done) return inconclusive('previous_deployment_required');
            const live = first.value;
            let source: Awaited<ReturnType<typeof readDeploymentSourceLabel>>;
            let boundary = live.settledAtMs;
            let previous: SettledReceipt | undefined;
            // A repeat Receipt keeps the previous start of this release. Stop at the first different release.
            for await (const receipt of history) {
                if (receipt.settledAtMs >= live.settledAtMs) continue;
                let label: typeof source;
                if (source) {
                    label = await readDeploymentSourceLabel(context, address, receipt.id);
                } else {
                    const [liveSource, olderSource] = await Promise.allSettled([
                        readDeploymentSourceLabel(context, address, live.id),
                        readDeploymentSourceLabel(context, address, receipt.id),
                    ]);
                    if (liveSource.status === 'rejected') throw liveSource.reason;
                    source = liveSource.value;
                    if (!source) return inconclusive('deployment_source_unavailable');
                    if (olderSource.status === 'rejected') throw olderSource.reason;
                    label = olderSource.value;
                }
                const sameRelease = areDeploymentSourceLabelsEqualV1(source, label);
                if (sameRelease === null) return inconclusive('deployment_source_unavailable');
                if (!sameRelease) {
                    previous = receipt;
                    break;
                }
                boundary = receipt.settledAtMs;
            }
            if (!previous) return inconclusive('previous_deployment_required');
            const duration = Math.min(input.windowMs, context.invokedAtMs - boundary);
            const basis = { liveDeploymentId: live.id, previousDeploymentId: previous.id };
            if (duration <= 0) return { ...basis, ...inconclusive('observation_window_empty') };
            if (boundary - duration < previous.settledAtMs) return { ...basis, ...inconclusive('previous_window_incomplete') };
            const windows = [
                { since: boundary - duration, until: boundary },
                { since: context.invokedAtMs - duration, until: context.invokedAtMs },
            ] as const;
            let result: ProtocolSchemaOutput<typeof regressionCompareResultSchema>;
            if (product) {
                if (input.measure.kind !== 'events' && !analytics) {
                    throw new PluginError({ code: 'deployment_target_role_unavailable' });
                }
                const store = localCaptureBackground.analyticsStore(context);
                const funnelId = 'funnelId' in input ? input.funnelId : undefined;
                const funnel = input.measure.kind === 'events'
                    ? undefined
                    : selectFunnel(resolveDeploymentTelemetryFunnelsV1(analytics?.funnel), funnelId);
                const readProduct = (kind: Exclude<AnalyticsMeasure, 'product'>) =>
                    kind === 'funnelConversion' && funnelId !== undefined && !funnel
                        ? Promise.resolve({ ...basis, ...inconclusive('funnel_not_found') })
                        : readProductWindows(store, context, input, kind, funnel, windows).then(read => compareWindows(basis, read));
                result = await (input.measure.kind === 'product'
                    ? Promise.all([readProduct('events'), readProduct('funnelConversion')])
                        .then(([events, funnelConversion]) => ({ ...events, funnelConversion }))
                    : readProduct(input.measure.kind));
            } else {
                const read = await readKeyFlowWindows(runtime!, windows.map(window => ({
                    ...window, environmentId: input.environmentId, serviceName: input.serviceName, measure: input.measure,
                })), context);
                result = compareWindows(basis, read.map(window => ({
                    measurements: window.measurements,
                    evidence: evaluateKeyFlowWindow(window, undefined, context.invokedAtMs, admitted.collectorMachineId),
                })));
            }
            // The JSON projection only omits undefined optional members from the typed result.
            return projectNativeJsonValueForTransport(result) as typeof result;
        },
    },
    [databaseActionLocalIdV1(TELEMETRY_REGRESSIONS_SCHEDULE_ACTION_ID_V1)]: {
        ...metadata(TELEMETRY_REGRESSIONS_SCHEDULE_ACTION_ID_V1), inputSchema: regressionScheduleInputSchema,
        resultSchema: regressionScheduleResultSchema,
        async run(value: unknown, context: PluginInvocationContext): Promise<ReturnType<typeof regressionScheduleResultSchema.parse>> {
            const input = regressionScheduleInputSchema.parse(value);
            const receipt = await context.services.actions.execute('deployments.receipts.get', {
                serverId: input.serverId, deploymentId: input.deploymentId,
            }, { signal: context.signal });
            if (!('ok' in receipt) || !receipt.ok) throw withActionFailureDiagnostic(new PluginError({
                code: 'ok' in receipt ? receipt.error : 'approval_required',
            }), { phase: 'telemetry.regressions.receipt', causeKind: 'native_failure', error: receipt });
            const deployment = receipt.deployment;
            if (deployment.environmentId !== input.environmentId || deployment.state !== 'succeeded' || deployment.settledAtMs === undefined) {
                throw new PluginError({ code: 'deployment_unavailable', message: 'A successful finished deployment is required.' });
            }
            return { kind: 'schedule', enabled: true,
                schedule: { kind: 'once', scheduledAt: deployment.settledAtMs + input.observationDelayMs } };
        },
    },
} satisfies Record<string, PluginActionDefinition>;
