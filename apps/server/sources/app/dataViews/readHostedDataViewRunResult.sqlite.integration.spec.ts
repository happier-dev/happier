import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DatabaseStatementResultV1Schema } from '@happier-dev/plugin-sdk/database';

import { encryptString } from '@/modules/encrypt';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { readHostedDataViewRunResult } from './readHostedDataViewRunResult';

describe('readHostedDataViewRunResult', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'hosted-view-result-', initEncrypt: true });
    });

    afterAll(async () => {
        await harness?.close();
    });

    async function seedRunAndView(options?: Readonly<{
        state?: 'succeeded' | 'failed';
        invalidatedAt?: Date | null;
        runRevision?: number;
        viewRevision?: number;
        sourceKind?: 'database_query' | 'analytics_view';
        sealed?: object;
    }>) {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'e2ee' } });
        const viewId = randomUUID();
        const viewRevision = options?.viewRevision ?? 2;
        const runRevision = options?.runRevision ?? viewRevision;
        const sourceKind = options?.sourceKind ?? 'database_query';
        await db.dataView.create({
            data: {
                id: viewId,
                accountId: account.id,
                viewArtifactId: randomUUID(),
                sourceKind,
                sourceRef: { kind: 'saved_database_query', ownerAccountId: account.id, rowId: 'q1', revision: 1 },
                revision: viewRevision,
                hostedSourceCiphertext: new Uint8Array([1, 2, 3]),
                rowLimit: 1000,
                outputBytesLimit: 65536,
                invalidatedAt: options?.invalidatedAt ?? null,
            },
        });
        // The pre-renewal writer sealed the driver result directly.
        const projection = DatabaseStatementResultV1Schema.parse({
            columns: [{ name: 'total', nativeType: 'INT', semanticType: 'integer' }],
            rows: [{ cells: [{ type: 'integer', value: '42' }] }],
            completeness: { complete: true },
        });
        const ciphertext = encryptString(['storage', 'dataViews', account.id, viewId, 'result'], JSON.stringify(options?.sealed ?? projection));
        const now = new Date();
        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: 'Hosted view fixture',
                templateCiphertext: 'opaque',
                templateVersion: 1,
                cloudJobKind: 'data_view_run',
                cloudDataViewId: viewId,
                cloudDataViewRevision: runRevision,
                triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once', scheduledAt: now, nextRunAt: now } },
            },
            include: { triggers: true },
        });
        const trigger = automation.triggers[0]!;
        const run = await db.automationRun.create({
            data: {
                accountId: account.id,
                automationId: automation.id,
                state: options?.state ?? 'succeeded',
                cloudJobKind: 'data_view_run',
                cloudDataViewId: viewId,
                cloudDataViewRevision: runRevision,
                triggerId: trigger.id,
                causeKind: 'trigger',
                causeTriggerKind: 'schedule',
                causeTriggerRevision: trigger.revision,
                causeOccurredAt: now,
                causeScheduledFor: now,
                occurrenceKey: randomUUID(),
                dataViewResultCiphertext: ciphertext,
                dataViewResultRowCount: 1,
                scheduledAt: now,
                dueAt: now,
            },
        });
        return { accountId: account.id, viewId, runId: run.id, viewRevision, projection };
    }

    it('reads a succeeded hosted Data View projection in a single database query without opening a transaction', async () => {
        const { accountId, viewId, runId, viewRevision, projection } = await seedRunAndView();
        const requests: Array<{ model?: string; action: string; transactionId?: string }> = [];
        const stop = observeSqliteRequests({
            before(request) {
                requests.push({ model: request.model, action: request.action, transactionId: request.transactionId });
            },
        });
        try {
            const result = await readHostedDataViewRunResult({ actorAccountId: accountId, runId });
            expect(result).toEqual({
                ok: true,
                runId,
                viewId,
                viewRevision,
                rowCount: 1,
                sourceKind: 'database_query',
                projection,
            });
        } finally {
            stop();
        }
        // Cost contract: one SELECT, zero interactive transactions.
        expect(requests).toHaveLength(1);
        expect(requests[0]?.transactionId).toBeUndefined();
    });

    it('keeps the completed result readable to its owner while a View edit awaits consent', async () => {
        const seed = await seedRunAndView({ invalidatedAt: new Date() });
        expect(await readHostedDataViewRunResult({ actorAccountId: seed.accountId, runId: seed.runId }))
            .toMatchObject({ ok: true, runId: seed.runId });
    });

    it('reads a legacy projection with its original source kind after renewal changes the source', async () => {
        const seed = await seedRunAndView({ viewRevision: 3, runRevision: 2, sourceKind: 'analytics_view' });
        expect(await readHostedDataViewRunResult({ actorAccountId: seed.accountId, runId: seed.runId }))
            .toMatchObject({ ok: true, viewRevision: 2, sourceKind: 'database_query', projection: seed.projection });
    });

    it('reads a funnel result that was sealed directly', async () => {
        const sealed = { definition: null, steps: [{ index: 0, event: 'start', actors: 4, conversionFromStart: 1,
            dropoffFromPrevious: 0, medianSecondsFromPrevious: null }] };
        const seed = await seedRunAndView({ sourceKind: 'analytics_view', sealed });
        expect(await readHostedDataViewRunResult({ actorAccountId: seed.accountId, runId: seed.runId }))
            .toMatchObject({ ok: true, sourceKind: 'analytics_view', projection: sealed });
    });

    it('refuses missing, foreign-account, and failed runs with their typed codes', async () => {
        const other = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'e2ee' } });
        const okSeed = await seedRunAndView();
        const failedSeed = await seedRunAndView({ state: 'failed' });

        expect(await readHostedDataViewRunResult({ actorAccountId: okSeed.accountId, runId: randomUUID() }))
            .toEqual({ ok: false, code: 'data_view_result_not_found' });
        expect(await readHostedDataViewRunResult({ actorAccountId: other.id, runId: okSeed.runId }))
            .toEqual({ ok: false, code: 'data_view_result_not_found' });
        expect(await readHostedDataViewRunResult({ actorAccountId: failedSeed.accountId, runId: failedSeed.runId }))
            .toEqual({ ok: false, code: 'data_view_result_unavailable' });
    });
});
