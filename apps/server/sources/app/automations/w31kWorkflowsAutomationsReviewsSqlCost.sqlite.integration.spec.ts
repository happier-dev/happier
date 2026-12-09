import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as privacyKit from 'privacy-kit';

import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    AutomationTriggerIdSchema,
    encodePlainArtifactStoredContent,
    normalizePluginReleaseFactsV1,
    sealAutomationTriggerDefinitionStoredEnvelopeV1,
} from '@happier-dev/protocol';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { createDeploymentEnvironmentV1 } from '@happier-dev/deployments/testing/v1';

import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { createDeploymentEnvironmentInTx } from '@/app/deployments/deploymentEnvironmentService';
import { createAutomation } from '@/app/automations/automationCrudService';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';

import {
    matchesScopedAutomationConversationTriggerTx,
    verifyAutomationConversationTargetV1,
} from './automationConversationTargetVerificationService';
import { disableDeploymentEnvironmentAutomationsInTx } from './automationDeploymentEnvironment';
import { applyAutomationEnabledTransitionTx } from './automationEnabledTransition';

type CapturedRequest = Readonly<{
    model?: string;
    action: string;
    args: unknown;
}>;

async function capturePrismaRequests<T>(run: () => Promise<T>): Promise<Readonly<{ result: T; requests: readonly CapturedRequest[] }>> {
    const requests: CapturedRequest[] = [];
    const stop = observeSqliteRequests({
        before: (req) => {
            requests.push({ model: req.model, action: req.action, args: req.args });
        },
    });
    try {
        const result = await run();
        return { result, requests };
    } finally {
        stop();
    }
}

function readSelect(args: unknown): Record<string, unknown> | undefined {
    if (args && typeof args === 'object' && 'select' in args) {
        const sel = (args as { select?: unknown }).select;
        if (sel && typeof sel === 'object') return sel as Record<string, unknown>;
    }
    return undefined;
}

const SERVER_ID = `srv_${'k'.repeat(32)}`;
const PLUGIN_ID = 'happier.channels';
const PLUGIN_VERSION = '1.0.0';

const releaseFacts = normalizePluginReleaseFactsV1({
    ref: { pluginId: PLUGIN_ID, version: PLUGIN_VERSION },
    archiveDigestSha256: `sha256:${'b'.repeat(64)}`,
    normalizedManifest: {
        schemaVersion: 2,
        id: PLUGIN_ID,
        version: PLUGIN_VERSION,
        displayName: 'W31K Channels Fixture',
        engines: { happier: '^1.0.0' },
        runtime: { apiVersion: 1 },
        entrypoints: { daemon: './dist/index.js' },
        contributes: { actions: [], events: [], webhooks: [] },
    },
    collectionContracts: [],
    uiSlots: [],
    packageAssetArchive: {
        archiveDigestSha256: `sha256:${'d'.repeat(64)}`,
        resources: [],
    },
});

const publishedMachine = {
    metadata: encodePlainMachineStoredContent({
        host: 'W31K-Box',
        platform: 'linux',
        happyCliVersion: 'test',
        homeDir: '/home/test',
        happyHomeDir: '/home/test/.happier',
    }),
    dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
};

describe('W31-K Workflows, Automations & Reviews SQL Cost Contracts (SQLite)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w31k-sqlcost-',
            initAuth: false,
            initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: SERVER_ID },
        });
    }, 180_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it('uses narrow scalar selects in verifyAutomationConversationTargetV1 and matchesScopedAutomationConversationTriggerTx without reading templateCiphertext or child joins', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const machineId = randomUUID();
        const installationId = randomUUID();
        const materializationId = randomUUID();
        await db.machine.create({
            data: { id: machineId, accountId: account.id, ...publishedMachine, installationId, active: true, pluginMaterializationRevision: 1n },
        });
        await db.accountPluginRelease.create({
            data: {
                accountId: account.id,
                pluginId: PLUGIN_ID,
                version: PLUGIN_VERSION,
                archiveDigestSha256: releaseFacts.archiveDigestSha256,
                normalizedManifest: releaseFacts.normalizedManifest,
                collectionContracts: releaseFacts.collectionContracts,
                uiSlots: releaseFacts.uiSlots,
                packageAssetArchive: releaseFacts.packageAssetArchive,
            },
        });
        await db.pluginMachineMaterialization.create({
            data: {
                accountId: account.id,
                serverIdentityId: SERVER_ID,
                machineId,
                materializationId,
                pluginId: PLUGIN_ID,
                version: PLUGIN_VERSION,
                sourceClass: 'registryPackage',
                portableRelease: true,
                archiveDigestSha256: releaseFacts.archiveDigestSha256,
                uiArtifacts: [],
                enabled: true,
                trustState: 'trusted',
                observedAt: new Date(),
            },
        });
        const session = await db.session.create({
            data: { id: randomUUID(), accountId: account.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        });
        const automationId = randomUUID();
        const triggerId = AutomationTriggerIdSchema.parse(`trg_${randomUUID().replace(/-/g, '')}`);
        const envelope = sealAutomationTriggerDefinitionStoredEnvelopeV1({
            mode: 'plain',
            binding: { v: 1, automationId, triggerId, triggerRevision: 1, triggerKind: 'prComment' },
            definition: {
                kind: 'prComment',
                pullRequest: {
                    repository: 'owner/repo',
                    number: 42,
                },
            },
        });
        await db.automation.create({
            data: {
                id: automationId,
                accountId: account.id,
                name: 'Scoped PR Bot',
                enabled: true,
                targetType: 'existing_session',
                scopeSessionId: session.id,
                templateCiphertext: 'x'.repeat(16_384),
                templateVersion: 1,
                triggers: {
                    create: [{
                        id: triggerId,
                        kind: 'prComment',
                        enabled: true,
                        revision: 1,
                        sourceSessionId: session.id,
                        definitionEnvelope: JSON.stringify(envelope),
                    }],
                },
                assignments: { create: [{ machineId, enabled: true, priority: 10 }] },
            },
        });

        const { result: verified, requests } = await capturePrismaRequests(() => verifyAutomationConversationTargetV1({
            accountId: account.id,
            caller: {
                pluginId: PLUGIN_ID,
                machineId,
                machineInstallationId: installationId,
                materializationId,
                sourceCustody: { kind: 'bundled_first_party', packagedRuntime: { kind: 'cli_version_root', versionRootId: 'w31k' } },
            },
            input: {
                automationId,
                resultDelivery: 'finalResult',
                scopedTrigger: {
                    triggerId,
                    triggerKind: 'prComment',
                    triggerRevision: 1,
                    sessionId: session.id,
                },
            },
        }));
        expect(verified).toEqual({ kind: 'verified' });

        const automationReads = requests.filter(r => r.model === 'Automation' && r.action.startsWith('find'));
        expect(automationReads).toHaveLength(1);
        const autoSelect = readSelect(automationReads[0]!.args);
        expect(autoSelect).toBeDefined();
        expect(autoSelect?.templateCiphertext).toBeUndefined();
        expect(autoSelect?.triggers).toBeUndefined();
        expect(autoSelect?.assignments).toBeUndefined();

        const triggerReads = requests.filter(r => r.model === 'AutomationTrigger' && r.action.startsWith('find'));
        expect(triggerReads).toHaveLength(1);
        const triggerSelect = readSelect(triggerReads[0]!.args);
        expect(triggerSelect).toBeDefined();
        expect(triggerSelect?.actionIdsJson).toBeUndefined();
        expect(triggerSelect?.scheduleExpr).toBeUndefined();

        // Direct scoped trigger helper also remains narrow.
        const direct = await capturePrismaRequests(() => inReadSnapshot(tx => matchesScopedAutomationConversationTriggerTx({
            tx,
            accountId: account.id,
            automationId,
            scopeSessionId: session.id,
            scopedTrigger: { triggerId, triggerKind: 'prComment', triggerRevision: 1, sessionId: session.id },
            requireEnabled: true,
            matchPullRequest: false,
        })));
        expect(direct.result).toBe(true);
        const directTriggerRead = direct.requests.find(r => r.model === 'AutomationTrigger' && r.action.startsWith('find'));
        expect(readSelect(directTriggerRead?.args)).toEqual({
            kind: true,
            revision: true,
            sourceSessionId: true,
            definitionEnvelope: true,
        });
    });

    it('batches disableDeploymentEnvironmentAutomationsInTx across N automations without reading templateCiphertext or repeating N× per-job loads/updates', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId: SERVER_ID, requestKey: randomUUID(), name: 'W31K Env Source', audience: [],
        }));
        if (!source.ok) throw new Error(source.error);
        const machine = await db.machine.create({
            data: { id: randomUUID(), accountId: owner.id, ...publishedMachine, installationId: randomUUID(), active: true },
        });
        const envContent = createDeploymentEnvironmentV1().content;
        if (envContent.t !== 'plain') throw new Error('Expected plain environment fixture');
        const artifact = await createArtifact({
            actorUserId: owner.id,
            artifactId: randomUUID(),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'W31K Env' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(envContent.v) })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        });
        if (!artifact.ok) throw new Error(artifact.error);
        const environment = await inTx(tx => createDeploymentEnvironmentInTx(tx, owner.id, {
            serverId: SERVER_ID,
            projectSourceId: source.source.id,
            requestKey: randomUUID(),
            protection: 'nonProduction',
            purpose: 'standard',
            deployerMode: 'managers',
            controllerMachineId: machine.id,
            contentArtifactId: artifact.artifact.id,
            contentHeaderVersion: 1,
            contentBodyVersion: 1,
        }));
        if (!environment.ok) throw new Error(environment.error);

        const recipe = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/workspace/w31k', prompt: 'Deploy' });
        const automationCount = 8;
        const automationIds: string[] = [];
        for (let i = 0; i < automationCount; i += 1) {
            const created = await createAutomation({
                accountId: owner.id,
                input: {
                    automationId: randomUUID(),
                    name: `Env Job ${i}`,
                    enabled: true,
                    triggers: [],
                    assignments: [{ machineId: machine.id }],
                    executionRecipe: {
                        ...recipe,
                        deploymentEnvironment: {
                            serverId: SERVER_ID,
                            projectSourceId: source.source.id,
                            environmentId: environment.environmentId,
                        },
                    },
                },
            });
            automationIds.push(created.id);
        }

        const { requests } = await capturePrismaRequests(() => inTx(tx =>
            disableDeploymentEnvironmentAutomationsInTx(tx, environment.environmentId),
        ));

        const remainingEnabled = await db.automation.count({
            where: { id: { in: automationIds }, enabled: true },
        });
        expect(remainingEnabled).toBe(0);

        const automationReads = requests.filter(r => r.model === 'Automation' && r.action.startsWith('find'));
        const automationUpdates = requests.filter(r => r.model === 'Automation' && r.action.startsWith('update'));
        const triggerUpdates = requests.filter(r => r.model === 'AutomationTrigger' && r.action.startsWith('update'));

        // Selection query must not read templateCiphertext when observationOnly is false.
        expect(readSelect(automationReads[0]?.args)?.templateCiphertext).toBeUndefined();
        // Batched disable: <= 3 Automation reads (selection + publication scope + 1 batch load), 1 Automation UPDATE, 0 AutomationTrigger UPDATEs!
        expect(automationReads.length).toBeLessThanOrEqual(3);
        expect(automationUpdates.length).toBe(1);
        expect(triggerUpdates.length).toBe(0);
    });

    it('skips wasted AutomationTrigger UPDATEs in applyAutomationEnabledTransitionTx when no matching triggers exist', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const automationId = randomUUID();
        await db.automation.create({
            data: {
                id: automationId,
                accountId: owner.id,
                name: 'Manual Only',
                enabled: true,
                targetType: 'new_session',
                templateCiphertext: '{}',
                templateVersion: 1,
            },
        });

        const { requests } = await capturePrismaRequests(() => inTx(async tx => {
            await applyAutomationEnabledTransitionTx({
                tx,
                accountId: owner.id,
                existing: { id: automationId, enabled: true, triggers: [] },
                enabled: false,
                now: new Date(),
            });
            await applyAutomationEnabledTransitionTx({
                tx,
                accountId: owner.id,
                existing: { id: automationId, enabled: false, triggers: [] },
                enabled: true,
                now: new Date(),
            });
        }));

        const triggerUpdates = requests.filter(r => r.model === 'AutomationTrigger' && r.action.startsWith('update'));
        expect(triggerUpdates.length).toBe(0);
    });
});
