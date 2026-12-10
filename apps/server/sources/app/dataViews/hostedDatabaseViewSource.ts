import type { DataView } from '@prisma/client';
import { bindSavedDatabaseQueryParametersV1, SavedDatabaseQueryRefV1Schema } from '@happier-dev/database-protocol/v1';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { deriveMetricSeriesRange } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import type { WorkflowSeriesCondition } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { projectAnalyticsViewSeries, type AnalyticsViewSeriesResult } from '@happier-dev/plugins-analytics-views/view-series';
import { HostedDatabaseViewDefinitionSchema } from './hostedDataViewPublication';
import { DatabaseConnectionRefV1Schema, DatabaseStatementV1Schema } from '@happier-dev/plugin-sdk/database';
import { parseDatabaseConnectionUrl, DatabaseConnectionUrlError, type DatabaseTls } from '@happier-dev/databases/connection';
import { openPostgresqlConnection } from '@happier-dev/databases/connection/postgresql';
import { openMysqlConnection } from '@happier-dev/databases/connection/mysql';
import { decryptString } from '@/modules/encrypt';
import { sealHostedDataViewRunProjection } from './hostedDataViewRunProjection';
import { openOutboundTcp } from '@/app/net/outboundIdentityFetch';
import { hostedDatabaseOutboundNetworkPolicy, OutboundIdentityEndpointError,
    type OutboundNetworkPolicy } from '@/app/net/outboundIdentityNetworkPolicy';

export type HostedViewAlertSeriesRequest = Readonly<{
    scheduledFor: number;
    seasonality: WorkflowSeriesCondition['seasonality'];
}>;

type DatabaseEngine = 'postgresql' | 'mysql';
type TcpPolicy = OutboundNetworkPolicy & Readonly<{ allowedPorts: readonly number[] }>;

interface HostedDatabaseViewSourceInput {
    readonly view: DataView;
    readonly expectedRevision: number;
    /** The worker's run-bound Saved Secret read; never persisted or logged here. */
    readonly secretValue: string;
    readonly signal: AbortSignal;
    readonly leaseExpiresAt: Date;
    readonly alertSeries?: HostedViewAlertSeriesRequest;
    readonly digestScheduledFor?: number;
    /** Internal self-host policy only; never derived from the query or Saved Secret. */
    readonly networkPolicy?: TcpPolicy;
    /** Deployment-owned trust anchor for a verified private database endpoint. */
    readonly tls?: DatabaseTls;
}

interface HostedDatabaseViewSourceSuccess {
    readonly status: 200;
    readonly body: Readonly<{ ok: true; projectionCiphertext: Uint8Array; rowCount: number; metricSeries?: AnalyticsViewSeriesResult; cleanupCode?: 'database_cleanup_failed' }>;
}

interface HostedDatabaseViewSourceRefusal {
    readonly status: number;
    readonly body: Readonly<{ ok: false; code: string; cleanupCode?: 'database_cleanup_failed' }>;
}

type HostedDatabaseViewSourceResult = HostedDatabaseViewSourceSuccess | HostedDatabaseViewSourceRefusal;

function refuse(status: number, code: string): HostedDatabaseViewSourceRefusal {
    return { status, body: { ok: false, code } };
}

function isDatabaseEngine(value: string | null): value is DatabaseEngine {
    return value === 'postgresql' || value === 'mysql';
}

/** Execute one admitted read; the worker owns run admission and Saved Secret acquisition. */
export async function runHostedDatabaseViewSource(input: HostedDatabaseViewSourceInput): Promise<HostedDatabaseViewSourceResult> {
    const { view } = input;
    if (view.sourceKind !== 'database_query' || !isDatabaseEngine(view.engine)
        || !view.credentialResourceId || view.credentialRevision === null) return refuse(400, 'invalid_data_view_source');
    if (view.invalidatedAt || view.revision !== input.expectedRevision) return refuse(409, 'data_view_revision_invalidated');
    if (!Number.isSafeInteger(view.rowLimit) || view.rowLimit < 1 || view.rowLimit > 1000
        || !Number.isSafeInteger(view.outputBytesLimit) || view.outputBytesLimit < 1 || view.outputBytesLimit > 65536) {
        return refuse(409, 'data_view_invalid_limits');
    }
    if (input.signal.aborted) return refuse(409, 'database_cancelled');
    const remainingMs = input.leaseExpiresAt.getTime() - Date.now();
    if (!Number.isFinite(remainingMs) || remainingMs <= 0) return refuse(409, 'data_view_lease_expired');

    let statement: ReturnType<typeof DatabaseStatementV1Schema.parse>;
    let connectionRef: ReturnType<typeof DatabaseConnectionRefV1Schema.parse>;
    let projectionInput: Omit<Parameters<typeof projectAnalyticsViewSeries>[0], 'result'> | undefined;
    try {
        const content: unknown = JSON.parse(decryptString(
            ['storage', 'dataViews', view.accountId, view.id], new Uint8Array(view.hostedSourceCiphertext),
        ));
        if (!content || typeof content !== 'object' || !('statement' in content)) throw new Error('missing statement');
        statement = DatabaseStatementV1Schema.parse(content.statement);
        connectionRef = DatabaseConnectionRefV1Schema.parse('connectionRef' in content ? content.connectionRef : undefined);
        if (connectionRef.ownerAccountId !== view.accountId) return refuse(409, 'data_view_source_unavailable');
        const hasSeries = 'series' in content && content.series !== undefined;
        if (input.alertSeries && !hasSeries) return refuse(409, 'period_measure_mapping_required');
        const scheduledFor = input.alertSeries?.scheduledFor ?? input.digestScheduledFor;
        if (scheduledFor !== undefined && hasSeries) {
            const definition = HostedDatabaseViewDefinitionSchema.parse(content);
            const ref = view.sourceRef;
            if (!definition.series || !ref || typeof ref !== 'object' || Array.isArray(ref)
                || !('kind' in ref) || ref.kind !== 'saved_database_query'
                || !('ownerAccountId' in ref) || !('rowId' in ref) || !('revision' in ref)) {
                return refuse(409, 'data_view_source_unavailable');
            }
            const queryRef = SavedDatabaseQueryRefV1Schema.parse({
                ownerAccountId: ref.ownerAccountId, rowId: ref.rowId, revision: ref.revision,
            });
            const range = deriveMetricSeriesRange(scheduledFor, definition.series.granularity, input.alertSeries?.seasonality ?? 'none');
            const rebound = bindSavedDatabaseQueryParametersV1({ range, parameters: statement.parameters },
                { connectionRef, sql: statement.sql, parameters: definition.parameters });
            statement = rebound.statement;
            projectionInput = { queryRef, range, mapping: definition.series };
        }
    } catch (error) {
        return refuse(409, isPluginError(error) ? error.code : 'data_view_source_unavailable');
    }

    let endpoint: ReturnType<typeof parseDatabaseConnectionUrl>;
    try { endpoint = parseDatabaseConnectionUrl(input.secretValue); }
    catch (error) {
        if (error instanceof DatabaseConnectionUrlError) return refuse(409, error.code);
        return refuse(409, 'invalid_database_connection_url');
    }
    if (endpoint.engine !== view.engine) return refuse(409, 'data_view_engine_mismatch');
    const port = endpoint.port ?? (view.engine === 'postgresql' ? 5432 : 3306);
    const policy = input.networkPolicy ?? hostedDatabaseOutboundNetworkPolicy(view.engine);
    if (policy.address.kind === 'publicOnly' && input.tls?.trust === 'encrypted_unverified') {
        return refuse(409, 'database_tls_verification_required');
    }
    const transportSignal = AbortSignal.timeout(remainingMs);
    const querySignal = AbortSignal.any([input.signal, transportSignal]);
    let primaryStreamOpened = false;
    const openStream = async () => {
        // The driver opens a second stream for PostgreSQL CancelRequest or MySQL KILL.
        // Stop the primary dial on Run cancellation; let the cleanup dial use the lease.
        const signal = primaryStreamOpened ? transportSignal : querySignal;
        primaryStreamOpened = true;
        const socket = await openOutboundTcp({ host: endpoint.hostname, port, policy, signal });
        return { stream: socket, async close() { socket.destroy(); } };
    };
    const tls: DatabaseTls = input.tls ?? { trust: 'verified' };
    let connection: Awaited<ReturnType<typeof openPostgresqlConnection>> | Awaited<ReturnType<typeof openMysqlConnection>> | undefined;
    let outcome: HostedDatabaseViewSourceResult;
    try {
        connection = view.engine === 'postgresql'
            ? await openPostgresqlConnection(input.secretValue, querySignal,
                { access: 'read', sessionGuardSql: "SET statement_timeout = '20s'", tls, openStream })
            : await openMysqlConnection(input.secretValue, querySignal,
                { sessionGuardSql: 'SET SESSION max_execution_time=20000', tls, openStream });
        const target = { kind: 'connection' as const, ...connectionRef };
        const result = await connection.execute({ operation: 'statement.run', mode: 'read', target, statement,
            demand: { rows: view.rowLimit } }, querySignal);
        if (!result.ok) {
            outcome = refuse(result.status === 'cancelled' ? 409 : 422, result.code);
        } else if (result.operation !== 'statement.run' || result.results.length !== 1) {
            outcome = refuse(422, 'data_view_result_unavailable');
        } else {
            const projection = result.results[0]!;
            const projectionCiphertext = sealHostedDataViewRunProjection({ accountId: view.accountId, viewId: view.id }, {
                sourceKind: view.sourceKind, projection,
            });
            outcome = projectionCiphertext.byteLength > view.outputBytesLimit
                ? refuse(413, 'data_view_output_limit_exceeded')
                : { status: 200, body: { ok: true, projectionCiphertext, rowCount: projection.rows.length,
                    ...(projectionInput ? { metricSeries: projectAnalyticsViewSeries({
                        ...projectionInput,
                        result: projection.completeness.complete && result.completeness?.complete === false
                            ? { ...projection, completeness: result.completeness } : projection,
                    }) } : {}),
                } };
        }
    } catch (error) {
        outcome = input.signal.aborted ? refuse(409, 'database_cancelled')
            : transportSignal.aborted ? refuse(409, 'data_view_lease_expired')
            : error instanceof OutboundIdentityEndpointError ? refuse(403, error.code)
            : refuse(422, 'database_connection_unavailable');
    }
    if (connection) {
        try { await connection.close(); }
        catch {
            if (outcome.body.ok) return { status: 200, body: { ...outcome.body, cleanupCode: 'database_cleanup_failed' } };
            return { status: outcome.status, body: { ...outcome.body, cleanupCode: 'database_cleanup_failed' } };
        }
    }
    return outcome;
}
