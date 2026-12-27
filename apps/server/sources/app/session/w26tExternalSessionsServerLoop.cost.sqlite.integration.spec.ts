import { randomUUID } from 'node:crypto';
import type { Socket } from 'socket.io';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol';

import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests, selectsField } from '@/testkit/observeSqliteRequests';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { sessionRoutes } from '@/app/api/routes/session/sessionRoutes';
import { executeExternalSessionHistoricalImportCommand } from './externalSessionHistoricalImportCommand';
import { externalSessionStatusDemandHandler } from '@/app/api/socket/externalSessionStatusDemandHandler';
import type { ExternalSessionOperationSocketCommandV1 } from '@happier-dev/protocol/sessions/external/operationActionsV1';
import { EXTERNAL_SESSION_STATUS_DEMAND_EVENT_V1 } from '@happier-dev/protocol/sessions/external/statusDemandV1';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { createFakeSocket } from '@/app/api/testkit/socketHarness';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { applySessionTurnMutation } from './sessionWriteService';
import { enqueuePendingMessage, materializeNextPendingMessage, resolveAcceptedPendingDelivery, settlePendingInputAdmission } from './pending/pendingMessageService';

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
        const limits = { maxItems: 100, maxSerializedBytes: 1_000_000 };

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
                limits: { maxItems: 100, maxSerializedBytes: 1_000_000 },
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

    it('a snapshot only exposes the owner queue after the admitted runtime binds', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const recipient = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const machineId = randomUUID();
        const sessionId = randomUUID();
        const installationId = randomUUID();
        const homeId = 'srv_01234567890123456789012345678901';
        vi.stubEnv('HAPPIER_SERVER_IDENTITY_ID', homeId);
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        await db.machine.create({ data: { id: machineId, accountId: owner.id, installationId,
            metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } }, operationProtocolCapabilitiesRevision: 1 } });
        const committedFenceMs = 1_700_000_000_000;
        const publication = {
            materializationPublicationId: randomUUID(),
            materializedThroughSourceAt: committedFenceMs,
            publishedThroughServerSeq: 4,
        };
        const session = await db.session.create({
            data: {
                id: sessionId,
                accountId: owner.id,
                tag: randomUUID(),
                metadataLayoutVersion: 1,
                metadata: JSON.stringify({ v: 1 }),
                ownerMetadata: JSON.stringify({ t: 'plain', v: { v: 1 } }),
                currentStorageState: 'snapshot_complete',
                encryptionMode: 'plain',
                seq: 4,
                ...publication,
                materializedThroughSourceAt: BigInt(publication.materializedThroughSourceAt),
                active: true,
                thinking: false,
                lastActiveAt: new Date(committedFenceMs),
                publisherGeneration: 1n,
                publisherGenerationLastActiveAt: new Date(committedFenceMs),
                runtimeMachineTarget: { homeId, accountId: owner.id, sessionId, machineId, installationId },
            },
        });
        await db.accessKey.create({ data: { accountId: owner.id, machineId, sessionId: session.id, data: '{}' } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: session.id,
            createdByAccountId: owner.id, accountId: recipient.id, accessLevel: 'view' } });
        const publishedContent = { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'published before takeover' } } } as const;
        const publishedMessage = await db.sessionMessage.create({ data: {
            sessionId: session.id, seq: publication.publishedThroughServerSeq, localId: randomUUID(),
            content: publishedContent, messageRole: 'user',
        } });
        const attempt = {
            v: 1 as const,
            claim: { sessionId: session.id, operationId: randomUUID(), operationClaimId: randomUUID() },
            expectedRevision: 1,
            attemptId: randomUUID(),
            publisherPrecondition: { machineId, committedFenceMs, publisherGeneration: '1' },
        };
        const execute = (command: ExternalSessionOperationSocketCommandV1) => executeExternalSessionHistoricalImportCommand({
            actorUserId: owner.id,
            transportMachineId: machineId,
            limits: { maxItems: 100, maxSerializedBytes: 1_000_000 },
            command,
        });
        const admission = {
            ...attempt, kind: 'admit_persisted_takeover' as const, mode: 'external_linked' as const,
            expectedSessionMetadataVersion: session.metadataVersion,
            expectedSessionSeq: session.seq,
            expectedPriorStableStorage: { state: 'snapshot_complete' as const, publication },
        };
        const admitted = await execute(admission);
        expect(admitted, JSON.stringify(admitted)).toMatchObject({ kind: 'takeover_admitted' });
        const replacement = {
            ...admission,
            claim: { ...attempt.claim, operationClaimId: randomUUID() },
            expectedRevision: 3,
            attemptId: randomUUID(),
        };
        expect(await execute(replacement)).toMatchObject({ kind: 'takeover_admitted' });
        await withAuthenticatedTestApp(
            (app) => sessionRoutes(app as Parameters<typeof sessionRoutes>[0]),
            async (app) => {
                const read = async (viewerId = owner.id) => {
                    const response = await app.inject({
                        method: 'GET', url: `/v2/sessions/${session.id}?accessProjectionVersion=1`,
                        headers: { 'x-test-user-id': viewerId, 'x-happier-account-stored-content-protocol': '4' },
                    });
                    expect(response.statusCode, response.body).toBe(200);
                    return response.json().session;
                };
                const bind = { ...attempt, kind: 'bind_external_linked_takeover' as const, expectedRevision: 3,
                    claim: replacement.claim, attemptId: replacement.attemptId };
                expect(await execute({ ...bind, claim: attempt.claim, attemptId: attempt.attemptId }))
                    .toMatchObject({ kind: 'error', errorCode: 'invalid_state' });
                const before = await read();
                const recipientBefore = await read(recipient.id);
                expect(before).not.toHaveProperty('pendingVersion');
                expect(before).not.toHaveProperty('pendingCount');
                // The read behind the publication fails after the bind is committed. The Home has to outlive that.
                const publicationRead = Promise.withResolvers<void>();
                const stopFailing = observeSqliteRequests({ before: (request) => {
                    if (request.model !== 'Session' || !selectsField(request, 'pendingActivationRequestId')) return;
                    publicationRead.resolve();
                    throw new Error('publication read failed');
                } });
                const unhandled = vi.fn();
                process.on('unhandledRejection', unhandled);
                try {
                    expect(await execute(bind)).toMatchObject({ kind: 'takeover_bound', claim: bind.claim });
                    await publicationRead.promise;
                    await new Promise((resolve) => setImmediate(resolve));
                    expect(unhandled).not.toHaveBeenCalled();
                } finally {
                    process.off('unhandledRejection', unhandled);
                    stopFailing();
                }
                const after = await read();
                expect(after).toMatchObject({ currentStorageState: 'snapshot_complete', seq: before.seq,
                    publishedThroughServerSeq: before.publishedThroughServerSeq, pendingCount: 0, pendingVersion: 0 });
                expect(await read(recipient.id)).toEqual(recipientBefore);
                expect(await execute(bind)).toMatchObject({ kind: 'takeover_bound' });
                const records = await db.sessionSystemRecord.findMany({ where: { sessionId: session.id, kind: 'takeover_admission' } });
                expect(records.map(record => record.version)).toEqual([3]);
            },
        );

        const binding = { accountId: owner.id, sessionId: session.id, machineId };
        const readRecipientViews = async () => {
            const views: Record<string, unknown> = {};
            await withAuthenticatedTestApp(
                (app) => sessionRoutes(app as Parameters<typeof sessionRoutes>[0]),
                async (app) => {
                    for (const url of [
                        `/v2/sessions/${session.id}?accessProjectionVersion=1`,
                        `/v1/sessions/${session.id}/turns`,
                        `/v1/sessions/${session.id}/messages`,
                    ]) {
                        const response = await app.inject({
                            method: 'GET', url,
                            headers: { 'x-test-user-id': recipient.id, 'x-happier-account-stored-content-protocol': '4' },
                        });
                        expect(response.statusCode, response.body).toBe(200);
                        views[url] = response.json();
                    }
                },
            );
            return views;
        };
        const recipientBeforeNewTurn = await readRecipientViews();
        expect(recipientBeforeNewTurn[`/v1/sessions/${session.id}/messages`]).toMatchObject({
            messages: [{ id: publishedMessage.id, content: publishedContent }],
        });
        const rejoined = await createSessionPublisherPresence().registerPublisher({ socket: createFakeSocket() as unknown as Socket,
            binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (rejoined.status !== 'registered') throw new Error('Expected the linked publisher to rejoin');
        const publisherAuthority = { ...binding, committedFence: rejoined.committedFence };
        const ordinaryPageRow = await db.session.create({ data: {
            accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadataLayoutVersion: 1,
            metadata: JSON.stringify({ v: 1 }), ownerMetadata: JSON.stringify({ t: 'plain', v: { v: 1 } }),
            meaningfulActivityAt: new Date(), active: false,
        } });
        await withAuthenticatedTestApp(
            (app) => sessionRoutes(app as Parameters<typeof sessionRoutes>[0]),
            async (app) => {
                const headers = { 'x-test-user-id': owner.id, 'x-happier-account-stored-content-protocol': '4' };
                const active = await captureSqlTelemetry(() => app.inject({ method: 'GET', headers, url: '/v2/sessions/active?limit=1' }));
                const initial = await captureSqlTelemetry(() => app.inject({ method: 'GET', headers, url: '/v2/sessions?limit=1&includeActive=true' }));
                const filtered = await captureSqlTelemetry(() => app.inject({
                    method: 'POST', headers, url: '/v2/sessions/query',
                    payload: { v: 1, storage: 'active', includeInactive: false, limit: 1, scope: 'all_accessible',
                        attention: 'any', audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] } },
                }));
                expect([active, initial, filtered].map(read => countTableVerb(read.summary!, 'SELECT', 'SessionSystemRecord'))).toEqual([1, 1, 1]);
                console.info('linked active listing statement counts', [active, initial, filtered].map(read => read.summary?.sqlCount));
                const collaborator = await app.inject({
                    method: 'GET', url: '/v2/sessions/active?limit=1',
                    headers: { ...headers, 'x-test-user-id': recipient.id },
                });
                expect(collaborator.statusCode, collaborator.body).toBe(200);
                expect(collaborator.json().sessions).toEqual([]);
                for (const { result } of [active, initial, filtered]) expect(result.statusCode, result.body).toBe(200);
                const rows = (response: typeof active.result) => response.json().sessions.map(
                    ({ id, active, externalLinkedRuntimeBound }: { id: string; active: boolean; externalLinkedRuntimeBound?: boolean }) =>
                        ({ id, active, ...(externalLinkedRuntimeBound ? { externalLinkedRuntimeBound } : {}) }),
                );
                const liveRow = { id: session.id, active: true, externalLinkedRuntimeBound: true };
                expect({
                    active: rows(active.result),
                    initial: rows(initial.result),
                    filtered: rows(filtered.result),
                }).toEqual({
                    active: [liveRow],
                    initial: [liveRow, { id: ordinaryPageRow.id, active: false }],
                    filtered: [liveRow],
                });
            },
        );
        const authentication = createPresentUserSessionAccessAuthentication();
        const input = { actorUserId: owner.id, sessionId: session.id, localId: randomUUID() };
        const content = { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'continue the linked conversation' } } } as const;
        const enqueued = await enqueuePendingMessage({ ...input, authentication, content, messageRole: 'user',
            requestedAction: { v: 1, kind: 'send_now' }, reply: { mode: 'wait' } });
        expect(enqueued, JSON.stringify(enqueued)).toMatchObject({ ok: true, didWrite: true });
        expect(await materializeNextPendingMessage({ ...input, publisherAuthority, deliveryState: 'provider',
            deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' })).toMatchObject({ ok: true, didMaterialize: true });
        expect(await settlePendingInputAdmission({ ...input, publisherAuthority,
            decision: { kind: 'admit', finalContent: content, validation: { reply: { mode: 'wait' } } } }))
            .toMatchObject({ ok: true, result: { status: 'accepted', localId: input.localId } });
        const turnId = randomUUID();
        const turn = (action: 'begin' | 'complete') => applySessionTurnMutation({ actorUserId: owner.id, authentication, mutation: {
            v: 1, sessionId: session.id, mutationId: randomUUID(), action, turnId, observedAt: Date.now(),
        } });
        expect(await turn('begin')).toMatchObject({ ok: true, didApply: true });
        expect(await resolveAcceptedPendingDelivery({ ...input, publisherAuthority, acceptedTurn: { kind: 'newTurn', turnId } }))
            .toMatchObject({ ok: true, didResolve: true, pendingCount: 0 });
        expect(await turn('complete')).toMatchObject({ ok: true, didApply: true, latestTurnStatus: 'completed' });
        expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: session.id, localId: input.localId } },
            select: { replyProgress: true } })).toMatchObject({ replyProgress: { acceptedTurnId: turnId, outcome: { kind: 'terminal_no_result' } } });
        expect(await db.sessionMessage.count({ where: { sessionId: session.id } })).toBe(1);
        expect(await db.session.findUniqueOrThrow({ where: { id: session.id }, select: { seq: true, publishedThroughServerSeq: true } }))
            .toEqual({ seq: publication.publishedThroughServerSeq, publishedThroughServerSeq: publication.publishedThroughServerSeq });
        expect(await readRecipientViews()).toEqual(recipientBeforeNewTurn);
        await db.session.update({ where: { id: session.id }, data: { lastActiveAt: new Date(Date.now() - 16 * 60_000) } });
        await withAuthenticatedTestApp(
            (app) => sessionRoutes(app as Parameters<typeof sessionRoutes>[0]),
            async (app) => {
                const headers = { 'x-test-user-id': owner.id, 'x-happier-account-stored-content-protocol': '4' };
                for (const url of ['/v2/sessions/active?limit=1', '/v2/sessions?limit=1&includeActive=true']) {
                    const response = await app.inject({ method: 'GET', headers, url });
                    expect(response.statusCode, response.body).toBe(200);
                    expect(response.json().sessions).not.toContainEqual(expect.objectContaining({ id: session.id }));
                }
                await db.session.update({ where: { id: session.id }, data: { active: false } });
                const response = await app.inject({ method: 'GET', headers, url: '/v2/sessions?limit=10' });
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json().sessions).toContainEqual(expect.objectContaining({
                    id: session.id, active: false, externalLinkedRuntimeBound: true,
                }));
            },
        );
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
