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

        // Must not open an interactive inReadSnapshot transaction or re-read Session / SessionPendingMessage separately.
        expect(summary?.txCount).toBe(0);
        expect(summary?.ormCount).toBe(1);
    });
});
