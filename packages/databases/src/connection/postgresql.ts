import { Client, Query, type ClientConfig } from 'pg';
import type { Duplex } from 'node:stream';
import type { DatabaseFailureCauseV1, DatabaseOperationClassV1, DatabaseOperationInputV1, DatabaseOperationResultV1 } from '@happier-dev/plugin-sdk/database';
import { statsOperationResultV1 } from '../stats.js';
import { databaseStatementReadPrefix } from '../resultEnvelope.js';
import { databaseConnectionUrlWithoutOptions, databaseTlsVerification, withDatabaseConnectionLogin, withDatabaseConnectionUrlOptions, type DatabaseConnectionOperationRunner, type DatabaseTls } from '../connection.js';
import {
    executePostgresqlOperation, normalizePostgresqlStatement, PostgresqlInputError, PostgresqlOperationError, postgresqlFailureCause,
    compilePostgresqlSetupV1, decodePostgresqlSetupV1, postgresqlStatsExecutionOptions,
    type PostgresqlCompiledStatement, type PostgresqlNativeResult, type PostgresqlSetupFactsV1,
    type PostgresqlExecutionOptions,
} from '../postgresql/index.js';
import { postgresqlReadRolePasswordLogging, postgresqlReadRoleProof, postgresqlReadRoleScope } from '../postgresql/readRoleSetup.js';
import { quotePostgresqlIdentifier } from '../postgresql/identifiers.js';
import { POSTGRESQL_WORKBENCH_APPLICATION_NAME, postgresqlWorkbenchReadSql } from '../postgresql/workbenchIdentity.js';
import {
    DatabaseReadRoleError, matchesDatabaseReadRolePlan, planDatabaseReadRoleRetirement, planDatabaseReadRoleSetup, postgresqlReadRolePassword,
    postgresqlReadRoleRestoration, readRoleFailure, validDatabaseReadRolePassword, type DatabaseReadRoleConnection, type DatabaseReadRoleLogin, type DatabaseReadRolePlan,
    type DatabaseReadRoleSetupResult, type DatabaseReadRoleVerificationResult,
} from '../readRoleSetup.js';

export { postgresqlCapabilities } from '../capabilities.js';
export { keepPostgresqlAccessRights } from './postgresqlAccessRights.js';

export interface PostgresqlConnection {
    readonly engineVersion?: string;
    execute(input: DatabaseOperationInputV1, signal?: AbortSignal): Promise<DatabaseOperationResultV1>;
    close(): Promise<void>;
}

/** The caller owns this demand's credential and connection. No pool, timer or retry outlives it. */
export async function openPostgresqlConnection(connectionString: string, signal?: AbortSignal,
    options: Readonly<{ access?: DatabaseOperationClassV1; sessionGuardSql?: string; tls?: DatabaseTls;
        /** One row admits the writer. A null value keeps the login's own grants. */
        writeRoleSetupSql?: string;
        runOperation?: DatabaseConnectionOperationRunner;
        openStream?: () => Promise<Readonly<{ stream: Duplex; close(): Promise<void> }>>;
    }> = {}): Promise<PostgresqlConnection & DatabaseReadRoleConnection & { normalizeStatementShape(sql: string): string }> {
    signal?.throwIfAborted();
    const uri = withDatabaseConnectionUrlOptions(options.tls ? databaseConnectionUrlWithoutOptions(connectionString) : connectionString, {
        application_name: POSTGRESQL_WORKBENCH_APPLICATION_NAME,
    });
    const tls = options.tls && databaseTlsVerification(options.tls);
    const openClient = async (address = uri) => {
        const transport = await options.openStream?.();
        try {
            // pg 8.23.1's stream factory expects these two Socket methods.
            // The caller already opened the transport; notify pg after it has
            // attached its protocol listeners, without opening another socket.
            const stream = transport ? Object.assign(transport.stream, {
                setNoDelay() { return transport.stream; },
                connect() { queueMicrotask(() => transport.stream.emit('connect')); return transport.stream; },
            }) : undefined;
            return { client: new Client({ connectionString: address, ...(stream ? { stream: () => stream } : {}),
                ...(tls ? { ssl: { rejectUnauthorized: tls.verify, ...(tls.ca === undefined ? {} : { ca: tls.ca }) } } : {}),
            }), transport };
        } catch (error) { await transport?.close(); throw error; }
    };
    let terminalError: unknown;
    let defaultReadOnly = false;
    let standardStrings = false;
    let engineVersion: string | undefined;
    const connectClient = async (address: string) => {
        engineVersion = undefined;
        const connection = await openClient(address);
        const { client, transport } = connection;
        const abort = () => { void client.end().catch(() => {}); };
        signal?.addEventListener('abort', abort, { once: true });
        client.on('error', error => { terminalError = error; });
        // PostgreSQL reports the effective default at login and after any change.
        client.connection.on('parameterStatus', (parameter: { parameterName: string; parameterValue: string }) => {
            if (parameter.parameterName === 'default_transaction_read_only') defaultReadOnly = parameter.parameterValue === 'on';
            if (parameter.parameterName === 'standard_conforming_strings') standardStrings = parameter.parameterValue === 'on';
            if (parameter.parameterName === 'server_version') engineVersion = parameter.parameterValue.split(/\s/, 1)[0];
        });
        try {
            signal?.throwIfAborted();
            await client.connect();
            return connection;
        } catch (error) {
            await client.end().catch(() => {});
            await transport?.close().catch(() => {});
            throw error;
        } finally { signal?.removeEventListener('abort', abort); }
    };
    const originalStartupOptions = new URL(uri).searchParams.get('options') || process.env.PGOPTIONS;
    const readOnlyUri = options.access === 'read' ? withDatabaseConnectionUrlOptions(uri, {
        options: [originalStartupOptions, '-c default_transaction_read_only=on'].filter(Boolean).join(' '),
    }) : undefined;
    const { client, transport } = await connectClient(readOnlyUri ?? uri).catch(error => {
        // Older PgBouncer releases can reject the setting or the options field.
        // Keep the explicit per-operation guard when startup cannot carry it.
        if (!readOnlyUri || signal?.aborted || !(error instanceof Error)
            || (error.message !== 'unsupported startup parameter in options: default_transaction_read_only'
                && (originalStartupOptions || error.message !== 'unsupported startup parameter: options'))) throw error;
        terminalError = undefined;
        defaultReadOnly = false;
        standardStrings = false;
        return connectClient(uri);
    });
    let closed = false;
    const lifetime = new AbortController();
    let closing: Promise<void> | undefined;
    let activeQuery: Query<Array<string | null>, PostgresqlCompiledStatement['values']> | undefined;
    let activeCompletion: Promise<void> | undefined;
    let cancellation: Promise<void> | undefined;
    let cancellationFailure: DatabaseFailureCauseV1 | undefined;
    let tail: Promise<unknown> = Promise.resolve();
    const cancelActive = (): Promise<void> => {
        if (cancellation) return cancellation;
        if (!activeQuery) return Promise.resolve();
        const native = activeQuery;
        const completion = activeCompletion;
        cancellation = (async () => {
            const borrowed = await openClient().catch((error: unknown) => {
                cancellationFailure = postgresqlFailureCause(error);
                throw error;
            });
            const sender = borrowed.client;
            try {
                // Opening a borrowed stream is asynchronous. The original
                // statement may have completed before cancellation can be sent.
                if (activeQuery !== native) return;
                const delivered = new Promise<void>(resolve => {
                    sender.connection.once('end', resolve);
                    sender.connection.once('error', (error: unknown) => { if (activeQuery === native) cancellationFailure = postgresqlFailureCause(error); sender.connection.stream.destroy(); void client.end().catch(() => {}); resolve(); });
                });
                // pg 8.23.1 exposes native CancelRequest here; @types/pg omits this driver method.
                const boundary = sender as Client & { cancel(target: Client, native: Query<Array<string | null>, PostgresqlCompiledStatement['values']>): void };
                boundary.cancel(client, native);
                await Promise.all([delivered, completion]);
                // Releasing the borrowed stream says nothing about the statement that was stopped.
            } finally { sender.connection.stream.destroy(); await borrowed.transport?.close().catch(() => {}); }
        })();
        return cancellation;
    };
    const close = () => {
        if (!closing) {
            closed = true;
            lifetime.abort();
            closing = (async () => {
                try { await cancelActive(); }
                finally { try { await client.end(); } finally { await transport?.close(); } }
            })();
        }
        return closing;
    };
    // pg implements its configured query timeout through the Query callback.
    const hasQueryTimeout = Boolean((client as Client & {
        readonly connectionParameters?: Pick<ClientConfig, 'query_timeout'>;
    }).connectionParameters?.query_timeout);
    const query = (statement: PostgresqlCompiledStatement, maxRows?: number): Promise<PostgresqlNativeResult> => {
        const config = { text: statement.text, values: statement.values, rowMode: 'array' as const,
            ...(statement.simpleProtocol ? {} : { queryMode: 'extended' }), types: { getTypeParser: () => (value: string) => value } };
        return new Promise((resolve, reject) => {
            let settled!: () => void;
            activeCompletion = new Promise<void>(resolve => { settled = resolve; });
            const settle = () => {
                activeQuery = undefined;
                activeCompletion = undefined;
                settled();
            };
            // A row listener without a callback disables pg's full result accumulator.
            const retainPrefix = maxRows !== undefined && !hasQueryTimeout;
            const native = new Query<Array<string | null>, PostgresqlCompiledStatement['values']>(config, retainPrefix ? undefined : (error, result) => {
                settle();
                if (error) reject(error); else resolve(result);
            });
            if (retainPrefix) {
                const rows: Array<Array<string | null>> = [];
                native.on('row', row => { if (rows.length < maxRows) rows.push(row); });
                native.on('error', error => { settle(); reject(error); });
                native.on('end', result => { settle(); resolve({ ...result, rows }); });
            }
            activeQuery = native;
            client.query(native);
        });
    };
    let setup: PostgresqlSetupFactsV1 | undefined;
    const loadSetup = async (nativeQuery: typeof query, readsStatementStats = false) => {
        // Enable or external installation can make an absent extension available on this session.
        if (setup && (!readsStatementStats || setup.pgStatStatements)) return setup;
        return setup = decodePostgresqlSetupV1(await nativeQuery(compilePostgresqlSetupV1()));
    };
    let writeRoleSql: string | undefined;
    const onConnectAbort = () => { void close().catch(() => {}); };
    signal?.addEventListener('abort', onConnectAbort, { once: true });
    try {
        signal?.throwIfAborted();
        if (options.sessionGuardSql) await query({ text: options.sessionGuardSql, values: [] });
        if (options.writeRoleSetupSql) {
            const role = (await query({ text: postgresqlWorkbenchReadSql(options.writeRoleSetupSql), values: [] })).rows[0]?.[0];
            if (role === undefined) throw Object.assign(new Error('The PostgreSQL write role is unavailable'), { code: 'write_role_unavailable' });
            if (role !== null) writeRoleSql = `SET LOCAL ROLE ${quotePostgresqlIdentifier(role)}`;
        }
        if (!standardStrings) await loadSetup(query);
        signal?.throwIfAborted();
    }
    catch (error) { await close().catch(() => {}); throw error; }
    finally { signal?.removeEventListener('abort', onConnectAbort); }
    const onAbort = () => {
        if (!activeQuery) { void close().catch(() => {}); return; }
        void cancelActive().catch(() => { void close().catch(() => {}); });
    };
    const execute = async (input: DatabaseOperationInputV1, operationSignal?: AbortSignal): Promise<DatabaseOperationResultV1> => {
        if (operationSignal?.aborted) return { ok: false, status: 'cancelled', code: 'database_cancelled' };
        if (closed || terminalError) return { ok: false, status: 'failed', code: 'database_connection_unavailable',
            ...(terminalError ? { cause: postgresqlFailureCause(terminalError) } : {}), reason: 'Reopen the database connection' };
        const signalsBackend = input.operation === 'activity.cancel';
        const write = input.operation === 'edits.apply'
            || input.operation === 'stats.enable'
            || (input.operation === 'statement.run' && input.mode === 'write')
            || (input.operation === 'statement.explain' && input.accessMode === 'write');
        const indexAdvice = input.operation === 'stats.read' && input.request.group === 'indexAdvice';
        const readsStatementStats = input.operation === 'stats.read' && (input.request.group === 'statements' || indexAdvice);
        // Console SQL retains explicit transaction semantics, including SET LOCAL.
        const useTransaction = write || indexAdvice || input.operation === 'statement.run'
            || input.operation === 'statement.explain' || !defaultReadOnly;
        let transaction = false;
        let committing = false;
        let executionOptions: PostgresqlExecutionOptions = {};
        operationSignal?.addEventListener('abort', onAbort, { once: true });
        try {
            if (signalsBackend) return await executePostgresqlOperation(input, query);
            if (write && writeRoleSql) {
                // BEGIN can succeed even when PostgreSQL refuses the following SET LOCAL ROLE.
                transaction = true;
                await query({ text: `BEGIN; ${writeRoleSql}`, values: [], simpleProtocol: true });
            } else if (useTransaction) {
                await query({ text: write ? 'BEGIN' : 'BEGIN READ ONLY', values: [] });
                transaction = true;
            }
            const maxRows = databaseStatementReadPrefix(input);
            const queryOperation = (statement: PostgresqlCompiledStatement) => {
                if (indexAdvice) operationSignal?.throwIfAborted();
                // The Console window limits user rows. Catalogue reads have their own bounded projection.
                return query(statement, statement.resultFields ? undefined : maxRows);
            };
            if (input.operation === 'stats.read') {
                executionOptions = postgresqlStatsExecutionOptions(await loadSetup(queryOperation, readsStatementStats), input, { holdsSession: true });
            }
            const result = await executePostgresqlOperation(input, queryOperation, executionOptions);
            operationSignal?.throwIfAborted();
            if (!transaction) return result;
            if (!result.ok || (input.operation === 'statement.explain' && input.accessMode === 'write')) {
                await query({ text: 'ROLLBACK', values: [] });
            } else {
                committing = true;
                await query({ text: 'COMMIT', values: [] });
                if (result.operation === 'stats.enable' && result.status === 'enabled') setup = undefined;
            }
            transaction = false;
            return result;
        } catch (error) {
            const failureCause = postgresqlFailureCause(error);
            const stats = executionOptions.stats;
            // Closing a lost connection below is cleanup, not a cancellation.
            const closedByOwner = closed;
            if (transaction && !closed && !indexAdvice) {
                try { await query({ text: 'ROLLBACK', values: [] }); }
                catch { await close().catch(() => {}); }
            }
            if (!indexAdvice && (committing || signalsBackend) && (closed || operationSignal?.aborted || postgresqlFailureCause(error).source === 'transport')) return { ok: false, status: 'outcome_unknown', code: 'database_outcome_unknown', cause: postgresqlFailureCause(error) };
            if (cancellationFailure) return { ok: false, status: 'failed',
                code: cancellationFailure.source === 'engine' ? 'database_engine_error' : 'database_transport_error',
                cause: { ...cancellationFailure, hint: 'PostgreSQL did not confirm the statement stopped. It may still be running.' } };
            if (operationSignal?.aborted || closedByOwner) return { ok: false, status: 'cancelled', code: 'database_cancelled' };
            if (error instanceof PostgresqlOperationError) return error.failure;
            if (error instanceof PostgresqlInputError) return { ok: false, status: 'failed', code: error.code, reason: error.reason };
            if (input.operation === 'stats.enable' && failureCause.code === '42501') {
                return { ok: false, status: 'unavailable', code: 'database_statistics_extension_privilege_required',
                    reason: 'Use a database login that can install pg_stat_statements, or ask your database administrator to enable it.' };
            }
            if (input.operation === 'stats.read' && failureCause.code === '42501' && executionOptions.stats) {
                return statsOperationResultV1('postgresql', input.request,
                    { status: 'unavailable', reason: 'visibility_restricted' }, [], executionOptions.stats);
            }
            // External DDL can remove or move the statistics relation out from under a held session.
            if (readsStatementStats && failureCause.code === '42P01') setup = undefined;
            // Installed pg_stat_statements reports 55000 when its shared library
            // was not loaded. Preserve this connection
            // for ordinary reads and leaving user-authored SQL failures intact.
            if (readsStatementStats && failureCause.code === '55000' && executionOptions.stats) {
                return statsOperationResultV1('postgresql', input.request,
                    { status: 'unavailable', reason: 'preload_restart_required' }, [], executionOptions.stats);
            }
            return { ok: false, status: 'failed', code: failureCause.source === 'engine' ? 'database_engine_error' : 'database_transport_error', cause: failureCause };
        } finally {
            operationSignal?.removeEventListener('abort', onAbort);
            // HypoPG state is backend-local and can survive transaction rollback. Closing inside the transaction also
            // makes a pooler discard that backend.
            if (indexAdvice && (transaction || operationSignal?.aborted)) {
                await close().catch(() => {});
            } else {
                // The answer above already says when the stop could not be sent.
                await cancellation?.catch(() => {});
                if (operationSignal?.aborted) await close().catch(() => {});
            }
        }
    };
    // The same queue owns ordinary transactions and read-role setup on this native session.
    const schedule = <T>(run: () => Promise<T>): Promise<T> => {
        const result = tail.then(run);
        tail = result.catch(() => {});
        return result;
    };
    const readRoleOperation = <T>(operationSignal: AbortSignal | undefined,
        run: (nativeQuery: typeof query) => Promise<T>): Promise<T> => schedule(async () => {
        if (operationSignal?.aborted) throw new DatabaseReadRoleError(readRoleFailure('database_cancelled', 'cancelled'));
        if (closed || terminalError) throw new DatabaseReadRoleError(readRoleFailure('database_connection_unavailable'));
        const nativeQuery: typeof query = statement => {
            operationSignal?.throwIfAborted();
            return query(statement);
        };
        operationSignal?.addEventListener('abort', onAbort, { once: true });
        try { return await run(nativeQuery); }
        catch (error) {
            if (error instanceof DatabaseReadRoleError) throw error;
            if (operationSignal?.aborted) throw new DatabaseReadRoleError(readRoleFailure('database_cancelled', 'cancelled'));
            throw new DatabaseReadRoleError(readRoleFailure('database_read_role_setup_failed', 'failed', postgresqlFailureCause(error)));
        } finally {
            operationSignal?.removeEventListener('abort', onAbort);
            if (cancellation) await cancellation.catch(() => {});
            if (operationSignal?.aborted) await close().catch(() => {});
        }
    });
    const prepare = async (role: string, nativeQuery: typeof query) => {
        const result = await nativeQuery(postgresqlReadRoleScope);
        const database = result.rows[0]?.[0];
        if (typeof database !== 'string') throw new Error('PostgreSQL omitted the read role database');
        const schemas: string[] = [];
        const omittedSchemas: string[] = [];
        for (const [, name, , omitted] of result.rows) {
            if (name === null) continue;
            if (typeof name !== 'string') throw new Error('PostgreSQL omitted schema metadata');
            (omitted === 't' ? omittedSchemas : schemas).push(name);
        }
        // The login's owner reads tables here, but may pass none of them on.
        if (result.rows[0]?.[2] === 't') throw new DatabaseReadRoleError(readRoleFailure('database_read_role_setup_failed'));
        return { schemas, omittedSchemas, plan: planDatabaseReadRoleSetup({ engine: 'postgresql', database, role, schemas }) };
    };
    const verify = async (role: string | null, schemas: readonly string[] | null, nativeQuery: typeof query,
        enabled = true): Promise<DatabaseReadRoleVerificationResult> => {
        const result = await nativeQuery(postgresqlReadRoleProof(role, schemas, { enabled }));
        return result.rows[0]?.[0] === 't' ? { ok: true } : readRoleFailure('database_read_role_not_read_only');
    };
    const verifyExactLogin = async (plan: DatabaseReadRolePlan, schemas: readonly string[], login: DatabaseReadRoleLogin,
        operationSignal?: AbortSignal): Promise<DatabaseReadRoleVerificationResult> => {
        const cancellation = operationSignal ? AbortSignal.any([operationSignal, lifetime.signal]) : lifetime.signal;
        let reader: Awaited<ReturnType<typeof openClient>> | undefined;
        const abort = () => { void reader?.client.end().catch(() => {}); };
        try {
            cancellation.throwIfAborted();
            reader = await openClient(withDatabaseConnectionLogin(uri, login.username, login.password));
            const candidate = reader.client;
            candidate.on('error', () => {});
            cancellation.addEventListener('abort', abort, { once: true });
            cancellation.throwIfAborted();
            await candidate.connect();
            const statement = postgresqlReadRoleProof(plan.role, schemas, { database: plan.database });
            const result = await candidate.query<[boolean]>({ text: statement.text, values: [...statement.values], rowMode: 'array' });
            return result.rows[0]?.[0] === true ? { ok: true } : readRoleFailure('database_read_role_not_read_only');
        } catch (error) {
            const cause = postgresqlFailureCause(error);
            return cause.code === '28P01'
                ? readRoleFailure('database_read_role_setup_failed', 'failed', cause)
                : readRoleFailure('database_outcome_unknown', 'outcome_unknown', cause);
        } finally {
            cancellation.removeEventListener('abort', abort);
            await reader?.client.end().catch(() => {});
            await reader?.transport?.close().catch(() => {});
        }
    };
    const setupReadRole = async (reviewed: DatabaseReadRolePlan, operationSignal?: AbortSignal, login?: DatabaseReadRoleLogin,
        onEffect?: (attempted: boolean) => void): Promise<DatabaseReadRoleSetupResult> => {
        try {
            return await readRoleOperation(operationSignal, async nativeQuery => {
                const { plan, schemas, omittedSchemas } = await prepare(reviewed.role, nativeQuery);
                if (!matchesDatabaseReadRolePlan(reviewed, plan)) return readRoleFailure('database_read_role_plan_changed');
                const credential = await postgresqlReadRolePassword(tls?.verify === true, login?.password);
                const control = (text: string) => nativeQuery({ text, values: [] });
                await control('BEGIN');
                let committing = false;
                try {
                    const [create, ...grants] = plan.statements;
                    // Retirement leaves the role and grants intact. Only a matching disabled role can be restored.
                    const restoring = login && (await verify(plan.role, schemas, nativeQuery, false)).ok;
                    if (credential.prepare) {
                        if (login) {
                            const logging = await nativeQuery(postgresqlReadRolePasswordLogging);
                            if (logging.rows[0]?.[0] !== 't') {
                                throw new DatabaseReadRoleError(readRoleFailure('database_read_role_password_logging'));
                            }
                            await control('SET LOCAL log_parameter_max_length_on_error = 0');
                        }
                        await nativeQuery(credential.prepare);
                    }
                    const statement = restoring ? credential.statement(postgresqlReadRoleRestoration(plan.role))
                        : [credential.statement(create!), ...grants].join(';\n');
                    onEffect?.(true);
                    await nativeQuery({ text: statement, values: [], simpleProtocol: true });
                    const proof = await verify(plan.role, schemas, nativeQuery);
                    if (!proof.ok) throw new DatabaseReadRoleError(proof);
                    operationSignal?.throwIfAborted();
                    committing = true;
                    await control('COMMIT');
                } catch (error) {
                    const cause = postgresqlFailureCause(error);
                    if (!closed) {
                        try {
                            await query({ text: 'ROLLBACK', values: [] });
                            if (!committing && cause.code !== '42710') onEffect?.(false);
                        } catch { await close().catch(() => {}); }
                    }
                    if (committing && (closed || operationSignal?.aborted || cause.source === 'transport')) {
                        return readRoleFailure('database_outcome_unknown', 'outcome_unknown', cause);
                    }
                    if (!login || cause.code !== '42710') throw error;
                    const proof = await verifyExactLogin(plan, schemas, login, operationSignal);
                    if (!proof.ok) return proof;
                }
                return { ok: true, password: credential.password,
                    ...(omittedSchemas.length ? { omittedSchemas: omittedSchemas.sort() } : {}) };
            });
        } catch (error) {
            return error instanceof DatabaseReadRoleError ? error.failure : readRoleFailure('database_read_role_setup_failed');
        }
    };
    return {
        ...(engineVersion ? { engineVersion } : {}),
        normalizeStatementShape: sql => normalizePostgresqlStatement(sql).shape,
        execute: (input, operationSignal) => schedule(() => options.runOperation
            ? options.runOperation(() => execute(input, operationSignal), operationSignal)
            : execute(input, operationSignal)),
        prepareReadRole: (role, operationSignal) => readRoleOperation(operationSignal, async nativeQuery => (await prepare(role, nativeQuery)).plan),
        setupReadRole,
        async setupExactReadRole(plan, login, operationSignal) {
            if (!(login.username === plan.role || login.username.startsWith(`${plan.role}.`))
                || !validDatabaseReadRolePassword(login.password)) {
                return { ...readRoleFailure('database_read_role_invalid'), effectAttempted: false };
            }
            let effectAttempted = false;
            const result = await setupReadRole(plan, operationSignal, login, attempted => { effectAttempted = attempted; });
            if (!result.ok) return effectAttempted ? result : { ...result, effectAttempted: false };
            return { ok: true, ...(result.omittedSchemas ? { omittedSchemas: result.omittedSchemas } : {}) };
        },
        async verifyReadRole(operationSignal) {
            try { return await readRoleOperation(operationSignal, nativeQuery => verify(null, null, nativeQuery)); }
            catch (error) {
                return error instanceof DatabaseReadRoleError ? error.failure : readRoleFailure('database_read_role_setup_failed');
            }
        },
        async retireReadRole(role, operationSignal) {
            try {
                const statement = planDatabaseReadRoleRetirement('postgresql', role);
                return await readRoleOperation(operationSignal, async nativeQuery => {
                    await nativeQuery({ text: statement, values: [] });
                    return { ok: true } as const;
                });
            } catch (error) {
                return error instanceof DatabaseReadRoleError ? error.failure : readRoleFailure('database_read_role_setup_failed');
            }
        },
        close,
    };
}
