import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { SavedSecretResourceStoredContentV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import type { MachineSetupV1 } from '@happier-dev/protocol/machines/managed/machineSetupV1';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { admitAutomationRunTx } from '@/app/automations/automationRunAdmissionService';
import { encodeSensitiveContentForAtRestStorage } from '@/app/encryption/sensitiveContentAtRestStorage';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { hostedServerProviders, type HostedServerProviderName } from './hostedServerProviderWeb.testkit';

/** A plain Account with its own provider key, a preset with "Allow cloud runs" on, and an Automation on that preset. */
export async function createCloudRunPreset(homeId: string, name: HostedServerProviderName, options: Readonly<{
    token: string; retention: Readonly<{ kind: 'until-delete' }> | Readonly<{ kind: 'unused'; afterMs: number; effect: 'stop' | 'delete' }>;
    setup?: MachineSetupV1;
    accountId?: string;
}>) {
    const account = options.accountId ? await db.account.findUniqueOrThrow({ where: { id: options.accountId } })
        : await db.account.create({ data: { encryptionMode: 'plain' } });
    const resourceId = randomUUID();
    const presetId = randomUUID();
    await db.savedSecretResource.create({ data: {
        id: resourceId, ownerAccountId: account.id, displayName: name, kind: 'token', revision: 1,
        encryptionMode: 'plain', storedContent: encodeSensitiveContentForAtRestStorage({
            contentMode: 'plain', keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'],
            contentSchema: SavedSecretResourceStoredContentV1Schema,
            content: { t: 'plain', v: { v: 1, name, kind: 'token', value: options.token,
                hostedWorkerConsents: [{ service: 'always_on', purpose: 'cloud_machine_wake' }] } },
        }),
    } });
    const app = createAuthenticatedTestApp();
    machinesRoutes(app);
    await app.ready();
    try {
        const saved = await app.inject({ method: 'POST', url: '/v1/machines/presets/create',
            headers: { 'x-test-user-id': account.id }, payload: {
                homeId, id: presetId, owner: { kind: 'account', accountId: account.id },
                contentEncryptionMode: 'plain', retention: options.retention, wakeOnAcceptedMessage: true,
                content: { t: 'plain', v: { v: 1, name: 'Cloud server', hostedProviderSecretRef: { resourceId, resourceRevision: 1 },
                    ...(options.setup ? { setup: options.setup } : {}),
                    launch: { provider: hostedServerProviders[name].provider, schemaVersion: 1, name: 'Cloud server',
                        choices: hostedServerProviders[name].choices } } }, recipients: [],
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
    const automation = await db.automation.create({ data: { accountId: account.id, name: 'Cloud Run',
        enabled: true, templateVersion: 2, templateCiphertext: recipe.serialized } });
    const admitRun = async () => {
        const now = new Date();
        const admitted = await inTx(tx => admitAutomationRunTx({ tx, accountId: account.id, automationId: automation.id,
            cause: { kind: 'manual', invokedAt: now.getTime() }, manualIdempotencyKey: randomUUID(), triggerEvidenceEnvelope: null, now }));
        if (admitted.kind !== 'admitted') throw new Error('Run admission failed');
        return admitted.run;
    };
    return { account, presetId, admitRun };
}
