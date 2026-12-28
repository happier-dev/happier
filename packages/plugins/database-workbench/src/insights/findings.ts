import { computeCanonicalDomainSeparatedDigest, createCanonicalJsonSigningInput, PluginError, selectCurrentTargetedContribution,
    type JsonValue, type PluginInvocationContext, type TargetedContributionAdmittedEntry } from '@happier-dev/plugin-sdk';
import type { AdmittedTargetedOperationExecutionHandle } from '@happier-dev/plugin-sdk/actions';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { DATABASE_CAPTURE_RESOURCE_REF_V1, DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1, DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1,
    DatabaseCaptureTraceGetResultV1Schema, databaseActionLocalIdV1 } from '@happier-dev/database-protocol';
import {
    DATABASE_INSIGHT_SOURCES_POINT_REF_V1,
    type DatabaseInsightSourceOperationSchemasV1,
    type DatabaseInsightSourceReadSchemasV1,
    type DatabaseFindingDismissInputV1,
    type DatabaseFindingObservationV1,
    type DatabaseFindingReadInputV1,
    type DatabaseFindingReadResultV1,
    type DatabaseFindingV1,
    type DatabaseFindingsListInputV1,
    type DatabaseOperationResultV1,
    type DatabaseStatsObservationV1,
    type DatabaseStatsReadV1,
} from '@happier-dev/plugin-sdk/database';
import type { DatabaseActionProducers } from '../actions.js';
import type { DatabaseOperationAdmission, ExecuteResolvedDatabaseOperation } from '../runtime.js';
import { workbenchTargetKey } from '../targetIdentity.js';
import { buildDatabaseFindingBriefV1 } from './brief.js';
import { databaseStatementSummary, isDatabaseIndexUnused, readStatementFindingReason, readTableFindingReason,
    selectDatabaseStatement } from './presentation.js';

type AvailableStats = Exclude<Extract<DatabaseStatsObservationV1, { status: 'available' }>, { group: 'indexAdvice' }>;
type Summary = DatabaseFindingObservationV1['summary'];
type FindingRow = Readonly<{ recordKey: string; summary: Summary;
    object?: DatabaseFindingV1['object'];
    reason: DatabaseFindingV1['reason'];
    normalizedShape?: string; omittedTextReason?: string; activity?: DatabaseFindingV1['activity'] }>;
type StatsResult = Extract<DatabaseOperationResultV1, { operation: 'stats.read' }> | Extract<DatabaseOperationResultV1, { ok: false }>;

function dismissalStorageKey(accountId: string, targetKey: string, evidenceKey: string): string {
    return `finding-dismissal/${computeCanonicalDomainSeparatedDigest('happier.database.finding-dismissal.v1', [
        accountId, targetKey, evidenceKey,
    ])}`;
}

type ProductionFindingOperand = Extract<DatabaseFindingDismissInputV1, { source: unknown }>;

/** `'source' in input` does not narrow a union whose other member carries a JSON index signature. */
function isProductionFindingOperand<T extends object>(input: T): input is Extract<T, { source: unknown }> {
    return 'source' in input;
}

async function productionDismissalKey({ source, evidenceKey }: ProductionFindingOperand, context: PluginInvocationContext) {
    const accountId = context.requesterAccount?.accountId;
    if (!accountId) throw new PluginError({ code: 'plugin_service_unavailable' });
    const deployments = context.services.deploymentDatabases;
    if (!deployments?.admitTelemetryRead) throw new PluginError({ code: 'deployment_target_role_unavailable' });
    const { serverId, environmentId } = source;
    const { environment } = await deployments.admitTelemetryRead({ serverId, environmentId });
    const targetKey = createCanonicalJsonSigningInput({
        kind: source.kind, serverId: environment.serverId, environmentId: environment.environmentId,
    });
    return dismissalStorageKey(accountId, targetKey, evidenceKey);
}

type InsightSourceRole = 'list' | 'detail';
type InsightSourceOperationResult<Role extends InsightSourceRole> =
    ReturnType<(typeof DatabaseInsightSourceOperationSchemasV1)[`${Role}Result`]['parse']>;
type AdmittedSource = {
    contributor: TargetedContributionAdmittedEntry['contributor'];
    protocol: typeof DATABASE_INSIGHT_SOURCES_POINT_REF_V1.protocol;
    operations: { [Role in InsightSourceRole]: AdmittedTargetedOperationExecutionHandle<JsonValue, InsightSourceOperationResult<Role>, Role> };
};
type InsightSourceReadInput = ReturnType<typeof DatabaseInsightSourceReadSchemasV1.input.parse>;
const sourcePoint = {
    targetPluginId: DATABASE_INSIGHT_SOURCES_POINT_REF_V1.pluginId,
    id: DATABASE_INSIGHT_SOURCES_POINT_REF_V1.pointId,
    protocol: DATABASE_INSIGHT_SOURCES_POINT_REF_V1.protocol,
};

/** Keys identify native rows within their resolved binding, without retaining
 * an independent finding record. */
function rowsFor(stats: AvailableStats, request: DatabaseStatsReadV1): FindingRow[] {
    const key = (identity: string) => computeCanonicalDomainSeparatedDigest('happier.database.finding-row.v1', [
        stats.intervalBasis.bindingKey, stats.group, identity,
    ]);
    switch (stats.group) {
        case 'statements': {
            const listTimeMs = request.group === 'statements' && request.selection.statementKey === undefined
                ? stats.data.reduce((total, row) => total + row.totalTimeMs, 0)
                : undefined;
            return stats.data.map(row => ({ recordKey: row.key,
                summary: databaseStatementSummary(row),
                reason: readStatementFindingReason(row, listTimeMs),
                ...(row.shape === undefined ? {} : { normalizedShape: row.shape }),
                ...(row.omittedTextReason === undefined ? {} : { omittedTextReason: row.omittedTextReason }),
            }));
        }
        case 'tables': return stats.data.map(row => ({ recordKey: key(createCanonicalJsonSigningInput(row.relation)),
            object: { kind: 'table', relation: row.relation },
            reason: readTableFindingReason(row),
            summary: { records: 1,
                ...(row.size === undefined ? {} : { size: { bytes: row.size.bytes } }),
                maintenance: {
                    ...(row.estimatedRows === undefined ? {} : { estimatedRows: row.estimatedRows }),
                    ...(row.liveRows === undefined ? {} : { liveRows: row.liveRows }),
                    ...(row.deadRows === undefined ? {} : { deadRows: row.deadRows }),
                    ...(row.sequentialScans === undefined ? {} : { sequentialScans: row.sequentialScans }),
                    ...(row.indexScans === undefined ? {} : { indexScans: row.indexScans }),
                    ...(row.rowsRead === undefined ? {} : { rowsRead: row.rowsRead }),
                    ...(row.inserted === undefined ? {} : { inserted: row.inserted }),
                    ...(row.updated === undefined ? {} : { updated: row.updated }),
                    ...(row.deleted === undefined ? {} : { deleted: row.deleted }),
                },
            },
        }));
        case 'indexes': return stats.data.map(row => ({
            recordKey: key(createCanonicalJsonSigningInput({ relation: row.relation, name: row.name })),
            object: { kind: 'index', relation: row.relation, name: row.name },
            reason: isDatabaseIndexUnused(row) ? 'unused_index' : undefined,
            summary: { records: 1, index: {
                ...(row.scans === undefined ? {} : { scans: row.scans }),
                ...(row.tuplesRead === undefined ? {} : { tuplesRead: row.tuplesRead }),
                ...(row.tuplesFetched === undefined ? {} : { tuplesFetched: row.tuplesFetched }),
                ...(row.bytes === undefined ? {} : { bytes: row.bytes }),
            } },
        }));
        case 'activity': return stats.data.map(row => ({ recordKey: row.key,
            summary: { records: 1, blocking: { blockers: row.blockingKeys.length } },
            reason: row.blockingKeys.length > 0 ? 'blocked' : undefined,
            ...(row.shape === undefined ? {} : { normalizedShape: row.shape }),
            ...(row.omittedTextReason === undefined ? {} : { omittedTextReason: row.omittedTextReason }),
            activity: {
                ...(row.waitClass === undefined ? {} : { waitClass: row.waitClass }),
                ...(row.waitEvent === undefined ? {} : { waitEvent: row.waitEvent }),
                ...(row.transactionStartedAt === undefined ? {} : { transactionStartedAt: row.transactionStartedAt }),
                ...(row.queryStartedAt === undefined ? {} : { queryStartedAt: row.queryStartedAt }),
                blockingKeys: row.blockingKeys,
            },
        }));
        case 'size': return [{ recordKey: key(createCanonicalJsonSigningInput(stats.scope)),
            summary: { records: 1, size: { bytes: stats.data.bytes } }, reason: undefined }];
    }
}

/** Only project totals whose value is known for every displayed row. Native
 * counters remain decimal strings, including values above Number's precision. */
function sumCounters(rows: readonly Readonly<Record<string, string | undefined>>[]): Record<string, string> {
    const result: Record<string, string> = {};
    for (const field of Object.keys(rows[0] ?? {})) {
        let total = 0n;
        let complete = true;
        for (const row of rows) {
            const value = row[field];
            if (value === undefined) { complete = false; break; }
            total += BigInt(value);
        }
        if (complete) result[field] = total.toString();
    }
    return result;
}

function summaryFor(stats: AvailableStats, rows: readonly FindingRow[]): Summary {
    const summary: Summary = { records: rows.length };
    switch (stats.group) {
        case 'statements': return { ...summary,
            ...sumCounters(stats.data.map(row => ({ calls: row.calls, rows: row.rows }))),
            totalTimeMs: stats.data.reduce((total, row) => total + row.totalTimeMs, 0),
        };
        case 'tables': return { ...summary,
            maintenance: sumCounters(rows.map(row => row.summary.maintenance ?? {})),
            ...(rows.every(row => row.summary.size !== undefined) && rows.length > 0
                ? { size: { bytes: rows.flatMap(row => row.summary.size ? [row.summary.size] : [])
                    .reduce((total, size) => total + BigInt(size.bytes), 0n).toString() } } : {}),
        };
        case 'indexes': return { ...summary, index: sumCounters(rows.map(row => row.summary.index ?? {})) };
        case 'activity': return { ...summary, blocking: {
            blockers: stats.data.reduce((total, row) => total + row.blockingKeys.length, 0),
        } };
        case 'size': return { ...summary, size: { bytes: stats.data.bytes } };
    }
}

/** The native stats completion and finding Actions share this content-free projection. */
export function projectDatabaseFinding(stats: AvailableStats, request: DatabaseStatsReadV1,
    sourceScope: DatabaseFindingObservationV1['sourceScope'], context: PluginInvocationContext) {
    if (!context.invocationId) throw new PluginError({ code: 'plugin_service_unavailable',
        message: 'Completed database findings require native Action identity.' });
    const rows = rowsFor(stats, request);
    const observation = {
        v: 1, sourceRef: { pluginId: context.plugin.id,
            localId: databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1) },
        sourceScope,
        evidenceIdentity: computeCanonicalDomainSeparatedDigest('happier.database.completed-finding-read.v1', [
            context.invocationId, String(stats.observedAtMs), createCanonicalJsonSigningInput(stats.intervalBasis),
        ]),
        kind: stats.group, observedWindow: { fromMs: stats.observedAtMs, toMs: stats.observedAtMs },
        coverage: stats.coverage,
        summary: summaryFor(stats, rows),
    } satisfies DatabaseFindingObservationV1;
    return { observation, rows };
}

/** Native stats owns connection custody, demand reuse, SQL and sanitization.
 * This producer only projects completed evidence and rereads selected keys. */
export function createDatabaseInsightProducers(options: Readonly<{
    executeResolvedOperation: ExecuteResolvedDatabaseOperation;
    admit: DatabaseOperationAdmission;
}>): Required<Pick<DatabaseActionProducers, 'listFindings' | 'readFinding' | 'readInsightSource' | 'dismissFinding' | 'buildInsightBrief'>> {
    async function read(input: DatabaseFindingsListInputV1, context: PluginInvocationContext) {
        if (input.request.group === 'indexAdvice') return { ok: false as const, status: 'unavailable' as const,
            code: 'database_stats_unavailable', reason: 'unsupported_group' };
        // The existing operation owner pairs this operand with its stats result;
        // its broader union does not express the input/output correspondence.
        const execution = await options.executeResolvedOperation({ operation: 'stats.read', target: input.target,
            request: input.request, ...(input.subscriptionId === undefined ? {} : { subscriptionId: input.subscriptionId }) }, context);
        const result = execution.result as StatsResult;
        if (!result.ok) return result;
        const stats = result.observation;
        if (stats.status === 'unavailable') return { ok: false as const, status: 'unavailable' as const,
            code: 'database_stats_unavailable' as const, reason: stats.reason, observation: stats };
        if (stats.group === 'indexAdvice') return { ok: false as const, status: 'unavailable' as const,
            code: 'database_stats_unavailable', reason: 'unsupported_group' };
        if (!execution.projectFinding) throw new PluginError({ code: 'plugin_service_unavailable',
            message: 'Completed database findings require native Action identity.' });
        return { ok: true as const, ...execution.projectFinding(), stats };
    }
    const readFinding = async (input: DatabaseFindingReadInputV1, context: PluginInvocationContext): Promise<DatabaseFindingReadResultV1> => {
        const request = input.request.group === 'statements'
            ? selectDatabaseStatement(input.request, input.recordKey)
            : input.request.group === 'activity'
                ? { ...input.request, selection: { ...input.request.selection,
                    page: { ...input.request.selection.page, offset: 0 }, activityKey: input.recordKey } }
                : input.request;
        const result = await read({ ...input, request }, context);
        if (!result.ok) {
            if (!('observation' in result)) return result;
            const { observation: _observation, ...failure } = result;
            return failure;
        }
        const row = result.rows.find(candidate => candidate.recordKey === input.recordKey);
        if (!row) return { ok: false, status: 'unavailable', code: 'database_finding_expired', reason: 'row_evicted' };
        const { recordKey: _recordKey, reason, ...detail } = row;
        return { ok: true, finding: { ...result.observation, ...detail, ...(reason ? { reason } : {}), target: input.target,
            verification: { read: request, basis: result.stats.intervalBasis } } };
    };
    function readInsightSource(input: Extract<InsightSourceReadInput, { role: 'detail' }>, context: PluginInvocationContext):
        Promise<ReturnType<typeof DatabaseInsightSourceOperationSchemasV1.detailResult.parse>>;
    function readInsightSource(input: InsightSourceReadInput, context: PluginInvocationContext):
        Promise<ReturnType<typeof DatabaseInsightSourceReadSchemasV1.result.parse>>;
    async function readInsightSource(input: InsightSourceReadInput, context: PluginInvocationContext) {
        const { target, role } = input;
        await options.admit({ input: { operation: 'describe', target }, context, access: 'read' });
        const current = await selectCurrentTargetedContribution<AdmittedSource>({
            service: context.services.targetedContributions, point: sourcePoint,
            selection: input.sourceSelection, operationRole: role, signal: context.signal,
        });
        if (current.kind === 'unavailable') return { ok: false as const, status: 'unavailable' as const,
            code: 'database_insight_source_unavailable', reason: current.reason };
        const operations = current.contribution.operations;
        const execution = { signal: context.signal, expectedSelectedConnectedAccountRef: null };
        if (input.role === 'list') {
            return context.services.actions.executeAdmittedTargetedOperation(operations.list,
                projectNativeJsonValueForTransport({ target }), execution);
        }
        return context.services.actions.executeAdmittedTargetedOperation(operations.detail,
            projectNativeJsonValueForTransport({ target, recordKey: input.recordKey }), execution);
    }
    return {
        async listFindings(input, context) {
            const result = await read(input, context);
            if (!result.ok) return result;
            const accountId = context.requesterAccount?.accountId;
            const rows = result.rows.flatMap(({ reason, ...row }) => reason ? [{ ...row, reason }] : []);
            const entry = ({ recordKey, summary, object, normalizedShape, reason }: (typeof rows)[number]) => ({
                recordKey, summary, reason, ...(object === undefined ? {} : { object }),
                ...(result.stats.group === 'statements' && normalizedShape !== undefined ? { normalizedShape } : {}),
            });
            const page = { ok: true as const, observation: result.observation, completeness: result.stats.completeness };
            if (!accountId || rows.length === 0) return { ...page, findings: rows.map(entry) };
            const targetKey = workbenchTargetKey(input.target);
            const projected = rows.map(row => {
                // A person dismisses one problem of one object. Its counters move on every look, so they are not part of it;
                // another reason, or a new blocked transaction of the same session, is another problem.
                const dismissalKey = computeCanonicalDomainSeparatedDigest('happier.database.finding-problem.v1', [
                    result.stats.intervalBasis.bindingKey, result.stats.group, row.recordKey, row.reason,
                    row.activity?.transactionStartedAt ?? '',
                ]);
                return { ...entry(row), dismissalKey };
            });
            const keys = projected.map(({ dismissalKey }) => dismissalStorageKey(accountId, targetKey, dismissalKey));
            const dismissed = await context.services.storage.daemon.getMany(keys, { signal: context.signal });
            return { ...page, findings: projected.filter((_, index) => dismissed[index] !== true) };
        },
        async readFinding(input, context) {
            if (!isProductionFindingOperand(input)) return readFinding(input, context);
            const key = await productionDismissalKey(input, context);
            const dismissed = await context.services.storage.daemon.get(key, { signal: context.signal });
            return { ok: true, dismissed: dismissed === true };
        },
        readInsightSource,
        async dismissFinding(input, context) {
            if ('source' in input) {
                const key = await productionDismissalKey(input, context);
                await context.services.storage.daemon.set(key, true, { signal: context.signal });
                return { ok: true };
            }
            const { target, dismissalKey } = input;
            const accountId = context.requesterAccount?.accountId;
            if (!accountId) throw new PluginError({ code: 'plugin_service_unavailable' });
            await options.admit({ input: { operation: 'describe', target }, context, access: 'read' });
            await context.services.storage.daemon.set(dismissalStorageKey(accountId, workbenchTargetKey(target), dismissalKey), true, { signal: context.signal });
            return { ok: true };
        },
        async buildInsightBrief(input, context) {
            if ('task' in input) return { ok: true, brief: buildDatabaseFindingBriefV1(input.task) };
            if ('captureSelection' in input) {
                const result = DatabaseCaptureTraceGetResultV1Schema.parse(await context.services.actions.execute({
                    pluginId: DATABASE_CAPTURE_RESOURCE_REF_V1.pluginId,
                    localId: databaseActionLocalIdV1(DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1),
                }, projectNativeJsonValueForTransport(input.captureSelection), { signal: context.signal }));
                if (!result.ok) return result;
                const [finding] = result.findings ?? [];
                if (!finding) throw new PluginError({ code: 'plugin_service_unavailable' });
                return { ok: true, brief: buildDatabaseFindingBriefV1(finding) };
            }
            if ('indexAdvice' in input) {
                const { target, request } = input;
                await options.admit({ input: { operation: 'stats.read', target, request }, context, access: 'read' });
                return { ok: true, brief: buildDatabaseFindingBriefV1(input) };
            }
            if ('sourceSelection' in input) {
                const { baseline, ...sourceInput } = input;
                const result = await readInsightSource({ ...sourceInput, role: 'detail' }, context);
                if (!result.ok) return result;
                return { ok: true, brief: buildDatabaseFindingBriefV1({ sourceInput, finding: result.finding, baseline }) };
            }
            const result = await readFinding(input, context);
            if (!result.ok) return result;
            return { ok: true, brief: buildDatabaseFindingBriefV1(result.finding, input.baseline) };
        },
    };
}
