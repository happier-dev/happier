import { createConnection, type ConnectionOptions, type FieldPacket } from 'mysql2';
import { isIP } from 'node:net';
import type { Duplex } from 'node:stream';
import type { DatabaseFailureCauseV1, DatabaseOperationInputV1, DatabaseOperationResultV1 } from '@happier-dev/plugin-sdk/database';
import { statsOperationResultV1 } from '../stats.js';
import { DatabaseStatementError } from '../statement.js';
import { mysqlStatsVisibilityRestricted } from '../mysql/stats.js';
import { mysqlStatementCommits, normalizeMysqlStatement } from '../mysql/statement.js';
import { databaseStatementReadPrefix, fitDatabaseOperationResult } from '../resultEnvelope.js';
import { databaseConnectionUrlWithoutOptions, isLoopbackDatabaseHost, parseDatabaseConnectionUrl, withDatabaseConnectionLogin, withDatabaseConnectionUrlOptions, databaseTlsVerification, type DatabaseConnectionOperationRunner, type DatabaseTls } from '../connection.js';
import {
    executeMysqlOperation, mysqlFailureCause, MysqlOperationError, type MysqlCompiledStatement, type MysqlExecutionOptions,
    type MysqlNativeField, type MysqlNativeResult, type MysqlNativeValue,
} from '../mysql/index.js';
import { mysqlExactReadRoleSettingsQuery, mysqlGeneratedReadPassword, mysqlManagedReadGrants, mysqlReadRoleSettings, mysqlReadRoleSettingsQuery, mysqlVerifyReadGrants } from '../mysql/readRoleSetup.js';
import {
    DatabaseReadRoleError, matchesDatabaseReadRolePlan, mysqlReadRoleAccount, planDatabaseReadRoleRetirement, planDatabaseReadRoleSetup,
    readRoleFailure, validDatabaseReadRolePassword, type DatabaseReadRoleConnection, type DatabaseReadRoleLogin, type DatabaseReadRolePlan,
    type DatabaseReadRoleSetupResult, type DatabaseReadRoleVerificationResult,
} from '../readRoleSetup.js';
export { mysqlFailureCause } from '../mysql/index.js';

export { mysqlCapabilities } from '../capabilities.js';

export interface MysqlConnection {
    normalizeStatementShape(sql: string): string;
    execute(input: DatabaseOperationInputV1, signal?: AbortSignal): Promise<DatabaseOperationResultV1>;
    close(): Promise<void>;
}

/** mysql2 3.24.6 merges URI options over explicit false values. Remove those keys at the URL owner first. */
export function mysqlConnectionOptions(connectionString: string, declared?: DatabaseTls): ConnectionOptions {
    const tls = declared && databaseTlsVerification(declared);
    const uri = tls ? databaseConnectionUrlWithoutOptions(connectionString) : withDatabaseConnectionUrlOptions(connectionString, {
        multipleStatements: null, decimalNumbers: null, nestTables: null, namedPlaceholders: null, debug: null,
    });
    return { uri, ...(tls ? { ssl: { rejectUnauthorized: tls.verify, verifyIdentity: tls.verify, ...(tls.ca === undefined ? {} : { ca: tls.ca }) } } : {}),
        multipleStatements: false, namedPlaceholders: false, nestTables: false, debug: false,
        supportBigNumbers: true, bigNumberStrings: true, decimalNumbers: false, dateStrings: true,
        jsonStrings: true, rowsAsArray: true, flags: ['FOUND_ROWS', '-MULTI_STATEMENTS'],
        // mysql2 normally parses GEOMETRY into JS numbers, losing its native binary representation.
        typeCast: (field, next) => field.type === 'GEOMETRY' ? field.buffer() : next() };
}

type MysqlFields = ReadonlyArray<{ name: string; columnType?: number; characterSet?: number }>;

/** A called procedure answers with the rows of each of its queries. As with several statements in one run, the last rows are its result. */
function mysqlStatementResult(result: unknown, fields: MysqlFields | ReadonlyArray<MysqlFields | undefined> | undefined): MysqlNativeResult {
    const last = Array.from<unknown, boolean>(fields ?? [], value => Array.isArray(value)).lastIndexOf(true);
    return last >= 0 && Array.isArray(result) ? mysqlNativeResult(result[last], fields![last] as MysqlFields)
        : mysqlNativeResult(result, (fields ?? []) as MysqlFields);
}

/** Runtime validation at the driver boundary; every internal operation receives an ordered native frame. */
export function mysqlNativeResult(result: unknown, fields: MysqlFields): MysqlNativeResult {
    const columns: MysqlNativeField[] = fields.map(field => {
        if (typeof field.columnType !== 'number' || typeof field.characterSet !== 'number') throw new Error('MySQL omitted native field metadata');
        return { name: field.name, columnType: field.columnType, characterSet: field.characterSet };
    });
    if (Array.isArray(result)) {
        const rows: MysqlNativeValue[][] = result.map((row: unknown) => {
            if (!Array.isArray(row) || row.length !== columns.length) throw new Error('MySQL returned an unordered or misaligned native row');
            return row.map((value: unknown) => {
                if (value === null || typeof value === 'string' || typeof value === 'number' || Buffer.isBuffer(value)) return value;
                throw new Error('MySQL returned an unsupported native cell');
            });
        });
        return { fields: columns, rows };
    }
    if (typeof result === 'object' && result !== null && 'affectedRows' in result
        && ((typeof result.affectedRows === 'number' && Number.isSafeInteger(result.affectedRows) && result.affectedRows >= 0)
            || (typeof result.affectedRows === 'string' && /^\d+$/u.test(result.affectedRows)))) {
        return { fields: [], rows: [], affectedRows: result.affectedRows };
    }
    throw new Error('MySQL returned an unsupported native result');
}

/** One connection belongs to one workbench demand, or to the caller's standalone request. */
export async function openMysqlConnection(connectionString: string, signal?: AbortSignal, options: Readonly<{
    tls?: DatabaseTls;
    /** Caller-owned session policy applied once before any operation is exposed. */
    sessionGuardSql?: string;
    runOperation?: DatabaseConnectionOperationRunner;
    openStream?: () => Promise<Readonly<{
        stream: Duplex;
        /** Set by the host that opens an admitted container's loopback. */
        peer?: 'container-loopback';
        close(): Promise<void>;
    }>>;
}> = {}): Promise<MysqlConnection & DatabaseReadRoleConnection> {
    signal?.throwIfAborted();
    if (options.tls && options.tls.trust !== 'encrypted_unverified' && isIP(parseDatabaseConnectionUrl(connectionString).hostname.replace(/^\[|\]$/gu, ''))) {
        // mysql2 3.24.6 checks identity only for a DNS servername; it accepted a
        // `localhost`-only certificate when dialing 127.0.0.1. Verified mode needs a host name.
        throw new DatabaseReadRoleError(readRoleFailure('database_read_role_tls_hostname_required'));
    }
    const connectionOptions = mysqlConnectionOptions(connectionString, options.tls);
    const openNative = async (config = connectionOptions) => {
        const transport = await options.openStream?.();
        try {
            return { core: createConnection({
                ...config,
                ...(transport ? { stream: transport.stream } : {}),
                // This computer's own MySQL, dialed directly or through the admitted Docker stream: no network
                // to substitute the key on. Other peers keep mysql2's default policy, and configured TLS stays in force.
                ...(!options.tls && (transport ? transport.peer === 'container-loopback' : isLoopbackDatabaseHost(connectionString)) ? { allowPublicKeyRetrieval: true } : {}),
            }), transport };
        }
        catch (error) { await transport?.close(); throw error; }
    };
    const { core, transport } = await openNative();
    const client = core.promise();
    let closed = false;
    let terminalError: unknown;
    let tail: Promise<unknown> = Promise.resolve();
    let activeRequest: Promise<unknown> | undefined;
    let closing: Promise<void> | undefined;
    let cancellationFailure: DatabaseFailureCauseV1 | undefined;
    const lifetime = new AbortController();
    const close = (): Promise<void> => {
        if (closing) return closing;
        closed = true;
        const pending = activeRequest;
        lifetime.abort();
        closing = (async () => {
            try {
                if (pending) {
                    // mysql2 destroy() only ends the socket; MySQL keeps an active statement running.
                    // Keep that owned connection alive until KILL is delivered, so its ID cannot be reused.
                    // mysql2 replaces its stream on TLS upgrade and does not forward TLS end to core.
                    const stream = (core as typeof core & { readonly stream: Duplex }).stream;
                    let onClose: () => void = () => {};
                    const terminated = new Promise<void>(resolve => { onClose = resolve; stream.once('close', onClose); });
                    let borrowed: Awaited<ReturnType<typeof openNative>> | undefined;
                    try {
                        if (terminalError) throw terminalError;
                        borrowed = await openNative();
                        const killer = borrowed.core;
                        killer.on('error', () => {});
                        await new Promise<void>((resolve, reject) => killer.connect(error => error ? reject(error) : resolve()));
                        if (terminalError) throw terminalError;
                        if (stream.destroyed || stream.readableEnded) {
                            throw Object.assign(new Error('MySQL disconnected before Stop could be sent'), { code: 'PROTOCOL_CONNECTION_LOST' });
                        }
                        await killer.promise().query(`KILL CONNECTION ${core.threadId}`);
                        await pending.catch(() => {});
                        await terminated;
                    } catch (error) {
                        cancellationFailure = mysqlFailureCause(error);
                        throw error;
                    } finally {
                        stream.removeListener('close', onClose);
                        borrowed?.core.destroy();
                        await borrowed?.transport?.close();
                    }
                }
            } finally { core.destroy(); await transport?.close(); }
        })();
        return closing;
    };
    core.on('error', error => { terminalError = error; });
    const onConnectAbort = () => { void close().catch(() => {}); };
    signal?.addEventListener('abort', onConnectAbort, { once: true });
    const openingSignal = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
    const race = async <T>(pending: Promise<T>, cancellation: AbortSignal): Promise<T> => {
        let onAbort: () => void = () => {};
        const aborted = new Promise<never>((_resolve, reject) => {
            onAbort = () => reject(cancellation.reason);
            if (cancellation.aborted) onAbort();
            else cancellation.addEventListener('abort', onAbort, { once: true });
        });
        try { return await Promise.race([pending, aborted]); }
        finally { cancellation.removeEventListener('abort', onAbort); }
    };
    const request = async <T>(pending: Promise<T>, cancellation: AbortSignal): Promise<T> => {
        activeRequest = pending;
        try { return await race(pending, cancellation); }
        finally { if (activeRequest === pending) activeRequest = undefined; }
    };
    let lexical: MysqlExecutionOptions;
    let readOnlyVariable: 'transaction_read_only' | 'tx_read_only';
    let autocommit = false;
    let sessionReadOnly: boolean | undefined;
    let stats: Readonly<{ database: string; currentUser: string; databaseIdentity: string }> | undefined;
    try {
        await race(new Promise<void>((resolve, reject) => core.connect(error => error ? reject(error) : resolve())), openingSignal);
        const [native, fields] = await race(client.query('SELECT VERSION(),@@SESSION.sql_mode,DATABASE(),CURRENT_USER(),@@hostname,@@port,@@SESSION.autocommit,@@GLOBAL.performance_schema'), openingSignal);
        const frame = mysqlNativeResult(native, fields);
        const version = frame.rows[0]?.[0]; const mode = frame.rows[0]?.[1];
        if (typeof version !== 'string' || typeof mode !== 'string') throw new Error('MySQL omitted session metadata');
        const dialect = /mariadb/iu.test(version) ? 'mariadb' : 'mysql';
        readOnlyVariable = dialect === 'mariadb' ? 'tx_read_only' : 'transaction_read_only';
        const modes = new Set(mode.split(','));
        lexical = { dialect, noBackslashEscapes: modes.has('NO_BACKSLASH_ESCAPES'), ansiQuotes: modes.has('ANSI_QUOTES'),
            performanceSchema: String(frame.rows[0]?.[7]) === '1' };
        const database = frame.rows[0]?.[2]; const currentUser = frame.rows[0]?.[3];
        const serverHostname = frame.rows[0]?.[4]; const serverPort = frame.rows[0]?.[5];
        autocommit = String(frame.rows[0]?.[6]) === '1';
        if (typeof database === 'string' && typeof currentUser === 'string' && typeof serverHostname === 'string'
            && (typeof serverPort === 'string' || typeof serverPort === 'number')) {
            stats = { database, currentUser, databaseIdentity: JSON.stringify({ database, serverHostname, serverPort: String(serverPort) }) };
        }
        if (options.sessionGuardSql) await race(client.query(options.sessionGuardSql), openingSignal);
        signal?.throwIfAborted();
    } catch (error) {
        await close().catch(() => {});
        signal?.throwIfAborted();
        const cause = mysqlFailureCause(error);
        if (cause.code === 'HANDSHAKE_SSL_ERROR') {
            const reason = 'The MySQL TLS peer could not be authenticated.';
            throw new MysqlOperationError({ ok: false, status: 'failed', code: 'database_connection_unavailable', reason,
                cause: { source: cause.source, code: cause.code, message: reason } });
        }
        throw error;
    } finally { signal?.removeEventListener('abort', onConnectAbort); }

    const execute = async (input: DatabaseOperationInputV1, operationSignal?: AbortSignal): Promise<DatabaseOperationResultV1> => {
        if (operationSignal?.aborted) return { ok: false, status: 'cancelled', code: 'database_cancelled' };
        if (closed || terminalError) return { ok: false, status: 'failed', code: 'database_connection_unavailable', reason: 'Reopen the database connection', ...(terminalError ? { cause: mysqlFailureCause(terminalError) } : {}) };
        const cancellation = operationSignal ? AbortSignal.any([operationSignal, lifetime.signal]) : lifetime.signal;
        const onAbort = () => { void close().catch(() => {}); };
        operationSignal?.addEventListener('abort', onAbort, { once: true });
        let transaction = false; let committing = false;
        const control = (sql: string) => request(client.query(sql), cancellation);
        const consoleStatement = input.operation === 'statement.run' || input.operation === 'statement.explain';
        const maxRows = databaseStatementReadPrefix(input);
        const query = async (statement: MysqlCompiledStatement): Promise<MysqlNativeResult> => {
            // MySQL commits a schema change by itself: from here a lost or stopped connection leaves an unknown outcome.
            if (input.operation === 'statement.run' && input.mode === 'write' && mysqlStatementCommits(statement.text, lexical)) {
                committing = true;
                // MySQL can't prepare the statements that create or drop a trigger, procedure, function or event.
                if (!statement.values.length) {
                    const [native, fields] = await request(client.query(statement.text), cancellation);
                    return mysqlStatementResult(native, fields);
                }
            }
            if (maxRows !== undefined) {
                // Without a callback mysql2 emits prepared rows without holding its own copy.
                let onError: (error: Error) => void;
                const onEnd = () => onError(Object.assign(new Error('MySQL disconnected while reading a result'), { code: 'PROTOCOL_CONNECTION_LOST' }));
                const read = new Promise<MysqlNativeResult>((resolve, reject) => {
                    onError = reject;
                    // mysql2 reports transport loss on the connection for commands without callbacks.
                    core.once('error', onError);
                    core.once('end', onEnd);
                    const rows: unknown[] = [];
                    let fields: FieldPacket[] | undefined;
                    let header: unknown;
                    let multiple = false;
                    core.execute(statement.text, statement.values)
                        .on('fields', (value: FieldPacket[] | undefined) => { fields = value; })
                        .on('result', (value, index) => {
                            if (index > 0) multiple = true;
                            else if (!fields) header = value;
                            else if (rows.length < maxRows) rows.push(value);
                        })
                        .on('error', reject)
                        .on('end', () => {
                            try {
                                if (multiple) throw new Error('MySQL returned more than one native result');
                                resolve(mysqlNativeResult(fields ? rows : header, fields ?? []));
                            } catch (error) { reject(error); }
                        });
                });
                return request(read.finally(() => {
                    core.off('error', onError);
                    core.off('end', onEnd);
                }), cancellation);
            }
            const pending = statement.values.length || consoleStatement
                ? client.execute(statement.text, statement.values) : client.query(statement.text);
            const [native, fields] = await request(pending, cancellation);
            return mysqlStatementResult(native, fields);
        };
        const executionOptions: MysqlExecutionOptions = input.operation === 'stats.read' && stats ? { ...lexical, stats: {
            database: stats.database, intervalBasis: { databaseIdentity: stats.databaseIdentity,
                bindingKey: JSON.stringify({ target: input.target, databaseIdentity: stats.databaseIdentity, currentUser: stats.currentUser }),
                selectionKey: JSON.stringify(input.request) },
        } } : lexical;
        try {
            const write = input.operation === 'edits.apply' || (input.operation === 'statement.run' && input.mode === 'write')
                || (input.operation === 'statement.explain' && input.accessMode === 'write');
            if (sessionReadOnly !== !write) {
                await control(`SET SESSION ${readOnlyVariable}=${write ? '0' : '1'}`);
                sessionReadOnly = !write;
            }
            if (write || consoleStatement || !autocommit) {
                await control(write ? 'START TRANSACTION' : 'START TRANSACTION READ ONLY');
                transaction = true;
            }
            const raw = await executeMysqlOperation(input, query, executionOptions);
            const result = input.operation === 'rows.read' ? raw : fitDatabaseOperationResult(input, raw);
            cancellation.throwIfAborted();
            if (transaction) {
                if (result.ok && !(input.operation === 'statement.explain' && input.accessMode === 'write')) {
                    committing = true; await control('COMMIT');
                } else await control('ROLLBACK');
                transaction = false;
            }
            return result;
        } catch (error) {
            if (cancellation.aborted) {
                // The connection owner reports any cleanup failure through the existing close promise.
                await close().catch(() => {});
                if (committing) return { ok: false, status: 'outcome_unknown', code: 'database_outcome_unknown', cause: mysqlFailureCause(error) };
                if (cancellationFailure) return {
                    ok: false, status: 'failed',
                    code: cancellationFailure.source === 'engine' ? 'database_engine_error' : 'database_transport_error',
                    cause: { ...cancellationFailure, hint: 'MySQL did not confirm the statement stopped. It may still be running.' },
                };
                return { ok: false, status: 'cancelled', code: 'database_cancelled' };
            }
            if (transaction && !closed) {
                try { await control('ROLLBACK'); }
                // A failing release never replaces what the statement itself answered.
                catch { await close().catch(() => {}); }
            }
            const failure = error instanceof MysqlOperationError ? error.failure : undefined;
            const cause = failure && 'cause' in failure && failure.cause ? failure.cause : mysqlFailureCause(error);
            if (committing && (closed || cause.source === 'transport')) return { ok: false, status: 'outcome_unknown', code: 'database_outcome_unknown', cause };
            if (failure) return failure;
            if (error instanceof DatabaseStatementError) return { ok: false, status: 'failed', code: error.code, reason: error.reason };
            if (input.operation === 'stats.read' && executionOptions.stats
                && mysqlStatsVisibilityRestricted(cause.code)) {
                return statsOperationResultV1('mysql', input.request,
                    { status: 'unavailable', reason: 'visibility_restricted' }, [], executionOptions.stats);
            }
            return { ok: false, status: 'failed', code: cause.source === 'engine' ? 'database_engine_error' : 'database_transport_error', cause };
        } finally { operationSignal?.removeEventListener('abort', onAbort); }
    };
    // mysql2 queues statements. Serialize complete transactions and role setup on the owned session.
    const schedule = <T>(run: () => Promise<T>): Promise<T> => {
        const pending = tail.then(run);
        tail = pending.catch(() => {});
        return pending;
    };
    const readRoleOperation = <T>(operationSignal: AbortSignal | undefined,
        run: (nativeQuery: (sql: string) => Promise<MysqlNativeResult>) => Promise<T>): Promise<T> => schedule(async () => {
        if (operationSignal?.aborted) throw new DatabaseReadRoleError(readRoleFailure('database_cancelled', 'cancelled'));
        if (closed || terminalError) throw new DatabaseReadRoleError(readRoleFailure('database_connection_unavailable'));
        if (lexical.dialect === 'mariadb') throw new DatabaseReadRoleError(readRoleFailure('unsupported_action'));
        const cancellation = operationSignal ? AbortSignal.any([operationSignal, lifetime.signal]) : lifetime.signal;
        const onAbort = () => { void close().catch(() => {}); };
        const nativeQuery = async (sql: string): Promise<MysqlNativeResult> => {
            cancellation.throwIfAborted();
            const [rows, fields] = await request(client.query(sql), cancellation);
            return mysqlNativeResult(rows, fields ?? []);
        };
        operationSignal?.addEventListener('abort', onAbort, { once: true });
        try { return await run(nativeQuery); }
        catch (error) {
            if (error instanceof DatabaseReadRoleError) throw error;
            if (cancellation.aborted) throw new DatabaseReadRoleError(readRoleFailure('database_cancelled', 'cancelled'));
            throw new DatabaseReadRoleError(readRoleFailure('database_read_role_setup_failed', 'failed', mysqlFailureCause(error)));
        } finally {
            operationSignal?.removeEventListener('abort', onAbort);
            if (cancellation.aborted) await close().catch(() => {});
        }
    });
    const selectedDatabase = (): string => {
        if (!stats) throw new DatabaseReadRoleError(readRoleFailure('database_read_role_database_unavailable'));
        return stats.database;
    };
    const prepare = async (role: string, nativeQuery: (sql: string) => Promise<MysqlNativeResult>, exact = false) => {
        const database = selectedDatabase();
        const settings = mysqlReadRoleSettings(await nativeQuery(exact ? mysqlExactReadRoleSettingsQuery : mysqlReadRoleSettingsQuery));
        if (exact && !settings.passwordLoggingDisabled) throw new DatabaseReadRoleError(readRoleFailure('database_read_role_password_logging'));
        if (settings.mandatoryRoles.length > 0) throw new DatabaseReadRoleError(readRoleFailure('database_read_role_mandatory_roles'));
        return { plan: planDatabaseReadRoleSetup({ engine: 'mysql', database, role, partialRevokes: settings.partialRevokes }),
            partialRevokes: settings.partialRevokes };
    };
    const verifyExactLogin = async (plan: DatabaseReadRolePlan, login: DatabaseReadRoleLogin, partialRevokes: boolean,
        operationSignal?: AbortSignal): Promise<DatabaseReadRoleVerificationResult | { locked: true }> => {
        const cancellation = operationSignal ? AbortSignal.any([operationSignal, lifetime.signal]) : lifetime.signal;
        let reader: Awaited<ReturnType<typeof openNative>> | undefined;
        try {
            cancellation.throwIfAborted();
            const address = withDatabaseConnectionLogin(connectionString, login.username, login.password);
            const tls = options.tls ?? {};
            const hostname = parseDatabaseConnectionUrl(address).hostname.replace(/^\[|\]$/gu, '');
            if (tls.trust !== 'encrypted_unverified' && isIP(hostname)) {
                return readRoleFailure('database_outcome_unknown', 'outcome_unknown');
            }
            reader = await openNative(mysqlConnectionOptions(address, tls));
            const candidate = reader.core;
            candidate.on('error', () => {});
            cancellation.throwIfAborted();
            await race(new Promise<void>((resolve, reject) => candidate.connect(error => error ? reject(error) : resolve())), cancellation);
            const readerClient = candidate.promise();
            const [identity, identityFields] = await race(readerClient.query('SELECT CURRENT_USER(), DATABASE()'), cancellation);
            const [account, database] = mysqlNativeResult(identity, identityFields).rows[0] ?? [];
            if (account !== `${plan.role}@%` || database !== plan.database) return readRoleFailure('database_read_role_not_read_only');
            const [grants, fields] = await race(readerClient.query('SHOW GRANTS'), cancellation);
            return mysqlManagedReadGrants(mysqlNativeResult(grants, fields), plan.role, plan.database, partialRevokes)
                ? { ok: true } : readRoleFailure('database_read_role_not_read_only');
        } catch (error) {
            const cause = mysqlFailureCause(error);
            // MySQL reports this only after the account's authentication and TLS checks pass.
            if (cause.code === 'ER_ACCOUNT_HAS_BEEN_LOCKED') return { locked: true };
            return cause.code === 'ER_ACCESS_DENIED_ERROR'
                ? readRoleFailure('database_read_role_setup_failed', 'failed', cause)
                : readRoleFailure('database_outcome_unknown', 'outcome_unknown', cause);
        } finally {
            reader?.core.destroy();
            await reader?.transport?.close().catch(() => {});
        }
    };
    const setupReadRole = async (reviewed: DatabaseReadRolePlan, operationSignal?: AbortSignal, login?: DatabaseReadRoleLogin,
        onEffect?: (attempted: boolean) => void): Promise<DatabaseReadRoleSetupResult> => {
        try {
            return await readRoleOperation(operationSignal, async nativeQuery => {
                const { plan, partialRevokes } = await prepare(reviewed.role, nativeQuery, Boolean(login));
                if (!matchesDatabaseReadRolePlan(reviewed, plan)) return readRoleFailure('database_read_role_plan_changed');
                operationSignal?.throwIfAborted();
                const [create, grant, unlock] = plan.statements;
                const showGrants = `SHOW GRANTS FOR ${mysqlReadRoleAccount(plan.role)}`;
                let locked = false;
                let unlocking = false;
                try {
                    // MySQL masks this native password clause in SQL logs unless log_raw is enabled.
                    const statement = login ? create!.replace('BY RANDOM PASSWORD', `BY '${login.password}'`) : create!;
                    let password: string | undefined;
                    onEffect?.(true);
                    try {
                        const generated = await nativeQuery(statement);
                        locked = true;
                        password = login?.password ?? mysqlGeneratedReadPassword(generated, plan.role);
                    } catch (error) {
                        if (!login || mysqlFailureCause(error).code !== 'ER_CANNOT_USER') throw error;
                        const authentication = await verifyExactLogin(plan, login, partialRevokes, operationSignal);
                        if (!('locked' in authentication)) return authentication.ok ? { ok: true, password: login.password } : authentication;
                        locked = true;
                        const pending = await nativeQuery(showGrants);
                        if (!mysqlManagedReadGrants(pending, plan.role, plan.database, partialRevokes, { allowMissingDatabaseGrant: true })) {
                            return readRoleFailure('database_outcome_unknown', 'outcome_unknown');
                        }
                        password = login.password;
                    }
                    if (!password) return readRoleFailure('database_read_role_setup_incomplete');
                    await nativeQuery(grant!);
                    const proof = await nativeQuery(showGrants);
                    if (!mysqlManagedReadGrants(proof, plan.role, plan.database, partialRevokes)) {
                        return login ? readRoleFailure('database_outcome_unknown', 'outcome_unknown') : readRoleFailure('database_read_role_setup_incomplete');
                    }
                    unlocking = true;
                    await nativeQuery(unlock!);
                    return { ok: true, password };
                } catch (error) {
                    const cause = mysqlFailureCause(error);
                    if (((!locked || unlocking) && (closed || cause.source === 'transport')) || (login && locked)) {
                        return readRoleFailure('database_outcome_unknown', 'outcome_unknown', cause);
                    }
                    if (locked) return readRoleFailure('database_read_role_setup_incomplete', 'failed', cause);
                    if (cause.code === 'ER_SPECIFIC_ACCESS_DENIED_ERROR' || cause.code === 'ER_NOT_VALID_PASSWORD'
                        || cause.code === 'ER_PARSE_ERROR') onEffect?.(false);
                    throw error;
                }
            });
        } catch (error) {
            return error instanceof DatabaseReadRoleError ? error.failure : readRoleFailure('database_read_role_setup_failed');
        }
    };
    return {
        normalizeStatementShape: sql => normalizeMysqlStatement(sql, lexical).shape,
        execute: (input, operationSignal) => schedule(() => options.runOperation
            ? options.runOperation(() => execute(input, operationSignal), operationSignal)
            : execute(input, operationSignal)),
        prepareReadRole: (role, operationSignal) => readRoleOperation(operationSignal, async nativeQuery => (await prepare(role, nativeQuery)).plan),
        setupReadRole,
        async setupExactReadRole(plan, login, operationSignal) {
            if (login.username !== plan.role || !validDatabaseReadRolePassword(login.password)) {
                return { ...readRoleFailure('database_read_role_invalid'), effectAttempted: false };
            }
            let effectAttempted = false;
            const result = await setupReadRole(plan, operationSignal, login, attempted => { effectAttempted = attempted; });
            if (!result.ok) return effectAttempted ? result : { ...result, effectAttempted: false };
            return { ok: true };
        },
        async verifyReadRole(operationSignal) {
            try {
                return await readRoleOperation(operationSignal, async nativeQuery => {
                    const database = selectedDatabase();
                    const { partialRevokes } = mysqlReadRoleSettings(await nativeQuery(mysqlReadRoleSettingsQuery));
                    const proof = await nativeQuery('SHOW GRANTS');
                    return mysqlVerifyReadGrants(proof, database, partialRevokes, lexical)
                        ? { ok: true } : readRoleFailure('database_read_role_not_read_only');
                });
            } catch (error) {
                return error instanceof DatabaseReadRoleError ? error.failure : readRoleFailure('database_read_role_setup_failed');
            }
        },
        async retireReadRole(role, operationSignal, options) {
            try {
                const statement = planDatabaseReadRoleRetirement('mysql', role, options);
                return await readRoleOperation(operationSignal, async nativeQuery => {
                    await nativeQuery(statement);
                    return { ok: true } as const;
                });
            } catch (error) {
                return error instanceof DatabaseReadRoleError ? error.failure : readRoleFailure('database_read_role_setup_failed');
            }
        },
        close,
    };
}
