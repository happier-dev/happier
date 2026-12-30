import { databaseActionLocalIdV1, databaseActionMetadata } from '@happier-dev/plugin-sdk/actions';
import type { DatabaseWorktreeTargetV1 } from '@happier-dev/plugin-sdk/database';
import type { DeploymentDatabasesServiceV1, JsonValue, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import type { PluginActionDefinition } from '@happier-dev/plugin-sdk/actions';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import * as database from '@happier-dev/database-protocol';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import { configureCapturePreference, readWorktreeCaptureSetup, type CaptureProjectScope } from './configuration.js';
import { createCaptureReader } from './read.js';
import type { CaptureRuntime } from './runtime.js';
import type { CaptureListInput } from './store/capture.js';
import type { createCaptureBackgroundOwner } from './background.js';
import { readCaptureCostWindow } from './costs.js';
import { projectCaptureEndpointFinding, projectCaptureFindings, readCaptureFindingEndpointKey } from './analysis/findings.js';
import type { RepeatedQueryEvidence } from './analysis/requests.js';

export async function configureProjectCapture(
    { project, enabled }: Readonly<{ project: CaptureProjectScope; enabled: boolean }>,
    accountStorage: PluginAccountStorageScope | undefined,
    stopProjectCapture: (project: CaptureProjectScope) => Promise<void>,
    onPreferenceChanged?: (project: CaptureProjectScope) => void,
) {
    if (await configureCapturePreference(accountStorage, project, enabled)) onPreferenceChanged?.(project);
    if (!enabled) await stopProjectCapture(project);
    return { enabled };
}

/** Public handlers consume already-admitted source/project producers; C6 metadata has one owner. */
export type CapturePublicActionProducers = Readonly<{
    readCapturedCosts?: (input: database.DatabaseCaptureCostsReadInputV1, context: PluginInvocationContext)
        => database.DatabaseCaptureCostsReadResultV1 | Promise<database.DatabaseCaptureCostsReadResultV1>;
    captureStatus?: (input: database.DatabaseCaptureStatusInputV1, context: PluginInvocationContext)
        => database.DatabaseCaptureStatusResultV1 | Promise<database.DatabaseCaptureStatusResultV1>;
    listCapturedQueries?: (input: database.DatabaseCaptureQueriesListInputV1, context: PluginInvocationContext)
        => database.DatabaseCaptureQueriesListResultV1 | Promise<database.DatabaseCaptureQueriesListResultV1>;
    getCapturedQuery?: (input: database.DatabaseCaptureQueryGetInputV1, context: PluginInvocationContext)
        => database.DatabaseCaptureQueryGetResultV1 | Promise<database.DatabaseCaptureQueryGetResultV1>;
    listCapturedTraces?: (input: database.DatabaseCaptureTracesListInputV1, context: PluginInvocationContext)
        => database.DatabaseCaptureTracesListResultV1 | Promise<database.DatabaseCaptureTracesListResultV1>;
    getCapturedTrace?: (input: database.DatabaseCaptureTraceGetInputV1, context: PluginInvocationContext)
        => database.DatabaseCaptureTraceGetResultV1 | Promise<database.DatabaseCaptureTraceGetResultV1>;
    listCapturedLogs?: (input: database.DatabaseCaptureLogsListInputV1, context: PluginInvocationContext)
        => database.DatabaseCaptureLogsListResultV1 | Promise<database.DatabaseCaptureLogsListResultV1>;
    listCapturedEndpoints?: (input: database.DatabaseCaptureEndpointsListInputV1, context: PluginInvocationContext)
        => database.DatabaseCaptureEndpointsListResultV1 | Promise<database.DatabaseCaptureEndpointsListResultV1>;
    clearCapture?: (input: database.DatabaseCaptureClearInputV1, context: PluginInvocationContext)
        => database.DatabaseCaptureClearResultV1 | Promise<database.DatabaseCaptureClearResultV1>;
    configureCapture?: (input: database.DatabaseCaptureConfigureInputV1, context: PluginInvocationContext)
        => database.DatabaseCaptureConfigureResultV1 | Promise<database.DatabaseCaptureConfigureResultV1>;
}>;

/** The SDK validates each canonical operand/result; missing producers register no callable Action. */
export function createCaptureActions(producers: CapturePublicActionProducers): Record<string, PluginActionDefinition> {
    const actions: Record<string, PluginActionDefinition> = {};
    const common = { execution: { target: 'daemon' }, scopes: ['global'], surfaces: ['ui', 'cli', 'agent', 'mcp', 'plugin'] } as const;
    const readCapturedCosts = producers.readCapturedCosts;
    if (readCapturedCosts) {
        const metadata = databaseActionMetadata[database.TELEMETRY_COSTS_READ_ACTION_ID_V1];
        actions[databaseActionLocalIdV1(database.TELEMETRY_COSTS_READ_ACTION_ID_V1)] = {
            ...common, ...metadata,
            inputSchema: database.DatabaseCaptureCostsReadInputV1ProtocolSchema,
            resultSchema: database.DatabaseCaptureCostsReadResultV1ProtocolSchema,
            run: async (input: JsonValue, context: PluginInvocationContext) => projectNativeJsonValueForTransport(
                await readCapturedCosts(input as database.DatabaseCaptureCostsReadInputV1, context)),
        };
    }
    const captureStatus = producers.captureStatus;
    if (captureStatus) {
        const metadata = databaseActionMetadata[database.DATABASE_CAPTURE_STATUS_ACTION_ID_V1];
        actions[databaseActionLocalIdV1(database.DATABASE_CAPTURE_STATUS_ACTION_ID_V1)] = {
            ...common, ...metadata,
            inputSchema: database.DatabaseCaptureStatusInputV1ProtocolSchema,
            resultSchema: database.DatabaseCaptureStatusResultV1ProtocolSchema,
            // definePlugin admits this exact canonical input before invoking the producer.
            run: async (input: JsonValue, context: PluginInvocationContext) => projectNativeJsonValueForTransport(
                await captureStatus(input as database.DatabaseCaptureStatusInputV1, context)),
        };
    }
    const listCapturedQueries = producers.listCapturedQueries;
    if (listCapturedQueries) {
        const metadata = databaseActionMetadata[database.DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1];
        actions[databaseActionLocalIdV1(database.DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1)] = {
            ...common, ...metadata,
            inputSchema: database.DatabaseCaptureQueriesListInputV1ProtocolSchema,
            resultSchema: database.DatabaseCaptureQueriesListResultV1ProtocolSchema,
            // definePlugin admits this exact canonical input before invoking the producer.
            run: async (input: JsonValue, context: PluginInvocationContext) => projectNativeJsonValueForTransport(
                await listCapturedQueries(input as database.DatabaseCaptureQueriesListInputV1, context)),
        };
    }
    const getCapturedQuery = producers.getCapturedQuery;
    if (getCapturedQuery) {
        const metadata = databaseActionMetadata[database.DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1];
        actions[databaseActionLocalIdV1(database.DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1)] = {
            ...common, ...metadata,
            inputSchema: database.DatabaseCaptureQueryGetInputV1ProtocolSchema,
            resultSchema: database.DatabaseCaptureQueryGetResultV1ProtocolSchema,
            // definePlugin admits this exact canonical input before invoking the producer.
            run: async (input: JsonValue, context: PluginInvocationContext) => projectNativeJsonValueForTransport(
                await getCapturedQuery(input as database.DatabaseCaptureQueryGetInputV1, context)),
        };
    }
    const listCapturedTraces = producers.listCapturedTraces;
    if (listCapturedTraces) {
        const metadata = databaseActionMetadata[database.DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1];
        actions[databaseActionLocalIdV1(database.DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1)] = {
            ...common, ...metadata,
            inputSchema: database.DatabaseCaptureTracesListInputV1ProtocolSchema,
            resultSchema: database.DatabaseCaptureTracesListResultV1ProtocolSchema,
            // definePlugin admits this exact canonical input before invoking the producer.
            run: async (input: JsonValue, context: PluginInvocationContext) => projectNativeJsonValueForTransport(
                await listCapturedTraces(input as database.DatabaseCaptureTracesListInputV1, context)),
        };
    }
    const getCapturedTrace = producers.getCapturedTrace;
    if (getCapturedTrace) {
        const metadata = databaseActionMetadata[database.DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1];
        actions[databaseActionLocalIdV1(database.DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1)] = {
            ...common, ...metadata,
            inputSchema: database.DatabaseCaptureTraceGetInputV1ProtocolSchema,
            resultSchema: database.DatabaseCaptureTraceGetResultV1ProtocolSchema,
            // definePlugin admits this exact canonical input before invoking the producer.
            run: async (input: JsonValue, context: PluginInvocationContext) => projectNativeJsonValueForTransport(
                await getCapturedTrace(input as database.DatabaseCaptureTraceGetInputV1, context)),
        };
    }
    const listCapturedLogs = producers.listCapturedLogs;
    if (listCapturedLogs) {
        const metadata = databaseActionMetadata[database.DATABASE_CAPTURE_LOGS_LIST_ACTION_ID_V1];
        actions[databaseActionLocalIdV1(database.DATABASE_CAPTURE_LOGS_LIST_ACTION_ID_V1)] = {
            ...common, ...metadata,
            inputSchema: database.DatabaseCaptureLogsListInputV1ProtocolSchema,
            resultSchema: database.DatabaseCaptureLogsListResultV1ProtocolSchema,
            // definePlugin admits this exact canonical input before invoking the producer.
            run: async (input: JsonValue, context: PluginInvocationContext) => projectNativeJsonValueForTransport(
                await listCapturedLogs(input as database.DatabaseCaptureLogsListInputV1, context)),
        };
    }
    const listCapturedEndpoints = producers.listCapturedEndpoints;
    if (listCapturedEndpoints) {
        const metadata = databaseActionMetadata[database.DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1];
        actions[databaseActionLocalIdV1(database.DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1)] = {
            ...common, ...metadata,
            inputSchema: database.DatabaseCaptureEndpointsListInputV1ProtocolSchema,
            resultSchema: database.DatabaseCaptureEndpointsListResultV1ProtocolSchema,
            // definePlugin admits this exact canonical input before invoking the producer.
            run: async (input: JsonValue, context: PluginInvocationContext) => projectNativeJsonValueForTransport(
                await listCapturedEndpoints(input as database.DatabaseCaptureEndpointsListInputV1, context)),
        };
    }
    const clearCapture = producers.clearCapture;
    if (clearCapture) {
        const metadata = databaseActionMetadata[database.DATABASE_CAPTURE_CLEAR_ACTION_ID_V1];
        actions[databaseActionLocalIdV1(database.DATABASE_CAPTURE_CLEAR_ACTION_ID_V1)] = {
            ...common, ...metadata,
            inputSchema: database.DatabaseCaptureClearInputV1ProtocolSchema,
            resultSchema: database.DatabaseCaptureClearResultV1ProtocolSchema,
            // definePlugin admits this exact canonical input before invoking the producer.
            run: async (input: JsonValue, context: PluginInvocationContext) => projectNativeJsonValueForTransport(
                await clearCapture(input as database.DatabaseCaptureClearInputV1, context)),
        };
    }
    const configureCapture = producers.configureCapture;
    if (configureCapture) {
        const metadata = databaseActionMetadata[database.DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1];
        actions[databaseActionLocalIdV1(database.DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1)] = {
            ...common, ...metadata,
            inputSchema: database.DatabaseCaptureConfigureInputV1ProtocolSchema,
            resultSchema: database.DatabaseCaptureConfigureResultV1ProtocolSchema,
            // definePlugin admits this exact canonical input before invoking the producer.
            run: async (input: JsonValue, context: PluginInvocationContext) => projectNativeJsonValueForTransport(
                await configureCapture(input as database.DatabaseCaptureConfigureInputV1, context)),
        };
    }
    return actions;
}

/** The ACCESS/source owner supplies this admitted result. P5 does not derive a partition from operands. */
type AdmittedTelemetryRead = Awaited<ReturnType<NonNullable<DeploymentDatabasesServiceV1['admitTelemetryRead']>>>;

export type AdmittedCaptureSource = Readonly<{
    source: database.DatabaseCaptureSourceV1;
    partition: string;
    runtime: CaptureRuntime;
    analytics?: Pick<ReturnType<ReturnType<typeof createCaptureBackgroundOwner>['analyticsStore']>, 'lastSampleAt' | 'changeRevision'>;
    databaseMember?: DatabaseWorktreeTargetV1;
    collectorMachineId?: string;
    assignmentStamped?: boolean;
    readProductAnalytics?: AdmittedTelemetryRead['readProductAnalytics'];
    readFindingWorkflowSubject?: AdmittedTelemetryRead['readFindingWorkflowSubject'];
    capabilities?: import('./health.js').TelemetryCapabilities;
}>;
export type AdmittedCaptureScope = Omit<AdmittedCaptureSource, 'runtime' | 'analytics'>;
export type CaptureSourceInput = Pick<database.DatabaseCaptureQueriesListInputV1, 'source' | 'databaseTarget'>
    & Pick<database.DatabaseCaptureTraceGetInputV1, 'evidence'> & Pick<database.DatabaseCaptureQueryGetInputV1, 'kind'>;
export type CaptureSourceAdmission = (input: CaptureSourceInput, context: PluginInvocationContext,
    actionId: database.DatabaseActionIdV1 | import('./analytics/actionIds.js').AnalyticsCaptureReadActionId) => Promise<AdmittedCaptureScope>;

/** Actions and a demanded Resource share the exact same selected-source DTO projection. */
export function createCaptureSelectedSourceReaders(selected: AdmittedCaptureSource) {
    const machineId = selected.source.kind === 'worktree' ? selected.source.machineId : selected.collectorMachineId;
    const readSummaryPage = async (input: CaptureListInput) => {
        const { items, nextCursor } = await selected.runtime.store.listPage(input);
        return { ok: true as const, source: selected.source, items: [...items], ...(nextCursor && { nextCursor }) };
    };
    return {
        async readCapturedCosts(input: database.DatabaseCaptureCostsReadInputV1) {
            return { ok: true as const, source: selected.source, ...await readCaptureCostWindow(selected.runtime, {
                worktree: selected.partition, since: input.since, until: input.until, serviceName: input.serviceName,
                serviceVersion: input.serviceVersion, granularity: input.granularity,
                timeZoneOffsetMinutes: input.timeZoneOffsetMinutes, groupByRoute: input.groupByRoute,
            }) };
        },
        async captureStatus(_input: database.DatabaseCaptureStatusInputV1): Promise<Extract<database.DatabaseCaptureStatusResultV1, { ok: true }>> {
            const status = { ok: true as const, source: selected.source };
            const coverage = selected.runtime.ingest.readCoverage(selected.partition);
            if (selected.source.kind !== 'environment') return { ...status, coverage: await coverage };
            const analytics = selected.capabilities?.events === true ? selected.analytics : undefined;
            const analyticsRevision = analytics?.changeRevision(selected.partition);
            const [retainedCoverage, capture, events] = await Promise.all([
                coverage,
                selected.runtime.store.environmentStatus(selected.partition),
                analytics?.lastSampleAt(selected.partition).catch((error: unknown) => {
                    // Analytics schema creation can be deferred at the Machine reserve.
                    if (isPluginError(error) && error.code === 'daemon_database_quota_exceeded') return null;
                    throw error;
                }),
            ]);
            const writeStatus = selected.runtime.ingest.storageFull(selected.partition) ? { storageFull: true as const } : {};
            const observations = events === undefined ? capture : { ...capture, analyticsRevision,
                lastReceivedAt: events === null ? capture.lastReceivedAt : Math.max(events, capture.lastReceivedAt ?? 0),
                capabilityLastSampleAt: { ...capture.capabilityLastSampleAt, events },
            };
            if (selected.assignmentStamped === undefined) return { ...status, coverage: retainedCoverage, ...observations, ...writeStatus };
            const environmentReadiness = !selected.assignmentStamped ? 'redeploy_required'
                : observations.lastReceivedAt === null ? 'waiting_for_first_data' : 'receiving';
            return { ...status, coverage: retainedCoverage, ...observations, ...writeStatus, environmentReadiness };
        },
        async listCapturedQueries(input: database.DatabaseCaptureQueriesListInputV1,
            signal?: AbortSignal): Promise<Extract<database.DatabaseCaptureQueriesListResultV1, { ok: true }>> {
            const selection = { ...input.page, since: input.since, until: input.until,
                traceId: input.traceId, worktree: selected.partition, databaseMember: selected.databaseMember };
            if ('queryView' in input) {
                if (!selection.databaseMember) throw new PluginError({ code: 'capture_source_unavailable',
                    details: { reason: 'database_binding_unavailable' } });
                return { ok: true as const, source: selected.source, ...await createCaptureReader(selected.runtime.store)
                    .groupedQueries({ ...selection, databaseMember: selection.databaseMember }, input.queryView, signal) };
            }
            return readSummaryPage({ ...selection, kind: 'databaseActivity' });
        },
        async getCapturedQuery(input: database.DatabaseCaptureQueryGetInputV1) {
            const selection = selected.databaseMember ? { databaseMember: selected.databaseMember }
                : input.kind ? { kind: input.kind } : undefined;
            const detail = await selected.runtime.store.detail(selected.partition, input.id, selection);
            // App log text has known patterns masked, but the producer cannot identify arbitrary app secrets.
            return { ok: true as const, source: selected.source,
                detail: detail?.log === undefined ? detail : { ...detail, secretMasking: 'incomplete' } };
        },
        async listCapturedTraces(input: database.DatabaseCaptureTracesListInputV1) {
            return readSummaryPage({ ...input.page, since: input.since, until: input.until, worktree: selected.partition, kind: 'span',
                endpoint: input.endpoint,
                ...(input.appLlmCalls ? { appLlmCalls: input.appLlmCalls } : { spanKind: 2 }) });
        },
        async getCapturedTrace(input: database.DatabaseCaptureTraceGetInputV1, context?: Readonly<{ signal?: AbortSignal }>): Promise<database.DatabaseCaptureTraceGetResultV1> {
            const { source, runtime, partition, readFindingWorkflowSubject } = selected;
            const { findingId, workflowFindingId } = input;
            if (workflowFindingId !== undefined && (source.kind !== 'environment' || !readFindingWorkflowSubject)) {
                return { ok: false, status: 'unavailable', code: 'capture_source_unavailable', reason: 'database_binding_unavailable' };
            }
            const applicationEvidenceOnly = input.evidence === 'application';
            const trace = await createCaptureReader(runtime.store).trace({ worktree: partition,
                databaseMember: selected.databaseMember, applicationEvidenceOnly, traceId: input.traceId, pageSize: input.page.limit,
                includeWorktreeRepetitions: source.kind === 'worktree' && selected.databaseMember === undefined && machineId !== undefined && !applicationEvidenceOnly }, context?.signal);
            if (!trace.retained) {
                return { ok: false, status: 'unavailable', code: 'capture_read_expired', reason: 'trace_expired' };
            }
            const { databaseMember } = selected;
            const scopedRepetitions = databaseMember
                ? trace.repeatedQueries.map(repetition => ({ ...repetition, databaseTarget: databaseMember })) : undefined;
            const repetitions = scopedRepetitions ?? trace.worktreeRepetitions ?? trace.repeatedQueries;
            const findingIdentities = scopedRepetitions ? new Map<RepeatedQueryEvidence, string>() : undefined;
            let workflowEvidence: RepeatedQueryEvidence | undefined;
            const findings = machineId === undefined || (databaseMember && repetitions.length === 0)
                ? undefined
                : [...projectCaptureFindings({
                    source, sourceScope: { serverId: source.serverId, machineId }, pageSize: input.page.limit,
                    coverage: await runtime.ingest.readCoverage(partition),
                }, databaseMember ? trace.scopedSpans ?? [] : trace.summaries, repetitions,
                !findingIdentities && workflowFindingId === undefined ? undefined : (finding, repetition) => {
                    findingIdentities?.set(repetition, finding.evidenceIdentity);
                    if (finding.kind === 'suspected_n_plus_one' && finding.evidenceIdentity === workflowFindingId) workflowEvidence = repetition;
                })];
            const selectedFinding = findingId === undefined ? undefined : findings?.find(finding => finding.evidenceIdentity === findingId);
            if (findingId !== undefined && !selectedFinding) {
                return { ok: false, status: 'unavailable', code: 'capture_read_expired', reason: 'finding_expired' };
            }
            let workflowSubject;
            if (workflowFindingId !== undefined) {
                if (!workflowEvidence) {
                    return { ok: false, status: 'unavailable', code: 'capture_read_expired', reason: 'finding_expired' };
                }
                const endpointKeys = await runtime.store.traceDatabaseMemberKeys(partition, input.traceId, 'otlp');
                const endpointKey = readCaptureFindingEndpointKey(workflowEvidence, endpointKeys);
                workflowSubject = endpointKey === undefined ? undefined : await readFindingWorkflowSubject?.(endpointKey);
                if (!workflowSubject) {
                    return { ok: false, status: 'unavailable', code: 'capture_source_unavailable', reason: 'database_binding_unavailable' };
                }
            }
            return { ok: true as const, source, traceId: input.traceId, summaries: [...trace.summaries],
                repeatedQueries: trace.repeatedQueries.map((query, index) => {
                    const findingEvidenceIdentity = findingIdentities?.get(scopedRepetitions?.[index] ?? query);
                    return { ...query, observationIds: [...query.observationIds], callsites: [...query.callsites],
                        ...(findingEvidenceIdentity === undefined ? {} : { findingEvidenceIdentity }) };
                }),
                slowChildSpans: trace.slowChildSpans, logCorrelations: trace.logCorrelations,
                ...(findings && { findings: selectedFinding ? [selectedFinding] : findings }),
                ...(workflowSubject && { workflowSubject }) };
        },
        async listCapturedLogs(input: database.DatabaseCaptureLogsListInputV1) {
            return readSummaryPage({ ...input.page, since: input.since, until: input.until,
                serviceName: input.serviceName, severityNumber: input.severityNumber,
                worktree: selected.partition, kind: 'log' });
        },
        async listCapturedEndpoints(input: database.DatabaseCaptureEndpointsListInputV1) {
            const { source, runtime, partition } = selected;
            if (input.orderBy && input.page.before) throw new PluginError({ code: 'invalid_parameters', message: 'A ranked endpoint read has no continuation.' });
            const reader = createCaptureReader(runtime.store);
            const window = { since: input.since, until: input.until, worktree: partition };
            const items = await reader.endpoints({ ...input.page, ...window, pageSize: input.page.limit,
                endpoint: input.endpoint, route: input.route, orderBy: input.orderBy });
            // An empty first page can still have requests without a route template.
            const hasCapturedRequests = items.length === 0 && !input.page.before && !input.endpoint && !input.route
                && (await reader.requests({ ...window, limit: 1 })).length > 0;
            const last = items.at(-1);
            const finding = input.endpoint && last && machineId ? projectCaptureEndpointFinding({
                source, sourceScope: { serverId: source.serverId, machineId }, pageSize: input.page.limit,
                coverage: await runtime.ingest.readCoverage(partition, input.since),
            }, input, last) : undefined;
            return { ok: true as const, source, items: [...items], ...(finding && { finding }),
                ...(hasCapturedRequests && { hasCapturedRequests: true as const }),
                ...(!input.endpoint && !input.orderBy && last && items.length === input.page.limit
                    ? { nextCursor: { serviceName: last.serviceName, method: last.method, route: last.route } } : {}) };
        },
        async clearCapture(input: database.DatabaseCaptureClearInputV1) {
            await selected.runtime.clear(selected.partition);
            return { ok: true as const };
        },
    };
}

/** One source-owner admission precedes each finite Action. A Resource retains the same admitted readers. */
export function createCapturePublicActionProducers(options: Readonly<{
    admitSource: CaptureSourceAdmission;
    acquireRuntime: ReturnType<typeof createCaptureBackgroundOwner>['acquireRuntime'];
    analyticsStore?: ReturnType<typeof createCaptureBackgroundOwner>['analyticsStore'];
    readWorktreeLaunchStatus: ReturnType<typeof createCaptureBackgroundOwner>['readWorktreeLaunchStatus'];
    configureCapture?: CapturePublicActionProducers['configureCapture'];
}>): CapturePublicActionProducers {
    async function withSource<T>(input: CaptureSourceInput, context: PluginInvocationContext,
        actionId: database.DatabaseActionIdV1,
        read: (readers: ReturnType<typeof createCaptureSelectedSourceReaders>, partition: string) => Promise<T>): Promise<T> {
        const scope = await options.admitSource(input, context, actionId);
        const lease = await options.acquireRuntime(context);
        try {
            return await read(createCaptureSelectedSourceReaders({
                ...scope, runtime: lease.runtime, analytics: options.analyticsStore?.(context),
            }), scope.partition);
        }
        finally { await lease.release(); }
    }
    return {
        async readCapturedCosts(input, context) {
            return withSource(input, context, database.TELEMETRY_COSTS_READ_ACTION_ID_V1, readers => readers.readCapturedCosts(input));
        },
        async captureStatus(input, context) {
            return withSource(input, context, database.DATABASE_CAPTURE_STATUS_ACTION_ID_V1, async (readers, partition) => {
                const status = await readers.captureStatus(input);
                if (status.source.kind !== 'worktree') return status;
                return { ...status, ...await readWorktreeCaptureSetup(context.services.storage.account, status.source,
                    partition, options.readWorktreeLaunchStatus) };
            });
        },
        async listCapturedQueries(input, context) {
            return withSource(input, context, database.DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1, readers => readers.listCapturedQueries(input, context.signal));
        },
        async getCapturedQuery(input, context) {
            return withSource(input, context, database.DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1, readers => readers.getCapturedQuery(input));
        },
        async listCapturedTraces(input, context) {
            return withSource(input, context, database.DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1, readers => readers.listCapturedTraces(input));
        },
        async getCapturedTrace(input, context) {
            return withSource(input, context, database.DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1, readers => readers.getCapturedTrace(input, context));
        },
        async listCapturedLogs(input, context) {
            return withSource(input, context, database.DATABASE_CAPTURE_LOGS_LIST_ACTION_ID_V1, readers => readers.listCapturedLogs(input));
        },
        async listCapturedEndpoints(input, context) {
            return withSource(input, context, database.DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1, readers => readers.listCapturedEndpoints(input));
        },
        async clearCapture(input, context) {
            return withSource(input, context, database.DATABASE_CAPTURE_CLEAR_ACTION_ID_V1, async (readers, partition) => {
                const result = await readers.clearCapture(input);
                if (input.source.kind === 'environment') await options.analyticsStore?.(context).clear(partition);
                return result;
            });
        },
        ...(options.configureCapture ? { configureCapture: options.configureCapture } : {}),
    };
}
