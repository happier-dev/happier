import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { db } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import { loadAutomationSessionLifecycleStatusProjections } from './automationSessionLifecycleStatusProjection';
import type { AutomationTriggerSummarySource } from './automationTypes';

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe('loadAutomationSessionLifecycleStatusProjections SQL cost contract (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-session-lifecycle-status-cost-',
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    }, 120_000);

    afterEach(async () => {
        await db.sessionTurnMutationReceipt.deleteMany();
        await db.sessionTurn.deleteMany();
        await db.automationRun.deleteMany();
        await db.automationTrigger.deleteMany();
        await db.automation.deleteMany();
        await db.session.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it('skips Session, SessionTurn, and SessionTurnMutationReceipt queries when all currentTurn triggers already have active bound Runs', async () => {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain', seq: 0 },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                tag: randomUUID(),
                accountId: account.id,
                metadata: '{}',
            },
            select: { id: true },
        });
        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: 'Lifecycle active target',
                enabled: true,
                templateCiphertext: '{}',
                templateVersion: 1,
            },
            select: { id: true },
        });

        const triggerCount = 12;
        const triggers: unknown[] = [];
        for (let i = 0; i < triggerCount; i += 1) {
            const turnId = `turn-active-${i}`;
            const trigger = await db.automationTrigger.create({
                data: {
                    automationId: automation.id,
                    kind: 'sessionLifecycle',
                    enabled: true,
                    revision: 1,
                    sessionLifecycleEventsJson: JSON.stringify(['parentTurnCompleted']),
                    sessionLifecyclePolicyKind: 'currentTurn',
                    remainingOccurrences: 0,
                    subjectKind: 'session',
                    subjectKey: `session-key-${i}`,
                    sourceSessionId: session.id,
                    sourceTurnId: turnId,
                },
            });
            await db.automationRun.create({
                data: {
                    accountId: account.id,
                    automationId: automation.id,
                    triggerId: trigger.id,
                    originKind: 'automation',
                    causeKind: 'trigger',
                    causeTriggerKind: 'sessionLifecycle',
                    causeTriggerRevision: 1,
                    causeOccurredAt: new Date(),
                    occurrenceKey: `occ-active-${i}`,
                    causeSessionLifecycleEvent: 'parentTurnCompleted',
                    causeSessionLifecyclePolicyKind: 'currentTurn',
                    causeSourceSessionId: session.id,
                    causeSourceTurnId: turnId,
                    state: 'running',
                    executionInputEnvelope: JSON.stringify({ t: 'plain', v: {} }),
                    scheduledAt: new Date(),
                    dueAt: new Date(),
                },
            });
            triggers.push(trigger);
        }

        const sources: AutomationTriggerSummarySource[] = [{
            id: automation.id,
            accountId: account.id,
            enabled: true,
            deploymentEnvironmentId: null,
            triggers: triggers as AutomationTriggerSummarySource['triggers'],
        }];

        const measured = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) => loadAutomationSessionLifecycleStatusProjections({ automations: sources, tx })),
        );

        const statuses = measured.result.get(automation.id)!;
        expect(statuses.size).toBe(triggerCount);
        for (const trigger of triggers as Array<{ id: string }>) {
            expect(statuses.get(trigger.id)?.state).toBe('running');
        }

        const summary = measured.summary!;
        // Before fix: unconditionally queries Session + SessionTurn + SessionTurnMutationReceipt + AutomationRun (4 SELECTs).
        // After fix: only queries AutomationRun (1 SELECT) when all currentTurn triggers already have active bound Runs.
        expect(countTableVerb(summary, 'SELECT', 'AutomationRun')).toBe(1);
        expect(countTableVerb(summary, 'SELECT', 'Session')).toBe(0);
        expect(countTableVerb(summary, 'SELECT', 'SessionTurn')).toBe(0);
        expect(countTableVerb(summary, 'SELECT', 'SessionTurnMutationReceipt')).toBe(0);
    });

    it('uses sargable triggerId IN (...) for future-policy sessionLifecycle triggers and skips turn tables when all currentTurn triggers are settled by receipt', async () => {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain', seq: 0 },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                tag: randomUUID(),
                accountId: account.id,
                metadata: '{}',
            },
            select: { id: true },
        });
        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: 'Lifecycle receipt target',
                enabled: true,
                templateCiphertext: '{}',
                templateVersion: 1,
            },
            select: { id: true },
        });

        await db.sessionTurn.create({
            data: {
                sessionId: session.id,
                turnId: 'turn-shared-cancelled',
                status: 'in_progress',
                startedAt: BigInt(Date.now()),
                updatedAt: BigInt(Date.now()),
            },
        });
        await db.sessionTurnMutationReceipt.create({
            data: {
                sessionId: session.id,
                turnId: 'turn-shared-cancelled',
                mutationId: randomUUID(),
                action: 'cancel',
                decision: 'applied',
                observedAt: BigInt(Date.now()),
                appliedAt: BigInt(Date.now()),
            },
        });

        // 10 triggers watching the exact same (sessionId, turnId) that already has a cancel receipt
        const triggers: unknown[] = [];
        for (let i = 0; i < 10; i += 1) {
            const trigger = await db.automationTrigger.create({
                data: {
                    automationId: automation.id,
                    kind: 'sessionLifecycle',
                    enabled: true,
                    revision: 1,
                    sessionLifecycleEventsJson: JSON.stringify(['parentTurnCompleted']),
                    sessionLifecyclePolicyKind: 'currentTurn',
                    remainingOccurrences: 1,
                    subjectKind: 'session',
                    subjectKey: `session-key-dup-${i}`,
                    sourceSessionId: session.id,
                    sourceTurnId: 'turn-shared-cancelled',
                },
            });
            triggers.push(trigger);
        }

        const sources: AutomationTriggerSummarySource[] = [{
            id: automation.id,
            accountId: account.id,
            enabled: true,
            deploymentEnvironmentId: null,
            triggers: triggers as AutomationTriggerSummarySource['triggers'],
        }];

        const measured = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) => loadAutomationSessionLifecycleStatusProjections({ automations: sources, tx })),
        );

        const statuses = measured.result.get(automation.id)!;
        expect(statuses.size).toBe(10);
        for (const trigger of triggers as Array<{ id: string }>) {
            expect(statuses.get(trigger.id)).toEqual({ state: 'sourceCancelled', runId: null });
        }

        const summary = measured.summary!;
        // Before fix: queried SessionTurn unconditionally even though all remaining turns settled via receipt.
        // After fix: SessionTurn is completely skipped (0 SELECTs).
        expect(countTableVerb(summary, 'SELECT', 'SessionTurn')).toBe(0);
        expect(countTableVerb(summary, 'SELECT', 'SessionTurnMutationReceipt')).toBe(1);
    });
});
