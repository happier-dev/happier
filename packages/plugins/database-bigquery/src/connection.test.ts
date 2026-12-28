import { afterEach, describe, expect, it, vi } from 'vitest';
import { DatabaseOperationResultV1Schema, DatabaseReadStatementInputV1Schema } from '@happier-dev/plugin-sdk/database';
import { projectDatabaseViewChartRows } from '../../analytics-views/src/viewSeries.js';
import type { bigQueryEngine as BigQueryEngine } from './connection.js';

const matches = import.meta.glob<{ bigQueryEngine: typeof BigQueryEngine }>('./connection.ts');
const [load] = Object.values(matches);
const authored = await load?.();
function adapter() {
    expect(authored?.bigQueryEngine).toBeDefined();
    return authored!.bigQueryEngine.runtime;
}

const target = { kind: 'connection', ownerAccountId: 'owner', connectionId: 'bigquery-fixture' } as const;
const original = { operation: 'statement.run', mode: 'read', target, statement: { sql: 'SELECT 42 AS value', parameters: [] } } as const;
const input = { ...original, statement: { ...original.statement, parameters: [] } };

afterEach(() => vi.unstubAllGlobals());

type PendingInsert = Readonly<{ entered: ReturnType<typeof Promise.withResolvers<void>>; released: ReturnType<typeof Promise.withResolvers<void>> }>;

type JobRequest = Readonly<{
    configuration?: { dryRun?: boolean };
    jobReference?: { jobId: string; projectId: string; location: string };
}>;

function boundary(options: {
    location?: string;
    timestampPages?: boolean;
    billing?: 'on-demand' | 'capacity' | 'unavailable';
    statementType?: 'SELECT' | 'DELETE';
    dryRunAccuracy?: 'PRECISE' | 'UPPER_BOUND' | 'LOWER_BOUND' | 'UNKNOWN';
    metadataError?: (jobId: string) => Response;
    insertError?: () => Response;
    refuse?: boolean; failAfterSubmit?: boolean; omitBilling?: boolean; pendingInsert?: PendingInsert; cancelNotFound?: boolean; pause?: ReturnType<typeof Promise.withResolvers<void>> } = {}) {
    const calls: { method: string; path: string; params: URLSearchParams; body: JobRequest }[] = [];
    let jobId: string;
    vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
        expect(new Headers(init.headers).get('authorization')).toBe('Bearer fixture');
        const location = options.location ?? 'EU';
        if (url.origin === 'https://bigqueryreservation.googleapis.com') {
            expect(url.pathname).toBe('/v1/projects/-/locations/' + location + ':searchAllAssignments');
            expect(url.searchParams.get('query')).toBe('assignee=projects/fixture-project');
            expect(init.method ?? 'GET').toBe('GET');
            if (options.billing === 'unavailable') return Response.json({}, { status: 403 });
            if (options.billing === 'capacity') return Response.json({ assignments: [{
                name: `projects/billing/locations/${location}/reservations/warehouse/assignments/44`,
                assignee: 'folders/123', jobType: 'QUERY', state: 'ACTIVE',
            }] });
            return Response.json({});
        }
        expect(url.origin).toBe('https://bigquery.googleapis.com');
        expect(new Headers(init.headers).get('authorization')).toBe('Bearer fixture');
        const method = init.method ?? 'GET';
        const body: JobRequest = JSON.parse(typeof init.body === 'string' ? init.body : '{}');
        calls.push({ method, path: url.pathname, params: url.searchParams, body });
        if (body.configuration?.dryRun) {
            expect(body.jobReference).toMatchObject({ jobId: expect.any(String), projectId: 'fixture-project', location });
            return Response.json({ statistics: { query: {
                statementType: options.statementType ?? 'SELECT',
                totalBytesProcessed: '17179869184',
                totalBytesProcessedAccuracy: options.dryRunAccuracy ?? 'PRECISE',
            } } });
        }
        if (url.pathname.endsWith('/jobs') && method === 'POST') {
            if (options.refuse) return Response.json({ error: { errors: [{ reason: 'bytesBilledLimitExceeded', message: 'private vendor diagnostic' }] } }, { status: 400 });
            if (!body.jobReference) throw new Error('Expected the submitted job reference');
            jobId = body.jobReference.jobId;
            if (options.pendingInsert) {
                options.pendingInsert.entered.resolve();
                const signal = init.signal;
                const aborted = signal ? new Promise<void>((_, reject) => {
                    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
                }) : undefined;
                await (aborted ? Promise.race([aborted, options.pendingInsert.released.promise]) : options.pendingInsert.released.promise);
            }
            return options.insertError?.() ?? Response.json({ jobReference: body.jobReference });
        }
        if (url.pathname.endsWith('/jobs/' + jobId + '/cancel')) {
            if (options.cancelNotFound) return Response.json({ error: { errors: [{ reason: 'notFound' }] } }, { status: 404 });
            return Response.json({ job: { jobReference: { jobId }, status: { state: 'RUNNING' } } });
        }
        if (url.pathname.endsWith('/queries/' + jobId)) {
            if (options.pause) {
                options.pause.resolve();
                await new Promise<void>((_, reject) => {
                    init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
                });
            }
            if (options.failAfterSubmit) return Response.json({ jobComplete: true, errors: [{ reason: 'backendError' }] });
            const next = url.searchParams.get('pageToken') === 'provider-next';
            if (options.timestampPages) {
                const iso = url.searchParams.get('formatOptions.timestampOutputFormat') === 'ISO8601_STRING';
                const timestamps = next
                    ? iso ? ['2026-10-31T00:00:00.000000Z', '2026-11-01T00:00:00.000001Z'] : ['1.7934048E9', '1.793491200000001E9']
                    : iso ? ['2026-10-30T00:00:00.000000Z'] : ['1793318400.000000'];
                return Response.json({
                    jobComplete: true,
                    schema: { fields: [{ name: 'period', type: 'TIMESTAMP' }, { name: 'value', type: 'INTEGER' }, { name: 'local_date', type: 'DATE' }] },
                    rows: timestamps.map(value => ({ f: [{ v: value }, { v: '42' }, { v: '2026-10-30' }] })),
                    ...(next ? {} : { pageToken: 'provider-next' }),
                });
            }
            return Response.json({
                jobComplete: true,
                schema: { fields: [{ name: 'value', type: 'INTEGER' }] },
                rows: [{ f: [{ v: next ? '9007199254740994' : '9007199254740993' }] }],
                ...(next ? {} : { pageToken: 'provider-next' }),
            });
        }
        if (url.pathname.endsWith('/jobs/' + jobId)) return options.metadataError?.(jobId) ?? Response.json({
            ...(options.failAfterSubmit ? { status: { errorResult: { reason: 'bytesBilledLimitExceeded', message: 'private late refusal' } } } : {}),
            statistics: {
                ...(options.billing === 'capacity' ? { reservation_id: 'billing:EU.warehouse', edition: 'ENTERPRISE' } : {}),
                query: options.omitBilling ? {} : { totalBytesBilled: '21474836480' },
            },
        });
        return Response.json({ error: { errors: [{ reason: 'accessDenied', message: 'do not disclose native diagnostics' }] } }, { status: 403 });
    });
    return calls;
}

describe('BigQuery over the vendor REST boundary', () => {
    it('maps paged BigQuery timestamps to chart days without rounding a misaligned instant', async () => {
        boundary({ timestampPages: true });
        const runtime = adapter();
        const connection = await runtime.open({ connectionString: 'bigquery://fixture@fixture-project?location=EU', access: 'read' });
        const request = { ...input, statement: { ...input.statement, sql: 'SELECT period, value, local_date FROM fixture.periods' } };
        const first = await runtime.execute(connection, request);
        if (!first.ok || first.operation !== 'statement.run') throw new Error('Expected the first statement page');
        const result = first.results[0]!;
        const mapping = { periodColumn: 'period', measureColumn: 'value', granularity: 'day' } as const;
        const observedAtMs = Date.UTC(2026, 10, 2);
        expect(projectDatabaseViewChartRows({ mapping, observedAtMs, result }))
            .toMatchObject({ rows: [{ key: '2026-10-30T00:00:00.000Z', value: 42 }] });
        expect(result.rows[0]?.cells[2]).toEqual({ type: 'temporal', value: '2026-10-30', nativeType: 'DATE' });
        const next = !result.completeness.complete && result.completeness.continuation;
        if (!next || next.kind !== 'provider') throw new Error('Expected the next provider page');
        const page = await runtime.execute(connection, { ...request, pricing: next.request });
        if (!page.ok || page.operation !== 'statement.run') throw new Error('Expected the next statement page');
        const nextResult = page.results[0]!;
        expect(projectDatabaseViewChartRows({ mapping, observedAtMs, result: { ...nextResult, rows: nextResult.rows.slice(0, 1) } }))
            .toMatchObject({ rows: [{ key: '2026-10-31T00:00:00.000Z', value: 42 }] });
        expect(nextResult.rows[1]?.cells[0]).toMatchObject({ value: '2026-11-01T00:00:00.000001Z' });
        expect(projectDatabaseViewChartRows({ mapping, observedAtMs, result: nextResult }))
            .toEqual({ unavailable: 'period_start_unaligned' });
    });

    it('shows an estimate, submits the exact ceiling, reports billed bytes, and never starts a second job while paging', async () => {
        const calls = boundary({ dryRunAccuracy: 'UPPER_BOUND' });
        const runtime = adapter();
        const connection = await runtime.open({
            connectionString: 'bigquery://fixture@fixture-project?location=EU', access: 'read',
        });
        const request = { ...input, pricing: { kind: 'estimate', maximumUsd: 0.18310546875 } } as const;
        expect(DatabaseReadStatementInputV1Schema.safeParse(request).success).toBe(true);
        const estimate = DatabaseOperationResultV1Schema.parse(await runtime.execute(connection, request));
        expect(estimate).toMatchObject({
            ok: true, cost: { estimatedBytes: '17179869184', estimatedBytesAccuracy: 'upper_bound',
                estimatedUsd: 0.09765625, maximumBytesBilled: '32212254720' }, results: [],
        });
        const preview = estimate.ok && estimate.operation === 'statement.run' ? estimate.cost?.preview : undefined;
        const maximumBytesBilled = estimate.ok && estimate.operation === 'statement.run' ? estimate.cost?.maximumBytesBilled : undefined;
        if (!preview || !maximumBytesBilled) throw new Error('Expected a native quote and cap from the provider');
        expect(calls.filter(call => call.method === 'POST' && !call.body.configuration?.dryRun)).toHaveLength(0);
        expect(await runtime.execute(connection, { ...input, pricing: {
            kind: 'execute', preview, maximumBytesBilled: '32212254721',
        } })).toMatchObject({ ok: false, code: 'invalid_action_input' });
        expect(calls.filter(call => call.method === 'POST' && !call.body.configuration?.dryRun)).toHaveLength(0);
        const first = await runtime.execute(connection, { ...input, demand: { rows: 1 }, pricing: {
            kind: 'execute', preview, maximumBytesBilled,
        } });
        expect(DatabaseOperationResultV1Schema.safeParse(first).success).toBe(true);
        expect(first).toMatchObject({
            ok: true, cost: { estimatedBytes: '17179869184', billedBytes: '21474836480', billedUsd: 0.1220703125 },
            results: [{ rows: [{ cells: [{ type: 'integer', value: '9007199254740993' }] }] }],
        });
        expect(calls.find(call => call.method === 'POST' && !call.body.configuration?.dryRun)?.body).toMatchObject({
            configuration: { query: { maximumBytesBilled: '32212254720', useLegacySql: false } },
        });
        const complete = first.ok && first.operation === 'statement.run' ? first.results[0]?.completeness : undefined;
        const next = complete && !complete.complete ? complete.continuation : undefined;
        expect(next?.kind).toBe('provider');
        if (next?.kind !== 'provider') throw new Error('Expected a continuation for the same provider job');
        expect(await runtime.execute(connection, { ...input, demand: { rows: 1 }, pricing: next.request })).toMatchObject({
            ok: true, cost: { billedUsd: 0.1220703125 },
            results: [{ rows: [{ cells: [{ type: 'integer', value: '9007199254740994' }] }] }],
        });
        expect(calls.filter(call => call.method === 'POST' && !call.body.configuration?.dryRun)).toHaveLength(1);
        expect(calls.find(call => call.params.get('pageToken') === 'provider-next')?.params.get('location')).toBe('EU');
        const foreign = { ...input, target: { ...target, connectionId: 'other' }, pricing: next.request };
        expect(await runtime.execute(connection, foreign)).toMatchObject({ ok: false, code: 'invalid_action_input' });
    });

    it.each([
        ['on-demand', 'europe-west2', 0.1220703125],
        ['on-demand', 'future-region', undefined],
        ['capacity', 'europe-west2', undefined],
        ['unavailable', 'europe-west2', undefined],
    ] as const)('reports the USD estimate for %s billing in %s', async (billing, location, estimatedUsd) => {
        const calls = boundary({ billing, location });
        const runtime = adapter();
        const address = await runtime.open({
            connectionString: 'bigquery://fixture@fixture-project?location=' + location, access: 'read',
        });
        const result = await runtime.execute(address, { ...input, pricing: { kind: 'estimate' } });
        expect(DatabaseOperationResultV1Schema.parse(result)).toMatchObject({
            ok: true, cost: { estimatedBytes: '17179869184' }, results: [],
        });
        if (!result.ok || result.operation !== 'statement.run') throw new Error('Expected a BigQuery dry run');
        expect(result.cost?.estimatedUsd).toBe(estimatedUsd);
        expect(calls.map(call => call.body.configuration?.dryRun)).toEqual([true]);
    });

    it('never gives capacity usage a spend quote or a USD receipt', async () => {
        const calls = boundary({ billing: 'capacity' });
        const runtime = adapter();
        const address = await runtime.open({ connectionString: 'bigquery://fixture@fixture-project?location=EU', access: 'read' });
        const quoted = await runtime.execute(address, { ...input, pricing: { kind: 'estimate', maximumUsd: 5 } } as const);
        expect(quoted).toMatchObject({ ok: true, cost: { estimatedBytes: '17179869184' } });
        if (!quoted.ok || quoted.operation !== 'statement.run') throw new Error('Expected a BigQuery dry run');
        expect(quoted.cost?.maximumBytesBilled).toBeUndefined();
        expect(calls.map(call => call.body.configuration?.dryRun)).toEqual([true]);
        const interactive = await runtime.execute(address, input);
        expect(interactive).toMatchObject({ ok: true, cost: { billedBytes: '21474836480' } });
        if (!interactive.ok || interactive.operation !== 'statement.run') throw new Error('Expected interactive results');
        expect(Reflect.get(interactive.cost ?? {}, 'billedUsd')).toBeUndefined();
    });

    it.each(['LOWER_BOUND', 'UNKNOWN'] as const)('reports a %s dry run as an unavailable estimate', async dryRunAccuracy => {
        const calls = boundary({ dryRunAccuracy });
        const runtime = adapter();
        const connection = await runtime.open({
            connectionString: 'bigquery://fixture@fixture-project?location=EU', access: 'read',
        });
        expect(await runtime.execute(connection, { ...input, pricing: { kind: 'estimate' } })).toMatchObject({
            ok: false, code: 'database_engine_error', cause: { code: 'estimate_unavailable' },
        });
        expect(calls.map(call => call.body.configuration?.dryRun)).toEqual([true]);
    });

    it('runs an interactive SELECT despite an unavailable estimate, and pages the same uncapped job', async () => {
        const calls = boundary({ dryRunAccuracy: 'LOWER_BOUND' });
        const runtime = adapter();
        const connection = await runtime.open({
            connectionString: 'bigquery://fixture@fixture-project?location=EU', access: 'read',
        });
        const first = DatabaseOperationResultV1Schema.parse(await runtime.execute(connection, input));
        expect(first).toMatchObject({ ok: true, cost: { billedBytes: '21474836480' } });
        if (!first.ok || first.operation !== 'statement.run') throw new Error('Expected the first BigQuery page');
        expect(first.cost?.estimatedBytes).toBeUndefined();
        const completeness = first.results[0]?.completeness;
        const next = completeness && !completeness.complete ? completeness.continuation : undefined;
        if (next?.kind !== 'provider') throw new Error('Expected the same provider job to have a second page');
        expect(DatabaseOperationResultV1Schema.parse(await runtime.execute(connection, { ...input, pricing: next.request }))).toMatchObject({
            ok: true, results: [{ rows: [{ cells: [{ type: 'integer', value: '9007199254740994' }] }] }],
        });
        const submitted = calls.filter(call => call.method === 'POST' && !call.body.configuration?.dryRun);
        expect(submitted).toHaveLength(1);
        expect(submitted[0]?.body.configuration).toHaveProperty('query');
        expect(submitted[0]?.body.configuration).not.toHaveProperty('query.maximumBytesBilled');
    });

    it('still prevents interactive mutation before submitting the query', async () => {
        const calls = boundary({ statementType: 'DELETE' });
        const runtime = adapter();
        const connection = await runtime.open({
            connectionString: 'bigquery://fixture@fixture-project?location=EU', access: 'read',
        });
        expect(await runtime.execute(connection, { ...input, statement: { sql: 'DELETE FROM survey WHERE TRUE', parameters: [] } })).toMatchObject({
            ok: false, code: 'database_engine_error', cause: { code: 'read_only_statement_required' },
        });
        expect(calls.map(call => call.body.configuration?.dryRun)).toEqual([true]);
    });

    it.each([
        { status: 404, reason: 'notFound', resource: 'Project fixture-project' },
        { status: 404, reason: 'notFound', resource: 'Dataset fixture-project:orders' },
        { status: 404, reason: 'notFound', resource: 'Job fixture-project:US.other-job' },
        { status: 404, reason: 'notFound', resource: 'Job without location' },
        { status: 401, reason: 'notFound', resource: 'Job' },
        { status: 403, reason: 'notFound', resource: 'Job' },
        { status: 429, reason: 'notFound', resource: 'Job' },
        { status: 503, reason: 'notFound', resource: 'Job' },
    ])('keeps billing unresolved for a $status on $resource', async ({ status, reason, resource }) => {
        boundary({ metadataError: jobId => Response.json({ error: { errors: [{
            reason, message: 'Not found: ' + (resource === 'Job' ? 'Job fixture-project:EU.' + jobId
                : resource === 'Job without location' ? 'Job fixture-project:' + jobId : resource),
        }] } }, { status }) });
        const runtime = adapter();
        const connection = await runtime.open({ connectionString: 'bigquery://fixture@fixture-project?location=EU', access: 'read' });
        const result = await runtime.execute(connection, input);
        if (!result.ok || result.operation !== 'statement.run' || !result.cost?.billingPending) {
            throw new Error('Expected the query result to retain its pending bill');
        }
        const clock = vi.spyOn(Date, 'now').mockReturnValue(result.cost.billingPending.observedAt + 60_000);
        try {
            expect(await runtime.execute(connection, { ...input, pricing: { kind: 'billing', cursor: result.cost.billingPending.cursor } }))
                .toMatchObject({ ok: false, code: 'database_target_unavailable' });
        } finally {
            clock.mockRestore();
        }
    });

    it.each([{ status: 408, reason: 'backendError' }, { status: 409, reason: 'duplicate' }])(
        'retains billing and requests cancellation of the same job after insert $status', async ({ status, reason }) => {
            const calls = boundary({ insertError: () => Response.json({ error: { errors: [{ reason }] } }, { status }) });
            const runtime = adapter();
            const connection = await runtime.open({ connectionString: 'bigquery://fixture@fixture-project?location=EU', access: 'read' });
            const result = await runtime.execute(connection, input);
            const inserts = calls.filter(call => call.path.endsWith('/jobs') && !call.body.configuration?.dryRun);
            expect(inserts).toHaveLength(1);
            const job = inserts[0]?.body.jobReference?.jobId;
            expect(result).toMatchObject({ ok: false, code: 'database_engine_error', cause: { code: reason },
                cost: { billingPending: { id: 'bigquery:' + job } } });
            expect(calls.at(-1)).toMatchObject({ method: 'POST', path: inserts[0]?.path + '/' + job + '/cancel' });
            expect(calls.at(-1)?.params.get('location')).toBe('EU');
        },
    );

    it.each([
        { code: 'ECONNREFUSED', syscall: 'connect', sent: false },
        { code: 'ENETUNREACH', syscall: 'connect', sent: false },
        { code: 'EHOSTUNREACH', syscall: 'connect', sent: false },
        { code: 'ENOTFOUND', syscall: 'getaddrinfo', sent: false },
        { code: 'ECONNREFUSED', syscall: 'read', sent: true },
        { code: 'ENOTFOUND', syscall: undefined, sent: true },
    ])('classifies insert transport errors from the $code and $syscall pair', async ({ code, syscall, sent }) => {
        const calls = boundary({ insertError: () => {
            throw new TypeError('fetch failed', { cause: Object.assign(new Error('fixture transport'), { code, syscall }) });
        } });
        const runtime = adapter();
        const connection = await runtime.open({ connectionString: 'bigquery://fixture@fixture-project?location=EU', access: 'read' });
        const result = await runtime.execute(connection, input);
        expect(result).toMatchObject({ ok: false, code: 'database_target_unavailable' });
        if (sent) {
            const job = calls.at(-1)?.body.jobReference?.jobId;
            expect(result).toMatchObject({ cost: { billingPending: { id: 'bigquery:' + job } } });
        } else {
            expect(result).not.toHaveProperty('cost');
        }
    });

    it('ends a receipt without a price when its access token changes', async () => {
        const calls = boundary({ omitBilling: true });
        const runtime = adapter();
        const connection = await runtime.open({ connectionString: 'bigquery://fixture@fixture-project?location=EU', access: 'read' });
        const result = await runtime.execute(connection, input);
        if (!result.ok || result.operation !== 'statement.run' || !result.cost?.billingPending) {
            throw new Error('Expected the query result to retain its pending bill');
        }
        const rotated = await runtime.open({ connectionString: 'bigquery://rotated-fixture@fixture-project?location=EU', access: 'read' });
        const previousCalls = calls.length;
        expect(await runtime.execute(rotated, { ...input, pricing: { kind: 'billing', cursor: result.cost.billingPending.cursor } }))
            .toEqual({ ok: true, operation: 'statement.run', results: [], cost: {} });
        expect(calls).toHaveLength(previousCalls);
    });

    it('reports the provider code when connection verification is refused', async () => {
        const runtime = adapter();
        const options = { connectionString: 'bigquery://fixture@fixture-project?location=EU', access: 'read', verify: true } as const;
        boundary();
        await expect(runtime.open(options)).resolves.toBeDefined();
        vi.stubGlobal('fetch', async () => Response.json({
            error: { errors: [{ reason: 'accessDenied', message: 'private vendor diagnostic' }] },
        }, { status: 403 }));
        await expect(runtime.open(options)).rejects.toMatchObject({
            code: 'database_engine_error',
            data: { failureCause: { nativeErrorCode: 'accessDenied' } },
        });
        vi.stubGlobal('fetch', async () => { throw new TypeError('fetch failed'); });
        const failure = await runtime.open(options).catch((error: unknown) => error);
        expect(failure).toMatchObject({ code: 'database_target_unavailable' });
        expect(failure).not.toHaveProperty('data.failureCause.nativeErrorCode');
    });

    it('passes through the provider’s billed-byte refusal without revealing its diagnostic', async () => {
        const calls = boundary({ refuse: true });
        const runtime = adapter();
        const connection = await runtime.open({ connectionString: 'bigquery://fixture@fixture-project?location=EU', access: 'read' });
        const result = await runtime.execute(connection, { ...input, pricing: { kind: 'estimate' } });
        const preview = result.ok && result.operation === 'statement.run' ? result.cost?.preview : undefined;
        if (!preview) throw new Error('Expected the provider preview');
        const refused = await runtime.execute(connection, { ...input, pricing: {
            kind: 'execute', preview, maximumBytesBilled: '17179869184',
        } });
        expect(refused).toMatchObject({ ok: false, code: 'database_engine_error', cause: { code: 'bytesBilledLimitExceeded' } });
        expect(refused).not.toHaveProperty('cost');
        expect(JSON.stringify(refused)).not.toContain('private vendor diagnostic');
        expect(calls.at(-1)?.body).toMatchObject({ configuration: { query: { maximumBytesBilled: '17179869184' } } });
    });

    it('preserves the provider reason for a job refused after submission', async () => {
        boundary({ failAfterSubmit: true });
        const runtime = adapter();
        const connection = await runtime.open({ connectionString: 'bigquery://fixture@fixture-project?location=EU', access: 'read' });
        const estimated = await runtime.execute(connection, { ...input, pricing: { kind: 'estimate' } });
        const preview = estimated.ok && estimated.operation === 'statement.run' ? estimated.cost?.preview : undefined;
        if (!preview) throw new Error('Expected the provider preview');
        const result = await runtime.execute(connection, { ...input, pricing: {
            kind: 'execute', preview, maximumBytesBilled: '32212254720',
        } });
        expect(result).toMatchObject({ ok: false, code: 'database_engine_error', cause: { code: 'bytesBilledLimitExceeded' } });
        expect(JSON.stringify(result)).not.toContain('private late refusal');
    });

    it.each([false, true])('stops waiting for insert and requests cancellation of its exact job (missing=%s)', async cancelNotFound => {
        const pendingInsert = { entered: Promise.withResolvers<void>(), released: Promise.withResolvers<void>() };
        const calls = boundary({ pendingInsert, cancelNotFound });
        const runtime = adapter();
        const connection = await runtime.open({ connectionString: 'bigquery://fixture@fixture-project?location=EU', access: 'read' });
        const estimate = await runtime.execute(connection, { ...input, pricing: { kind: 'estimate' } });
        const preview = estimate.ok && estimate.operation === 'statement.run' ? estimate.cost?.preview : undefined;
        if (!preview) throw new Error('Expected the provider preview');
        const cancel = new AbortController();
        const work = runtime.execute(connection, { ...input, pricing: {
            kind: 'execute', preview, maximumBytesBilled: '32212254720',
        } }, cancel.signal);
        await pendingInsert.entered.promise;
        cancel.abort();
        try {
            const beforeAdmission = await Promise.race([work, new Promise(resolve => setImmediate(() => resolve('pending')))]);
            expect(DatabaseOperationResultV1Schema.safeParse(beforeAdmission)).toMatchObject({
                success: true,
                data: { ok: false, status: 'cancelled', code: 'database_cancelled',
                    reason: expect.stringContaining(cancelNotFound ? 'did not acknowledge' : 'may still be running'),
                },
            });
            const submitted = calls.find(call => call.method === 'POST' && !call.body.configuration?.dryRun);
            expect(calls.at(-1)).toMatchObject({ method: 'POST', path: submitted?.path + '/' + submitted?.body.jobReference?.jobId + '/cancel' });
            expect(calls.at(-1)?.params.get('location')).toBe('EU');
            expect(calls.some(call => call.path.includes('/queries/'))).toBe(false);
        } finally {
            pendingInsert.released.resolve();
            await work;
        }
    });

    it('sends cancellation to the same admitted provider job and location', async () => {
        const pause = Promise.withResolvers<void>();
        const calls = boundary({ pause });
        const runtime = adapter();
        const connection = await runtime.open({ connectionString: 'bigquery://fixture@fixture-project?location=EU', access: 'read' });
        const result = await runtime.execute(connection, { ...input, pricing: { kind: 'estimate' } });
        const preview = result.ok && result.operation === 'statement.run' ? result.cost?.preview : undefined;
        if (!preview) throw new Error('Expected the provider preview');
        const cancel = new AbortController();
        const work = runtime.execute(connection, { ...input, pricing: {
            kind: 'execute', preview, maximumBytesBilled: '32212254720',
        } }, cancel.signal);
        await pause.promise;
        cancel.abort();
        await expect(work).resolves.toMatchObject({ ok: false, status: 'cancelled', code: 'database_cancelled' });
        const submitted = calls.find(call => call.method === 'POST' && !call.body.configuration?.dryRun);
        expect(calls.at(-1)?.path).toBe('/bigquery/v2/projects/fixture-project/jobs/' +
            submitted?.body.jobReference?.jobId + '/cancel');
        expect(calls.at(-1)?.params.get('location')).toBe('EU');
    });

    it('reopens and pages one job when actual billing bytes are unavailable', async () => {
        const calls = boundary({ omitBilling: true });
        const runtime = adapter();
        const connect = () => runtime.open({ connectionString: 'bigquery://fixture@fixture-project?location=EU', access: 'read' });
        const connection = await connect();
        const result = await runtime.execute(connection, { ...input, pricing: { kind: 'estimate' } });
        const preview = result.ok && result.operation === 'statement.run' ? result.cost?.preview : undefined;
        if (!preview) throw new Error('Expected the provider preview');
        const page = await runtime.execute(connection, { ...input, demand: { rows: 1 }, pricing: {
            kind: 'execute', preview, maximumBytesBilled: '32212254720',
        } });
        expect(page).toMatchObject({ ok: true, cost: { estimatedBytes: '17179869184' },
            results: [{ rows: [{ cells: [{ value: '9007199254740993' }] }] }],
        });
        expect(page).not.toHaveProperty('cost.billedBytes');
        const complete = page.ok && page.operation === 'statement.run' ? page.results[0]?.completeness : undefined;
        const next = complete && !complete.complete ? complete.continuation : undefined;
        if (next?.kind !== 'provider') throw new Error('Expected the provider continuation');
        const before = calls.length;
        await runtime.close(connection);
        const reopened = await connect();
        expect(await runtime.execute(reopened, { ...input, demand: { rows: 1 }, pricing: next.request })).toMatchObject({
            ok: true, results: [{ rows: [{ cells: [{ value: '9007199254740994' }] }] }],
        });
        expect(calls.slice(before)).toEqual([expect.objectContaining({ method: 'GET', path: expect.stringContaining('/queries/') })]);
    });
});
