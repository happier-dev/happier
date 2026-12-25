import { randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { describe, expect, it, vi } from 'vitest';
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { admitAutomationRunTx } from '@/app/automations/automationRunAdmissionService';
import { emitHostedPresetWake } from '@/app/automations/automationScheduleWake';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { startHostedPresetWorker, type HostedPresetSandboxProvisioner } from './hostedPresetWorker';

const homeId = `srv_${'d'.repeat(32)}`;
const retentionMs = 30 * 24 * 60 * 60 * 1_000;

describe('hostedPresetWorker standalone all / no-Redis idle cost contract', () => {
    it('performs 0 post-start idle DB reads, wakes immediately on local enqueue, and fires scheduled lifecycle recovery at its deadline', async () => {
        const harness = await createLightSqliteHarness({
            tempDirPrefix: 'hosted-preset-standalone-idle-',
            initAuth: true,
            initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId },
        });
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const presetId = randomUUID();
        const app = createAuthenticatedTestApp();
        machinesRoutes(app);
        await app.ready();
        try {
            const saved = await app.inject({
                method: 'POST',
                url: '/v1/machines/presets/create',
                headers: { 'x-test-user-id': account.id },
                payload: {
                    homeId,
                    id: presetId,
                    owner: { kind: 'account', accountId: account.id },
                    contentEncryptionMode: 'plain',
                    retention: { kind: 'unused', afterMs: retentionMs, effect: 'delete' },
                    wakeOnAcceptedMessage: true,
                    content: {
                        t: 'plain',
                        v: {
                            v: 1,
                            name: 'Hosted Sandbox',
                            hostedProviderSecretRef: { resourceId: randomUUID(), resourceRevision: 1 }, launch: {
                                provider: { pluginId: 'happier.machine.hosted', localId: 'sandbox' },
                                schemaVersion: 1,
                                name: 'Hosted Sandbox',
                                choices: {},
                            },
                        },
                    },
                    recipients: [],
                },
            });
            expect(saved.statusCode, saved.body).toBe(200);
        } finally {
            await app.close();
        }
        const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
            v: 2,
            templateVersion: 2,
            triggerEvidence: null,
            workflow: {
                t: 'plain',
                v: {
                    workspace: { directory: '/repo' },
                    executionTarget: { kind: 'session' },
                    inlineDefinition: {
                        version: 1,
                        blocks: [{
                            kind: 'action',
                            id: 'notice',
                            actionId: 'notifications.notify_me',
                            input: { message: { kind: 'literal', value: 'Run' } },
                        }],
                    },
                },
            },
            presetTarget: { homeId, presetId },
        });
        if (recipe.kind !== 'available') throw new Error('Recipe serialization failed');
        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: 'Standalone Idle Hosted Run',
                enabled: true,
                templateVersion: 2,
                templateCiphertext: recipe.serialized,
            },
        });

        const sandboxKeys = tweetnacl.sign.keyPair();
        const provisionSandbox = vi.fn<HostedPresetSandboxProvisioner>(async () => ({
            nativeResource: { vmId: randomUUID() },
            installationPublicKey: sandboxKeys.publicKey,
        }));
        const errors: unknown[] = [];
        const dbReads: string[] = [];

        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
        const worker = startHostedPresetWorker({
            serverRole: 'all',
            redisEnabled: false,
            fallbackPollMs: 5_000,
            provisionSandbox,
            onError: error => { errors.push(error); },
        });
        const stopObserving = observeSqliteRequests({
            before: ({ model, action }) => {
                if (action === 'findMany' || action === 'findFirst' || action === 'findUnique' || action === 'count') {
                    dbReads.push(`${model}.${action}`);
                }
            },
        });

        try {
            // 1. Settle startup recovery scan, then verify 0 post-start idle DB reads across 60s (12x fallbackPollMs).
            await worker.settled();
            dbReads.length = 0;

            await vi.advanceTimersByTimeAsync(60_000);
            await worker.settled();
            expect(dbReads).toEqual([]);
            expect(errors).toEqual([]);

            // 2. Enqueue hosted work in-process; local wake must process it immediately without waiting for any timer.
            const now = new Date();
            const admitted = await inTx(tx => admitAutomationRunTx({
                tx,
                accountId: account.id,
                automationId: automation.id,
                cause: { kind: 'manual', invokedAt: now.getTime() },
                manualIdempotencyKey: randomUUID(),
                triggerEvidenceEnvelope: null,
                now,
            }));
            expect(admitted.kind).toBe('admitted');
            await worker.settled();
            expect(provisionSandbox).toHaveBeenCalledTimes(1);

            const enrolled = await db.machine.findFirstOrThrow({ where: { accountId: account.id } });

            // 3. Report a deadline beyond the native timer range without introducing idle sweeps.
            await db.machine.update({
                where: { id: enrolled.id },
                data: {
                    active: true,
                    lastActiveAt: new Date(Date.now()),
                    managedActivityKind: 'idle',
                    managedActivityIdleSince: new Date(Date.now()),
                },
            });
            emitHostedPresetWake({ kind: 'machine', machineId: enrolled.id });
            await worker.settled();
            dbReads.length = 0;

            await vi.advanceTimersByTimeAsync(2);
            await worker.settled();
            expect(dbReads).toEqual([]);

            await vi.advanceTimersByTimeAsync(retentionMs - 3);
            await worker.settled();
            expect(dbReads).toEqual([]);

            // At the persisted deadline, the lifecycle sweep fires.
            await vi.advanceTimersByTimeAsync(1);
            await worker.settled();
            expect(dbReads.filter(entry => entry === 'ManagedMachine.findMany').length).toBeGreaterThanOrEqual(1);
        } finally {
            stopObserving();
            await worker.stop();
            vi.useRealTimers();
            await harness.close();
        }
    }, 60_000);
});
