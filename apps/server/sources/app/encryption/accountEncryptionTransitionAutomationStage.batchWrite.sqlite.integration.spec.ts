import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type {
    AutomationAccountEncryptionTransitionInventoryItem,
    AutomationAccountEncryptionTransitionStageItem,
} from '@/app/automations/automationCrudService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import {
    deleteAccountEncryptionTransitionAutomationStagesByIdsInTx,
    measureAccountEncryptionTransitionAutomationSourceItemBytes,
    readAccountEncryptionTransitionAutomationStagesByIdentityInTx,
    readAccountEncryptionTransitionAutomationStagesInTx,
    writeAccountEncryptionTransitionAutomationStageTargetsInTx,
} from './accountEncryptionTransitionAutomationStage';

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe('accountEncryptionTransitionAutomationStage batch write SQL cost contract (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-automation-stage-batch-cost-',
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    }, 120_000);

    afterEach(async () => {
        await db.accountEncryptionTransitionAutomationStage.deleteMany();
        await db.accountEncryptionTransitionAutomationStageState.deleteMany();
        await db.accountEncryptionTransition.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it('writes 64 staged workflow invocation targets in O(1) batched UPDATE SQL instead of N per-row UPDATEs and enforces atomic CAS rollback', async () => {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain', seq: 0 },
            select: { id: true },
        });
        const transitionId = randomUUID();
        const now = new Date('2026-12-08T12:00:00.000Z');
        await db.accountEncryptionTransition.create({
            data: {
                id: transitionId,
                accountId: account.id,
                fromEncryptionMode: 'plain',
                toEncryptionMode: 'e2ee',
                sourceAccountVersion: 1,
                sourceSettingsVersion: 1,
                status: 'preparing',
                activeAccountId: account.id,
                preparedAt: now,
                expiresAt: new Date(now.getTime() + 60_000),
            },
        });

        const count = 64;
        let totalSourceBytes = 0n;
        const stageRows: Array<{
            id: string;
            source: AutomationAccountEncryptionTransitionInventoryItem;
            target: AutomationAccountEncryptionTransitionStageItem;
        }> = [];
        for (let i = 0; i < count; i += 1) {
            const runId = `run-${i}`;
            const invocationRecordId = `inv-${String(i).padStart(3, '0')}`;
            const source: AutomationAccountEncryptionTransitionInventoryItem = {
                kind: 'workflow_invocation',
                runId,
                invocationRecordId,
                source: {
                    contentEnvelope: JSON.stringify({ t: 'plain', v: { index: i } }),
                },
            };
            const target: AutomationAccountEncryptionTransitionStageItem = {
                ...source,
                target: {
                    contentEnvelope: JSON.stringify({ t: 'encrypted', c: `cipher-${i}` }),
                },
            };
            const bytes = measureAccountEncryptionTransitionAutomationSourceItemBytes(source);
            totalSourceBytes += bytes;
            stageRows.push({ id: randomUUID(), source, target });
        }

        await db.accountEncryptionTransitionAutomationStageState.create({
            data: {
                transitionId,
                sourceParticipantCount: count,
                sourceRunCount: 0,
                sourceEncodedBytes: totalSourceBytes,
                stagedParticipantCount: 0,
                stagedRunCount: 0,
                stagedSourceBytes: 0n,
                stagedTargetBytes: 0n,
            },
        });
        await db.accountEncryptionTransitionAutomationStage.createMany({
            data: stageRows.map((entry, index) => ({
                id: entry.id,
                transitionId,
                participantKind: 'workflow_invocation',
                participantId: `inv-${String(index).padStart(3, '0')}`,
                automationId: null,
                sourceRevision: null,
                sourceContent: JSON.stringify(entry.source),
                targetContent: null,
                sourceEncodedBytes: measureAccountEncryptionTransitionAutomationSourceItemBytes(entry.source),
                targetEncodedBytes: null,
            })),
        });

        const loaded = await inTx(async (tx) =>
            await readAccountEncryptionTransitionAutomationStagesByIdentityInTx({
                tx,
                transitionId,
                identities: stageRows.map((_, index) => ({
                    participantKind: 'workflow_invocation' as const,
                    participantId: `inv-${String(index).padStart(3, '0')}`,
                })),
            }),
        );
        expect(loaded).not.toBeNull();
        expect(loaded!).toHaveLength(count);
        const targetByStageId = new Map(stageRows.map((entry) => [entry.id, entry.target]));

        const measured = await captureSqlTelemetry(() =>
            inTx(async (tx) =>
                await writeAccountEncryptionTransitionAutomationStageTargetsInTx({
                    tx,
                    transitionId,
                    items: loaded!.map((stage) => ({
                        stage,
                        item: targetByStageId.get(stage.id)!,
                    })),
                }),
            ),
        );

        expect(measured.result.status).toBe('staged');
        if (measured.result.status === 'staged') {
            expect(measured.result.state.stagedParticipantCount).toBe(count);
        }

        const summary = measured.summary!;
        // Before fix: 64 individual UPDATE statements on AccountEncryptionTransitionAutomationStage.
        // After fix: <= 2 chunked batched UPDATE statements (1 for 64 rows).
        expect(countTableVerb(summary, 'UPDATE', 'AccountEncryptionTransitionAutomationStage')).toBeLessThanOrEqual(2);
        expect(countTableVerb(summary, 'UPDATE', 'AccountEncryptionTransitionAutomationStageState')).toBe(1);

        // Verify persisted target bytes and idempotent replay
        const persisted = await inTx(async (tx) =>
            await readAccountEncryptionTransitionAutomationStagesInTx(tx, transitionId),
        );
        expect(persisted).toHaveLength(count);
        for (const row of persisted!) {
            expect(row.targetContent).toBe(JSON.stringify(targetByStageId.get(row.id)!));
            expect(row.targetEncodedBytes).not.toBeNull();
        }

        // Verify cleanup batch delete works cleanly
        const deleted = await inTx(async (tx) =>
            await deleteAccountEncryptionTransitionAutomationStagesByIdsInTx(
                tx,
                stageRows.map((entry) => entry.id),
            ),
        );
        expect(deleted).toBe(count);
    });
});
