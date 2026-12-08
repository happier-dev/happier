import { randomUUID } from 'node:crypto';
import {
    AutomationTriggerIdSchema,
    serializeAutomationStoredDefinitionExecutionRecipeV1,
} from '@happier-dev/protocol';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { db } from '@/storage/db';
import * as inTxModule from '@/storage/inTx';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { removeAutomationMachineAssignmentsTx } from './automationMachineAssignmentRemoval';
import { admitDueAutomationScheduleTriggersTx } from './automationRunQueueService';
import { submitSessionActivityRemoteAlerts } from '@/app/activity/remoteAlerts/submitSessionActivityRemoteAlerts';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { setAccountSessionFollow } from '@/app/session/follow/accountFollowService';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';

function storedRecipe(templateVersion = 1): string {
    const serialized = serializeAutomationStoredDefinitionExecutionRecipeV1({
        v: 1,
        templateVersion,
        template: { t: 'plain', v: { v: 1, prompt: 'W14-F batch test recipe' } },
        triggerEvidence: null,
        target: {
            kind: 'newSession',
            spawn: {
                executionTarget: { serverId: 'srv_home_a', machineId: 'machine-1' },
                directory: { kind: 'path', path: '/tmp/w14f-auto' },
                agentTarget: {
                    kind: 'agent',
                    identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
                },
            },
        },
    });
    if (serialized.kind !== 'available') throw new Error('Test recipe did not serialize');
    return serialized.serialized;
}

describe('Automation lifecycle & alert SQL/TX cost contracts (W14-F)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w14f-auto-cost-',
            initAuth: false,
            env: {
                HAPPIER_SQL_TELEMETRY: '1',
                HAPPIER_SERVER_IDENTITY_ID: 'srv_home_a',
                HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED: 'true',
            },
        });
    }, 120_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.accountPushToken.deleteMany(),
            () => db.automationEventCatalogState.deleteMany(),
            () => db.automationRunEvent.deleteMany(),
            () => db.automationRunAssignment.deleteMany(),
            () => db.automationRun.deleteMany(),
            () => db.automationTrigger.deleteMany(),
            () => db.automationAssignment.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.accessKey.deleteMany(),
            () => db.session.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it('removeAutomationMachineAssignmentsTx batches loads, disables, cursor clears, and catalog bumps across N=20 Automations', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const machineId = `machine-${randomUUID()}`;
        await db.machine.create({ data: { id: machineId, accountId: account.id, metadata: '{}' } });

        const N = 20;
        const now = new Date();
        const dueAt = new Date(now.getTime() + 60_000);
        for (let i = 0; i < N; i += 1) {
            const automationId = `auto-${i}-${randomUUID()}`;
            const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
            await db.automation.create({
                data: {
                    id: automationId,
                    accountId: account.id,
                    name: `Auto ${i}`,
                    enabled: true,
                    targetType: 'new_session',
                    templateCiphertext: storedRecipe(1),
                    templateVersion: 1,
                    assignments: {
                        create: [{ machineId, enabled: true, priority: 100 }],
                    },
                    triggers: {
                        create: i % 2 === 0
                            ? [{
                                id: triggerId,
                                kind: 'schedule',
                                enabled: true,
                                revision: 1,
                                scheduleKind: 'interval',
                                everyMs: 60_000,
                                nextRunAt: dueAt,
                            }]
                            : [{
                                id: triggerId,
                                kind: 'pluginEvent',
                                enabled: true,
                                revision: 1,
                                eventPluginId: 'happier.test.plugin',
                                eventLocalId: 'changed',
                                sourceSelectorId: `sel-${i}`,
                                sourceContractVersion: 1,
                                observationTransport: 'checkpointedPull',
                                watcherMachineId: 'watcher-machine',
                                watcherMachineInstallationId: 'watcher-installation',
                                watcherPluginId: 'happier.test.plugin',
                                watcherMaterializationId: 'watcher-materialization',
                                definitionEnvelope: '{}',
                            }],
                    },
                },
            });
        }

        const { result, summary } = await captureSqlTelemetry(() =>
            inTx((tx) =>
                removeAutomationMachineAssignmentsTx({
                    tx,
                    accountId: account.id,
                    machineId,
                    markMachineUnavailableTx: async (innerTx) => {
                        await innerTx.machine.update({ where: { id: machineId }, data: { revokedAt: new Date() } });
                    },
                }),
            ),
        );

        expect(result.affectedAutomationIds).toHaveLength(N);
        expect(result.disabledAutomationIds).toHaveLength(N);
        const remainingScheduleCursors = await db.automationTrigger.count({
            where: { automation: { accountId: account.id }, kind: 'schedule', nextRunAt: { not: null } },
        });
        expect(remainingScheduleCursors).toBe(0);
        const catalog = await db.automationEventCatalogState.findUnique({ where: { accountId: account.id } });
        // Before optimization: 2*N loadAutomationTx + 2*N updates + N/2 catalog bumps + N markAutomationChanged (~180-220 ORM calls).
        // After optimization: batched loads/disables/cursor-clears/catalog-bump (<= 95 ORM calls for N=20).
        expect(summary?.ormCount ?? Infinity).toBeLessThanOrEqual(95);
        // Catalog revision should be bumped ONCE for the account, not N/2 = 10 times!
        expect(catalog?.eventSourceDefinitionsRevision).toBe(1n);
    });

    it('admitDueAutomationScheduleTriggersTx reuses preloaded triggers and avoids per-trigger findFirst re-reads across N=15 due once triggers', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const machineId = `machine-${randomUUID()}`;
        const now = new Date();
        await db.machine.create({
            data: {
                id: machineId,
                accountId: account.id,
                metadata: '{}',
                active: true,
                lastActiveAt: now,
            },
        });

        const N = 15;
        const dueAt = new Date(now.getTime() - 1_000);
        const candidates: Array<{ triggerId: string; expectedRevision: number; expectedNextRunAt: Date }> = [];
        for (let i = 0; i < N; i += 1) {
            const automationId = `sched-auto-${i}-${randomUUID()}`;
            const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
            await db.automation.create({
                data: {
                    id: automationId,
                    accountId: account.id,
                    name: `Once Auto ${i}`,
                    enabled: true,
                    targetType: 'new_session',
                    templateCiphertext: storedRecipe(1),
                    templateVersion: 1,
                    assignments: { create: [{ machineId, enabled: true, priority: 100 }] },
                    triggers: {
                        create: [{
                            id: triggerId,
                            kind: 'schedule',
                            enabled: true,
                            revision: 1,
                            scheduleKind: 'once',
                            scheduledAt: dueAt,
                            nextRunAt: dueAt,
                            remainingOccurrences: 1,
                        }],
                    },
                },
            });
            candidates.push({ triggerId, expectedRevision: 1, expectedNextRunAt: dueAt });
        }

        const { result, summary } = await captureSqlTelemetry(() =>
            inTx((tx) =>
                admitDueAutomationScheduleTriggersTx({
                    tx,
                    accountId: account.id,
                    candidates,
                    now,
                }),
            ),
        );

        expect(result).toHaveLength(N);
        const remainingDue = await db.automationTrigger.count({
            where: { id: { in: candidates.map((c) => c.triggerId) }, nextRunAt: { not: null } },
        });
        expect(remainingDue).toBe(0);

        // Check that AutomationTrigger.findFirst N+1 re-read and per-trigger Automation.findUnique are eliminated!
        const triggerFindFirst = summary?.n1.find((entry) => entry.shape.startsWith('AutomationTrigger.findFirst'));
        const autoFindUnique = summary?.n1.find((entry) => entry.shape.startsWith('Automation.findUnique'));
        expect(triggerFindFirst).toBeUndefined();
        expect(autoFindUnique).toBeUndefined();
    });

    it('submitSessionActivityRemoteAlerts uses read snapshot (0 write transactions) for resolveRichOwnerSenderResponsibility', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const machineId = `machine-${randomUUID()}`;
        await db.machine.create({
            data: { id: machineId, accountId: owner.id, metadata: '{}', kind: 'persistent', active: true, lastActiveAt: new Date() },
        });
        const session = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}', seq: 2 },
        });
        await db.accessKey.create({
            data: { accountId: owner.id, machineId, sessionId: session.id, data: 'encrypted' },
        });
        await setAccountSessionFollow({
            accountId: owner.id,
            sessionId: session.id,
            preferences: { policy: { preset: 'everything' } },
            authentication: createPresentUserSessionAccessAuthentication(),
        });
        await db.accountPushToken.create({
            data: { accountId: owner.id, token: `ExponentPushToken[${owner.id}]` },
        });
        const presence = createSessionPublisherPresence();
        const binding = { accountId: owner.id, sessionId: session.id, machineId };
        const registration = await presence.registerPublisher({
            socket: {},
            binding,
            completeActivitySnapshot: { state: 'unknown', activeCount: 0 },
        });
        expect(registration.status).toBe('registered');
        if (registration.status !== 'registered') throw new Error('expected publisher registration');
        const publisherAuthority = { ...binding, committedFence: registration.committedFence };

        const inTxSpy = vi.spyOn(inTxModule, 'inTx');
        await submitSessionActivityRemoteAlerts({
            sessionId: session.id,
            event: 'ready',
            committedMessage: { domain: 'session_transcript', seq: 2 },
            runtimeComposition: {
                publisherAuthority,
                ownerActivityDelivery: 'rich_sender',
                ownerActivityDeliveryWasReported: true,
            },
        });

        // Before optimization: resolveRichOwnerSenderResponsibility called write-mode inTx(...) (1 write TX).
        // After optimization: pure read uses inReadSnapshot(...) (0 write transactions).
        expect(inTxSpy).toHaveBeenCalledTimes(0);
    });
});
