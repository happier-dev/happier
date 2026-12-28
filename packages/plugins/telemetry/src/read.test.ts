import { describe, expect, it } from 'vitest';
import { createPostgresqlObservationNormalizer } from '@happier-dev/databases/postgresql';
import { createCanonicalJsonSigningInput } from '@happier-dev/plugin-sdk';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1, type DaemonDatabaseRow, type DaemonDatabaseValue } from '@happier-dev/plugin-sdk/storage';
import { createCaptureReader, observedEndpointErrorRate } from './read.js';
import { captureMigrations, createCaptureStore, type CaptureEvent } from './store/capture.js';
import { createCaptureSqliteFixture } from './testing/sqlite.js';
import { attributeDatabaseExecutions, type DatabaseExecutionEvidence, type RequestSpanEvidence } from './analysis/requests.js';

const worktree = 'selected';
function root(id: string, traceId: string, at: number): CaptureEvent {
    return { id, worktree, kind: 'span', source: 'otlp', at, traceId, spanId: id, spanKind: 2,
        serviceName: 'api', endpointMethod: 'GET', endpointRoute: '/users/:id', durationMs: 20, outcome: 'ok' };
}
function query(id: string, parameterIdentity: string): CaptureEvent {
    return { id, worktree, kind: 'query', source: 'otlp', at: 11, traceId: 'trace-a', spanId: id,
        parentSpanId: 'request-a', spanKind: 3, shape: 'select name from users where id = ?', statementKind: 'select',
        parameterIdentity, durationMs: 2, detail: { sql: 'masked SQL detail', parameters: ['masked'] } };
}

describe('selected capture reads through SQLite', () => {
    it.each([false, true])('traces wide quoted SQL without merging different last aliases (database scoped: %s)', async (scoped) => {
        const f = createCaptureSqliteFixture();
        try {
            for (const migration of captureMigrations) await migration.up(f.db);
            const databaseMember = {
                kind: 'worktree', accountId: 'account', installationId: 'installation', projectKey: 'project',
                workspace: { serverId: 'home', workspaceId: 'workspace', machineId: 'machine', rootPath: '/project' },
                source: { kind: 'service', serviceId: 'api', variable: 'DATABASE_URL' },
            } as const;
            const databaseMemberKey = createCanonicalJsonSigningInput(databaseMember);
            const store = createCaptureStore({
                ...f.db, async query<T extends DaemonDatabaseRow>(statement: string, params?: readonly DaemonDatabaseValue[]) {
                    const rows = await f.db.query<T>(statement, params);
                    if (Buffer.byteLength(JSON.stringify(rows)) - 2 > PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultBytes)
                        throw Object.assign(new Error('Host result byte limit'), { code: 'daemon_database_result_too_large' });
                    return rows;
                },
            }, () => {});
            const normalize = createPostgresqlObservationNormalizer();
            const projection = Array.from({ length: 128 }, () => `1 AS "${'a""'.repeat(30)}"`).join(', ');
            await store.write([
                root('request-a', 'trace-a', 1),
                ...['a1', 'a2', 'b1', 'b2'].map((id, index) => {
                    const { shape, statementKind } = normalize(`SELECT ${projection}, 1 AS "last_${id[0]}"`, {});
                    return { ...query(id, id), shape, statementKind, at: 11 + index, databaseMemberKey };
                }),
            ]);
            const stored = await f.db.query<{ tail: string }>(
                "SELECT DISTINCT substr(shape,-8) AS tail FROM captureSummaries WHERE kind = 'query' ORDER BY tail");
            expect(stored.map(row => row.tail)).toEqual(['"last_a"', '"last_b"']);
            const trace = await createCaptureReader(store).trace({
                worktree, traceId: 'trace-a', pageSize: 10, ...(scoped && { databaseMember }),
            });
            const wideRows = trace.summaries.filter(row => row.kind === 'query');
            expect(wideRows.map(row => row.id)).toEqual(['b2', 'b1', 'a2', 'a1']);
            expect(wideRows.every(row => row.shape?.endsWith('…'))).toBe(true);
            expect(new Set(wideRows.map(row => row.shape)).size).toBe(1);
            expect(trace.repeatedQueries.map(evidence => [evidence.repetitionCount, [...evidence.observationIds].sort()]).sort()).toEqual([
                [2, ['a1', 'a2']], [2, ['b1', 'b2']],
            ]);
            if (scoped) {
                const scope = { worktree, databaseMember, limit: 10 };
                const head = await store.groupedQueries(scope, { kind: 'groups' });
                const tail = await store.groupedQueries(scope, { kind: 'groups', offset: head.nextGroupOffset });
                const groups = [...head.groups!, ...tail.groups!];
                expect(groups.map(group => group.calls)).toEqual([2, 2]);
                expect(new Set(groups.map(group => group.shape)).size).toBe(1);
                expect(groups.map(group => group.shapeRef).sort()).toEqual(trace.repeatedQueries.map(row => row.shapeRef).sort());
                const selected = await store.groupedQueries(scope, { kind: 'executions', shapeRef: groups[1]!.shapeRef! });
                expect(selected.items.map(row => row.id)).toEqual(['b2']);
            }
        } finally { f.close(); }
    });

    it('opens the exact SQL shape returned by groups even when its text cannot fit in the execution statement', async () => {
        const f = createCaptureSqliteFixture();
        try {
            for (const migration of captureMigrations) await migration.up(f.db);
            const databaseMember = {
                kind: 'worktree', accountId: 'account', installationId: 'installation', projectKey: 'project',
                workspace: { serverId: 'home', workspaceId: 'workspace', machineId: 'machine', rootPath: '/project' },
                source: { kind: 'service', serviceId: 'api', variable: 'DATABASE_URL' },
            } as const;
            async function queryWithHostLimit<T extends DaemonDatabaseRow>(statement: string, params: readonly DaemonDatabaseValue[] = []) {
                const bytes = params.reduce<number>((size, value) => size
                    + (typeof value === 'string' ? Buffer.byteLength(value) : value === null ? 1 : 8), Buffer.byteLength(statement));
                expect(bytes).toBeLessThanOrEqual(PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumInputBytes);
                return f.db.query<T>(statement, params);
            }
            const store = createCaptureStore({
                ...f.db, query: queryWithHostLimit,
                transaction: operation => f.db.transaction(tx => operation({ ...tx, query: queryWithHostLimit })),
            }, () => {});
            const databaseMemberKey = createCanonicalJsonSigningInput(databaseMember);
            const text = 'select '.padEnd(13_000, 'x');
            await store.write([
                { ...query('matching', 'a'), shape: text, databaseMemberKey },
                { ...query('similar', 'a'), shape: text + 'x', databaseMemberKey },
            ]);
            const scope = { worktree, databaseMember, limit: 8 };
            const groups = await store.groupedQueries(scope, { kind: 'groups' });
            expect(groups.groups?.[0]?.shape).toBe(text);
            const page = await store.groupedQueries(scope, { kind: 'executions', shape: text });
            expect(page.items.map(row => row.id)).toEqual(['matching']);
        } finally { f.close(); }
    });

    it('keeps the existing statement-shape tie order across pages for Unicode identifiers', async () => {
        const f = createCaptureSqliteFixture();
        try {
            for (const migration of captureMigrations) await migration.up(f.db);
            const databaseMember = {
                kind: 'worktree', accountId: 'account', installationId: 'installation', projectKey: 'project',
                workspace: { serverId: 'home', workspaceId: 'workspace', machineId: 'machine', rootPath: '/project' },
                source: { kind: 'service', serviceId: 'api', variable: 'DATABASE_URL' },
            } as const;
            const databaseMemberKey = createCanonicalJsonSigningInput(databaseMember);
            const shapes = ['select "plain"', 'select "🙂"', 'select "\uE000"'];
            const store = createCaptureStore(f.db, () => {});
            await store.write(shapes.map((shape, index) => ({ ...query(`query-${index}`, 'a'), shape, databaseMemberKey })));
            const scope = { worktree, databaseMember, limit: 2 };
            const first = await store.groupedQueries(scope, { kind: 'groups' });
            expect(first.groups?.map(group => group.shape)).toEqual(shapes.slice(0, 2));
            const next = await store.groupedQueries(scope, { kind: 'groups', offset: first.nextGroupOffset });
            expect(next.groups?.map(group => group.shape)).toEqual(shapes.slice(2));
            expect(next.nextGroupOffset).toBeUndefined();
        } finally { f.close(); }
    });

    it('keeps grouped and execution pages bounded with thousands of retained queries across database members', async () => {
        const f = createCaptureSqliteFixture();
        try {
            for (const migration of captureMigrations) await migration.up(f.db);
            const databaseMember = {
                kind: 'worktree', accountId: 'account', installationId: 'installation', projectKey: 'project',
                workspace: { serverId: 'home', workspaceId: 'workspace', machineId: 'machine', rootPath: '/project' },
                source: { kind: 'service', serviceId: 'api', variable: 'DATABASE_URL' },
            } as const;
            const memberKeys = ['DATABASE_URL', 'AUDIT_URL', 'JOBS_URL'].map(variable =>
                createCanonicalJsonSigningInput({ ...databaseMember, source: { ...databaseMember.source, variable } }));
            let sqliteMs = 0;
            const store = createCaptureStore({ ...f.db, async query<T extends DaemonDatabaseRow>(statement: string, params?: readonly DaemonDatabaseValue[]) {
                const start = performance.now();
                try { return await f.db.query<T>(statement, params); }
                finally { sqliteMs += performance.now() - start; }
            } }, () => {});
            await store.write(Array.from({ length: 1_500 }, (_, trace) => {
                const traceId = trace.toString(16).padStart(32, '0');
                const request = root(`request-${trace}`, traceId, 10 * trace);
                return [request, ...memberKeys.map((databaseMemberKey, member) => ({
                    ...query(`query-${trace}-${member}`, String(trace)),
                    worktree, traceId, at: 10 * trace + 1, parentSpanId: request.id, databaseMemberKey,
                    shape: `select ${trace % 21}`, durationMs: trace % 30,
                }))];
            }).flat());
            const read = createCaptureReader(store);
            const scope = { worktree, databaseMember, limit: 8 };
            const measure = async (label: string, operation: () => ReturnType<typeof read.groupedQueries>) => {
                f.statements.length = 0;
                f.queryRows.length = 0;
                sqliteMs = 0;
                const start = performance.now();
                const page = await operation();
                const elapsedMs = performance.now() - start;
                const rows = f.queryRows.reduce((total, count) => total + count, 0);
                console.info(label, { statements: f.statements.length, rows, sqliteMs, jsMs: elapsedMs - sqliteMs, elapsedMs });
                expect.soft(f.statements, label).toHaveLength(1);
                expect.soft(rows, label).toBeLessThanOrEqual(scope.limit);
                return page;
            };
            const head = await measure('group head', () => read.groupedQueries(scope, { kind: 'groups' }));
            expect(head.nextGroupOffset).toBe(8);
            expect(head.groups?.map(group => group.shape)).toEqual(['select 0', 'select 1', 'select 2', 'select 3', 'select 4', 'select 5', 'select 6', 'select 7']);
            const more = await measure('group continuation', () => read.groupedQueries(scope, { kind: 'groups', offset: head.nextGroupOffset }));
            expect(more.groups?.[0]?.shape).toBe('select 8');
            const executions = await measure('execution head', () => read.groupedQueries(scope, { kind: 'executions', shape: 'select 0' }));
            expect(executions.items[0]?.id).toBe('query-1491-0');
            expect(executions.nextCursor).toBeDefined();
            const next = await measure('execution continuation', () => read.groupedQueries({ ...scope, before: executions.nextCursor }, { kind: 'executions', shape: 'select 0' }));
            expect(next.items[0]?.id).toBe('query-1323-0');
        } finally { f.close(); }
    });

    it('keeps a zero-request observed error rate unknown', () => {
        expect(observedEndpointErrorRate({ requestCount: 0, errorCount: 0 })).toBeNull();
    });

    it('keeps wire attribution and N+1 evidence when execution paging crosses the app half of a pair', async () => {
        const f = createCaptureSqliteFixture();
        try {
            for (const migration of captureMigrations) await migration.up(f.db);
            const databaseMember = {
                kind: 'worktree', accountId: 'account', installationId: 'installation', projectKey: 'project',
                workspace: { serverId: 'home', workspaceId: 'workspace', machineId: 'machine', rootPath: '/project' },
                source: { kind: 'service', serviceId: 'api', variable: 'DATABASE_URL' },
            } as const;
            const databaseMemberKey = createCanonicalJsonSigningInput(databaseMember);
            const shape = 'select name from users where id = ?';
            const store = createCaptureStore(f.db, () => {});
            await store.write([
                root('request-a', 'trace-a', 1),
                { ...query('app', 'b'), databaseMemberKey, at: 100, executionIdentity: 'tag', callsite: 'users.ts:42' },
                { ...query('wire', 'b'), databaseMemberKey, at: 11, spanId: 'app', spanKind: null, source: 'wire',
                    shape: null, statementKind: 'unknown', executionIdentity: 'tag', durationMs: 9 },
                { ...query('newest', 'a'), databaseMemberKey, at: 50, durationMs: 4 },
                { ...query('retry', 'c'), databaseMemberKey, at: 8, retryOf: 'newest' },
                { ...query('control', 'd'), databaseMemberKey, at: 60, statementKind: 'control', durationMs: 100 },
                { ...query('anonymous', 'e'), databaseMemberKey, at: 9, shape: null, durationMs: null },
            ]);
            const reader = createCaptureReader(store);
            const scope = { worktree, databaseMember, limit: 1 };
            const groups = await reader.groupedQueries(scope, { kind: 'groups' });
            expect(groups).toEqual({ items: [], nextGroupOffset: 1, groups: [{
                shape, shapeRef: expect.any(String), calls: 3, p95Ms: 9, executionsPerRequest: 3, likelyNPlusOne: true, callsite: 'users.ts:42',
                exampleRequest: { traceId: 'trace-a', spanId: 'request-a', method: 'GET', route: '/users/:id' },
            }] });
            const unnamed = await reader.groupedQueries(scope, { kind: 'groups', offset: groups.nextGroupOffset });
            expect(unnamed.groups?.[0]).toMatchObject({ shape: null, p95Ms: 0, likelyNPlusOne: false });
            expect(unnamed.nextGroupOffset).toBeUndefined();
            const executions = { kind: 'executions', shapeRef: groups.groups![0]!.shapeRef! } as const;
            const head = await reader.groupedQueries(scope, executions);
            expect(head.nextCursor).toEqual({ at: 50, id: 'newest' });
            const older = await reader.groupedQueries({ ...scope, before: head.nextCursor }, executions);
            expect(older.items).toMatchObject([{ id: 'wire', at: 11, durationMs: 9, shape, callsite: 'users.ts:42', statementKind: 'unknown' }]);
            expect(older.nextCursor).toEqual({ at: 11, id: 'wire' });
            const last = await reader.groupedQueries({ ...scope, before: older.nextCursor }, executions);
            expect(last.items.map(row => row.id)).toEqual(['retry']);
            expect(last.nextCursor).toBeUndefined();
        } finally { f.close(); }
    });

    it('uses the suspected N+1 request as the grouped example instead of a newer duplicate request', async () => {
        const f = createCaptureSqliteFixture();
        try {
            for (const migration of captureMigrations) await migration.up(f.db);
            const databaseMember = {
                kind: 'worktree', accountId: 'account', installationId: 'installation', projectKey: 'project',
                workspace: { serverId: 'home', workspaceId: 'workspace', machineId: 'machine', rootPath: '/project' },
                source: { kind: 'service', serviceId: 'api', variable: 'DATABASE_URL' },
            } as const;
            const databaseMemberKey = createCanonicalJsonSigningInput(databaseMember);
            const store = createCaptureStore(f.db, () => {});
            const repeatedShape = 'select name from users where id = ?';
            const unknownShape = 'select name from teams where id = ?';
            const { parameterIdentity: _missing, ...unknown } = query('unknown', 'unused');
            const duplicateRequest = { ...root('request-b', 'trace-b', 20), endpointRoute: '/audit' };
            const duplicate = (id: string, parameterIdentity: string) => ({
                ...query(id, parameterIdentity), databaseMemberKey,
                at: 21, traceId: duplicateRequest.traceId, parentSpanId: duplicateRequest.id,
            });
            await store.write([
                root('request-a', 'trace-a', 1),
                { ...query('app', 'b'), executionIdentity: 'tag', databaseMemberKey },
                { ...query('wire', 'b'), spanId: 'app', spanKind: null, source: 'wire', shape: null, statementKind: 'unknown', executionIdentity: 'tag', databaseMemberKey },
                { ...query('next', 'a'), databaseMemberKey },
                { ...query('known', 'a'), shape: unknownShape, databaseMemberKey },
                { ...unknown, shape: unknownShape, databaseMemberKey },
                { ...query('retry', 'c'), shape: unknownShape, retryOf: 'known', databaseMemberKey },
                { ...query('control', 'd'), shape: unknownShape, statementKind: 'control', databaseMemberKey },
                duplicateRequest,
                duplicate('duplicate-one', 'a'),
                duplicate('duplicate-two', 'a'),
                { ...duplicate('duplicate-retry', 'b'), retryOf: 'duplicate-one' },
                { ...duplicate('duplicate-control', 'c'), statementKind: 'control' },
            ]);
            const reader = createCaptureReader(store);
            const grouped = await reader.groupedQueries({ worktree, databaseMember, limit: 10 }, { kind: 'groups' });
            const suspects = grouped.groups?.filter(group => group.likelyNPlusOne);
            // A repeat whose values the application did not send stays a suspicion, like one with different values.
            expect(suspects?.map(group => group.shape).sort()).toEqual([unknownShape, repeatedShape].sort());
            expect(suspects?.find(group => group.shape === repeatedShape)).toMatchObject({
                exampleRequest: { traceId: 'trace-a', spanId: 'request-a', route: '/users/:id' } });
            const selected = await reader.trace({ worktree, traceId: suspects![0]!.exampleRequest!.traceId, pageSize: 10 });
            expect(selected.repeatedQueries.filter(evidence => evidence.kind === 'suspected_n_plus_one')
                .map(({ shape, requestSpanId, repetitionCount }) => [shape, requestSpanId, repetitionCount]).sort()).toEqual([
                [repeatedShape, 'request-a', 2], [unknownShape, 'request-a', 2],
            ].sort());
            const newer = await reader.trace({ worktree, traceId: 'trace-b', pageSize: 10 });
            expect(newer.repeatedQueries).toMatchObject([{ shape: repeatedShape, kind: 'duplicate_work',
                repetitionCount: 2, observationIds: expect.arrayContaining(['duplicate-one', 'duplicate-two']) }]);
        } finally { f.close(); }
    });

    it('projects slow children and log correlation from only the selected trace summaries', async () => {
        const f = createCaptureSqliteFixture();
        try {
            for (const migration of captureMigrations) await migration.up(f.db);
            const store = createCaptureStore(f.db, () => {});
            await store.write([
                root('request-a', 'trace-a', 10),
                { ...root('vendor', 'trace-a', 11), spanKind: 3, parentSpanId: 'request-a', durationMs: 15 },
                { ...root('orphan', 'trace-a', 12), spanKind: 1, parentSpanId: 'missing', durationMs: 12 },
                query('query-a', 'a'),
                { ...query('wire-a', 'a'), source: 'wire', spanId: 'query-a', spanKind: null, durationMs: 100 },
                { id: 'linked-log', worktree, kind: 'log', source: 'otlp', at: 13, traceId: 'trace-a', spanId: 'query-a', detail: { log: { body: 'demanded log' } } },
                { id: 'trace-log', worktree, kind: 'log', source: 'otlp', at: 14, traceId: 'trace-a' },
                { id: 'missing-span-log', worktree, kind: 'log', source: 'otlp', at: 15, traceId: 'trace-a', spanId: 'absent' },
                { ...root('foreign', 'trace-a', 16), worktree: 'other', parentSpanId: 'request-a', durationMs: 1000 },
                { ...root('other-trace', 'trace-b', 16), parentSpanId: 'request-a', durationMs: 1000 },
            ]);
            f.statements.length = 0;
            const trace = await createCaptureReader(store).trace({ worktree, traceId: 'trace-a', pageSize: 2 });
            expect(trace.slowChildSpans.map(span => span.id)).toEqual(['vendor', 'orphan', 'query-a']);
            expect(trace.logCorrelations).toEqual([
                { logId: 'missing-span-log', traceId: 'trace-a', spanId: 'absent', spanObservationId: null },
                { logId: 'trace-log', traceId: 'trace-a', spanId: null, spanObservationId: null },
                { logId: 'linked-log', traceId: 'trace-a', spanId: 'query-a', spanObservationId: 'query-a' },
            ]);
            // J2 #3 permits bounded log prefixes, but no demanded detail result.
            expect(f.statements.some(statement => statement.startsWith('SELECT body FROM captureDetails'))).toBe(false);
            expect(trace.summaries.find(summary => summary.id === 'linked-log')).toMatchObject({ bodyPrefix: 'demanded log', bodyPrefixTruncated: false });
        } finally { f.close(); }
    });

    it('pages only server requests and reads a selected trace for cautious repeated-query evidence without loading bodies', async () => {
        const f = createCaptureSqliteFixture();
        try {
            for (const migration of captureMigrations) await migration.up(f.db);
            const store = createCaptureStore(f.db, () => {});
            await store.write([
                root('request-a', 'trace-a', 10), root('request-b', 'trace-b', 20),
                { ...root('ungrouped', 'trace-c', 30), endpointMethod: null, endpointRoute: null },
                { ...root('internal', 'trace-c', 40), spanKind: 1, parentSpanId: 'ungrouped' },
                { ...query('query-a', 'a'), executionIdentity: 'execution-a' },
                { ...query('wire-a', 'a'), source: 'wire', spanId: 'query-a', executionIdentity: 'execution-a' },
                query('query-b', 'b'),
                ...Array.from({ length: 1000 }, (_, index) => ({ ...root(`other-${index}`, 'trace-a', 50), worktree: `other-${index}` })),
            ]);
            const read = createCaptureReader(store);
            const requests = await read.requests({ worktree, limit: 2 });
            expect(requests.map(item => item.id)).toEqual(['ungrouped', 'request-b']);
            const last = requests.at(-1);
            if (!last) throw new Error('Missing request page');
            expect((await read.requests({ worktree, limit: 2, before: { at: last.at, id: last.id } })).map(item => item.id)).toEqual(['request-a']);
            f.statements.length = 0;
            f.queryRows.length = 0;
            const trace = await read.trace({ worktree, traceId: 'trace-a', pageSize: 2 });
            expect(trace.summaries.map(item => item.id).sort()).toEqual(['query-a', 'query-b', 'request-a', 'wire-a']);
            expect.soft(f.statements).toHaveLength(2);
            expect(trace.repeatedQueries).toEqual([expect.objectContaining({ kind: 'suspected_n_plus_one', repetitionCount: 2, totalDatabaseTimeMs: 4 })]);
            // J2 #3 permits bounded log prefixes, but no demanded detail result.
            expect(f.statements.some(statement => statement.startsWith('SELECT body FROM captureDetails'))).toBe(false);
            expect(f.queryRows.reduce((total, count) => total + count, 0)).toBe(4);
            expect(JSON.stringify(trace)).not.toContain('masked SQL detail');
            expect(await read.detail(worktree, 'query-a')).toMatchObject({ sql: 'masked SQL detail' });
            expect(await read.detail('another-account', 'query-a')).toBeNull();
        } finally { f.close(); }
    });

    it('groups endpoints from server route templates, counts errors and database contribution, and uses a stable endpoint cursor', async () => {
        const f = createCaptureSqliteFixture();
        try {
            for (const migration of captureMigrations) await migration.up(f.db);
            const store = createCaptureStore(f.db, () => {});
            await store.write([
                root('request-a', 'trace-a', 10),
                { ...root('request-b', 'trace-b', 20), httpStatusCode: 500, durationMs: 40 },
                { ...root('request-c', 'trace-c', 30), endpointRoute: '/widgets/:id' },
                { ...root('ungrouped', 'trace-raw', 40), endpointMethod: null, endpointRoute: null },
                query('query-a', 'a'), query('query-b', 'b'),
                { ...query('query-c', 'c'), traceId: 'trace-b', parentSpanId: 'request-b', durationMs: 5 },
                { ...root('unrelated', 'trace-other', 99), worktree: 'unrelated' },
            ]);
            f.statements.length = 0;
            const read = createCaptureReader(store);
            const first = await read.endpoints({ worktree, limit: 1, pageSize: 2 });
            expect(first).toEqual([expect.objectContaining({ serviceName: 'api', method: 'GET', route: '/users/:id',
                requestCount: 2, errorCount: 1, errorRate: 0.5, totalDurationMs: 60, databaseTimeMs: 9 })]);
            const next = await read.endpoints({ worktree, limit: 1, pageSize: 2, before: { serviceName: 'api', method: 'GET', route: '/users/:id' } });
            expect(next).toEqual([expect.objectContaining({ route: '/widgets/:id', requestCount: 1, errorRate: 0 })]);
            expect(f.statements.some(statement => statement.includes('captureDetails'))).toBe(false);
        } finally { f.close(); }
    });

    it('reads a selected route or endpoint alone, with its own database time, while other routes share the Environment', async () => {
        const f = createCaptureSqliteFixture();
        try {
            for (const migration of captureMigrations) await migration.up(f.db);
            const store = createCaptureStore(f.db, () => {});
            await store.write([
                root('request-a', 'trace-a', 10),
                { ...root('request-b', 'trace-b', 20), endpointRoute: '/widgets/:id', durationMs: 40 },
                { ...root('request-c', 'trace-c', 30), serviceName: 'worker' },
                query('query-a', 'a'), { ...query('query-b', 'b'), traceId: 'trace-b', parentSpanId: 'request-b', durationMs: 7 },
            ]);
            const read = createCaptureReader(store);
            const byRoute = await read.endpoints({ worktree, limit: 10, pageSize: 10, route: { method: 'GET', route: '/widgets/:id' } });
            expect(byRoute).toEqual([expect.objectContaining({ serviceName: 'api', route: '/widgets/:id', requestCount: 1, databaseTimeMs: 7 })]);
            const byEndpoint = await read.endpoints({ worktree, limit: 10, pageSize: 10, endpoint: { serviceName: 'worker', method: 'GET', route: '/users/:id' } });
            expect(byEndpoint).toEqual([expect.objectContaining({ serviceName: 'worker', route: '/users/:id', requestCount: 1 })]);
            expect(await read.endpoints({ worktree, limit: 10, pageSize: 10, endpoint: { serviceName: 'api', method: 'GET', route: '/missing' } })).toEqual([]);
        } finally { f.close(); }
    });

    it('attributes database time to the nearest server request when one trace crosses several endpoints', async () => {
        const f = createCaptureSqliteFixture();
        try {
            for (const migration of captureMigrations) await migration.up(f.db);
            const store = createCaptureStore(f.db, () => {});
            await store.write([
                root('request-a', 'trace-a', 10),
                { ...root('request-b', 'trace-a', 20), parentSpanId: 'request-a', endpointRoute: '/widgets/:id' },
                { ...root('middle', 'trace-a', 21), parentSpanId: 'request-b', spanKind: 1 },
                query('query-a', 'a'),
                { ...query('query-b', 'b'), parentSpanId: 'middle', durationMs: 5 },
            ]);
            const endpoints = await createCaptureReader(store).endpoints({ worktree, limit: 20, pageSize: 2 });
            expect(endpoints).toEqual([
                expect.objectContaining({ route: '/users/:id', databaseTimeMs: 2 }),
                expect.objectContaining({ route: '/widgets/:id', databaseTimeMs: 5 }),
            ]);
        } finally { f.close(); }
    });

    it('keeps endpoint page reads independent of unrelated endpoints and selected request history', async () => {
        const f = createCaptureSqliteFixture();
        try {
            for (const migration of captureMigrations) await migration.up(f.db);
            const store = createCaptureStore(f.db, () => {}), reader = createCaptureReader(store);
            await store.write([root('request-a', 'trace-a', 10), query('query-a', 'a')]);
            const measure = async () => {
                f.statements.length = 0; f.queryRows.length = 0;
                const endpoints = await reader.endpoints({ worktree, limit: 1, pageSize: 2, since: 0 });
                return { endpoints, statements: f.statements.length, rows: f.queryRows.reduce((sum, rows) => sum + rows, 0) };
            };
            const baseline = await measure();
            await store.write(Array.from({ length: 1000 }, (_, index) => [
                { ...root(`unrelated-${index}`, `unrelated-trace-${index}`, 20), endpointRoute: `/z/${index}` },
                { ...query(`unrelated-query-${index}`, 'a'), traceId: `unrelated-trace-${index}`, parentSpanId: `unrelated-${index}` },
                root(`old-${index}`, `old-trace-${index}`, -index - 1),
                { ...query(`old-query-${index}`, 'a'), traceId: `old-trace-${index}`, parentSpanId: `old-${index}` },
            ]).flat());
            const loaded = await measure();
            expect(loaded.endpoints).toEqual(baseline.endpoints);
            expect(loaded.endpoints).toEqual([expect.objectContaining({ route: '/users/:id', requestCount: 1, databaseTimeMs: 2 })]);
            expect(loaded.statements).toBe(baseline.statements);
            expect(loaded.rows).toBe(baseline.rows);
            expect(f.statements.some(statement => statement.includes('captureDetails'))).toBe(false);
            await store.write(Array.from({ length: 1000 }, (_, index) => [
                root(`selected-${index}`, `selected-trace-${index}`, 20),
                { ...query(`selected-query-${index}`, 'a'), traceId: `selected-trace-${index}`, parentSpanId: `selected-${index}` },
            ]).flat());
            const history = await measure();
            expect(history.endpoints).toEqual([expect.objectContaining({ route: '/users/:id', requestCount: 1001, databaseTimeMs: 2002 })]);
            expect(history.statements).toBe(baseline.statements);
            expect(history.rows).toBe(baseline.rows);
        } finally { f.close(); }
    });

    it('matches the analysis owner across linked sources, timing precedence, nested roots, cycles and time bounds', async () => {
        const f = createCaptureSqliteFixture();
        try {
            for (const migration of captureMigrations) await migration.up(f.db);
            const store = createCaptureStore(f.db, () => {});
            await store.write([
                root('request-a', 'trace-a', 10),
                { ...root('request-b', 'trace-a', 20), parentSpanId: 'request-a', endpointRoute: '/widgets/:id' },
                { ...root('middle', 'trace-a', 21), parentSpanId: 'request-b', spanKind: 1 },
                { ...root('cycle-a', 'trace-a', 21), parentSpanId: 'cycle-b', spanKind: 1 },
                { ...root('cycle-b', 'trace-a', 21), parentSpanId: 'cycle-a', spanKind: 1 },
                { ...root('shadow-request', 'trace-a', 50), spanId: 'request-a', endpointRoute: '/zz-shadow' },
                root('old-request', 'trace-a', 5),
                { ...query('application', 'a'), spanId: 'linked-span', parentSpanId: 'middle', executionIdentity: 'linked', at: 40, durationMs: 20 },
                { ...query('wire', 'a'), source: 'wire', spanKind: undefined, spanId: 'linked-span', parentSpanId: undefined, executionIdentity: 'linked', at: 41, durationMs: 3 },
                { ...query('wire-only', 'a'), source: 'wire', spanKind: undefined, parentSpanId: 'middle', durationMs: 7 },
                { ...query('older', 'a'), spanId: 'repeated-span', parentSpanId: 'middle', executionIdentity: 'repeated', at: 30, durationMs: 2 },
                { ...query('newer', 'a'), spanId: 'repeated-span', executionIdentity: 'repeated', at: 31, durationMs: 9 },
                { ...query('older-wire', 'a'), source: 'wire', spanKind: undefined, spanId: 'repeated-span', executionIdentity: 'repeated', at: 32, durationMs: 1 },
                { ...query('newer-wire', 'a'), source: 'wire', spanKind: undefined, spanId: 'repeated-span', executionIdentity: 'repeated', at: 33, durationMs: 4 },
                { ...query('cycle-query', 'a'), parentSpanId: 'cycle-a', durationMs: 100 },
                { ...query('unlinked-query', 'a'), parentSpanId: 'missing', durationMs: 100 },
                { ...query('old-query', 'a'), parentSpanId: 'old-request', durationMs: 100 },
                { ...query('other-worktree', 'a'), worktree: 'other', durationMs: 100 },
                query('concurrent', 'a'),
            ]);
            const summaries = await store.list({ worktree, traceId: 'trace-a', limit: 100 });
            const spans: RequestSpanEvidence[] = summaries.filter(row => row.spanId && row.spanKind != null).map(row => ({ traceId: row.traceId!, spanId: row.spanId!, kind: row.spanKind!, parentSpanId: row.parentSpanId ?? undefined }));
            const queries: DatabaseExecutionEvidence[] = summaries.filter(row => row.kind === 'query' && row.source !== 'capture').map(row => ({ observationId: row.id, source: row.source as 'wire' | 'otlp', traceId: row.traceId!, spanId: row.spanId ?? undefined, parentSpanId: row.parentSpanId ?? undefined, executionIdentity: row.executionIdentity ?? undefined, durationMs: row.durationMs ?? 0, shape: null, statementKind: 'unknown' }));
            const expected = new Map<string, number>([['request-a', 0], ['request-b', 0]]);
            for (const logical of attributeDatabaseExecutions(spans, queries)) if (logical.request && expected.has(logical.request.spanId)) expected.set(logical.request.spanId, expected.get(logical.request.spanId)! + logical.evidence.durationMs);
            const reader = createCaptureReader(store);
            const first = await reader.endpoints({ worktree, since: 10, limit: 1, pageSize: 2 });
            expect(first).toEqual([expect.objectContaining({ route: '/users/:id', databaseTimeMs: expected.get('request-a') })]);
            const next = await reader.endpoints({ worktree, since: 10, limit: 1, pageSize: 2, before: { serviceName: 'api', method: 'GET', route: '/users/:id' } });
            expect(next).toEqual([expect.objectContaining({ route: '/widgets/:id', databaseTimeMs: expected.get('request-b') })]);
            const shadow = await reader.endpoints({ worktree, since: 10, limit: 1, pageSize: 2, before: { serviceName: 'api', method: 'GET', route: '/widgets/:id' } });
            expect(shadow).toEqual([expect.objectContaining({ route: '/zz-shadow', databaseTimeMs: 0 })]);
            expect([...expected.values()]).toEqual([2, 26]);
        } finally { f.close(); }
    });

    it('starts traceDatabaseMemberKeys concurrently while requestSpans is in flight', async () => {
        const f = createCaptureSqliteFixture();
        try {
            for (const migration of captureMigrations) await migration.up(f.db);
            const store = createCaptureStore(f.db, () => {});
            const target = {
                kind: 'worktree' as const,
                accountId: 'acc',
                installationId: 'inst',
                projectKey: 'proj',
                workspace: { serverId: 'home', machineId: 'm1', workspaceId: 'ws1', rootPath: '/workspace' },
                source: { kind: 'service' as const, serviceId: 'web', variable: 'DATABASE_URL' },
            };
            const targetKey = createCanonicalJsonSigningInput(target);
            await store.write([
                root('request-a', 'trace-a', 10),
                { ...query('wire-a', 'a'), source: 'wire', spanId: 'wire-a', spanKind: null, databaseMemberKey: targetKey },
                { ...query('wire-b', 'b'), source: 'wire', spanId: 'wire-b', spanKind: null, databaseMemberKey: targetKey },
            ]);
            let releaseSpans!: () => void;
            const spansGate = new Promise<void>(resolve => { releaseSpans = resolve; });
            let spansPending = false;
            let overlapped = 0;
            const instrumented: typeof store = {
                ...store,
                async requestSpans(...args) {
                    spansPending = true;
                    const value = await store.requestSpans(...args);
                    await spansGate;
                    spansPending = false;
                    return value;
                },
                async traceDatabaseMemberKeys(...args) {
                    if (spansPending) overlapped += 1;
                    releaseSpans();
                    return store.traceDatabaseMemberKeys(...args);
                },
            };
            const trace = await createCaptureReader(instrumented).trace({
                worktree, traceId: 'trace-a', databaseMember: target, pageSize: 10, includeWorktreeRepetitions: true,
            });
            expect(overlapped).toBe(1);
            expect(trace.worktreeRepetitions).toHaveLength(1);
        } finally { f.close(); }
    });

    it('uses member composite partial indexes for grouped queries, execution pages, and member activity reads across 2,000 queries', async () => {
        const f = createCaptureSqliteFixture();
        try {
            for (const migration of captureMigrations) await migration.up(f.db);
            const plans: string[][] = [];
            const db = {
                ...f.db,
                async query<T extends DaemonDatabaseRow>(statement: string, params: readonly DaemonDatabaseValue[] = []) {
                    const plan = await f.db.query<{ detail: string }>(`EXPLAIN QUERY PLAN ${statement}`, params);
                    plans.push(plan.map(row => row.detail));
                    return f.db.query<T>(statement, params);
                },
            };
            const store = createCaptureStore(db, () => {});
            const memberA = {
                kind: 'worktree', accountId: 'account', installationId: 'installation', projectKey: 'project',
                workspace: { serverId: 'home', workspaceId: 'workspace', machineId: 'machine', rootPath: '/project' },
                source: { kind: 'service', serviceId: 'api', variable: 'DATABASE_URL' },
            } as const;
            const memberB = {
                ...memberA,
                source: { ...memberA.source, variable: 'AUDIT_URL' },
            } as const;
            const memberAKey = createCanonicalJsonSigningInput(memberA);
            const memberBKey = createCanonicalJsonSigningInput(memberB);

            const events: CaptureEvent[] = [];
            const hotShape = 'select * from table_2 where id = ?';
            // 2,000 queries across 2 database members & 20 SQL shapes (plus shape: null, control statements,
            // identical timestamps with tie-breaking ids, and wire+otlp tagged pairs across cursor boundaries).
            for (let i = 0; i < 2_000; i++) {
                const isMemberA = i % 2 === 0;
                const databaseMemberKey = isMemberA ? memberAKey : memberBKey;
                const shapeIndex = Math.floor(i / 2) % 20;
                const isNullShape = shapeIndex === 0;
                const isControl = i % 100 === 0 || i % 100 === 4;
                const at = 1_000 + Math.floor(i / 4);
                const traceIndex = Math.floor(i / 4);
                const traceId = traceIndex.toString(16).padStart(32, '0');
                const id = `q-${String(i).padStart(4, '0')}`;
                events.push({
                    ...query(id, `param-${i % 7}`),
                    worktree,
                    source: i % 3 === 0 ? 'wire' : 'otlp',
                    at,
                    traceId,
                    spanId: `sp-${i}`,
                    parentSpanId: `req-${traceIndex}`,
                    spanKind: i % 3 === 0 ? null : 3,
                    shape: isNullShape ? null : `select * from table_${shapeIndex} where id = ?`,
                    statementKind: isControl ? 'control' : 'select',
                    durationMs: (i % 30) + 1,
                    databaseMemberKey,
                });
            }
            // Add 12 paired wire (shape: null) + otlp (shape: hotShape, newer timestamp) executions on memberA
            // to prove peer lookup stays indexed on captureTrace and preserves merged shape/callsite across pages.
            for (let p = 0; p < 12; p++) {
                const traceId = (900 + p).toString(16).padStart(32, '0');
                const spanId = `pair-span-${p}`;
                const executionIdentity = `pair-exec-${p}`;
                events.push(
                    root(`req-pair-${p}`, traceId, 1_100 + p),
                    {
                        ...query(`pair-app-${p}`, `pp-${p}`),
                        worktree, source: 'otlp', at: 1_900 + p, traceId, spanId, parentSpanId: `req-pair-${p}`,
                        shape: hotShape, statementKind: 'select', executionIdentity, callsite: 'repo.ts:42',
                        durationMs: 12, databaseMemberKey: memberAKey,
                    },
                    {
                        ...query(`pair-wire-${p}`, `pp-${p}`),
                        worktree, source: 'wire', at: 1_200 + p, traceId, spanId, spanKind: null, parentSpanId: null,
                        shape: null, statementKind: 'unknown', executionIdentity, durationMs: 4, databaseMemberKey: memberAKey,
                    },
                );
            }
            // Add transactions on both members to verify databaseActivity member scoping & cursor seek.
            for (let t = 0; t < 40; t++) {
                events.push({
                    id: `tx-${String(t).padStart(2, '0')}`,
                    worktree,
                    kind: 'transaction',
                    source: 'wire',
                    at: 1_450 + Math.floor(t / 2),
                    databaseMemberKey: t % 2 === 0 ? memberAKey : memberBKey,
                });
            }
            await store.write(events);

            const reader = createCaptureReader(store);
            const scope = { worktree, databaseMember: memberA, limit: 25 };
            const measure = async <T>(run: () => Promise<T>) => {
                plans.length = 0;
                f.statements.length = 0;
                f.queryRows.length = 0;
                const result = await run();
                const statements = f.statements.filter(sql => !sql.startsWith('EXPLAIN QUERY PLAN '));
                const rowsRead = f.queryRows.reduce((sum, count, index) =>
                    f.statements[index]?.startsWith('EXPLAIN QUERY PLAN ') ? sum : sum + count, 0);
                return { result, plans: [...plans], statements, rowsRead };
            };

            // 1. Executions pagination for concrete shape: page 1 (25), page 2 (25), last page (2), empty state
            const collectedHot: string[] = [];
            const hotPageSizes: number[] = [];
            let before: { at: number; id: string } | undefined;
            let sawPairedWire = false;
            do {
                const { result, plans: queryPlans, statements, rowsRead } = await measure(() =>
                    reader.groupedQueries({ ...scope, before }, { kind: 'executions', shape: hotShape }));
                expect(statements).toHaveLength(1);
                expect(rowsRead).toBeLessThanOrEqual(scope.limit + 1);
                expect(queryPlans).toHaveLength(1);
                const plan = queryPlans[0]!;
                expect(plan.some(line => line.includes('USING INDEX captureMemberShapeTime (worktree=? AND databaseMemberKey=? AND kind=? AND shape=?)'))).toBe(true);
                expect(plan.some(line => line.includes('USING INDEX captureTrace (worktree=? AND traceId=?)'))).toBe(true);
                expect(plan.some(line => line.includes('SCAN captureSummaries'))).toBe(false);
                for (let idx = 1; idx < result.items.length; idx++) {
                    const prev = result.items[idx - 1]!;
                    const curr = result.items[idx]!;
                    expect(prev.at > curr.at || (prev.at === curr.at && prev.id > curr.id)).toBe(true);
                }
                for (const item of result.items) {
                    expect(item.shape).toBe(hotShape);
                    expect(item.statementKind).not.toBe('control');
                    if (item.id.startsWith('pair-wire-')) {
                        sawPairedWire = true;
                        expect(item.callsite).toBe('repo.ts:42');
                    }
                    collectedHot.push(item.id);
                }
                hotPageSizes.push(result.items.length);
                before = result.nextCursor;
            } while (before);
            expect(hotPageSizes).toEqual([25, 25, 2]);
            expect(sawPairedWire).toBe(true);
            // 50 memberA rows of table_2 (10 control excluded -> 40) + 12 paired wire rows = 52 logical executions
            expect(collectedHot).toHaveLength(52);
            expect(new Set(collectedHot).size).toBe(52);

            // Time-windowed executions with cursor verifies shared since/until bind indexes on peer join
            const windowedHot = await measure(() => reader.groupedQueries(
                { ...scope, since: 1_100, until: 1_400, before: { at: 1_350, id: 'z' } },
                { kind: 'executions', shape: hotShape },
            ));
            expect(windowedHot.statements).toHaveLength(1);
            expect(windowedHot.rowsRead).toBeLessThanOrEqual(scope.limit + 1);
            expect(windowedHot.result.items.every(item => item.at >= 1_100 && (item.at < 1_350 || (item.at === 1_350 && item.id < 'z')))).toBe(true);
            expect(windowedHot.plans[0]!.some(line => line.includes('USING INDEX captureMemberShapeTime (worktree=? AND databaseMemberKey=? AND kind=? AND shape=?'))).toBe(true);
            expect(windowedHot.plans[0]!.some(line => line.includes('USING INDEX captureTrace (worktree=? AND traceId=?)'))).toBe(true);

            // Empty state for nonexistent shape
            const emptyExec = await measure(() => reader.groupedQueries(scope, { kind: 'executions', shape: 'select * from nonexistent' }));
            expect(emptyExec.statements).toHaveLength(1);
            expect(emptyExec.rowsRead).toBe(0);
            expect(emptyExec.result).toEqual({ items: [] });
            expect(emptyExec.plans[0]!.some(line => line.includes('USING INDEX captureMemberShapeTime (worktree=? AND databaseMemberKey=? AND kind=? AND shape=?)'))).toBe(true);

            // 2. Executions pagination for shape: null (excludes control rows and paired wire rows whose app supplied a shape)
            const collectedNull: string[] = [];
            const nullPageSizes: number[] = [];
            before = undefined;
            do {
                const { result, plans: queryPlans, statements, rowsRead } = await measure(() =>
                    reader.groupedQueries({ ...scope, before }, { kind: 'executions', shape: null }));
                expect(statements).toHaveLength(1);
                expect(rowsRead).toBeLessThanOrEqual(scope.limit + 1);
                expect(queryPlans[0]!.some(line => line.includes('USING INDEX captureMemberShapeTime (worktree=? AND databaseMemberKey=? AND kind=? AND shape=?)'))).toBe(true);
                expect(queryPlans[0]!.some(line => line.includes('SCAN captureSummaries'))).toBe(false);
                for (const item of result.items) {
                    expect(item.shape).toBeNull();
                    expect(item.statementKind).not.toBe('control');
                    expect(item.id.startsWith('pair-wire-')).toBe(false);
                    collectedNull.push(item.id);
                }
                nullPageSizes.push(result.items.length);
                before = result.nextCursor;
            } while (before);
            expect(nullPageSizes).toEqual([25, 15]);
            expect(collectedNull).toHaveLength(40);

            // 3. Groups read (unscoped and time-bounded) uses captureMemberKindTime with 0 full scans
            const groupsHead = await measure(() => reader.groupedQueries({ ...scope, limit: 10 }, { kind: 'groups' }));
            expect(groupsHead.statements).toHaveLength(1);
            expect(groupsHead.rowsRead).toBeLessThanOrEqual(10);
            expect(groupsHead.plans[0]!.some(line => line.includes('USING INDEX captureMemberKindTime (worktree=? AND databaseMemberKey=? AND kind=?)'))).toBe(true);
            expect(groupsHead.plans[0]!.some(line => line.includes('SCAN captureSummaries'))).toBe(false);
            expect(groupsHead.result.groups?.[0]).toMatchObject({ shape: hotShape, calls: 52 });
            expect(groupsHead.result.nextGroupOffset).toBe(10);

            const groupsWindow = await measure(() => reader.groupedQueries({ ...scope, limit: 10, since: 1_100, until: 1_300 }, { kind: 'groups' }));
            expect(groupsWindow.statements).toHaveLength(1);
            expect(groupsWindow.plans[0]!.some(line => line.includes('USING INDEX captureMemberKindTime (worktree=? AND databaseMemberKey=? AND kind=? AND at>? AND at<?)'))).toBe(true);
            expect(groupsWindow.plans[0]!.some(line => line.includes('SCAN captureSummaries'))).toBe(false);

            // 4. Member-scoped listPage (databaseActivity) uses captureMemberKindTime + (at,id)<(?,?) cursor seek
            const activityPage1 = await measure(() => store.listPage({ worktree, databaseMember: memberA, kind: 'databaseActivity', limit: 25 }));
            expect(activityPage1.statements).toHaveLength(1);
            expect(activityPage1.rowsRead).toBeLessThanOrEqual(26);
            expect(activityPage1.plans[0]!.filter(line => line.includes('captureMemberKindTime (worktree=? AND databaseMemberKey=? AND kind=?)'))).toHaveLength(2);
            expect(activityPage1.plans[0]!.some(line => line.includes('SCAN captureSummaries'))).toBe(false);
            expect(activityPage1.result.nextCursor).toBeDefined();

            const activityPage2 = await measure(() => store.listPage({
                worktree, databaseMember: memberA, kind: 'databaseActivity', limit: 25, before: activityPage1.result.nextCursor,
            }));
            expect(activityPage2.statements).toHaveLength(1);
            expect(activityPage2.rowsRead).toBeLessThanOrEqual(26);
            expect(activityPage2.plans[0]!.filter(line => line.includes('captureMemberKindTime (worktree=? AND databaseMemberKey=? AND kind=? AND (at,id)<(?,?))'))).toHaveLength(2);
            expect(activityPage2.plans[0]!.some(line => line.includes('SCAN captureSummaries'))).toBe(false);
            expect(activityPage2.result.items).toHaveLength(25);
        } finally { f.close(); }
    });
});
