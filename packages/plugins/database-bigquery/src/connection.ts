import { databaseConsoleStatementsV1 } from '@happier-dev/databases/statements';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { createCanonicalJsonSigningInput, PluginError, type PluginDatabaseEngineDefinitionV1, type PluginDatabaseEngineRuntimeV1 } from '@happier-dev/plugin-sdk';
import {
    databaseStatementDiagnostic, fitDatabaseOperationResult, DatabaseMaximumBytesBilledV1Schema, DatabaseStatementCostV1ProtocolSchema,
    type DatabaseCellV1, type DatabaseColumnV1, type DatabaseContinuationV1, type DatabaseFailureV1,
    type DatabaseOperationResultV1, type DatabaseReadStatementInputV1, type DatabaseStatementCostV1, type DatabaseStatementV1, type DatabaseValueV1,
} from '@happier-dev/plugin-sdk/database';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { bigQueryBytesForUsdLimit, bigQueryBytesToUsd, readBigQueryOnDemandUsdPerTiB } from '@happier-dev/plugin-sdk/usage';

type Endpoint = Readonly<{ project: string; location: string; token: string }>;
type QueryEstimate = Readonly<{ bytes: string; accuracy: 'precise' | 'upper_bound' }>;
type ProviderPage = Readonly<{
    job: string; offset: string; pageToken?: string; estimate?: QueryEstimate; maximumBytesBilled?: string; billing?: DatabaseStatementCostV1;
}>;

class BigQueryRefusal extends Error {
    constructor(readonly code: string, readonly httpStatus?: number, readonly missingJob?: string, readonly diagnostic?: string) {
        super('BigQuery refused the request.');
    }
}

const decimal = (value: unknown): value is string => typeof value === 'string' && /^\d+$/.test(value);
const EMPTY_RECORD: Readonly<Record<string, unknown>> = Object.freeze({});
const object = (value: unknown): Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : EMPTY_RECORD as Record<string, unknown>;
const sequence = (value: unknown): readonly unknown[] => Array.isArray(value) ? value : [];
const text = (value: unknown): string => typeof value === 'string' ? value : '';

function endpoint(connection: string): Endpoint {
    try {
        const url = new URL(connection);
        const token = decodeURIComponent(url.username);
        const location = url.searchParams.get('location');
        if (url.protocol === 'bigquery:' && /^[a-z][a-z0-9-]*$/.test(url.hostname)
            && !url.port && !url.password && (url.pathname === '' || url.pathname === '/')
            && token && !/[\r\n]/.test(token) && location && /^[a-z0-9-]+$/i.test(location)) {
            return { project: url.hostname, location, token };
        }
    } catch {
        // The confidential address is never included in the refusal.
    }
    throw new PluginError({ code: 'invalid_database_connection_url', message: 'Enter the BigQuery project, location, and access token.' });
}

function vendorReason(value: unknown): string {
    const reason = text(object(value).reason);
    return /^[a-z][a-z0-9_]*$/i.test(reason) ? reason : 'query_refused';
}

async function call(endpoint: Endpoint, path: string, options: {
    body?: object; method?: 'POST'; query?: URLSearchParams; signal?: AbortSignal;
} = {}): Promise<Record<string, unknown>> {
    const url = new URL('/bigquery/v2/projects/' + encodeURIComponent(endpoint.project) + path, 'https://bigquery.googleapis.com');
    if (options.query) url.search = options.query.toString();
    const response = await fetch(url, {
        method: options.method ?? (options.body ? 'POST' : 'GET'),
        headers: { authorization: 'Bearer ' + endpoint.token, ...(options.body ? { 'content-type': 'application/json' } : {}) },
        ...(options.body ? { body: JSON.stringify(options.body) } : {}),
        signal: options.signal, redirect: 'error',
    });
    let payload: Record<string, unknown>;
    try {
        payload = object(await response.json());
    } catch {
        throw new BigQueryRefusal(response.ok ? 'invalid_response' : 'http_' + response.status, response.status);
    }
    if (!response.ok) {
        const error = object(sequence(object(payload.error).errors)[0]);
        const reason = vendorReason(error);
        const message = text(error.message);
        const jobPrefix = 'Not found: Job ';
        const missingJob = response.status === 404 && reason === 'notFound' && message.startsWith(jobPrefix)
            ? message.slice(jobPrefix.length) : undefined;
        throw new BigQueryRefusal(reason, response.status, missingJob, message);
    }
    return payload;
}

// Reservation assignment lookup includes inherited assignments at the job location.
// https://docs.cloud.google.com/bigquery/docs/reference/reservations/rest/v1/projects.locations/searchAllAssignments
async function hasOnDemandBilling(address: Endpoint, signal?: AbortSignal): Promise<boolean> {
    const url = new URL('/v1/projects/-/locations/' + encodeURIComponent(address.location) + ':searchAllAssignments',
        'https://bigqueryreservation.googleapis.com');
    url.searchParams.set('query', 'assignee=projects/' + address.project);
    try {
        do {
            const response = await fetch(url, { headers: { authorization: 'Bearer ' + address.token }, signal, redirect: 'error' });
            if (!response.ok) return false;
            const result: unknown = await response.json();
            if (typeof result !== 'object' || result === null || Array.isArray(result)) return false;
            const { assignments, nextPageToken } = object(result);
            if (assignments !== undefined && !Array.isArray(assignments)) return false;
            for (const assignment of sequence(assignments)) {
                const { jobType, name, state } = object(assignment);
                if (typeof jobType !== 'string') return false;
                if (jobType !== 'QUERY') continue;
                // A pending reservation's queries still run on demand. Any active
                // principal-specific capacity assignment makes billing uncertain.
                if (state !== 'PENDING' && !(typeof name === 'string' && /\/reservations\/none\/assignments\/[^/]+$/u.test(name))) {
                    return false;
                }
            }
            if (nextPageToken === undefined || nextPageToken === '') return true;
            if (typeof nextPageToken !== 'string') return false;
            url.searchParams.set('pageToken', nextPageToken);
        } while (true);
    } catch {
        signal?.throwIfAborted();
        return false;
    }
}

function quoteOnDemandFromRate(rate: number | undefined, onDemand: boolean, estimatedBytes: string, maximumUsd?: number) {
    if (rate === undefined || !onDemand) return {};
    const estimatedUsd = bigQueryBytesToUsd(estimatedBytes, rate);
    const maximumBytesBilled = maximumUsd === undefined ? undefined : bigQueryBytesForUsdLimit(maximumUsd, rate);
    return { ...(estimatedUsd === undefined ? {} : { estimatedUsd }),
        ...(maximumBytesBilled === undefined ? {} : { maximumBytesBilled }) };
}

function readJobRefusal(payload: Record<string, unknown>) {
    const errorResult = object(payload.status).errorResult;
    return errorResult ? new BigQueryRefusal(vendorReason(errorResult), undefined, undefined, text(object(errorResult).message)) : undefined;
}

function requireSuccessfulJob(payload: Record<string, unknown>) {
    const refusal = readJobRefusal(payload);
    if (refusal) throw refusal;
}

function queryStatistics(payload: Record<string, unknown>): Record<string, unknown> {
    return object(object(payload.statistics).query);
}

function parameterType(parameter: DatabaseValueV1): string {
    switch (parameter.type) {
        case 'null': case 'text': return 'STRING';
        case 'integer': return 'INT64';
        case 'decimal': return 'BIGNUMERIC';
        case 'float': return 'FLOAT64';
        case 'boolean': return 'BOOL';
        case 'binary': return 'BYTES';
        case 'json': return 'JSON';
        case 'temporal': return parameter.nativeType.toUpperCase();
    }
}

function queryConfiguration(statement: DatabaseStatementV1) {
    if (statement.parameters.length === 0) return { query: statement.sql, useLegacySql: false };
    const slots = databaseConsoleStatementsV1(statement.sql, 'bigquery')[0]?.parameterSlots ?? [];
    return {
        query: statement.sql, useLegacySql: false,
        parameterMode: slots.some(slot => slot.name !== undefined) ? 'NAMED' : 'POSITIONAL',
        queryParameters: statement.parameters.map((parameter, index) => {
            const name = slots[index]?.name;
            return {
                ...(name === undefined ? {} : { name }),
                parameterType: { type: parameterType(parameter) },
                parameterValue: parameter.type === 'null' ? {} : { value: String(parameter.value) },
            };
        }),
    };
}

function readEstimate(bytes: unknown, accuracy: unknown): QueryEstimate | undefined {
    return decimal(bytes) && (accuracy === 'precise' || accuracy === 'upper_bound') ? { bytes, accuracy } : undefined;
}

async function dryRunRead(endpoint: Endpoint, query: ReturnType<typeof queryConfiguration>, signal?: AbortSignal): Promise<QueryEstimate | undefined> {
    const response = await call(endpoint, '/jobs', {
        body: { configuration: { dryRun: true, query }, jobReference: {
            projectId: endpoint.project, jobId: randomUUID(), location: endpoint.location,
        } }, signal,
    });
    requireSuccessfulJob(response);
    const statistics = queryStatistics(response);
    if (statistics.statementType !== 'SELECT') throw new BigQueryRefusal('read_only_statement_required');
    const accuracy = statistics.totalBytesProcessedAccuracy;
    return readEstimate(statistics.totalBytesProcessed,
        accuracy === 'PRECISE' ? 'precise' : accuracy === 'UPPER_BOUND' ? 'upper_bound' : undefined);
}

function jobParams(endpoint: Endpoint) {
    return new URLSearchParams({ location: endpoint.location });
}

async function queryPage(endpoint: Endpoint, job: string, page: { pageToken?: string; offset: string }, rows?: number,
    signal?: AbortSignal): Promise<Record<string, unknown>> {
    const query = jobParams(endpoint);
    // Keep the full TIMESTAMP precision in calendar form for result consumers.
    query.set('formatOptions.timestampOutputFormat', 'ISO8601_STRING');
    if (rows !== undefined) query.set('maxResults', String(rows));
    if (page.pageToken) query.set('pageToken', page.pageToken);
    else if (page.offset !== '0') query.set('startIndex', page.offset);
    for (;;) {
        const payload = await call(endpoint, '/queries/' + encodeURIComponent(job), { query, signal });
        if (payload.jobComplete === true) return payload;
        if (payload.jobComplete !== false) throw new BigQueryRefusal('invalid_response');
    }
}

function signature(endpoint: Endpoint, input: DatabaseReadStatementInputV1, payload: string): Buffer {
    return createHmac('sha256', endpoint.token).update(createCanonicalJsonSigningInput(projectNativeJsonValueForTransport([
        endpoint.project, endpoint.location, input.target, input.statement, payload,
    ]))).digest();
}

function previewProof(endpoint: Endpoint, input: DatabaseReadStatementInputV1, estimate: QueryEstimate, maximumBytesBilled: string | undefined): string {
    const quote = estimate.bytes + '.' + estimate.accuracy + '.' + (maximumBytesBilled ?? '');
    return quote + '.' + signature(endpoint, input, 'preview:' + quote).toString('base64url');
}

function readPreviewEstimate(endpoint: Endpoint, input: DatabaseReadStatementInputV1, proof: string,
    maximumBytesBilled: string): QueryEstimate | undefined {
    const [bytes, accuracy, billedLimit, encoded, extra] = proof.split('.');
    const estimate = readEstimate(bytes, accuracy);
    if (!estimate || billedLimit === undefined || !encoded || extra !== undefined) return undefined;
    const quote = estimate.bytes + '.' + estimate.accuracy + '.' + billedLimit;
    if (!proofMatches(signature(endpoint, input, 'preview:' + quote), encoded)) return undefined;
    if (billedLimit && (!decimal(maximumBytesBilled) || BigInt(maximumBytesBilled) > BigInt(billedLimit))) return undefined;
    return estimate;
}

function proofMatches(expected: Buffer, proof: string): boolean {
    const actual = Buffer.from(proof, 'base64url');
    return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function encodeJobCursor(endpoint: Endpoint, input: DatabaseReadStatementInputV1, data: object, scope: string): string {
    const payload = Buffer.from(JSON.stringify(data)).toString('base64url');
    return payload + '.' + signature(endpoint, input, scope + payload).toString('base64url');
}

function openJobCursor(endpoint: Endpoint, input: DatabaseReadStatementInputV1, cursor: string, scope: string) {
    const [payload, encoded, extra] = cursor.split('.');
    if (!payload || !encoded || extra !== undefined) return undefined;
    if (!proofMatches(signature(endpoint, input, scope + payload), encoded)) return undefined;
    return object(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')));
}

function continuation(endpoint: Endpoint, input: DatabaseReadStatementInputV1, page: ProviderPage): DatabaseContinuationV1 {
    return { kind: 'provider', input: 'original', request: { kind: 'page', cursor: encodeJobCursor(endpoint, input, page, '') } };
}

function parsePage(endpoint: Endpoint, input: DatabaseReadStatementInputV1, cursor: string): ProviderPage | undefined {
    const page = openJobCursor(endpoint, input, cursor, '');
    if (!page || typeof page.job !== 'string' || !decimal(page.offset)) return undefined;
    const savedEstimate = object(page.estimate);
    const estimate = readEstimate(savedEstimate.bytes, savedEstimate.accuracy);
    const billing = DatabaseStatementCostV1ProtocolSchema.safeParse(page.billing);
    return { job: page.job, offset: page.offset, estimate,
        ...(decimal(page.maximumBytesBilled) ? { maximumBytesBilled: page.maximumBytesBilled } : {}),
        ...(billing.success ? { billing: billing.data } : {}),
        ...(typeof page.pageToken === 'string' ? { pageToken: page.pageToken } : {}) };
}

async function readJobBilling(address: Endpoint, job: string, observedAt: number, signal?: AbortSignal): Promise<Readonly<{
    cost?: DatabaseStatementCostV1; refusal?: BigQueryRefusal; missingJob?: true;
}>> {
    let metadata: Record<string, unknown>;
    try {
        metadata = await call(address, '/jobs/' + encodeURIComponent(job), { query: jobParams(address), signal });
    } catch (error) {
        // notFound is shared with missing projects and datasets. Require the exact job.
        if (error instanceof BigQueryRefusal && error.missingJob) {
            const qualified = error.missingJob;
            if (qualified.endsWith('.' + job)
                && qualified.slice(0, -(job.length + 1)).toLowerCase() === address.project + ':' + address.location.toLowerCase()) {
                return { missingJob: true };
            }
        }
        return {};
    }
    const refusal = readJobRefusal(metadata);
    const status = object(metadata.status).state;
    if (status === 'PENDING' || status === 'RUNNING') return { refusal };
    const billedBytes = queryStatistics(metadata).totalBytesBilled;
    const { reservation_id: reservation, edition } = object(metadata.statistics);
    // Reservation jobs can report informational bytes that were never billed on demand.
    if (!(reservation === undefined || reservation === '' || reservation === 'unreserved')
        || !(edition === undefined || edition === 'EDITION_UNSPECIFIED')) {
        return { refusal, cost: decimal(billedBytes) ? { billedBytes } : {} };
    }
    const rate = readBigQueryOnDemandUsdPerTiB(address.location);
    if (rate === undefined || !decimal(billedBytes)) return { refusal };
    const billedUsd = bigQueryBytesToUsd(billedBytes, rate);
    return { refusal, ...(billedUsd === undefined ? {} : {
        cost: { billedBytes, billedUsd, billingObservation: { id: 'bigquery:' + job, observedAt } },
    }) };
}

function columnOf(field: unknown): DatabaseColumnV1 {
    const value = object(field);
    const name = text(value.name);
    const nativeType = text(value.type);
    if (!name || !nativeType) throw new BigQueryRefusal('invalid_response');
    const facts = { name, nativeType, nullable: value.mode !== 'REQUIRED' };
    if (value.mode === 'REPEATED') return { ...facts, semanticType: 'json' };
    switch (nativeType) {
        case 'INTEGER': case 'INT64': return { ...facts, semanticType: 'integer' };
        case 'NUMERIC': case 'BIGNUMERIC': return { ...facts, semanticType: 'decimal' };
        case 'FLOAT': case 'FLOAT64': return { ...facts, semanticType: 'float' };
        case 'BOOLEAN': case 'BOOL': return { ...facts, semanticType: 'boolean' };
        case 'DATE': case 'DATETIME': case 'TIME': case 'TIMESTAMP': return { ...facts, semanticType: 'temporal' };
        case 'BYTES': return { ...facts, semanticType: 'binary' };
        case 'RECORD': case 'STRUCT': case 'JSON': return { ...facts, semanticType: 'json' };
        default: return { ...facts, semanticType: 'text' };
    }
}

function cellOf(value: unknown, column: DatabaseColumnV1): DatabaseCellV1 {
    if (value === null) return { type: 'null' };
    if (column.semanticType === 'json') return { type: 'json', value: typeof value === 'string' ? value : JSON.stringify(value) };
    if (typeof value !== 'string') throw new BigQueryRefusal('invalid_response');
    switch (column.semanticType) {
        case 'integer': return { type: 'integer', value };
        case 'decimal': return { type: 'decimal', value };
        case 'float': return { type: 'float', value: value === 'NaN' || value === 'Infinity' || value === '-Infinity' ? value : Number(value) };
        case 'boolean': return { type: 'boolean', value: value === 'true' };
        case 'temporal': return { type: 'temporal', value, nativeType: column.nativeType };
        case 'binary': return { type: 'binary', encoding: 'base64', value };
        default: return { type: 'text', value };
    }
}

function describePage(endpoint: Endpoint, input: DatabaseReadStatementInputV1,
    payload: Record<string, unknown>, page: ProviderPage): DatabaseOperationResultV1 {
    const fields = object(payload.schema).fields;
    if (!Array.isArray(fields)) {
        const diagnostic = sequence(payload.errors)[0];
        throw new BigQueryRefusal(diagnostic ? vendorReason(diagnostic) : 'invalid_response', undefined, undefined, text(object(diagnostic).message));
    }
    const columns = (fields as unknown[]).map(columnOf);
    if (!columns.length) throw new BigQueryRefusal('invalid_response');
    const rows = sequence(payload.rows).map(row => {
        const cells = sequence(object(row).f);
        if (cells.length !== columns.length) throw new BigQueryRefusal('invalid_response');
        return { cells: cells.map((cell, index) => cellOf(object(cell).v, columns[index]!)) };
    });
    const nextPage = text(payload.pageToken);
    const offsetAfter = (count: number) => String(BigInt(page.offset) + BigInt(count));
    const resumeAt = (count: number) => continuation(endpoint, input, { ...page, pageToken: undefined, offset: offsetAfter(count) });
    return fitDatabaseOperationResult(input, {
        ok: true, operation: 'statement.run', cost: {
            ...(page.estimate ? { estimatedBytes: page.estimate.bytes, estimatedBytesAccuracy: page.estimate.accuracy } : {}),
            ...(page.maximumBytesBilled === undefined ? {} : { maximumBytesBilled: page.maximumBytesBilled }),
            ...page.billing,
        },
        results: [{ columns, rows, completeness: nextPage ? { complete: false, reason: 'page',
            continuation: continuation(endpoint, input, { ...page, pageToken: nextPage, offset: offsetAfter(rows.length) }),
        } : { complete: true } }],
    }, { providerContinuation: resumeAt });
}

async function requestCancellation(address: Endpoint, jobId: string): Promise<DatabaseFailureV1> {
    let reason: string;
    try {
        await call(address, '/jobs/' + encodeURIComponent(jobId) + '/cancel', { method: 'POST', query: jobParams(address) });
        reason = 'BigQuery accepted the cancellation request. The job may still be running.';
    } catch {
        reason = 'BigQuery did not acknowledge the cancellation request. The job may still be running.';
    }
    return { ok: false, status: 'cancelled', code: 'database_cancelled', reason };
}

function failed(error: unknown, signal?: AbortSignal, address?: Endpoint): DatabaseFailureV1 {
    if (signal?.aborted) return { ok: false, status: 'cancelled', code: 'database_cancelled' };
    if (error instanceof BigQueryRefusal) return { ok: false, status: 'failed', code: 'database_engine_error',
        cause: { source: 'engine', code: error.code, message: (error.code === 'invalidQuery' && error.diagnostic && address &&
            databaseStatementDiagnostic(error.diagnostic, [address.token])) || error.message } };
    return { ok: false, status: 'unavailable', code: 'database_target_unavailable', reason: 'BigQuery did not return a readable response.' };
}

export const bigQueryEngine = {
    declaration: { engineId: 'bigquery', scheme: 'bigquery', capabilities: [{ operation: 'statement.run', available: true, pricing: 'provider_bytes' }] },
    runtime: {
        async open({ connectionString, access, signal, verify }) {
            if (access === 'write') throw new PluginError({ code: 'database_operation_unavailable', message: 'This BigQuery connection is read-only.' });
            const address = endpoint(connectionString);
            try {
                if (verify) await dryRunRead(address, queryConfiguration({ sql: 'SELECT 1', parameters: [] }), signal);
                return address;
            } catch (error) {
                const result = failed(error, signal);
                const cause = 'cause' in result ? result.cause : undefined;
                throw new PluginError({
                    code: result.code,
                    message: 'BigQuery did not accept the connection.',
                    ...(cause ? { failureCause: {
                        phase: 'database.connection.open', errorClass: 'Error', errorCode: result.code,
                        httpStatus: null, nativeErrorCode: cause.code,
                    } } : {}),
                });
            }
        },
        async execute(address, input, signal) {
            if (signal?.aborted) return failed(undefined, signal);
            if (input.operation !== 'statement.run' || input.mode !== 'read' || input.demand?.window) {
                return { ok: false, status: 'unavailable', code: 'database_operation_unavailable',
                    reason: 'Use a read-only BigQuery statement.' };
            }
            const request = input.pricing;
            let submittedJob: string | undefined;
            let acceptedBill: DatabaseStatementCostV1 | undefined;
            try {
                if (request?.kind === 'billing') {
                    const receipt = openJobCursor(address, input, request.cursor, 'billing:');
                    const noBill = { ok: true as const, operation: 'statement.run' as const, results: [], cost: {} };
                    // A replaced token can make an old receipt unreadable. There is no verified bill to report.
                    if (!receipt || typeof receipt.job !== 'string' || typeof receipt.observedAt !== 'number') return noBill;
                    const { cost, refusal, missingJob } = await readJobBilling(address, receipt.job, receipt.observedAt, signal);
                    // An early lookup can overtake the original submission. Let the existing claim recovery look again.
                    if (missingJob && Date.now() - receipt.observedAt >= 60_000) return noBill;
                    if (!cost && refusal) throw refusal;
                    if (!cost) return { ok: false, status: 'unavailable', code: 'database_target_unavailable',
                        reason: 'The BigQuery billing receipt is unavailable.' };
                    return { ok: true, operation: 'statement.run', results: [], cost };
                }
                if (request?.kind === 'page') {
                    const page = parsePage(address, input, request.cursor);
                    if (!page) return { ok: false, status: 'failed', code: 'invalid_action_input', reason: 'This page does not belong to the current query.' };
                    return describePage(address, input, await queryPage(address, page.job, page, input.demand?.rows, signal), page);
                }
                let admittedEstimate: QueryEstimate | undefined;
                if (request?.kind === 'execute' && request.preview !== undefined) {
                    admittedEstimate = readPreviewEstimate(address, input, request.preview, request.maximumBytesBilled);
                    if (admittedEstimate === undefined) {
                        return { ok: false, status: 'failed', code: 'invalid_action_input', reason: 'Preview the current BigQuery statement before running it.' };
                    }
                }
                const query = queryConfiguration(input.statement);
                if (request?.kind === 'estimate') {
                    const rate = readBigQueryOnDemandUsdPerTiB(address.location);
                    const billingAbort = new AbortController();
                    const billingSignal = signal ? AbortSignal.any([signal, billingAbort.signal]) : billingAbort.signal;
                    const estimatePromise = dryRunRead(address, query, signal).catch((error) => {
                        billingAbort.abort();
                        throw error;
                    });
                    const onDemandPromise = rate === undefined ? Promise.resolve(false) : hasOnDemandBilling(address, billingSignal);
                    const [estimate, onDemand] = await Promise.all([estimatePromise, onDemandPromise]);
                    if (!estimate) throw new BigQueryRefusal('estimate_unavailable');
                    const quote = quoteOnDemandFromRate(rate, onDemand, estimate.bytes, request.maximumUsd);
                    return { ok: true, operation: 'statement.run', cost: {
                        estimatedBytes: estimate.bytes, estimatedBytesAccuracy: estimate.accuracy,
                        ...quote, preview: previewProof(address, input, estimate, quote.maximumBytesBilled),
                    }, results: [] };
                }
                const estimate = admittedEstimate ?? await dryRunRead(address, query, signal);
                const maximumBytesBilled = request?.kind === 'execute' ? request.maximumBytesBilled : undefined;
                signal?.throwIfAborted();
                if (maximumBytesBilled !== undefined && !DatabaseMaximumBytesBilledV1Schema.safeParse(maximumBytesBilled).success) {
                    return { ok: false, status: 'failed', code: 'invalid_action_input', reason: 'Enter a positive BigQuery billed-byte ceiling.' };
                }
                const job = randomUUID();
                const observedAt = Date.now();
                acceptedBill = { billingPending: { id: 'bigquery:' + job, observedAt,
                    cursor: encodeJobCursor(address, input, { job, observedAt }, 'billing:') } };
                submittedJob = job;
                const admission = await call(address, '/jobs', { signal, body: {
                    jobReference: { projectId: address.project, jobId: job, location: address.location },
                    configuration: { query: { ...query, ...(maximumBytesBilled === undefined ? {} : { maximumBytesBilled }) } },
                } }).catch(async (error: unknown) => {
                    const status = error instanceof BigQueryRefusal ? error.httpStatus : undefined;
                    const { code, syscall } = object(object(error).cause ?? error);
                    // A reset or lost reply can occur after the provider received the request.
                    const unsent = (syscall === 'getaddrinfo' && (code === 'ENOTFOUND' || code === 'EAI_AGAIN'))
                        || (syscall === 'connect' && (code === 'ECONNREFUSED' || code === 'ENETUNREACH' || code === 'EHOSTUNREACH'));
                    if (status === 408 || status === 409) {
                        if (!signal?.aborted) {
                            await requestCancellation(address, job);
                            submittedJob = undefined;
                        }
                    } else if (unsent || (status !== undefined && status >= 400 && status < 500)) {
                        acceptedBill = undefined;
                        submittedJob = undefined;
                    }
                    throw error;
                });
                requireSuccessfulJob(admission);
                signal?.throwIfAborted();
                const page = await queryPage(address, job, { offset: '0' }, input.demand?.rows, signal);
                submittedJob = undefined;
                const { cost, refusal } = await readJobBilling(address, job, observedAt, signal);
                acceptedBill = cost ?? acceptedBill;
                if (refusal) throw refusal;
                const result = describePage(address, input, page, { job, offset: '0', estimate, maximumBytesBilled, billing: acceptedBill });
                return !result.ok && (acceptedBill.billingPending || acceptedBill.billingObservation)
                    ? { ...result, cost: acceptedBill } : result;
            } catch (error) {
                const result = signal?.aborted && submittedJob
                    ? await requestCancellation(address, submittedJob) : failed(error, signal, address);
                return acceptedBill && (acceptedBill.billingPending || acceptedBill.billingObservation)
                    ? { ...result, cost: acceptedBill } : result;
            }
        },
        async close() {},
    } satisfies PluginDatabaseEngineRuntimeV1<Endpoint>,
} satisfies PluginDatabaseEngineDefinitionV1;
