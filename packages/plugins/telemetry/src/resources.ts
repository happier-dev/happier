import { databaseActionLocalIdV1 } from '@happier-dev/database-protocol';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { JsonValue, PluginContributionRef } from '@happier-dev/plugin-sdk';
import type { PluginDynamicResourceRuntime } from '@happier-dev/plugin-sdk/resources';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { PluginServiceListFieldResourceInputV1Schema, type PluginServiceListFieldResourceInputV1,
    type PluginServiceListFieldResourceResultV1 } from '@happier-dev/plugin-sdk/ui';
import * as database from '@happier-dev/database-protocol';
import { localCaptureBackground, type createCaptureBackgroundOwner } from './background.js';
import { captureSourcePartition } from './partition.js';
import { capturePreferenceChangeKey, capturePreferenceUnknown, readWorktreeCaptureSetup } from './configuration.js';
import { requireProductEvents } from './analytics/actions.js';
import { createCaptureSelectedSourceReaders, type AdmittedCaptureSource } from './actions.js';
import { telemetryPartition } from './telemetry/assignments.js';
import { readTelemetryEnvironmentMetrics, readTelemetryMetricsOverview } from './health.js';

type ResourceContext = Parameters<NonNullable<PluginDynamicResourceRuntime['createProducer']>>[0];

export const TELEMETRY_SERVICE_SUMMARY_FIELDS = {
    'http-p95': { property: 'p95Ms', title: 'p95', unit: 'ms', columnPriority: 19 },
    'http-error-rate': { property: 'errorRate', title: { key: 'plugins.telemetry.text.errors', fallback: 'Errors' }, unit: '1', columnPriority: 21 },
} as const;

/** The finite Action owns source admission and the existing database lease for every demanded read. */
async function readResourceAction(context: ResourceContext, action: PluginContributionRef, input: JsonValue,
    signal: AbortSignal): Promise<unknown> {
    const outcome = await context.readAction(action, input, { signal });
    if (!outcome.ok) throw new PluginError({
        code: outcome.errorCode,
        message: outcome.error,
        details: outcome.details === undefined ? undefined : projectNativeJsonValueForTransport(outcome.details),
        failureCause: outcome.failureCause,
        effectAttempted: outcome.effectAttempted,
    });
    return outcome.result;
}

type ServiceColumnItem = PluginServiceListFieldResourceResultV1['items'][number];
const serviceColumnPurpose = 'service-column-metrics';

function projectServiceColumnItem({ environmentId, result, trend }: database.TelemetryEnvironmentMetricsReadResultV1['items'][number]): ServiceColumnItem {
    const measurement = result.measurements;
    const provenance = measurement && {
        basis: measurement.basis, producers: measurement.producers, window: measurement.window,
        ...(measurement.observedWindow ? { observedWindow: measurement.observedWindow } : {}),
        completeness: measurement.completeness, reasons: measurement.reasons,
    };
    // The mixed request count includes both populations. Its latency and error share cover only the histogram.
    const facts = Object.fromEntries(Object.entries(TELEMETRY_SERVICE_SUMMARY_FIELDS).map(([id, field]) => {
        const value = result.status === 'unknown' || measurement?.basis === 'mixed_telemetry'
            ? null : measurement?.[field.property] ?? null;
        return [id, { value, ...(value !== null && provenance ? { provenance } : {}) }];
    }));
    return {
        environmentId,
        value: result.status === 'unknown' ? null : measurement?.value ?? null,
        ...(provenance ? { provenance } : {}),
        facts,
        trend: trend.map(interval => ({ at: interval.until, value: interval.value ?? null })),
    };
}

async function createServiceColumnProducer(context: ResourceContext, input: PluginServiceListFieldResourceInputV1,
    subscribe: ReturnType<typeof createCaptureBackgroundOwner>['subscribe']) {
    const admit = context.deploymentDatabases?.admitTelemetryRead;
    if (!admit) throw new PluginError({ code: 'deployment_target_role_unavailable' });
    const databaseService = context.daemonStorage?.database;
    if (!databaseService) throw new PluginError({ code: 'plugin_service_unavailable' });
    const admitted = await Promise.all([...new Set(input.environmentIds)].map(async environmentId => ({
        ...await admit({ serverId: input.serverId, environmentId }), environmentId, partition: telemetryPartition(environmentId),
    })));
    context.signal.throwIfAborted();
    const hasMetrics = admitted.some(row => row.capabilities?.metrics === true);
    const lease = hasMetrics
        ? await localCaptureBackground.acquireRuntime({ signal: context.signal,
            services: { storage: { daemon: { ...context.daemonStorage, database: databaseService } } } })
        : null;
    let invalidate: Parameters<PluginDynamicResourceRuntime['observe']>[0] | undefined;
    let snapshot: readonly ServiceColumnItem[] = [];
    const stop = hasMetrics
        ? subscribe(admitted.filter(row => row.capabilities?.metrics === true).map(({ partition }) => partition), partitions => {
            invalidate?.(partitions.map(partition => ({ partition, purpose: serviceColumnPurpose })));
        }, { kinds: ['metric', 'span'] })
        : undefined;
    return {
        async read(invocation: Parameters<NonNullable<PluginDynamicResourceRuntime['read']>>[0]) {
            invocation.signal.throwIfAborted();
            const until = Date.now();
            const selection = { since: Math.max(0, until - database.TELEMETRY_REQUESTS_WINDOW_MS_V1), until,
                measure: { kind: 'http', statistic: 'requests' } as const, includeTrend: input.includeTrend };
            const changed = invocation.invalidatedScopes && new Set(invocation.invalidatedScopes
                .filter(scope => scope.purpose === serviceColumnPurpose).map(scope => scope.partition));
            const items = await Promise.all(admitted.map(async (row, index) => {
                const current = snapshot[index];
                if (current && changed && !changed.has(row.partition)) return current;
                return projectServiceColumnItem(await readTelemetryEnvironmentMetrics(lease?.runtime ?? null, selection, row, until));
            }));
            invocation.signal.throwIfAborted();
            snapshot = items;
            return JSON.stringify({ items } satisfies PluginServiceListFieldResourceResultV1);
        },
        observe(callback: Parameters<PluginDynamicResourceRuntime['observe']>[0]) {
            invalidate = callback;
            return { dispose() { if (invalidate === callback) invalidate = undefined; } };
        },
        async dispose() {
            invalidate = undefined;
            stop?.();
            await lease?.release();
        },
    };
}

type CaptureResourceDemand = Exclude<database.DatabaseCaptureResourceInputV1, { view: 'query' | 'trace' }>;

async function readCaptureResourceSnapshot(context: ResourceContext, demand: Exclude<CaptureResourceDemand, { view: 'metrics' }>,
    signal: AbortSignal): Promise<Exclude<database.DatabaseCaptureResourceSnapshotV1, { view: 'metrics' | 'query' | 'trace' }>> {
    const input = projectNativeJsonValueForTransport(demand.input);
    const read = (actionId: database.DatabaseActionIdV1, input: JsonValue) => readResourceAction(context, {
        pluginId: database.DATABASE_CAPTURE_RESOURCE_REF_V1.pluginId, localId: databaseActionLocalIdV1(actionId),
    }, input, signal);
    // Each registered capture Action validates its output against its canonical resultSchema.
    switch (demand.view) {
        case 'costs': return { view: demand.view, result: await read(database.TELEMETRY_COSTS_READ_ACTION_ID_V1, input) as database.DatabaseCaptureCostsReadResultV1 };
        case 'status': return { view: demand.view, result: await read(database.DATABASE_CAPTURE_STATUS_ACTION_ID_V1, input) as database.DatabaseCaptureStatusResultV1 };
        case 'queries': return { view: demand.view, result: await read(database.DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1, input) as database.DatabaseCaptureQueriesListResultV1 };
        case 'traces': return { view: demand.view, result: await read(database.DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1, input) as database.DatabaseCaptureTracesListResultV1 };
        case 'logs': return { view: demand.view, result: await read(database.DATABASE_CAPTURE_LOGS_LIST_ACTION_ID_V1, input) as database.DatabaseCaptureLogsListResultV1 };
        case 'endpoints': return { view: demand.view, result: await read(database.DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1, input) as database.DatabaseCaptureEndpointsListResultV1 };
    }
}

type AnalyticsTrendDemand = ReturnType<typeof database.TELEMETRY_ANALYTICS_SCHEMAS_V1.trend.resourceInput.parse>;
type AnalyticsResourceDemand = AnalyticsTrendDemand | Readonly<{
    view: 'analytics-live'; input: ReturnType<typeof database.TELEMETRY_ANALYTICS_SCHEMAS_V1.live.input.parse>;
}>;

async function createLiveAnalyticsProducer(context: ResourceContext, demand: AnalyticsResourceDemand,
    subscribe: ReturnType<typeof createCaptureBackgroundOwner>['subscribe']) {
    const { serverId, environmentId } = demand.input;
    const admit = context.deploymentDatabases?.admitTelemetryRead;
    if (!admit) throw new PluginError({ code: 'deployment_target_role_unavailable' });
    const admitted = await admit({ serverId, environmentId });
    requireProductEvents(admitted.capabilities);
    const databaseService = context.daemonStorage?.database;
    if (!databaseService) return unavailable();
    const store = localCaptureBackground.analyticsStore({ signal: context.signal,
        services: { storage: { daemon: { database: databaseService } } } });
    const partition = telemetryPartition(admitted.environment.environmentId);
    context.signal.throwIfAborted();
    let invalidate: Parameters<PluginDynamicResourceRuntime['observe']>[0] | undefined;
    const invalidatedScopes = demand.view === 'analytics-trend' ? [{ partition, purpose: demand.view }] : undefined;
    const stop = subscribe([partition], () => invalidate?.(invalidatedScopes), { kinds: ['analytics'] });
    return {
        async read(invocation: Parameters<NonNullable<PluginDynamicResourceRuntime['read']>>[0]) {
            invocation.signal.throwIfAborted();
            const until = Date.now() + 1;
            const result = demand.view === 'analytics-trend'
                ? await store.queryTrend({ ...demand.input, partition, since: Math.max(0, until - demand.windowMs), until })
                : await store.queryLive({ partition, until });
            invocation.signal.throwIfAborted();
            return JSON.stringify({ view: demand.view, result });
        },
        observe(callback: Parameters<PluginDynamicResourceRuntime['observe']>[0]) {
            invalidate = callback;
            return { dispose() { if (invalidate === callback) invalidate = undefined; } };
        },
        async dispose() { invalidate = undefined; stop(); await store.close(); },
    };
}

type RollingCaptureDemand = Extract<CaptureResourceDemand,
    { view: keyof typeof database.DATABASE_CAPTURE_LIST_ACTION_BY_VIEW_V1 }>;

function isRollingCaptureDemand(demand: CaptureResourceDemand): demand is RollingCaptureDemand {
    return Object.hasOwn(database.DATABASE_CAPTURE_LIST_ACTION_BY_VIEW_V1, demand.view);
}

const listCaptureKinds = {
    metrics: ['metric', 'span'],
    costs: ['span', 'query'],
    endpoints: ['span', 'query'],
    logs: ['log'],
    traces: ['span'],
    queries: ['query', 'transaction'],
} as const satisfies Record<RollingCaptureDemand['view'], readonly import('./store/capture.js').CaptureEvent['kind'][]>;

type FiniteCaptureDemand = Exclude<CaptureResourceDemand, { view: 'costs' | 'metrics' | 'status' }>
    | { view: 'costs'; input: database.DatabaseCaptureCostsReadInputV1 };

async function readFiniteCapture(demand: FiniteCaptureDemand, readers: ReturnType<typeof createCaptureSelectedSourceReaders>, signal: AbortSignal) {
    switch (demand.view) {
        case 'costs': return { view: demand.view, result: await readers.readCapturedCosts(demand.input) };
        case 'endpoints': return { view: demand.view, result: await readers.listCapturedEndpoints(demand.input) };
        case 'logs': return { view: demand.view, result: await readers.listCapturedLogs(demand.input) };
        case 'traces': return { view: demand.view, result: await readers.listCapturedTraces(demand.input) };
        case 'queries': return { view: demand.view, result: await readers.listCapturedQueries(demand.input, signal) };
    }
}

async function readRollingCapturePage(demand: RollingCaptureDemand,
    readers: ReturnType<typeof createCaptureSelectedSourceReaders>, admission: AdmittedCaptureSource, windowMs: number, signal: AbortSignal):
    Promise<Extract<database.DatabaseCaptureResourceSnapshotV1, { view: RollingCaptureDemand['view'] }>> {
    const until = Date.now();
    const window = { since: Math.max(0, until - windowMs), until };
    switch (demand.view) {
        case 'metrics': return { view: demand.view,
            result: await readTelemetryMetricsOverview(admission.runtime, { ...demand.input, ...window }, admission, until) };
        case 'costs': return { view: demand.view, result: await readers.readCapturedCosts({ ...demand.input, ...window }) };
        case 'endpoints': return { view: demand.view, window, result: await readers.listCapturedEndpoints({ ...demand.input, ...window }) };
        case 'logs': return { view: demand.view, window, result: await readers.listCapturedLogs({ ...demand.input, ...window }) };
        case 'traces': return { view: demand.view, window, result: await readers.listCapturedTraces({ ...demand.input, ...window }) };
        case 'queries': return { view: demand.view, window, result: await readers.listCapturedQueries({ ...demand.input, ...window }, signal) };
    }
}

function unavailable(): never { throw new PluginError({ code: 'plugin_resource_producer_placement_unavailable' }); }

/** The Resource host owns bytes, refresh and disposal. No database service or second source admission is needed. */
export function createCaptureResourceRuntime(options: Readonly<{
    subscribe: ReturnType<typeof createCaptureBackgroundOwner>['subscribe'];
    worktreeSetup?: true;
    acquireSelection?(input: Pick<database.DatabaseCaptureQueriesListInputV1, 'source' | 'databaseTarget'>,
        context: ResourceContext, actionId: database.DatabaseActionIdV1,
        readAction: (action: PluginContributionRef, input: JsonValue) => Promise<unknown>):
        Promise<AdmittedCaptureSource & Readonly<{ release(): Promise<void> }>>;
}>): PluginDynamicResourceRuntime {
    return {
        read: unavailable,
        observe: unavailable,
        async createProducer(context) {
            if (context.context.kind !== 'surface') throw new PluginError({ code: 'plugin_resource_demand_unavailable' });
            const serviceInput = PluginServiceListFieldResourceInputV1Schema.safeParse(context.context.launchInput);
            if (serviceInput.success) return await createServiceColumnProducer(context, serviceInput.data, options.subscribe);
            const launch = context.context.launchInput;
            if (launch && typeof launch === 'object' && 'view' in launch) {
                if (launch.view === 'analytics-trend') {
                    const demand = database.TELEMETRY_ANALYTICS_SCHEMAS_V1.trend.resourceInput.parse(launch);
                    return await createLiveAnalyticsProducer(context, demand, options.subscribe);
                }
                if (launch.view === 'analytics-live') {
                    const input = database.TELEMETRY_ANALYTICS_SCHEMAS_V1.live.input.parse('input' in launch ? launch.input : undefined);
                    return await createLiveAnalyticsProducer(context, { view: launch.view, input }, options.subscribe);
                }
            }
            const capture = database.DatabaseCaptureResourceInputV1Schema.parse(launch);
            if (capture.view === 'query' || capture.view === 'trace') return unavailable();
            const follow = capture?.view === 'status' && capture.input.source.kind === 'environment'
                ? { kind: 'status' as const, input: capture }
                : capture.view === 'queries' && capture.input.databaseTarget && capture.windowMs === undefined
                    ? { kind: 'all-retained-queries' as const, input: capture }
                : capture && isRollingCaptureDemand(capture) && capture.windowMs !== undefined
                    ? { kind: 'rolling' as const, input: capture, windowMs: capture.windowMs }
                    : options.acquireSelection && capture.view !== 'metrics' && capture.view !== 'status'
                        ? capture.view === 'costs'
                            ? ('since' in capture.input
                                ? { kind: 'finite' as const, input: { view: capture.view, input: capture.input } }
                                : null)
                            : { kind: 'finite' as const, input: capture }
                        : null;
            if (follow) {
                const selected = follow.input;
                const acquire = options.acquireSelection;
                if (!acquire) return unavailable();
                let invalidate: (() => void) | undefined;
                let stop: (() => void) | undefined;
                let disposed = false;
                let hasQueries = false;
                // Authority and the database lease are captured once for this demand. The subscription is
                // installed after admission and before the first snapshot so a concurrent commit is visible.
                const source = selected.view === 'metrics'
                    ? { kind: 'environment' as const, serverId: selected.input.serverId, environmentId: selected.input.environmentId }
                    : selected.input.source;
                const setupSource = options.worktreeSetup && follow.kind === 'all-retained-queries' && source.kind === 'worktree'
                    ? source : undefined;
                const actionId = selected.view === 'status' ? database.DATABASE_CAPTURE_STATUS_ACTION_ID_V1
                    : database.DATABASE_CAPTURE_LIST_ACTION_BY_VIEW_V1[selected.view];
                const databaseTarget = selected.view === 'queries' ? selected.input.databaseTarget : undefined;
                const binding = acquire({ source, databaseTarget }, context, actionId,
                    (action, input) => readResourceAction(context, action, input, context.signal))
                    .then(async admission => {
                        if (disposed || context.signal.aborted) {
                            await admission.release();
                            throw new PluginError({ code: 'plugin_resource_aborted' });
                        }
                        const readsRequestEvidence = follow.input.view === 'queries' && 'queryView' in follow.input.input
                            && follow.input.input.queryView.kind === 'groups';
                        const selection = follow.kind === 'status' ? undefined : readsRequestEvidence
                            ? { kinds: ['query'] as const, databaseMember: admission.databaseMember, requestEvidence: true as const }
                            : { kinds: listCaptureKinds[follow.input.view], databaseMember: admission.databaseMember };
                        const partitions = [admission.partition];
                        if (setupSource && context.requesterAccount && context.accountStorage) {
                            partitions.push(capturePreferenceChangeKey(setupSource, context.requesterAccount.accountId));
                        }
                        stop = options.subscribe(partitions, () => invalidate?.(), selection);
                        return { readers: createCaptureSelectedSourceReaders(admission), admission };
                    });
                // The host calls observe before its baseline read. Keep the first typed failure for that read.
                void binding.catch(() => {});
                return {
                    async read(invocation) {
                        invocation.signal.throwIfAborted();
                        const { readers, admission } = await binding;
                        invocation.signal.throwIfAborted();
                        if (follow.kind === 'status') {
                            return JSON.stringify({ view: follow.input.view, result: await readers.captureStatus(follow.input.input) });
                        }
                        if (follow.kind === 'all-retained-queries') {
                            const source = follow.input.input.source;
                            const readSetup = setupSource
                                ? () => {
                                    const read = (storage: typeof context.accountStorage) => readWorktreeCaptureSetup(storage, setupSource,
                                        admission.partition, localCaptureBackground.readWorktreeLaunchStatus);
                                    // The page then says nothing about on or off.
                                    return read(context.accountStorage).catch(error => read(capturePreferenceUnknown(error)));
                                }
                                : undefined;
                            // Empty reads overlap preference, coverage and rows on the admitted selection.
                            // A preference failure only matters when the empty state needs the preference.
                            const pendingSetup = !hasQueries && readSetup
                                ? readSetup().then(value => ({ ok: true as const, value }), (error: unknown) => ({ ok: false as const, error }))
                                : undefined;
                            const [result, coverage] = await Promise.all([
                                readers.listCapturedQueries(follow.input.input, invocation.signal),
                                admission.runtime.ingest.readCoverage(admission.partition),
                            ]);
                            hasQueries = result.ok && (result.groups?.length ?? result.items.length) > 0;
                            if (!result.ok || hasQueries || !readSetup) return JSON.stringify({ view: follow.input.view, result, coverage });
                            const setup = await (pendingSetup ?? readSetup().then(value => ({ ok: true as const, value })));
                            if (!setup.ok) throw setup.error;
                            return JSON.stringify({ view: follow.input.view, result, coverage, worktreeSetup: setup.value });
                        }
                        if (follow.kind === 'finite') return JSON.stringify(await readFiniteCapture(follow.input, readers, invocation.signal));
                        const page = await readRollingCapturePage(follow.input, readers, admission, follow.windowMs, invocation.signal);
                        if (!('window' in page)) return JSON.stringify(page);
                        const { reason } = await admission.runtime.ingest.readCoverage(admission.partition, page.window?.since);
                        // The stored count is cumulative. Only the gap is attributable to this window.
                        return JSON.stringify({ ...page, coverage: { lostObservations: 0, reason } });
                    },
                    observe(callback) {
                        invalidate = callback;
                        return { dispose() { if (invalidate === callback) invalidate = undefined; } };
                    },
                    async dispose() {
                        if (disposed) return;
                        disposed = true;
                        invalidate = undefined;
                        stop?.();
                        const held = await binding.catch(() => null);
                        await held?.admission.release();
                    },
                };
            }
            const finite = capture.view === 'metrics' ? unavailable() : capture;
            let invalidate: (() => void) | undefined;
            let stop: (() => void) | undefined;
            const unsubscribe = () => { stop?.(); stop = undefined; };
            return {
                async read(invocation) {
                    try {
                        const snapshot = await readCaptureResourceSnapshot(context, finite, invocation.signal);
                        const partitions = snapshot.result.ok ? [captureSourcePartition(snapshot.result.source, context.requesterAccount?.accountId)] : [];
                        if (!partitions.length) unsubscribe();
                        else if (!stop && !context.signal.aborted) {
                            // Worktree status does not expose last arrival. Coverage and the owner's
                            // unclassified lifecycle changes still invalidate the snapshot.
                            stop = options.subscribe(partitions, () => invalidate?.(),
                                finite.view === 'status' ? { kinds: ['coverage'] } : undefined);
                        }
                        return JSON.stringify(snapshot);
                    } catch (error: unknown) { unsubscribe(); throw error; }
                },
                observe(callback) {
                    invalidate = callback;
                    return { dispose() { if (invalidate === callback) invalidate = undefined; } };
                },
                dispose() { invalidate = undefined; unsubscribe(); },
            };
        },
    };
}
