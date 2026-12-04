import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { admitAutomationRunTx } from '@/app/automations/automationRunAdmissionService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { restoreEnv, snapshotEnv } from '@/testkit/env';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { startHostedPresetWorker } from './hostedPresetWorker';

const homeId = `srv_${'b'.repeat(32)}`;
const initialEnv = snapshotEnv();
let harness: LightSqliteHarness | undefined;

beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'hosted-preset-worker-', initAuth: true,
        initEncrypt: true, env: { HAPPIER_SERVER_IDENTITY_ID: homeId } });
}, 120_000);
afterAll(async () => {
    try { await harness?.close(); } finally { restoreEnv(initialEnv); }
});

it('wakes on committed Home-owned Run admission and binds one fresh sandbox', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const presetId = randomUUID();
    const app = createAuthenticatedTestApp();
    machinesRoutes(app);
    await app.ready();
    try {
        const saved = await app.inject({ method: 'POST', url: '/v1/machines/presets/create',
            headers: { 'x-test-user-id': account.id }, payload: {
                homeId, id: presetId, owner: { kind: 'account', accountId: account.id },
                contentEncryptionMode: 'plain', retention: { kind: 'unused', afterMs: 60_000, effect: 'delete' },
                wakeOnAcceptedMessage: true, content: { t: 'plain', v: { v: 1, name: 'Hosted Sandbox',
                    launch: { provider: { pluginId: 'happier.machine.hosted', localId: 'sandbox' },
                        schemaVersion: 1, name: 'Hosted Sandbox', choices: {} } } }, recipients: [],
            } });
        expect(saved.statusCode, saved.body).toBe(200);
    } finally { await app.close(); }
    const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
        v: 2, templateVersion: 2, triggerEvidence: null,
        workflow: { t: 'plain', v: { workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
            inlineDefinition: { version: 1, blocks: [{ kind: 'action', id: 'notice',
                actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'Run' } } }] } } },
        presetTarget: { homeId, presetId },
    });
    if (recipe.kind !== 'available') throw new Error('Recipe serialization failed');
    const automation = await db.automation.create({ data: { accountId: account.id, name: 'Hosted Run',
        enabled: true, templateVersion: 2, templateCiphertext: recipe.serialized } });
    expect(await db.machine.count()).toBe(0);
    const provisionSandbox = vi.fn(async () => ({ nativeResource: { vmId: randomUUID() },
        installationPublicKey: tweetnacl.sign.keyPair().publicKey }));
    const worker = startHostedPresetWorker({ redisEnabled: false, provisionSandbox });
    try {
        await worker.settled();
        const now = new Date();
        const admitted = await inTx(tx => admitAutomationRunTx({ tx, accountId: account.id,
            automationId: automation.id, cause: { kind: 'manual', invokedAt: now.getTime() },
            manualIdempotencyKey: randomUUID(), triggerEvidenceEnvelope: null, now,
            recipeFeaturePolicy: { workflowsEnabled: true } }));
        expect(admitted.kind).toBe('admitted');
        if (admitted.kind !== 'admitted') throw new Error('Run admission failed');
        await vi.waitFor(async () => {
            const run = await db.automationRun.findUniqueOrThrow({ where: { id: admitted.run.id },
                include: { assignments: true } });
            expect(run.managedCreationId).toBeTruthy();
            expect(run.assignments).toHaveLength(1);
            expect(await db.machine.count()).toBe(1);
        });
        worker.wake();
        worker.wake();
        await worker.settled();
        expect(provisionSandbox).toHaveBeenCalledTimes(1);
    } finally { await worker.stop(); }
});
