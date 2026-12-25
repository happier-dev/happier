import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { sessionRoutes } from '@/app/api/routes/session/sessionRoutes';
import { executeExternalSessionHistoricalImportCommand } from './externalSessionHistoricalImportCommand';
import { externalSessionStatusDemandHandler } from '@/app/api/socket/externalSessionStatusDemandHandler';
import { EXTERNAL_SESSION_STATUS_DEMAND_EVENT_V1 } from '@happier-dev/protocol/sessions/external/statusDemandV1';

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe('W26-T External Sessions Server loop SQL & relay cost contracts (SQLite)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-w26t-ext-server-' });
    }, 120_000);

    afterEach(async () => {
        await harness?.resetDbTables([
            () => db.sessionSystemRecord.deleteMany(),
            () => db.sessionMessage.deleteMany(),
            () => db.accessKey.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.session.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it('refuses to begin an import while the Session is running, and begins it once the Session is stopped', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({
            data: { accountId: owner.id, tag: `running-import-${randomUUID()}`, metadata: '{}', currentStorageState: 'machine_only', active: true },
        });
        const begin = async () => await executeExternalSessionHistoricalImportCommand({
            actorUserId: owner.id,
            transportMachineId: 'running-import-machine',
            limits: { maxItems: 200, maxSerializedBytes: 512 * 1024 },
            command: {
                v: 1, kind: 'begin', expectedRevision: 1, expectedPriorStableStorage: { state: 'machine_only' },
                claim: { sessionId: session.id, operationId: 'running-import', operationClaimId: 'running-import-claim' },
            },
        });

        await expect(begin()).resolves.toMatchObject({ kind: 'error', errorCode: 'session_active' });
        await expect(db.sessionSystemRecord.count({ where: { sessionId: session.id } })).resolves.toBe(0);

        await db.session.update({ where: { id: session.id }, data: { active: false } });
        await expect(begin()).resolves.toMatchObject({ kind: 'ready' });
    });

    it('historical import resume & empty finalize reuse observed SessionSystemRecord and skip empty SessionMessage aggregate', async () => {
        const owner = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
        });
        const session = await db.session.create({
            data: {
                accountId: owner.id,
                tag: `w26t-import-${randomUUID()}`,
                metadata: '{}',
                currentStorageState: 'machine_only',
            },
        });
        const machineId = `machine-${randomUUID()}`;
        const operationId = `op_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
        const claim1 = {
            sessionId: session.id,
            operationId,
            operationClaimId: `claim_${randomUUID().slice(0, 12)}`,
        };
        const limits = { maxBatchItems: 100, maxSerializedBytes: 1_000_000 };

        const begun = await executeExternalSessionHistoricalImportCommand({
            actorUserId: owner.id,
            transportMachineId: machineId,
            limits,
            command: {
                v: 1,
                kind: 'begin',
                claim: claim1,
                expectedRevision: 1,
                expectedPriorStableStorage: { state: 'machine_only' },
            },
        });
        expect(begun.kind).toBe('ready');

        // Resume with successor claim & revision must reuse jobRead.observed (1 SessionSystemRecord SELECT, not 2).
        const claim2 = {
            sessionId: session.id,
            operationId,
            operationClaimId: `claim_${randomUUID().slice(0, 12)}`,
        };
        const resumedTelemetry = await captureSqlTelemetry(async () =>
            await executeExternalSessionHistoricalImportCommand({
                actorUserId: owner.id,
                transportMachineId: machineId,
                limits,
                command: {
                    v: 1,
                    kind: 'resume',
                    claim: claim2,
                    expectedRevision: 2,
                },
            }),
        );
        expect(resumedTelemetry.result.kind).toBe('ready');
        expect(countTableVerb(resumedTelemetry.summary!, 'SELECT', 'SessionSystemRecord')).toBe(1);

        // Finalize with acceptedThroughServerSeq === 0 skips SessionMessage MAX aggregate (0 SessionMessage SELECTs).
        const finalizeTelemetry = await captureSqlTelemetry(async () =>
            await executeExternalSessionHistoricalImportCommand({
                actorUserId: owner.id,
                transportMachineId: machineId,
                limits,
                command: {
                    v: 1,
                    kind: 'finalize',
                    claim: claim2,
                    expectedRevision: 2,
                    expectedAcceptedThroughServerSeq: 0,
                },
            }),
        );
        expect(finalizeTelemetry.result.kind).toBe('finalized');
        expect(countTableVerb(finalizeTelemetry.summary!, 'SELECT', 'SessionSystemRecord')).toBe(1);
        expect(countTableVerb(finalizeTelemetry.summary!, 'SELECT', 'SessionMessage')).toBe(0);
    });

    it('admit_persisted_takeover (external_linked) reuses observed SessionSystemRecord lookup (1 SELECT, not 2)', async () => {
        const owner = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
        });
        const machineId = `machine-${randomUUID()}`;
        await db.machine.create({
            data: {
                id: machineId,
                accountId: owner.id,
                metadata: '{}',
            },
        });
        const committedFenceMs = 1_700_000_000_000;
        const session = await db.session.create({
            data: {
                accountId: owner.id,
                tag: `w26t-ext-linked-${randomUUID()}`,
                metadata: '{}',
                currentStorageState: 'machine_only',
                active: true,
                thinking: false,
                lastActiveAt: new Date(committedFenceMs),
                publisherGeneration: 1n,
                publisherGenerationLastActiveAt: new Date(committedFenceMs),
            },
        });
        await db.accessKey.create({
            data: {
                accountId: owner.id,
                machineId,
                sessionId: session.id,
                data: '{}',
            },
        });

        const operationId = `op_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
        const claim = {
            sessionId: session.id,
            operationId,
            operationClaimId: `claim_${randomUUID().slice(0, 12)}`,
        };
        const telemetry = await captureSqlTelemetry(async () =>
            await executeExternalSessionHistoricalImportCommand({
                actorUserId: owner.id,
                transportMachineId: machineId,
                limits: { maxBatchItems: 100, maxSerializedBytes: 1_000_000 },
                command: {
                    v: 1,
                    kind: 'admit_persisted_takeover',
                    mode: 'external_linked',
                    claim,
                    expectedRevision: 1,
                    attemptId: `attempt_${randomUUID().slice(0, 12)}`,
                    publisherPrecondition: {
                        machineId,
                        committedFenceMs,
                        publisherGeneration: '1',
                    },
                    expectedSessionMetadataVersion: 0,
                    expectedSessionSeq: 0,
                    expectedPriorStableStorage: { state: 'machine_only' },
                },
            }),
        );
        expect(telemetry.result.kind).toBe('takeover_admitted');
        // Cost contract: read + write in admitExternalLinkedTakeoverInTx must do 1 SessionSystemRecord SELECT, not 2.
        expect(countTableVerb(telemetry.summary!, 'SELECT', 'SessionSystemRecord')).toBe(1);
    });

    it('POST /v2/sessions/lookup-by-tags fast-paths empty browse matches in 1 SQL SELECT', async () => {
        const owner = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
        });
        const tags = Array.from({ length: 40 }, (_, i) => `direct:v1:${i.toString(16).padStart(64, '0')}`);

        await withAuthenticatedTestApp(
            (app) => sessionRoutes(app as Parameters<typeof sessionRoutes>[0]),
            async (app) => {
                const telemetry = await captureSqlTelemetry(async () =>
                    await app.inject({
                        method: 'POST',
                        url: '/v2/sessions/lookup-by-tags',
                        headers: { 'x-test-user-id': owner.id },
                        payload: { matchExternalIdentity: true, tags },
                    }),
                );
                expect(telemetry.result.statusCode).toBe(200);
                expect(telemetry.result.json()).toEqual({
                    sessions: [],
                    externalIdentities: [],
                });
                // Cost contract: 0 matched sessions must execute only 1 Session SELECT (0 extra helper queries).
                expect(countTableVerb(telemetry.summary!, 'SELECT', 'Session')).toBe(1);
                expect((telemetry.summary!.sqlFingerprints ?? [])
                    .filter((fp) => fp.verb === 'SELECT')
                    .reduce((total, fp) => total + fp.count, 0)).toBe(1);
            },
        );
    });

    it('externalSessionStatusDemandHandler suppresses unchanged replays and emits only changed machines', () => {
        const listeners = new Map<string, (payload?: unknown) => void>();
        const emitted: Array<{ room: string; payload: unknown }> = [];
        externalSessionStatusDemandHandler('user-1', {
            id: 'sock-1',
            data: { clientType: 'user-scoped' },
            on: (event, listener) => { listeners.set(event, listener); },
        }, {
            io: {
                to: (room) => ({
                    emit: (_event, payload) => { emitted.push({ room, payload }); },
                }),
            },
        });

        const handler = listeners.get(EXTERNAL_SESSION_STATUS_DEMAND_EVENT_V1)!;
        const entries = Array.from({ length: 50 }, (_, i) => ({
            machineId: `machine-${i % 5}`,
            sessionId: `session-${i}`,
            linkGeneration: '1',
            demand: 'visible' as const,
        }));

        handler({ v: 1, type: 'replace', revision: 1, entries });
        expect(emitted).toHaveLength(5);

        // Identical entries at a newer revision must emit 0 frames.
        emitted.length = 0;
        handler({ v: 1, type: 'replace', revision: 2, entries: [...entries].reverse() });
        expect(emitted).toHaveLength(0);

        // Real-change control: changing 1 entry on machine-2 emits only to machine-2.
        const updated = entries.map((e, i) => i === 2 ? { ...e, demand: 'open' as const } : e);
        handler({ v: 1, type: 'replace', revision: 3, entries: updated });
        expect(emitted).toHaveLength(1);
        expect(emitted[0]!.room).toContain('machine-2');
    });
});
