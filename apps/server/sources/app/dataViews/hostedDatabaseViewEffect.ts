import { bindSavedDatabaseQueryParametersV1, type SavedDatabaseQueryRefV1 } from '@happier-dev/database-protocol/v1';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { deriveMetricSeriesRange } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import { projectAnalyticsViewSeries } from '@happier-dev/plugins-analytics-views/view-series';
import type { DatabaseStatementResultV1 } from '@happier-dev/plugin-sdk/database';
import { parseDatabaseConnectionUrl, DatabaseConnectionUrlError, type DatabaseTls } from '@happier-dev/databases/connection';
import { openPostgresqlConnection } from '@happier-dev/databases/connection/postgresql';
import { openMysqlConnection } from '@happier-dev/databases/connection/mysql';
import { openOutboundTcp } from '@/app/net/outboundIdentityFetch';
import { hostedDatabaseOutboundNetworkPolicy, OutboundIdentityEndpointError,
    type OutboundNetworkPolicy } from '@/app/net/outboundIdentityNetworkPolicy';
import type { HostedDatabaseViewDefinition } from './hostedDatabaseViewDefinition';
import { fitHostedTable, hostedDataViewProjectionBytes, refuseHostedDataViewEffect as refuse, resolveHostedDataViewDeadline, validHostedDataViewEffectLimits,
    type HostedDataViewDeadlines, type HostedDataViewEffectLimits, type HostedDataViewEffectResult, type HostedViewAlertSeriesRequest } from './hostedDataViewEffect';

export type HostedDatabaseViewEngine = 'postgresql' | 'mysql';

type HostedDatabaseViewEffectInput = HostedDataViewDeadlines & Readonly<{
    view: HostedDataViewEffectLimits & Readonly<{ engine: HostedDatabaseViewEngine }>;
    source: HostedDatabaseViewDefinition;
    queryRef?: SavedDatabaseQueryRefV1;
    secretValue: string;
    signal: AbortSignal;
    alertSeries?: HostedViewAlertSeriesRequest;
    /** Deployment-owned network policy and TLS trust, independent of signed query and login. */
    networkPolicy?: OutboundNetworkPolicy & Readonly<{ allowedPorts: readonly number[] }>;
    tls?: DatabaseTls;
}>;

/** Execute the authenticated, revision-pinned read with the login issued by the caller's admission. */
export async function runHostedDatabaseViewEffect(input: HostedDatabaseViewEffectInput): Promise<HostedDataViewEffectResult<DatabaseStatementResultV1>> {
    const { view, source } = input;
    if (!validHostedDataViewEffectLimits(view)) return refuse(409, 'data_view_invalid_limits');
    if (input.signal.aborted) return refuse(409, 'database_cancelled');
    const { remainingMs, refusal: deadlineRefusal } = resolveHostedDataViewDeadline(input);
    if (!Number.isFinite(remainingMs) || remainingMs <= 0) return deadlineRefusal;

    const { connectionRef, series } = source;
    let statement = source.statement;
    let projectionInput: Omit<Parameters<typeof projectAnalyticsViewSeries>[0], 'result'> | undefined;
    if (input.alertSeries && !series) return refuse(409, 'period_measure_mapping_required');
    if (input.alertSeries && series) {
        if (!input.queryRef) return refuse(409, 'data_view_source_unavailable');
        const range = deriveMetricSeriesRange(input.alertSeries.scheduledFor, series.granularity, input.alertSeries.seasonality);
        try {
            const rebound = bindSavedDatabaseQueryParametersV1({ range, parameters: statement.parameters },
                { connectionRef, sql: statement.sql, parameters: source.parameters });
            statement = rebound.statement;
        } catch (error) {
            // A query with no `from` and `to` to fill in runs as saved; the projection keeps the range's periods.
            if (!isPluginError(error) || error.code !== 'range_parameters_not_declared') {
                return refuse(409, isPluginError(error) ? error.code : 'data_view_source_unavailable');
            }
        }
        projectionInput = { queryRef: input.queryRef, range, mapping: series };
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
    const deadlineElapsed = () => transportSignal.aborted && querySignal.reason === transportSignal.reason;
    let primaryStreamOpened = false;
    const openStream = async () => {
        // The driver opens a second stream for PostgreSQL CancelRequest or MySQL KILL.
        // Stop the primary dial on Run cancellation; let the cleanup dial use the remaining deadline.
        const signal = primaryStreamOpened ? transportSignal : querySignal;
        primaryStreamOpened = true;
        const socket = await openOutboundTcp({ host: endpoint.hostname, port, policy, signal });
        return { stream: socket, async close() { socket.destroy(); } };
    };
    const tls: DatabaseTls = input.tls ?? { trust: 'verified' };
    let connection: Awaited<ReturnType<typeof openPostgresqlConnection>> | Awaited<ReturnType<typeof openMysqlConnection>> | undefined;
    let outcome: HostedDataViewEffectResult<DatabaseStatementResultV1>;
    try {
        connection = view.engine === 'postgresql'
            ? await openPostgresqlConnection(input.secretValue, querySignal,
                { access: 'read', sessionGuardSql: `SET statement_timeout = ${remainingMs}`, tls, openStream })
            : await openMysqlConnection(input.secretValue, querySignal,
                { sessionGuardSql: `SET SESSION max_execution_time=${remainingMs}`, tls, openStream });
        const target = { kind: 'connection' as const, ...connectionRef };
        const result = await connection.execute({ operation: 'statement.run', mode: 'read', target, statement,
            demand: { rows: view.rowLimit } }, querySignal);
        if (!result.ok) {
            // The deadline also closes the socket, so the driver may report a lost connection first.
            outcome = deadlineElapsed()
                ? deadlineRefusal
                : refuse(result.status === 'cancelled' ? 409 : 422, result.code);
        } else if (result.operation !== 'statement.run' || result.results.length !== 1) {
            outcome = refuse(422, 'data_view_result_unavailable');
        } else {
            const whole = result.results[0]!;
            const fitting = (projection: DatabaseStatementResultV1) =>
                hostedDataViewProjectionBytes({ sourceKind: 'database_query', projection }) <= view.outputBytesLimit ? projection : null;
            // A chart or alert needs every period; a table may lose its last rows.
            const projection = series ? fitting(whole) : fitHostedTable(whole, fitting);
            outcome = !projection
                ? refuse(413, 'data_view_output_limit_exceeded')
                : { status: 200, body: { ok: true, projection, rowCount: projection.rows.length,
                    ...(projectionInput ? { metricSeries: projectAnalyticsViewSeries({
                        ...projectionInput,
                        result: projection.completeness.complete && result.completeness?.complete === false
                            ? { ...projection, completeness: result.completeness } : projection,
                    }) } : {}),
                } };
        }
    } catch (error) {
        outcome = deadlineElapsed() ? deadlineRefusal
            : input.signal.aborted ? refuse(409, 'database_cancelled')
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
