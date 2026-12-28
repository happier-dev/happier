import { HealthCheckResultV1ProtocolSchema, SavedHealthCheckSelectorV1ProtocolSchema,
    PluginError, type PluginInvocationContext, type ProtocolActionSchemaInput } from '@happier-dev/plugin-sdk';
import { projectNativeJsonValueForTransport, type ProtocolComposableSchema, type ProtocolJsonValue } from '@happier-dev/plugin-sdk/protocol';
import { readLocalTelemetryCollector } from './telemetry/activeCollector.js';
import type { PluginActionDeclaration } from '@happier-dev/plugin-sdk/actions';
import { DatabaseCaptureCostsReadResultV1Schema, TelemetryMetricsReadResultV1Schema, TELEMETRY_METRICS_READ_ACTION_ID_V1, TELEMETRY_KEY_FLOW_CHECK_ACTION_ID_V1, TELEMETRY_KEY_FLOW_HEALTH_KIND_V1,
    type TelemetryEnvironmentMetricsReadInputV1, type TelemetryEnvironmentMetricsReadResultV1, type TelemetryMetricsReadResultV1 } from '@happier-dev/database-protocol';
import {
    projectTelemetryMetricsActionReadResultV1,
    type TelemetryMetricsOverviewInputV1,
    type TelemetryMetricsOverviewResultV1,
} from '@happier-dev/plugin-sdk/database';
import { databaseActionLocalIdV1, databaseActionMetadata } from '@happier-dev/plugin-sdk/actions';
import {
    APP_CALLS_SPEND_EVIDENCE_LABEL, appCallsPricingModelIds,
    projectAppCallsUsageV1 as projectDatabaseCaptureUsageV1,
} from '@happier-dev/plugin-sdk/usage';
import { projectUsagePageCost } from '@happier-dev/plugin-sdk/usage';
import { localCaptureBackground } from './background.js';
import type { CaptureRuntime } from './runtime.js';
import type { CaptureHttpSpanSummary, CaptureKeyFlowSpan } from './store/capture.js';
import { telemetryPartition } from './telemetry/assignments.js';
import { analyzeKeyFlow, analyzeKeyFlowEvidence, evaluateKeyFlow, keyFlowMetricRoute, keyFlowRouteKey, keyFlowRoutesWithoutHistogram, selectKeyFlowHttpHistogram, type KeyFlowMeasurements } from './analysis/keyFlows.js';
import type { MetricInterval } from './analysis/metrics.js';
import { keyFlowConfigSchema, keyFlowReadInputSchema, keyFlowReadResultSchema, type KeyFlowReadInput } from './healthSchemas.js';
import type { NormalizedMetricPoint } from './otlp/types.js';
import { readCaptureSpendWindow, loadCaptureCostPricingContext, type CaptureCostWindow, type CaptureCostPricingContext } from './costs.js';

type TrafficReadInput = Omit<KeyFlowReadInput, 'serverId' | 'measure' | 'serviceName'> & { serviceName?: string;
    measure: Exclude<KeyFlowReadInput['measure'], { kind: 'spend' }> };
export type TelemetryCapabilities = Awaited<ReturnType<PluginInvocationContext['services']['deploymentTelemetry']['readAssignments']>>[number]['capabilities'];
export type KeyFlowWindow = Awaited<ReturnType<typeof readKeyFlowWindow>> & {
    usage?: NonNullable<TelemetryMetricsReadResultV1['usage']>;
};

/** Consume the collector's admitted selection; spend does not require the Metrics capability. */
export function keyFlowCapabilityDisabledReason(measure: KeyFlowReadInput['measure'], capabilities: TelemetryCapabilities) {
    return measure.kind === 'spend' ? capabilities?.appLlmCost === true ? undefined : 'app_llm_cost_disabled'
        : capabilities?.metrics === true ? undefined : 'metrics_disabled';
}

function unknown(input: Pick<KeyFlowReadInput, 'measure' | 'since' | 'until'>, reason: string): KeyFlowMeasurements {
    if (input.measure.kind === 'spend') return { measure: 'spend', unit: 'USD', basis: 'catalog_estimate',
        producers: [], window: { since: input.since, until: input.until }, completeness: 'unknown', reasons: [reason] };
    return { measure: input.measure.kind === 'runtime' ? input.measure.metricName : input.measure.statistic,
        unit: input.measure.kind === 'runtime' ? '' : input.measure.statistic === 'errorRate' ? '1'
            : input.measure.statistic === 'requests' ? '{request}' : 'ms', basis: 'metric_points',
        producers: [], window: { since: input.since, until: input.until }, completeness: 'unknown', reasons: [reason] };
}

/** One selected-window read. No stored check results or background analysis are involved. */
export async function readKeyFlowWindow(runtime: CaptureRuntime, input: TrafficReadInput, includeTrend = true) {
    const worktree = telemetryPartition(input.environmentId);
    const name = trafficMetricName(input.measure);
    const points = await runtime.store.metricPoints({ worktree, since: input.since, until: input.until, name,
        serviceName: input.serviceName, serviceVersion: input.serviceVersion });
    return projectKeyFlowTraffic(runtime, input, worktree, points, includeTrend);
}

function trafficMetricName(measure: TrafficReadInput['measure']) {
    return measure.kind === 'runtime' ? measure.metricName : 'http.server.request.duration';
}

async function projectKeyFlowTraffic(runtime: CaptureRuntime, input: TrafficReadInput, worktree: string,
    points: readonly NormalizedMetricPoint[], includeTrend = true) {
    const selectedPoints = input.measure.kind === 'route' ? selectKeyFlowHttpHistogram({ ...input, points }) : points;
    const spans: CaptureKeyFlowSpan[] = [];
    let spanSummary: CaptureHttpSpanSummary | null | undefined;
    if (input.measure.kind !== 'runtime') {
        const histogram = selectKeyFlowHttpHistogram({ ...input, points: selectedPoints });
        const endpoints = input.measure.kind === 'route' ? keyFlowRoutesWithoutHistogram(input.measure.routes, histogram) : undefined;
        const mixTraffic = input.serviceName === undefined && input.measure.kind === 'http' && input.measure.statistic === 'requests';
        if (endpoints ? endpoints.length > 0 : selectedPoints.length === 0 || mixTraffic) {
            const selection = { worktree, serviceName: input.serviceName, serviceVersion: input.serviceVersion,
                excludeServiceNames: endpoints ? undefined : new Set(histogram.map(point => point.serviceName)),
                endpoints, since: input.since, until: input.until };
            // Detail needs individual spans for the route breakdown. Finite checks need only the aggregate.
            if (!includeTrend || (endpoints === undefined && histogram.length > 0)) {
                spanSummary = await runtime.store.summarizeHttpSpans(selection);
            }
            if (spanSummary === undefined) {
                let before: Readonly<{ at: number; id: string }> | undefined;
                do {
                    const page = await runtime.store.listKeyFlowSpansPage({ ...selection, before });
                    spans.push(...page.items);
                    before = page.nextCursor;
                } while (before !== undefined);
            }
        }
    }
    const window = { since: input.since, until: input.until };
    const selection = { serviceName: input.serviceName, serviceVersion: input.serviceVersion, measure: input.measure, window };
    const coverage = await runtime.ingest.readCoverage(worktree, input.since);
    const withCoverage = (measurement: KeyFlowMeasurements): KeyFlowMeasurements => coverage.lostObservations > 0
        ? { ...measurement, completeness: 'unknown', reasons: ['capture_coverage_lost', ...measurement.reasons] } : measurement;
    const analyzed = analyzeKeyFlowEvidence({ ...selection, points: selectedPoints, spans, spanSummary });
    const measurements = withCoverage(analyzed.measurements);
    const routes: Array<{ method: string; route: string; measurements: KeyFlowMeasurements }> = [];
    const intervalDurationMs = analyzed.metric?.summary.intervalDurationMs;
    const result = { measurements, routes, ...(intervalDurationMs === undefined ? {} : { intervalDurationMs }) };
    if (!includeTrend) return { ...result, trend: [] as MetricInterval[] };
    let trend: readonly MetricInterval[];
    if (input.measure.kind !== 'runtime') {
        if (input.measure.kind === 'route') {
            // Partition once; each selected route consumes only its emitted evidence.
            const pointGroups = new Map<string, typeof points[number][]>();
            const spanGroups = new Map<string, CaptureKeyFlowSpan[]>();
            for (const point of selectedPoints) {
                const key = keyFlowMetricRoute(point);
                const group = pointGroups.get(key) ?? []; group.push(point); pointGroups.set(key, group);
            }
            for (const span of spans) {
                const key = keyFlowRouteKey(span.endpointMethod, span.endpointRoute);
                const group = spanGroups.get(key) ?? []; group.push(span); spanGroups.set(key, group);
            }
            for (const route of input.measure.routes) {
                const key = keyFlowRouteKey(route.method, route.route);
                routes.push({ ...route, measurements: withCoverage(analyzeKeyFlow({ ...selection, measure: { ...input.measure, routes: [route] },
                    points: pointGroups.get(key) ?? [], spans: spanGroups.get(key) ?? [] })) });
            }
        }
        if (measurements.basis === 'sampled_spans') {
            const statistic = input.measure.statistic;
            trend = spans.filter(span => typeof span.durationMs === 'number').map(span => ({
                since: span.at, until: span.at + (span.durationMs ?? 0),
                unit: statistic === 'requests' ? '{request}' : statistic === 'errorRate' ? '1' : 'ms', count: 1,
                errorRate: Number(span.outcome === 'error' || (span.httpStatusCode ?? 0) >= 500),
                value: statistic === 'requests' ? 1 : statistic === 'errorRate'
                    ? Number(span.outcome === 'error' || (span.httpStatusCode ?? 0) >= 500) : span.durationMs ?? undefined,
            }));
        } else if (analyzed.metric) {
            const { summary: result, failed, hasStatuses, scale } = analyzed.metric;
            const failedIntervals = new Map(failed?.intervals.map(interval => [JSON.stringify([interval.since, interval.until]), interval.count]));
            const intervalErrorRate = (interval: MetricInterval) => hasStatuses && interval.count && failed?.status !== 'inconclusive'
                ? (failedIntervals.get(JSON.stringify([interval.since, interval.until])) ?? 0) / interval.count : undefined;
            trend = result.intervals.map(interval => ({ ...interval, unit: scale === undefined ? interval.unit : 'ms',
                ...(interval.value === undefined || scale === undefined ? {} : { value: interval.value * scale }),
                ...(interval.p50 === undefined || scale === undefined ? {} : { p50: interval.p50 * scale }),
                ...(interval.p95 === undefined || scale === undefined ? {} : { p95: interval.p95 * scale }),
                ...(intervalErrorRate(interval) === undefined ? {} : { errorRate: intervalErrorRate(interval) }) }));
            if (input.measure.statistic === 'errorRate' || input.measure.statistic === 'requests') {
                const statistic = input.measure.statistic;
                trend = result.intervals.map(interval => ({ since: interval.since, until: interval.until,
                    unit: statistic === 'requests' ? '{request}' : '1', count: interval.count,
                    ...(intervalErrorRate(interval) === undefined ? {} : { errorRate: intervalErrorRate(interval) }),
                    ...(statistic === 'requests' ? { value: interval.count }
                        : intervalErrorRate(interval) === undefined ? {} : { value: intervalErrorRate(interval) }) }));
            }
        } else trend = []; // Population intervals and sampled events do not share comparable count windows.
    } else {
        trend = analyzed.metric?.summary.intervals ?? [];
    }
    return { ...result, trend: [...trend].sort((left, right) => left.since - right.since || left.until - right.until) };
}

/** Both deploy windows share one viewer pricing context; ordinary reads demand just one window. */
export async function readKeyFlowWindows(runtime: CaptureRuntime, inputs: readonly Omit<KeyFlowReadInput, 'serverId'>[],
    context: PluginInvocationContext): Promise<KeyFlowWindow[]> {
    const costReads = await Promise.all(inputs.map(input => input.measure.kind !== 'spend' ? undefined
        : readCaptureSpendWindow(runtime, { worktree: telemetryPartition(input.environmentId), serviceName: input.serviceName,
            serviceVersion: input.serviceVersion, since: input.since, until: input.until })));
    const windows = costReads.filter(read => read !== undefined);
    const pricing = windows.length ? await loadCaptureCostPricingContext(context, appCallsPricingModelIds(windows)) : undefined;
    return Promise.all(inputs.map(async (input, index): Promise<KeyFlowWindow> => {
        if (input.measure.kind !== 'spend') return readKeyFlowWindow(runtime, { ...input, measure: input.measure }, false);
        const read = costReads[index]!;
        return projectKeyFlowSpend(input.measure.costMode, read, pricing!, read.producers);
    }));
}

function projectKeyFlowSpend(costMode: Extract<KeyFlowReadInput['measure'], { kind: 'spend' }>['costMode'],
    read: CaptureCostWindow, pricing: CaptureCostPricingContext, producers: KeyFlowMeasurements['producers']): KeyFlowWindow {
    const app = projectDatabaseCaptureUsageV1(read, pricing.catalog, pricing.viewerOverrides,
        { costMode });
    const selected = projectUsagePageCost(app.accounting, costMode);
    // Usage may display a witnessed subtotal beside unpriced facts. A saved
    // spend threshold cannot conclude from that partial monetary population.
    const unpriced = selected.amountUsd === null || app.accounting.costFacts?.some(fact => fact.kind === 'unpriced' && fact.eventCount > 0) === true;
    const reasons = read.coverage.lostObservations > 0 || read.coverage.reason !== null ? ['capture_coverage_lost']
        : read.coverage.callCount === 0 ? ['no_traffic'] : unpriced ? ['unpriced_calls']
            : [...app.accounting.coverage?.reasons ?? []];
    const measurements: KeyFlowMeasurements = { measure: 'spend', unit: 'USD', basis: 'catalog_estimate',
        ...(unpriced ? {} : { value: selected.amountUsd! }),
        producers, window: { since: read.since, until: read.until },
        completeness: reasons.includes('capture_coverage_lost') || reasons.includes('no_traffic') || unpriced
            ? 'unknown' : app.accounting.coverage?.status ?? 'unknown', reasons };
    return { measurements, routes: [], trend: [], usage: selected.accounting };
}

/** Finite health evidence retains the catalog label without storing a tariff or another check result. */
export function evaluateKeyFlowWindow(selected: Pick<KeyFlowWindow, 'measurements' | 'usage'>,
    threshold: Parameters<typeof evaluateKeyFlow>[1], observedAt: number, machineId: string, checkAccountId?: string,
    vantage?: Parameters<typeof evaluateKeyFlow>[4]) {
    const result = evaluateKeyFlow(selected.measurements, threshold, observedAt, machineId, vantage);
    const catalog = selected.usage?.priceCatalog;
    if (!catalog) return result;
    const accountBasis = checkAccountId ? ` Check Account ${checkAccountId} (its Usage prices).` : '';
    return { ...result, evidence: { v: 1 as const, items: [...result.evidence!.items,
        { source: { kind: 'alert' as const, label: APP_CALLS_SPEND_EVIDENCE_LABEL }, author: { kind: 'process' as const },
            text: `API-equivalent estimate in USD.${accountBasis} Catalog revision ${catalog.provenance.revision}.` }] } };
}

function metadata(id: typeof TELEMETRY_METRICS_READ_ACTION_ID_V1 | typeof TELEMETRY_KEY_FLOW_CHECK_ACTION_ID_V1) {
    const declaration = databaseActionMetadata[id];
    return { ...declaration, scopes: ['global', 'machine'] as const, surfaces: ['ui', 'cli', 'agent', 'mcp', 'plugin'] as const,
        execution: { target: 'daemon' as const } };
}

export async function readTelemetryEnvironmentMetrics(
    runtime: CaptureRuntime | null,
    input: Pick<TelemetryEnvironmentMetricsReadInputV1, 'since' | 'until' | 'measure' | 'includeTrend'>,
    admitted: { environmentId: string; collectorMachineId: string; capabilities?: TelemetryCapabilities },
    now: number,
): Promise<TelemetryEnvironmentMetricsReadResultV1['items'][number]> {
    const { environmentId, collectorMachineId } = admitted;
    const selectedInput = { environmentId, since: input.since, until: input.until, measure: input.measure };
    const disabled = keyFlowCapabilityDisabledReason(input.measure, admitted.capabilities);
    const selected = runtime && !disabled ? await readKeyFlowWindow(runtime, selectedInput, input.includeTrend !== false)
        : { measurements: unknown(selectedInput, disabled ?? 'collector_unavailable'), routes: [], trend: [] };
    return { environmentId, result: evaluateKeyFlowWindow(selected, undefined, now, collectorMachineId), routes: [], trend: [...selected.trend] };
}

export async function readTelemetryMetricsOverview(
    runtime: CaptureRuntime | null,
    input: TelemetryMetricsOverviewInputV1,
    admitted: { capabilities?: TelemetryCapabilities; collectorMachineId?: string },
    now: number,
): Promise<TelemetryMetricsOverviewResultV1> {
    const measures = [
        { kind: 'http', statistic: 'p95' },
        { kind: 'runtime', metricName: 'v8js.memory.heap.used', statistic: 'latest' },
        { kind: 'runtime', metricName: 'v8js.gc.duration', statistic: 'p95' },
        { kind: 'runtime', metricName: 'http.server.active_requests', statistic: 'latest' },
    ] as const satisfies readonly TrafficReadInput['measure'][];
    const disabled = keyFlowCapabilityDisabledReason(measures[0], admitted.capabilities);
    if (disabled) throw new PluginError({ code: disabled });
    if (!runtime || !admitted.collectorMachineId) throw new PluginError({ code: 'collector_unavailable' });
    const collectorMachineId = admitted.collectorMachineId;
    const worktree = telemetryPartition(input.environmentId);
    const window = { worktree, since: input.since, until: input.until };
    const servicesRead = runtime.store.metricServices(window);
    const readPoints = (serviceName: string) => runtime.store.metricPoints({
        ...window, serviceName, serviceVersion: input.serviceVersion, name: measures.map(trafficMetricName),
    });
    const [services, points] = await Promise.all([
        servicesRead,
        input.serviceName === undefined
            ? servicesRead.then(services => services[0] ? readPoints(services[0].serviceName) : [])
            : readPoints(input.serviceName),
    ]);
    const serviceName = input.serviceName ?? services[0]?.serviceName;
    if (!serviceName) return { view: 'overview', services, selected: null, metrics: null };
    const read = async (measure: TrafficReadInput['measure']) => {
        const selected = await projectKeyFlowTraffic(runtime, { ...input, serviceName, measure }, worktree,
            points.filter(point => point.name === trafficMetricName(measure)));
        return { result: evaluateKeyFlowWindow(selected, undefined, now, collectorMachineId), trend: [...selected.trend] };
    };
    const [http, heap, gc, activeRequests] = await Promise.all([
        read(measures[0]),
        read(measures[1]),
        read(measures[2]),
        read(measures[3]),
    ]);
    return { view: 'overview', services, selected: { serviceName, serviceVersion: input.serviceVersion ?? null },
        metrics: { http, heap, gc, activeRequests } };
}

async function readRemoteKeyFlow(
    input: Parameters<NonNullable<PluginInvocationContext['services']['healthChecks']['readCollectorTelemetry']>>[0],
    context: PluginInvocationContext,
    read: NonNullable<PluginInvocationContext['services']['healthChecks']['readCollectorTelemetry']>,
):
    Promise<Pick<KeyFlowWindow, 'measurements' | 'usage'> | undefined> {
    const { measure } = input;
    const selection = await read(input, { signal: context.signal });
    if (selection.kind === 'local') return undefined;
    const result = selection.result;
    if (measure.kind === 'spend') {
        const operands = DatabaseCaptureCostsReadResultV1Schema.parse(result);
        if (!operands.ok) {
            const reason = 'reason' in operands ? operands.reason : undefined;
            const cause = 'cause' in operands ? operands.cause : undefined;
            throw new PluginError({ code: operands.code,
                ...(reason !== undefined || cause !== undefined ? { details: {
                    ...(reason === undefined ? {} : { reason }),
                    ...(cause === undefined ? {} : { cause }),
                } } : {}),
            });
        }
        const pricing = await loadCaptureCostPricingContext(context, appCallsPricingModelIds([operands]));
        // The remote raw cost response guarantees only the admitted service/version filter.
        const producers = operands.coverage.callCount === 0 ? [] : [{ serviceName: input.serviceName,
            ...(input.serviceVersion === undefined ? {} : { serviceVersion: input.serviceVersion }) }];
        return projectKeyFlowSpend(measure.costMode, operands, pricing, producers);
    }
    const metrics = TelemetryMetricsReadResultV1Schema.parse(result);
    return { measurements: metrics.result.measurements ?? unknown(input, metrics.result.cause?.reason ?? 'measurement_unavailable') };
}

// These Actions return JSON projections. The original executable schemas still validate the transported results.
const healthCheckResultSchema: ProtocolComposableSchema<unknown, ProtocolJsonValue> = HealthCheckResultV1ProtocolSchema;
const metricsReadResultSchema: ProtocolComposableSchema<unknown, ProtocolJsonValue> = keyFlowReadResultSchema;

/** The saved source owns admission and placement; the collector assignment owns capability selection. */
export const telemetryHealthActions = {
    [databaseActionLocalIdV1(TELEMETRY_KEY_FLOW_CHECK_ACTION_ID_V1)]: {
        ...metadata(TELEMETRY_KEY_FLOW_CHECK_ACTION_ID_V1), inputSchema: SavedHealthCheckSelectorV1ProtocolSchema,
        resultSchema: healthCheckResultSchema,
        async run(selector: ProtocolActionSchemaInput<typeof SavedHealthCheckSelectorV1ProtocolSchema>, context: PluginInvocationContext) {
            const source = await context.services.healthChecks.readSource({ sourceInstanceId: selector.sourceInstanceId }, { signal: context.signal });
            const check = source.checks.find(item => item.checkId === selector.checkId);
            if (!check || check.kind.pluginId !== context.plugin.id || check.kind.localId !== TELEMETRY_KEY_FLOW_HEALTH_KIND_V1.localId) {
                throw new PluginError({ code: 'health_check_kind_unavailable' });
            }
            const config = keyFlowConfigSchema.parse(check.config);
            const input = { environmentId: config.environmentId, serviceName: config.serviceName,
                serviceVersion: config.serviceVersion, measure: config.measure,
                since: Math.max(0, context.invokedAtMs - config.windowMs), until: context.invokedAtMs };
            const machineId = context.chosenMachine?.machineId ?? '';
            let reason: string | undefined;
            if (source.subject.kind !== 'environment' || source.subject.environmentId !== config.environmentId) reason = 'health_check_subject_mismatch';
            const readCollector = context.services.healthChecks.readCollectorTelemetry;
            const remote = !reason && machineId && readCollector ? await readRemoteKeyFlow(input, context, readCollector) : undefined;
            if (remote) {
                return projectNativeJsonValueForTransport(
                    evaluateKeyFlowWindow(remote, config.threshold, context.invokedAtMs, machineId, context.requesterAccount?.accountId, 'outside'));
            }
            const telemetry = context.services.deploymentTelemetry;
            const collector = !reason ? readLocalTelemetryCollector(telemetry.serverId) : undefined;
            const assignment = reason ? undefined : collector
                ? collector.assignment(config.environmentId)
                : (await telemetry.readAssignments({ signal: context.signal })).find(item => item.environmentId === config.environmentId);
            if (!reason && !assignment) reason = 'collector_placement_mismatch';
            if (!reason) reason = keyFlowCapabilityDisabledReason(input.measure, assignment?.capabilities);
            const runtime = localCaptureBackground.readRuntime();
            if (!reason && (!machineId || !runtime)) reason = 'collector_unavailable';
            const selected = reason ? { measurements: unknown(input, reason) } : (await readKeyFlowWindows(runtime!, [input], context))[0]!;
            return projectNativeJsonValueForTransport(
                evaluateKeyFlowWindow(selected, config.threshold, context.invokedAtMs, machineId, context.requesterAccount?.accountId));
        },
    },
    [databaseActionLocalIdV1(TELEMETRY_METRICS_READ_ACTION_ID_V1)]: {
        ...metadata(TELEMETRY_METRICS_READ_ACTION_ID_V1), inputSchema: keyFlowReadInputSchema, resultSchema: metricsReadResultSchema,
        widgetMetric: {
            template: 'line', title: { key: 'plugins.telemetry.text.requestLatencyP95', fallback: 'Request latency (p95)' }, unit: { kind: 'duration' }, dataPath: 'trend',
            dataWhen: { op: 'eq', path: 'result.measurements.basis', value: 'metric_points' },
            points: { timePath: 'until', valuePath: 'p95', fallbackValuePath: 'value' },
            window: { startPath: 'result.measurements.window.since', endPath: 'result.measurements.window.until' },
        } satisfies NonNullable<PluginActionDeclaration['widgetMetric']>,
        async run(input: ProtocolActionSchemaInput<typeof keyFlowReadInputSchema>, context: PluginInvocationContext) {
            if (input.until <= input.since) throw new PluginError({ code: 'invalid_parameters' });
            const admit = context.services.deploymentDatabases?.admitTelemetryRead;
            if (!admit) throw new PluginError({ code: 'deployment_target_role_unavailable' });
            if ('environmentIds' in input) {
                const runtime = localCaptureBackground.readRuntime();
                const items = await Promise.all([...new Set(input.environmentIds)].map(async environmentId => {
                    const admitted = await admit({ serverId: input.serverId, environmentId });
                    return await readTelemetryEnvironmentMetrics(runtime, input, { ...admitted, environmentId }, context.invokedAtMs);
                }));
                return projectTelemetryMetricsActionReadResultV1({ items });
            }
            const admitted = await admit({ serverId: input.serverId, environmentId: input.environmentId });
            const runtime = localCaptureBackground.readRuntime();
            if ('view' in input) {
                return projectTelemetryMetricsActionReadResultV1(await readTelemetryMetricsOverview(runtime, input, admitted, context.invokedAtMs));
            }
            if (input.measure.kind === 'spend') {
                throw new PluginError({ code: 'unsupported_action', message: 'Read App calls spend through the Account Usage query.' });
            }
            const measure = input.measure;
            const disabled = keyFlowCapabilityDisabledReason(measure, admitted.capabilities);
            if (disabled) {
                const selected = { measurements: unknown(input, disabled), routes: [], trend: [] };
                return projectTelemetryMetricsActionReadResultV1({
                    result: evaluateKeyFlowWindow(selected, undefined, context.invokedAtMs, admitted.collectorMachineId),
                    routes: [], trend: [],
                });
            }
            const lease = input.serviceName === undefined ? await localCaptureBackground.acquireRuntime(context) : undefined;
            try {
                const availableRuntime = lease?.runtime ?? runtime;
                if (!availableRuntime) throw new PluginError({ code: 'collector_unavailable' });
                const route = measure.kind === 'route' && measure.routes.length === 1 ? measure.routes[0] : undefined;
                const window = { worktree: telemetryPartition(input.environmentId), since: input.since, until: input.until };
                // HTTP and route reads keep the retained endpoint priority. Runtime metrics have their own producers.
                const endpointService = lease && measure.kind !== 'runtime'
                    ? (await availableRuntime.store.endpoints({ ...window, limit: 1, route }))[0]?.serviceName
                    : undefined;
                const automaticService = endpointService || (lease
                    ? await availableRuntime.store.firstMetricService({
                        ...window, name: trafficMetricName(measure), serviceVersion: input.serviceVersion,
                        metricType: measure.kind === 'runtime' ? undefined : 'histogram',
                        routes: measure.kind === 'route' ? measure.routes : undefined,
                    }) : undefined);
                const serviceName = input.serviceName ?? automaticService;
                const selected = serviceName
                    ? await readKeyFlowWindow(availableRuntime, { ...input, serviceName, measure })
                    : { measurements: unknown(input, 'measurement_unavailable'), routes: [], trend: [] };
                const evaluate = (measurement: KeyFlowMeasurements) => evaluateKeyFlow(
                    measurement, undefined, context.invokedAtMs, admitted.collectorMachineId);
                return projectTelemetryMetricsActionReadResultV1({
                    result: evaluateKeyFlowWindow(selected, undefined, context.invokedAtMs, admitted.collectorMachineId),
                    routes: selected.routes.map(route => ({ method: route.method, route: route.route,
                        result: evaluate(route.measurements) })), trend: selected.trend,
                    ...(automaticService ? { selectedServiceName: automaticService } : {}),
                });
            } finally { await lease?.release(); }
        },
    },
};
