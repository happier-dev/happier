import { describe, expect, it } from 'vitest';
import { createPostgresqlObservationNormalizer } from '@happier-dev/databases/postgresql';
import { captureMigrations } from '../store/capture.js';
import { createCaptureSqliteFixture } from '../testing/sqlite.js';
import { createDatabaseFindingPublisher } from './databaseFindings.js';
import { createCaptureRuntime } from '../runtime.js';

describe('databaseFindings SQL batching cost contract', () => {
    it('checks and retains K repeated-query findings in 2 SQL statements instead of 2K per-row queries', async () => {
        const fixture = createCaptureSqliteFixture();
        try {
            await fixture.db.transaction(async tx => {
                for (const migration of captureMigrations) {
                    await migration.up(tx);
                }
            });
            const runtime = await createCaptureRuntime({ database: fixture.db,
                normalizeStatement: createPostgresqlObservationNormalizer(), publish() {} });

            const partition = 'telemetry:env-1';
            const traceId = 'trace-batch-1';
            const findingCount = 25;
            const now = 1_700_000_000_000;

            const events = [
                {
                    id: 'req-span-1',
                    worktree: partition,
                    kind: 'span' as const,
                    source: 'otlp' as const,
                    at: now,
                    traceId,
                    spanId: 'span-req-1',
                    spanKind: 2,
                    durationMs: 250,
                    serviceName: 'api',
                    endpointMethod: 'GET',
                    endpointRoute: '/items',
                    httpStatusCode: 200,
                },
                ...Array.from({ length: findingCount }, (_, groupIndex) =>
                    Array.from({ length: 5 }, (_, repIndex) => ({
                        id: `q-${groupIndex}-${repIndex}`,
                        worktree: partition,
                        kind: 'query' as const,
                        source: 'otlp' as const,
                        at: now + groupIndex * 10 + repIndex,
                        traceId,
                        spanId: `span-q-${groupIndex}-${repIndex}`,
                        parentSpanId: 'span-req-1',
                        durationMs: 3,
                        shape: `SELECT * FROM table_${groupIndex} WHERE id = $1`,
                        statementKind: 'select',
                        parameterIdentity: `param-${repIndex}`,
                        executionIdentity: `exec-${groupIndex}-${repIndex}`,
                        databaseMemberKey: 'db:main',
                    })),
                ).flat(),
            ];
            await runtime.store.write(events);

            const emitted: unknown[] = [];
            const publish = createDatabaseFindingPublisher(runtime, {
                signal: new AbortController().signal,
                services: {
                    logger: { warn() {} },
                    events: {
                        plugin: {
                            async emit(_eventId, payload) {
                                emitted.push(payload);
                                return { status: 'admitted', sequence: emitted.length, subscriberCount: 1 };
                            },
                        },
                    },
                },
            });

            const input: Parameters<typeof publish>[0] = {
                source: { kind: 'environment', serverId: 'srv_1', environmentId: 'env-1' },
                sourceScope: { serverId: 'srv_1', machineId: 'mach-1' },
                partition,
                traceIds: [traceId],
                selectSubjects(trace) {
                    return new Map(trace.repeatedQueries.map(repetition => [repetition, {
                        kind: 'database', serverId: 'srv_1', target: { kind: 'binding', bindingId: 'db-1' },
                    }]));
                },
            };
            const markerReads = () => fixture.statements.filter(sql => sql.includes('FROM captureDatabaseFindings'));
            const markerWrites = () => fixture.statements.filter(sql => sql.includes('INSERT INTO captureDatabaseFindings'));

            fixture.statements.length = 0;
            await publish(input);
            expect(emitted).toHaveLength(findingCount);
            expect(markerReads()).toHaveLength(1);
            expect(markerWrites()).toHaveLength(1);

            fixture.statements.length = 0;
            emitted.length = 0;
            await publish(input);
            expect(emitted).toHaveLength(0);
            expect(markerReads()).toHaveLength(1);
            expect(markerWrites()).toHaveLength(1);
        } finally {
            fixture.close();
        }
    });
});
