import { describe, expect, it } from 'vitest';
import { createPostgresqlObservationNormalizer } from '@happier-dev/databases/postgresql';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { projectAutomationDatabaseFindingSubjectV1 } from '@happier-dev/plugin-sdk/events';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { CapturedDatabaseFindingV1Schema, DATABASE_FINDING_CHECKPOINT_ACTION_REF_V1,
    DATABASE_PLUGIN_ID_V1, type CapturedDatabaseFindingV1 } from '@happier-dev/database-protocol';
import { captureMigrations } from '../store/capture.js';
import { createCaptureSqliteFixture } from '../testing/sqlite.js';
import { createDatabaseFindingCheckpointAction, createDatabaseFindingPublisher, terminalFindingKey } from './databaseFindings.js';
import { createCaptureRuntime } from '../runtime.js';

describe('databaseFindings SQL batching cost contract', () => {
    it('reoffers uncheckpointed findings and suppresses terminal duplicates with one batched lookup and no writes', async () => {
        const fixture = createCaptureSqliteFixture();
        try {
            await fixture.db.transaction(async tx => {
                for (const migration of captureMigrations) {
                    await migration.up(tx);
                }
            });
            const runtime = await createCaptureRuntime({ database: fixture.db,
                normalizeStatement: createPostgresqlObservationNormalizer(), publish() {} });

            const partition = 'environment:env-1';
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

            const emitted: CapturedDatabaseFindingV1[] = [];
            const publish = createDatabaseFindingPublisher(runtime, {
                signal: new AbortController().signal,
                services: {
                    logger: { warn() {} },
                    events: {
                        plugin: {
                            async emit(_eventId, payload) {
                                emitted.push(CapturedDatabaseFindingV1Schema.parse(payload));
                                return { status: 'admitted', sequence: emitted.length, subscriberCount: 1 };
                            },
                        },
                    },
                },
            });

            const subject = projectAutomationDatabaseFindingSubjectV1('srv_1', {
                kind: 'environment_binding', environmentId: 'env-1', address: { service: 'database' },
            });
            const input: Parameters<typeof publish>[0] = {
                source: { kind: 'environment', serverId: 'srv_1', environmentId: 'env-1' },
                sourceScope: { serverId: 'srv_1', machineId: 'mach-1' },
                partition,
                traceIds: [traceId],
                selectSubjects(trace) {
                    return new Map(trace.repeatedQueries.map(repetition => [repetition, { subject }]));
                },
            };
            const markerReads = () => fixture.statements.filter(sql => sql.includes('FROM captureDatabaseFindings'));
            const markerWrites = () => fixture.statements.filter(sql => sql.includes('INSERT INTO captureDatabaseFindings'));

            fixture.statements.length = 0;
            await publish(input);
            expect(emitted).toHaveLength(findingCount);
            expect(markerReads()).toHaveLength(1);
            expect(markerWrites()).toHaveLength(0);

            fixture.statements.length = 0;
            emitted.length = 0;
            await publish(input);
            expect(emitted).toHaveLength(findingCount);
            expect(markerReads()).toHaveLength(1);
            expect(markerWrites()).toHaveLength(0);

            // Capture receives this retained checkpoint only after the Workbench subscriber settles.
            await runtime.store.retainDatabaseFindings(partition, emitted.map(({ observation }) => ({
                findingId: terminalFindingKey(observation.evidenceIdentity), at: observation.observedWindow.toMs,
            })));

            fixture.statements.length = 0;
            emitted.length = 0;
            await publish(input);
            expect(emitted).toHaveLength(0);
            expect(markerReads()).toHaveLength(1);
            expect(markerWrites()).toHaveLength(0);
        } finally {
            fixture.close();
        }
    });
});

it.each(['acme.neighbor', DATABASE_PLUGIN_ID_V1])('refuses checkpoint access from %s outside the captured-finding subscription', async pluginId => {
    const ref = DATABASE_FINDING_CHECKPOINT_ACTION_REF_V1;
    const telemetry = definePlugin({ id: ref.pluginId, version: '0.0.0', actions: {
        [ref.localId]: createDatabaseFindingCheckpointAction(async () => { throw new Error('Rejected callers must never open Capture storage'); }),
    } });
    const target = await createPluginTestkit({ manifest: telemetry.manifest, module: telemetry });
    const caller = definePlugin({ id: pluginId, version: '0.0.0', actions: {
        attempt: { title: 'Attempt checkpoint access', async run(input, context) {
            return context.services.actions.execute(ref, { source: { environmentId: 'environment', traceId: 'trace' },
                sourceScope: { serverId: 'home', machineId: 'collector' }, findingId: 'finding',
                ...(input === 'settle' ? { at: 1 } : {}) });
        } },
    } });
    const testkit = await createPluginTestkit({ manifest: caller.manifest, module: caller, actionTargets: [target],
        resolveCurrentPluginMaterializationRef: () => ({ pluginId, machineId: 'collector', materializationId: 'materialization' }),
    });
    try {
        await expect(testkit.invokeAction('attempt', 'read')).rejects.toMatchObject({ code: 'capture_source_unavailable' });
        await expect(testkit.invokeAction('attempt', 'settle')).rejects.toMatchObject({ code: 'capture_source_unavailable' });
    } finally {
        await testkit.dispose();
        await target.dispose();
    }
});
