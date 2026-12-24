import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { eventRouter } from '@/app/events/eventRouter';
import { emitPendingChanged } from './publishPendingMutation';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { db } from '@/storage/db';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

describe('emitPendingChanged SQL & transaction cost contract (SQLite)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-pending-publish-sqlcost-',
            initAuth: false,
            env: { HAPPIER_SQL_TELEMETRY: '1' },
        });
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await harness.resetDbTables([
            () => db.sessionPendingMessage.deleteMany(),
            () => db.session.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it('publishes non-waiting pending changes in 1 single-statement read with 0 interactive transactions while preserving execution-run targets', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({
            data: {
                accountId: owner.id,
                pendingVersion: 2,
                tag: randomUUID(),
                metadata: '{}',
                encryptionMode: 'plain',
            },
        });
        await db.sessionPendingMessage.create({
            data: {
                sessionId: session.id,
                localId: 'run-pending-1',
                targetExecutionRunId: 'run_target_1',
                position: 0,
                status: 'queued',
                messageRole: 'user',
                authorAccountId: owner.id,
                content: { t: 'plain', v: 'hello run' },
                requestedAction: { v: 1, kind: 'enqueue' },
            },
        });

        const emitted: unknown[] = [];
        vi.spyOn(eventRouter, 'emitUpdate').mockImplementation((input) => {
            emitted.push(input);
        });

        // Warm up SQLite read-snapshot client before measuring steady-state cost.
        await emitPendingChanged({
            sessionId: session.id,
            changedByAccountId: owner.id,
            pendingCount: 1,
            pendingVersion: 1,
            recipientCursors: [{ accountId: owner.id, cursor: 41 }],
        });
        emitted.length = 0;

        const { summary } = await captureSqlTelemetry(() => emitPendingChanged({
            sessionId: session.id,
            changedByAccountId: owner.id,
            pendingCount: 1,
            pendingVersion: 2,
            recipientCursors: [{ accountId: owner.id, cursor: 42 }],
        }));

        expect(emitted).toHaveLength(1);
        expect(emitted[0]).toMatchObject({
            userId: owner.id,
            payload: {
                body: {
                    t: 'pending-changed',
                    sid: session.id,
                    pendingCount: 1,
                    pendingVersion: 2,
                    pendingExecutionRunIds: ['run_target_1'],
                },
            },
        });

        expect(emitted[0]).not.toHaveProperty('payload.body.hasPendingResetStartDemand');

        // Must not open an interactive inReadSnapshot transaction or re-read Session / SessionPendingMessage separately.
        expect(summary?.txCount).toBe(0);
        expect(summary?.ormCount).toBe(1);

        await db.sessionPendingMessage.update({
            where: { sessionId_localId: { sessionId: session.id, localId: 'run-pending-1' } },
            data: {
                targetExecutionRunId: null,
                requestedAction: { v: 1, kind: 'reset_start', reset: {
                    source: { bindingKind: 'account', ref: { service: { pluginId: 'happier.agent.codex', localId: 'openai' }, accountId: owner.id } },
                    recordId: 'paug_v1_abcdefgh', meterId: 'weekly',
                    witness: { id: 'accepted-history-entry', observedAtMs: 1000 },
                } },
            },
        });
        emitted.length = 0;
        await emitPendingChanged({
            sessionId: session.id, changedByAccountId: owner.id, pendingCount: 1, pendingVersion: 2,
            recipientCursors: [{ accountId: owner.id, cursor: 43 }],
        });
        expect(emitted).toHaveLength(1);
        expect(emitted[0]).toMatchObject({ userId: owner.id, payload: { body: { pendingVersion: 2 } } });
        expect(emitted[0]).not.toHaveProperty('payload.body.hasPendingResetStartDemand');

        emitted.length = 0;
        await emitPendingChanged({
            sessionId: session.id, changedByAccountId: owner.id, pendingCount: 1, pendingVersion: 1,
            recipientCursors: [{ accountId: owner.id, cursor: 44 }],
        });
        expect(emitted[0]).toMatchObject({ payload: { body: { pendingVersion: 1 } } });
        expect(emitted[0]).not.toHaveProperty('payload.body.hasPendingResetStartDemand');
    });

    it('tells only the owner how many queued messages come from other people, in the same single read', async () => {
        const [owner, guest] = await Promise.all([0, 1].map(() => db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } })));
        const session = await db.session.create({ data: { accountId: owner!.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', pendingVersion: 4,
            pendingMessages: { create: ([[guest!.id, 'queued', null], [guest!.id, 'queued', 'run_target_1'], [guest!.id, 'discarded', null],
                [owner!.id, 'queued', null], [null, 'queued', null]] as const).map(([authorAccountId, status, targetExecutionRunId], position) => ({
                localId: randomUUID(), position, status, targetExecutionRunId, messageRole: 'user', authorAccountId,
                content: { t: 'plain', v: 'hello' }, requestedAction: { v: 1, kind: 'enqueue' } })) } } });
        const bodies = new Map<string, unknown>();
        vi.spyOn(eventRouter, 'emitUpdate').mockImplementation(input => { bodies.set(input.userId, input.payload.body); });
        const emit = (pendingVersion: number) => emitPendingChanged({ sessionId: session.id, changedByAccountId: guest!.id, pendingCount: 4, pendingVersion,
            recipientCursors: [{ accountId: owner!.id, cursor: pendingVersion }, { accountId: guest!.id, cursor: pendingVersion }] });
        await emit(4);
        const { summary } = await captureSqlTelemetry(() => emit(5));
        expect(bodies.get(owner!.id)).toMatchObject({ t: 'pending-changed', pendingFromOthersCount: 1, pendingExecutionRunIds: ['run_target_1'] });
        expect(bodies.get(guest!.id)).toMatchObject({ t: 'pending-changed', pendingCount: 4 });
        expect(bodies.get(guest!.id)).not.toHaveProperty('pendingFromOthersCount');
        expect(summary).toMatchObject({ txCount: 0, ormCount: 1 });

        await db.sessionPendingMessage.deleteMany({ where: { sessionId: session.id, authorAccountId: guest!.id } });
        await emit(6);
        expect(bodies.get(owner!.id)).toMatchObject({ pendingFromOthersCount: 0 });
    });
});
