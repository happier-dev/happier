import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AutomationTriggerIdSchema, serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol';
import { projectAutomationSessionLifecycleStructuralTrigger, type AutomationSessionLifecycleTrigger } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { admitSessionLifecycleAutomationRunsTx } from './automationSessionLifecycleAdmission';
import { encodeAutomationSessionLifecycleConfiguration } from './automationSessionLifecycleConfigurationCodec';

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe('Automation session lifecycle admission SQL cost contract (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-auto-lifecycle-cost-',
            env: {
                HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
                HAPPIER_SQL_TELEMETRY: '1',
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
            },
        });
    }, 120_000);

    afterEach(async () => {
        await db.automationRun.deleteMany();
        await db.automationTrigger.deleteMany();
        await db.automationAssignment.deleteMany();
        await db.automation.deleteMany();
        await db.session.deleteMany();
        await db.machine.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it('batches queued-run lookups, bounded budget decrements, and terminal currentTurn expirations across N scoped triggers', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const machine = await db.machine.create({
            data: { id: randomUUID(), accountId: account.id, metadata: '{}', active: true },
        });
        const session = await db.session.create({
            data: { accountId: account.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        });

        const serverId = await getOrCreateServerIdentityId();
        const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
            v: 2,
            templateVersion: 1,
            triggerEvidence: null,
            workflow: { t: 'plain', v: { workspace: { directory: '/tmp/cost' }, executionTarget: { kind: 'session' } } },
        });
        if (recipe.kind !== 'available') throw new Error('Recipe unavailable');
        const templateCiphertext = recipe.serialized;

        const activeTriggerIds: string[] = [];
        const expiringTriggerIds: string[] = [];

        // Create 8 bounded scoped triggers matching parentTurnCompleted (all revision 1)
        for (let i = 0; i < 8; i++) {
            const automation = await db.automation.create({
                data: {
                    accountId: account.id,
                    name: `Scoped active ${i}`,
                    enabled: true,
                    targetType: null,
                    templateVersion: 1,
                    workflowDefinitionId: 'builtin:keep-going',
                    scopeSessionId: session.id,
                    templateCiphertext,
                    assignments: { create: { machineId: machine.id, enabled: true, priority: 0 } },
                },
            });
            const definition: AutomationSessionLifecycleTrigger = {
                kind: 'sessionLifecycle',
                subject: { kind: 'session', serverId, sessionId: session.id },
                events: ['parentTurnCompleted'],
                policy: { kind: 'nextMatches', count: 2 },
            };
            const lifecycle = encodeAutomationSessionLifecycleConfiguration(
                projectAutomationSessionLifecycleStructuralTrigger(definition),
            );
            const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
            const trigger = await db.automationTrigger.create({
                data: {
                    id: triggerId,
                    automationId: automation.id,
                    kind: 'sessionLifecycle',
                    enabled: true,
                    revision: 1,
                    definitionEnvelope: JSON.stringify(
                        sealAutomationTriggerDefinitionStoredEnvelopeV1({
                            mode: 'plain',
                            binding: {
                                v: 1,
                                automationId: automation.id,
                                triggerId,
                                triggerRevision: 1,
                                triggerKind: 'sessionLifecycle',
                            },
                            definition,
                        }),
                    ),
                    ...lifecycle,
                },
            });
            activeTriggerIds.push(trigger.id);
        }

        // Create 4 currentTurn triggers listening only for parentTurnFailed so parentTurnCompleted expires them without runs
        for (let i = 0; i < 4; i++) {
            const automation = await db.automation.create({
                data: {
                    accountId: account.id,
                    name: `Scoped expiring ${i}`,
                    enabled: true,
                    targetType: null,
                    templateVersion: 1,
                    workflowDefinitionId: 'builtin:keep-going',
                    scopeSessionId: session.id,
                    templateCiphertext,
                    assignments: { create: { machineId: machine.id, enabled: true, priority: 0 } },
                },
            });
            const definition: AutomationSessionLifecycleTrigger = {
                kind: 'sessionLifecycle',
                subject: { kind: 'session', serverId, sessionId: session.id },
                events: ['parentTurnFailed'],
                policy: { kind: 'currentTurn', sourceTurnId: 'turn-cost-1' },
            };
            const lifecycle = encodeAutomationSessionLifecycleConfiguration(
                projectAutomationSessionLifecycleStructuralTrigger(definition),
            );
            const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
            const trigger = await db.automationTrigger.create({
                data: {
                    id: triggerId,
                    automationId: automation.id,
                    kind: 'sessionLifecycle',
                    enabled: true,
                    revision: 1,
                    definitionEnvelope: JSON.stringify(
                        sealAutomationTriggerDefinitionStoredEnvelopeV1({
                            mode: 'plain',
                            binding: {
                                v: 1,
                                automationId: automation.id,
                                triggerId,
                                triggerRevision: 1,
                                triggerKind: 'sessionLifecycle',
                            },
                            definition,
                        }),
                    ),
                    ...lifecycle,
                },
            });
            expiringTriggerIds.push(trigger.id);
        }

        const { result: admissions, summary } = await captureSqlTelemetry(() =>
            inTx((tx) =>
                admitSessionLifecycleAutomationRunsTx({
                    tx,
                    accountId: account.id,
                    sourceSession: {
                        id: session.id,
                        accountId: account.id,
                        projectKey: null,
                        runtimeMachineTarget: null,
                        launchProfileDigest: null,
                    },
                    recipientAccountIds: [account.id],
                    occurrence: {
                        v: 1,
                        kind: 'sessionLifecycle',
                        event: 'parentTurnCompleted',
                        sourceSessionId: session.id,
                        sourceTurnId: 'turn-cost-1',
                        occurredAt: Date.now(),
                        facts: {},
                    },
                    sourceTurnFacts: { initiator: 'user', workDepth: 0 },
                }),
            ),
        );

        expect(admissions, JSON.stringify(admissions)).toHaveLength(8);
        expect(admissions.every((entry) => entry.result.kind === 'admitted'), JSON.stringify(admissions)).toBe(true);

        // Verify budgets were decremented on active triggers and zeroed on expiring triggers
        const activeAfter = await db.automationTrigger.findMany({
            where: { id: { in: activeTriggerIds } },
            select: { remainingOccurrences: true },
        });
        expect(activeAfter.every((row) => row.remainingOccurrences === 1)).toBe(true);
        const expiringAfter = await db.automationTrigger.findMany({
            where: { id: { in: expiringTriggerIds } },
            select: { remainingOccurrences: true },
        });
        expect(expiringAfter.every((row) => row.remainingOccurrences === 0)).toBe(true);

        const triggerUpdates = countTableVerb(summary!, 'UPDATE', 'AutomationTrigger');
        const runSelects = countTableVerb(summary!, 'SELECT', 'AutomationRun');
        const diag = `sql=${summary!.sqlCount} orm=${summary!.ormCount} tx=${summary!.txCount} trigUpd=${triggerUpdates} runSel=${runSelects} fp=${JSON.stringify(summary!.sqlFingerprints)}`;

        // Lock (1) + batched reserve decrement (1) + batched currentTurn zeroing (1) = <= 4 UPDATEs (not 1 + 8 + 4 = 13).
        expect(triggerUpdates, diag).toBeLessThanOrEqual(4);
        // Queued-run check batched (1 instead of 8) + 1 occurrence check + 3*8 inside insertPreparedAutomationRunTx = <= 26 (down from 33).
        expect(runSelects, diag).toBeLessThanOrEqual(26);
    });
});
