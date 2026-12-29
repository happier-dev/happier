import { PluginError } from '@happier-dev/plugin-sdk';
import type { PluginDatabaseEngineDefinitionV1, PluginDatabaseEngineRuntimeV1 } from '@happier-dev/plugin-sdk';
import type {
    DatabaseCellV1, DatabaseColumnV1, DatabaseFailureV1, DatabaseOperationInputV1, DatabaseOperationResultV1,
    DatabaseReadStatementInputV1, DatabaseRowV1,
} from '@happier-dev/plugin-sdk/database';
import { databaseStatementDiagnostic, databaseStatementReadPrefix, fitDatabaseOperationResult } from '@happier-dev/plugin-sdk/database';

const cancelled: DatabaseFailureV1 = { ok: false, status: 'cancelled', code: 'database_cancelled' };

class ClickHouseRefusal extends Error {
    constructor(readonly code: string, readonly diagnostic?: string) { super('ClickHouse refused the request.'); }
}

type Endpoint = Readonly<{ url: URL; authorization: string; password: string }>;

function parseEndpoint(connectionString: string): Endpoint {
    try {
        const address = new URL(connectionString);
        const transport = address.searchParams.get('transport') ?? 'https';
        if (address.protocol !== 'clickhouse:' || (transport !== 'https' && transport !== 'http') || !address.hostname) {
            throw new Error('Unsupported address');
        }
        const port = address.port || (transport === 'https' ? '8443' : '8123');
        const url = new URL(`${transport}://${address.hostname}:${port}/`);
        const database = decodeURIComponent(address.pathname.slice(1));
        if (database) url.searchParams.set('database', database);
        const user = decodeURIComponent(address.username) || 'default';
        const password = decodeURIComponent(address.password);
        return { url, password, authorization: `Basic ${Buffer.from(`${user}:${password}`, 'utf8').toString('base64')}` };
    } catch {
        throw new PluginError({ code: 'invalid_database_connection_url', message: 'Enter a ClickHouse HTTP service address.' });
    }
}

function refusal(code: string | null, fallback: string): ClickHouseRefusal {
    return new ClickHouseRefusal(code && /^\d+$/.test(code) ? code : fallback);
}

function readException(line: string): ClickHouseRefusal | undefined {
    const cause = /^Code: (\d+)\.\s*(?:DB::Exception:\s*(.+))?/u.exec(line);
    if (!cause) return undefined;
    // The provider can append the original statement to the first diagnostic line.
    return new ClickHouseRefusal(cause[1]!, cause[2]?.split(/\s+in scope\b/iu, 1)[0]);
}

function readFormattedException(line: string): ClickHouseRefusal | undefined {
    try {
        const row: unknown = JSON.parse(line);
        if (Array.isArray(row) && row.length === 1 && typeof row[0] === 'string') return readException(row[0]);
    } catch {
        // An unrecognized error body falls back to the provider's exception code.
    }
}

async function submit(endpoint: Endpoint, sql: string, signal?: AbortSignal, statement = false): Promise<Response> {
    const url = new URL(endpoint.url);
    url.searchParams.set('readonly', '1');
    url.searchParams.set('default_format', 'JSONCompactStringsEachRowWithNamesAndTypes');
    url.searchParams.set('cancel_http_readonly_queries_on_client_close', '1');
    const response = await fetch(url, { method: 'POST', headers: { authorization: endpoint.authorization },
        body: sql, signal, redirect: 'error' });
    if (!response.ok) {
        if (statement && response.body) {
            let emptyHeaders = 0;
            for await (const line of lines(response.body)) {
                const content = line.trim();
                // With formatted HTTP errors enabled, ClickHouse writes empty names/types rows first.
                if (content === '[]' && emptyHeaders < 2) {
                    emptyHeaders++;
                    continue;
                }
                const cause = emptyHeaders === 2 ? readFormattedException(content) : readException(content);
                if (cause) throw cause;
                break;
            }
        } else {
            await response.body?.cancel().catch(() => undefined);
        }
        throw refusal(response.headers.get('x-clickhouse-exception-code'), `http_${response.status}`);
    }
    return response;
}

function resultColumn(name: string, nativeType: string): DatabaseColumnV1 {
    const type = nativeType.replace(/\b(?:Nullable|LowCardinality)\(/g, '');
    const column = { name, nativeType, nullable: nativeType.includes('Nullable(') };
    if (/^U?Int\d+\b/.test(type)) return { ...column, semanticType: 'integer' };
    if (/^Decimal/.test(type)) return { ...column, semanticType: 'decimal' };
    if (/^(?:Float|BFloat)/.test(type)) return { ...column, semanticType: 'float' };
    if (/^Date/.test(type)) return { ...column, semanticType: 'temporal' };
    if (/^Bool\b/.test(type)) return { ...column, semanticType: 'boolean' };
    if (/^JSON\b/.test(type)) return { ...column, semanticType: 'json' };
    return { ...column, semanticType: 'text' };
}

function readCell(value: string | null, column: DatabaseColumnV1): DatabaseCellV1 {
    if (value === null) return { type: 'null' };
    switch (column.semanticType) {
        case 'integer': return { type: 'integer', value };
        case 'decimal': return { type: 'decimal', value };
        case 'float': {
            if (/^-?nan$/i.test(value)) return { type: 'float', value: 'NaN' };
            if (/^-?inf(?:inity)?$/i.test(value)) return { type: 'float', value: value.startsWith('-') ? '-Infinity' : 'Infinity' };
            return { type: 'float', value: Number(value) };
        }
        case 'temporal': return { type: 'temporal', value, nativeType: column.nativeType };
        case 'boolean': return { type: 'boolean', value: value === 'true' || value === '1' };
        case 'json': return { type: 'json', value };
        default: return { type: 'text', value };
    }
}

function decodeRow(line: string): readonly (string | null)[] {
    const cause = readException(line);
    if (cause) throw cause;
    let raw: unknown;
    try {
        raw = JSON.parse(line);
    } catch {
        throw new ClickHouseRefusal('unexpected_result_format');
    }
    if (!Array.isArray(raw) || !raw.every(value => typeof value === 'string' || value === null)) {
        throw new ClickHouseRefusal('unexpected_result_format');
    }
    return raw;
}

async function* lines(body: NonNullable<Response['body']>) {
    const pending: string[] = [];
    for await (const chunk of body.pipeThrough(new TextDecoderStream())) {
        let start = 0;
        for (let end = chunk.indexOf('\n'); end !== -1; end = chunk.indexOf('\n', start)) {
            const line = chunk.slice(start, end);
            yield pending.length ? pending.join('') + line : line;
            pending.length = 0;
            start = end + 1;
        }
        if (start < chunk.length) pending.push(chunk.slice(start));
    }
    if (pending.length) yield pending.join('');
}

/** Drain the provider's end of result so a late ClickHouse exception cannot become a successful page. */
async function readStatement(response: Response, input: DatabaseReadStatementInputV1): Promise<DatabaseOperationResultV1> {
    if (!response.body) throw new ClickHouseRefusal('missing_result_body');
    const prefix = databaseStatementReadPrefix(input);
    let names: readonly string[] | undefined;
    let columns: readonly DatabaseColumnV1[] | undefined;
    const rows: DatabaseRowV1[] = [];
    let exceptionBlock: 'tag' | 'message' | undefined;
    const exceptionTag = response.headers.get('x-clickhouse-exception-tag');
    const consume = (line: string) => {
        const content = line.trim();
        if (!content) return;
        if (content === '__exception__' && exceptionTag) {
            exceptionBlock = 'tag';
            return;
        }
        if (exceptionBlock === 'tag') {
            if (content !== exceptionTag) throw new ClickHouseRefusal('unexpected_result_format');
            exceptionBlock = 'message';
            return;
        }
        if (exceptionBlock === 'message') {
            throw readException(content) ?? new ClickHouseRefusal('late_query_failure');
        }
        const decoded = decodeRow(content);
        if (!names) {
            if (!decoded.every((value): value is string => value !== null)) throw new ClickHouseRefusal('unexpected_result_format');
            names = decoded;
        } else if (!columns) {
            if (decoded.length !== names.length || !decoded.every((value): value is string => !!value)) {
                throw new ClickHouseRefusal('unexpected_result_format');
            }
            columns = names.map((name, index) => resultColumn(name, decoded[index]!));
        } else {
            if (decoded.length !== columns.length) throw new ClickHouseRefusal('unexpected_result_format');
            if (prefix === undefined || rows.length < prefix) rows.push({ cells: decoded.map((value, i) => readCell(value, columns![i]!)) });
        }
    };
    for await (const line of lines(response.body)) consume(line);
    if (exceptionBlock) throw new ClickHouseRefusal('late_query_failure');
    if (!columns) throw new ClickHouseRefusal('missing_result_columns');
    return fitDatabaseOperationResult(input, { ok: true, operation: 'statement.run', results: [{ columns: [...columns], rows,
        completeness: { complete: true } }] });
}

function failure(error: unknown, signal?: AbortSignal, endpoint?: Endpoint): DatabaseFailureV1 {
    if (signal?.aborted) return cancelled;
    if (error instanceof ClickHouseRefusal) return { ok: false, status: 'failed', code: 'database_engine_error',
        cause: { source: 'engine', code: error.code, message: (error.diagnostic && endpoint &&
            databaseStatementDiagnostic(error.diagnostic, [endpoint.password, endpoint.authorization, endpoint.authorization.slice('Basic '.length)]))
            || error.message } };
    return { ok: false, status: 'unavailable', code: 'database_target_unavailable', reason: 'ClickHouse did not return a readable response.' };
}

function isRead(input: DatabaseOperationInputV1): input is DatabaseReadStatementInputV1 {
    return input.operation === 'statement.run' && input.mode === 'read';
}

export const clickHouseEngine = {
    declaration: { engineId: 'clickhouse', scheme: 'clickhouse', capabilities: [{ operation: 'statement.run', available: true }] },
    runtime: {
        async open({ connectionString, access, signal, verify }) {
            if (access === 'write') throw new PluginError({ code: 'database_operation_unavailable', message: 'This ClickHouse connection is read-only.' });
            const endpoint = parseEndpoint(connectionString);
            if (!verify) return endpoint;
            try {
                const verified = await submit(endpoint, 'SELECT 1', signal);
                const cells = (await verified.text()).trim().split(/\r?\n/u);
                if (cells.length !== 3 || decodeRow(cells[2]!).at(0) !== '1') {
                    throw new ClickHouseRefusal('unexpected_result_format');
                }
                return endpoint;
            } catch (error) {
                const result = failure(error, signal);
                const cause = 'cause' in result ? result.cause : undefined;
                throw new PluginError({
                    code: result.code,
                    message: 'ClickHouse did not accept the connection.',
                    ...(cause ? { failureCause: {
                        phase: 'database.connection.open', errorClass: 'Error', errorCode: result.code,
                        httpStatus: null, nativeErrorCode: cause.code,
                    } } : {}),
                });
            }
        },
        async execute(connection, input, signal) {
            if (signal?.aborted) return cancelled;
            if (!isRead(input) || input.statement.parameters.length > 0) {
                return { ok: false, status: 'unavailable', code: 'database_operation_unavailable', reason: 'Use a read-only ClickHouse statement without positional parameters.' };
            }
            const endpoint = connection as Endpoint;
            try {
                return await readStatement(await submit(endpoint, input.statement.sql, signal, true), input);
            } catch (error) {
                return failure(error, signal, endpoint);
            }
        },
        async close() {},
    } satisfies PluginDatabaseEngineRuntimeV1,
} satisfies PluginDatabaseEngineDefinitionV1;
