import { createHash, randomUUID } from 'node:crypto';
import nacl from 'tweetnacl';
import * as privacyKit from 'privacy-kit';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
    encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER,
} from '@happier-dev/protocol';
import type { ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { encodeEnvironmentMachineSecretGrantEnvelope, machineSecretGrantSubjectKey, type MachineSecretGrantV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { DeploymentEnvironmentContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';

import { prepareDeploymentTeardownDomainsInTx } from './deploymentDomainService';
import { loadDeploymentEnvironmentInTx, mayManageDeploymentTargetLinkGrantsForArtifactsInTx } from './deploymentEnvironmentService';
import { settleDeploymentsOnControllerOffline } from './deploymentService';
import {
    readEnvironmentMachineSecretGrantsInTx,
    setEnvironmentCopyRestoreSealInTx,
    syncEnvironmentSecretGrantsInTx,
} from './environmentSecretGrantRepository';

const serverId = `srv_${'9'.repeat(32)}`;
let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({
        tempDirPrefix: 'deployment-write-batch-cost-',
        initEncrypt: true,
        env: {
            HAPPIER_SERVER_IDENTITY_ID: serverId,
        },
    });
}, 600_000);

afterAll(async () => {
    await harness?.close();
});

type PrismaReq = { model?: string; action: string; args: unknown };

function createQueryObserver() {
    const requests: PrismaReq[] = [];
    const stop = observePrismaRequests(db, { before: request => { requests.push(request as PrismaReq); } });
    const countAction = (model: string, ...actions: string[]) =>
        requests.filter(r => r.model === model && actions.includes(r.action)).length;
    const countExecuteRaw = () =>
        requests.filter(r => r.action === 'executeRaw' || r.action === '$executeRaw' || r.action === '$executeRawUnsafe').length;
    return { requests, stop, countAction, countExecuteRaw };
}

async function createPlainArtifact(accountId: string, kind: string, body: unknown = {}) {
    const created = await createArtifact({
        actorUserId: accountId,
        artifactId: randomUUID(),
        header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Write batch cost test' })),
        body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: typeof body === 'string' ? body : JSON.stringify(body) })),
        dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
    });
    if (!created.ok) throw new Error(created.error);
    return created.artifact;
}

function makeEnvContent(name: string, composeDocument = '{"services":{"app":{"image":"app:1"}}}') {
    return DeploymentEnvironmentContentV1Schema.parse({
        name,
        retainPreviousDeployments: 1,
        bindings: [],
        definition: {
            kind: 'stored',
            contentRevision: 1,
            document: composeDocument,
            profiles: [],
            services: ['app'],
            composeDigest: `sha256:${createHash('sha256').update(composeDocument).digest('hex')}`,
        },
    });
}

async function createMachine(accountId: string) {
    const keys = nacl.box.keyPair();
    return db.machine.create({
        data: {
            id: randomUUID(),
            accountId,
            installationId: randomUUID(),
            installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
            metadata: encodePlainMachineStoredContent({
                host: 'WriteBatch',
                platform: 'linux',
                happyCliVersion: 'test',
                homeDir: '/home/test',
                happyHomeDir: '/home/test/.happier',
            }),
            dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
        },
    });
}

describe('Deployment server write batching query-cost contracts', () => {
    it('admits a set of Link grants with bounded Source reads and refuses a mixed-owner set', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const makeLink = async (accountId: string) => {
            const source = await inTx(tx => createProjectSourceInTx(tx, accountId, {
                serverId, requestKey: randomUUID(), name: 'Link grant Source', audience: [],
            }));
            if (!source.ok) throw new Error(source.error);
            const envArtifact = await createPlainArtifact(accountId, 'deployment-environment.v1', makeEnvContent('Link grant Env'));
            const linkArtifact = await createPlainArtifact(accountId, 'deployment-target-link.v1');
            const environment = await db.deploymentEnvironment.create({ data: {
                projectSourceId: source.source.id, createdByAccountId: accountId, protection: 'nonProduction',
                purpose: 'standard', deployerMode: 'managers', contentArtifactId: envArtifact.id,
                contentHeaderVersion: 1, contentBodyVersion: 1,
            } });
            await db.deploymentTargetLink.create({ data: {
                environmentId: environment.id, createdByAccountId: accountId, role: 'runtime', sourceKind: 'host',
                hostTargetId: 'own-server', targetKind: 'ownServer', state: 'configured', contentArtifactId: linkArtifact.id,
                contentHeaderVersion: 1, contentBodyVersion: 1,
            } });
            return linkArtifact.id;
        };
        const first = await makeLink(owner.id);
        const second = await makeLink(owner.id);
        const third = await makeLink(owner.id);
        const foreign = await makeLink(other.id);
        const admit = (artifactIds: readonly string[]) => inTx(tx => mayManageDeploymentTargetLinkGrantsForArtifactsInTx(tx, {
            actorAccountId: owner.id, artifactIds,
        }));
        const measure = async (artifactIds: readonly string[]) => {
            const obs = createQueryObserver();
            try {
                expect(await admit(artifactIds)).toBe(true);
                return {
                    environments: obs.countAction('DeploymentEnvironment', 'findUnique', 'findMany'),
                    sources: obs.countAction('ProjectSource', 'findUnique', 'findMany'),
                };
            } finally { obs.stop(); }
        };
        const single = await measure([first]);
        expect(await admit([first, foreign, third])).toBe(false);
        expect(await measure([first, second, third, first])).toEqual(single);
    });

    it('settleDeploymentsOnControllerOffline batches N receipt updates into 1 Deployment.updateMany (including mixed revisions)', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId,
            requestKey: randomUUID(),
            name: 'Offline Batch Source',
            audience: [],
        }));
        if (!source.ok) throw new Error(source.error);

        const controller = await createMachine(owner.id);
        const envArt = await createPlainArtifact(owner.id, 'deployment-environment.v1', makeEnvContent('Offline Batch Env'));
        const linkArt = await createPlainArtifact(owner.id, 'deployment-target-link.v1');
        const receiptArt = await createPlainArtifact(owner.id, 'deployment-receipt.v1');

        const startedAt = new Date('2026-12-02T11:00:00.000Z');
        const wentOfflineAt = new Date('2026-12-02T11:05:00.000Z');
        const receiptFixtures: Array<{ id: string; initialRevision: number }> = [];

        for (let i = 0; i < 4; i++) {
            const env = await db.deploymentEnvironment.create({
                data: {
                    projectSourceId: source.source.id,
                    createdByAccountId: owner.id,
                    controllerMachineId: controller.id,
                    protection: 'nonProduction',
                    purpose: 'standard',
                    deployerMode: 'managers',
                    contentArtifactId: envArt.id,
                    contentHeaderVersion: 1,
                    contentBodyVersion: 1,
                },
            });
            const link = await db.deploymentTargetLink.create({
                data: {
                    environmentId: env.id,
                    createdByAccountId: owner.id,
                    role: 'runtime',
                    sourceKind: 'host',
                    hostTargetId: 'own-server',
                    targetKind: 'ownServer',
                    state: 'configured',
                    contentArtifactId: linkArt.id,
                    contentHeaderVersion: 1,
                    contentBodyVersion: 1,
                },
            });
            const initialRevision = (i % 2) + 1; // mixed revisions: 1, 2, 1, 2
            const dep = await db.deployment.create({
                data: {
                    environmentId: env.id,
                    targetLinkId: link.id,
                    requestedByAccountId: owner.id,
                    requestKey: randomUUID(),
                    actionOperationId: randomUUID(),
                    operation: 'deploy',
                    state: 'running',
                    revision: initialRevision,
                    acceptedControllerMachineId: controller.id,
                    acceptedControllerInstallationId: controller.installationId,
                    requestedAt: startedAt,
                    startedAt,
                    contentArtifactId: receiptArt.id,
                    contentHeaderVersion: 1,
                    contentBodyVersion: 1,
                },
            });
            receiptFixtures.push({ id: dep.id, initialRevision });
        }

        const obs = createQueryObserver();
        try {
            await settleDeploymentsOnControllerOffline(controller.id, wentOfflineAt);
        } finally {
            obs.stop();
        }

        expect(obs.countAction('Deployment', 'updateMany')).toBe(1);
        expect(obs.countAction('Deployment', 'update', 'updateOne')).toBe(0);

        const settled = await db.deployment.findMany({
            where: { id: { in: receiptFixtures.map(r => r.id) } },
        });
        const settledById = new Map(settled.map(r => [r.id, r]));
        for (const fixture of receiptFixtures) {
            const row = settledById.get(fixture.id);
            expect(row).toBeDefined();
            expect(row!.state).toBe('outcome_unknown');
            expect(row!.revision).toBe(fixture.initialRevision + 1);
            expect(row!.settledAt?.getTime()).toBe(wentOfflineAt.getTime());
        }
    });

    it('syncEnvironmentSecretGrantsInTx and setEnvironmentCopyRestoreSealInTx batch N grant writes without per-row update/create loops', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId,
            requestKey: randomUUID(),
            name: 'Grant Batch Source',
            audience: [],
        }));
        if (!source.ok) throw new Error(source.error);

        const machine = await createMachine(owner.id);
        const envArt = await createPlainArtifact(owner.id, 'deployment-environment.v1', makeEnvContent('Grant Batch Env'));
        const env = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: source.source.id,
                createdByAccountId: owner.id,
                controllerMachineId: machine.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'managers',
                contentArtifactId: envArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });

        const resourceIds: string[] = [];
        for (let i = 0; i < 5; i++) {
            const resource = await db.savedSecretResource.create({
                data: {
                    id: randomUUID(),
                    ownerAccountId: owner.id,
                    displayName: `Secret ${i}`,
                    kind: 'opaque',
                    encryptionMode: 'plain',
                    revision: 1,
                    storedContent: '{}',
                },
            });
            resourceIds.push(resource.id);
        }

        const issuer = { homeId: serverId, accountId: owner.id };
        const encodeSeal = (ciphertext: string) => encodeEnvironmentMachineSecretGrantEnvelope({ issuer, ciphertext });
        const makeSecretGrant = (resourceId: string, ciphertext: string): MachineSecretGrantV1 => ({
            v: 1,
            kind: 'secret',
            environmentId: env.id,
            machineId: machine.id,
            installationId: machine.installationId!,
            resourceId,
            resourceRevision: 1,
            sealedContent: encodeSeal(ciphertext),
        });

        // Seed 4 grants (resources 0..3)
        const initialGrants = resourceIds.slice(0, 4).map((id, i) => makeSecretGrant(id, `sealed-v1-${i}`));
        await inTx(tx => syncEnvironmentSecretGrantsInTx(tx, { environmentId: env.id, issuer, grants: initialGrants }));

        // Update 3 grants (0..2), delete 1 (3), create 1 (4)
        const nextGrants = [
            makeSecretGrant(resourceIds[0]!, 'sealed-v2-0'),
            makeSecretGrant(resourceIds[1]!, 'sealed-v2-1'),
            makeSecretGrant(resourceIds[2]!, 'sealed-v2-2'),
            makeSecretGrant(resourceIds[4]!, 'sealed-v2-4'),
        ];

        const syncObs = createQueryObserver();
        try {
            const changed = await inTx(tx => syncEnvironmentSecretGrantsInTx(tx, {
                environmentId: env.id,
                issuer,
                grants: nextGrants,
            }));
            expect(changed).toBe(true);
        } finally {
            syncObs.stop();
        }

        expect(syncObs.countAction('MachineSecretGrant', 'update', 'updateOne')).toBe(0);
        expect(syncObs.countAction('MachineSecretGrant', 'deleteMany')).toBe(1);
        expect(syncObs.countAction('MachineSecretGrant', 'createMany')).toBe(1);

        const storedAfterSync = await inTx(tx => readEnvironmentMachineSecretGrantsInTx(tx, { environmentId: env.id }));
        const sealedByResourceId = new Map(
            storedAfterSync
                .filter((g): g is Extract<MachineSecretGrantV1, { kind: 'secret' }> => g.kind === 'secret')
                .map(g => [g.resourceId, g.sealedContent]),
        );
        expect(sealedByResourceId.size).toBe(4);
        expect(sealedByResourceId.get(resourceIds[0]!)).toBe(encodeSeal('sealed-v2-0'));
        expect(sealedByResourceId.get(resourceIds[1]!)).toBe(encodeSeal('sealed-v2-1'));
        expect(sealedByResourceId.get(resourceIds[2]!)).toBe(encodeSeal('sealed-v2-2'));
        expect(sealedByResourceId.has(resourceIds[3]!)).toBe(false);
        expect(sealedByResourceId.get(resourceIds[4]!)).toBe(encodeSeal('sealed-v2-4'));

        // Now test setEnvironmentCopyRestoreSealInTx for a new recipient machine with 5 required uses (1 already present, 4 missing)
        const recipient = await createMachine(owner.id);
        await db.machineSecretGrant.create({
            data: {
                subjectKey: createHash('sha256')
                    .update(machineSecretGrantSubjectKey({
                        v: 1,
                        kind: 'secret',
                        environmentId: env.id,
                        machineId: recipient.id,
                        installationId: recipient.installationId!,
                        resourceId: resourceIds[0]!,
                        resourceRevision: 1,
                    }))
                    .digest('hex'),
                kind: 'secret',
                environmentId: env.id,
                machineId: recipient.id,
                installationId: recipient.installationId!,
                resourceId: resourceIds[0]!,
                resourceRevision: 1,
                contentEnvelope: encodeSeal('preexisting-recipient-seal'),
            },
        });

        const requiredSecretUses = resourceIds.map(resourceId => ({
            machineId: recipient.id,
            installationId: recipient.installationId!,
            resourceId,
            resourceRevision: 1,
        }));
        const copyGrants: MachineSecretGrantV1[] = resourceIds.map((resourceId, i) => ({
            v: 1,
            kind: 'secret',
            environmentId: env.id,
            machineId: recipient.id,
            installationId: recipient.installationId!,
            resourceId,
            resourceRevision: 1,
            sealedContent: encodeSeal(`copy-seal-${i}`),
        }));

        const copyObs = createQueryObserver();
        try {
            const ok = await inTx(tx => setEnvironmentCopyRestoreSealInTx(tx, {
                environmentId: env.id,
                recipient: { machineId: recipient.id, installationId: recipient.installationId! },
                requiredSecretUses,
                issuer,
                grants: copyGrants,
            }));
            expect(ok).toBe(true);
        } finally {
            copyObs.stop();
        }

        expect(copyObs.countAction('MachineSecretGrant', 'create', 'createOne')).toBe(0);
        expect(copyObs.countAction('MachineSecretGrant', 'createMany')).toBe(1);

        const recipientGrants = await inTx(tx => readEnvironmentMachineSecretGrantsInTx(tx, {
            environmentId: env.id,
            machineId: recipient.id,
            installationId: recipient.installationId!,
        }));
        const recipientSealedByResource = new Map(
            recipientGrants
                .filter((g): g is Extract<MachineSecretGrantV1, { kind: 'secret' }> => g.kind === 'secret')
                .map(g => [g.resourceId, g.sealedContent]),
        );
        expect(recipientSealedByResource.size).toBe(5);
        // Existing seal must not be overwritten; missing 4 seals must be created
        expect(recipientSealedByResource.get(resourceIds[0]!)).toBe(encodeSeal('preexisting-recipient-seal'));
        expect(recipientSealedByResource.get(resourceIds[1]!)).toBe(encodeSeal('copy-seal-1'));
        expect(recipientSealedByResource.get(resourceIds[2]!)).toBe(encodeSeal('copy-seal-2'));
        expect(recipientSealedByResource.get(resourceIds[3]!)).toBe(encodeSeal('copy-seal-3'));
        expect(recipientSealedByResource.get(resourceIds[4]!)).toBe(encodeSeal('copy-seal-4'));
    });

    it('prepareDeploymentTeardownDomainsInTx batches D domain teardown updates (provider + native/tunnel) into 1 statement', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId,
            requestKey: randomUUID(),
            name: 'Domain Teardown Batch Source',
            audience: [],
        }));
        if (!source.ok) throw new Error(source.error);

        const controller = await createMachine(owner.id);
        const envArt = await createPlainArtifact(owner.id, 'deployment-environment.v1', makeEnvContent('Domain Teardown Env'));
        const linkArt = await createPlainArtifact(owner.id, 'deployment-target-link.v1');
        const env = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: source.source.id,
                createdByAccountId: owner.id,
                controllerMachineId: controller.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'managers',
                contentArtifactId: envArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });
        const link = await db.deploymentTargetLink.create({
            data: {
                environmentId: env.id,
                createdByAccountId: owner.id,
                role: 'runtime',
                sourceKind: 'host',
                hostTargetId: 'own-server',
                targetKind: 'ownServer',
                state: 'configured',
                contentArtifactId: linkArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });

        const controllerPubKeyB64 = Buffer.from(controller.installationMlDsa65PublicKey!).toString('base64url');
        const nativeDomainIds = ['dom-native-1', 'dom-native-2', 'dom-native-3'];
        const providerDomainIds = ['dom-provider-1', 'dom-provider-2'];

        for (const domainId of nativeDomainIds) {
            const domainArt = await createPlainArtifact(owner.id, 'deployment-domain.v1');
            await db.deploymentDomain.create({
                data: {
                    id: domainId,
                    environmentId: env.id,
                    targetLinkId: link.id,
                    state: 'active',
                    revision: 2,
                    contentArtifactId: domainArt.id,
                    contentHeaderVersion: 1,
                    contentBodyVersion: 1,
                    createdByAccountId: owner.id,
                    capturedPlacements: [
                        {
                            desired: true,
                            listener: 'privateOrigin',
                            dockerEngineId: 'engine-1',
                            installationPublicKey: controllerPubKeyB64,
                            content: { contentArtifactId: domainArt.id, contentHeaderVersion: 1, contentBodyVersion: 1 },
                            environmentContent: { contentArtifactId: envArt.id, contentHeaderVersion: 1, contentBodyVersion: 1 },
                            targetLinkContent: { contentArtifactId: linkArt.id, contentHeaderVersion: 1, contentBodyVersion: 1 },
                            placement: {
                                serverId,
                                accountId: owner.id,
                                environmentId: env.id,
                                targetLinkId: link.id,
                                domainId,
                                machineId: controller.id,
                                installationId: controller.installationId!,
                                nativeServer: 'private',
                                actionOperationId: randomUUID(),
                                requestId: randomUUID(),
                            },
                        },
                    ],
                },
            });
        }

        for (const domainId of providerDomainIds) {
            const domainArt = await createPlainArtifact(owner.id, 'deployment-domain.v1');
            await db.deploymentDomain.create({
                data: {
                    id: domainId,
                    environmentId: env.id,
                    targetLinkId: link.id,
                    state: 'active',
                    revision: 3,
                    contentArtifactId: domainArt.id,
                    contentHeaderVersion: 1,
                    contentBodyVersion: 1,
                    createdByAccountId: owner.id,
                    capturedPlacements: {
                        kind: 'provider',
                        installationPublicKey: controllerPubKeyB64,
                        requestEnvelopeDigest: 'a'.repeat(43),
                        content: { contentArtifactId: domainArt.id, contentHeaderVersion: 1, contentBodyVersion: 1 },
                        environmentContent: { contentArtifactId: envArt.id, contentHeaderVersion: 1, contentBodyVersion: 1 },
                        targetLinkContent: { contentArtifactId: linkArt.id, contentHeaderVersion: 1, contentBodyVersion: 1 },
                        placement: {
                            serverId,
                            accountId: owner.id,
                            environmentId: env.id,
                            targetLinkId: link.id,
                            domainId,
                            controller: { machineId: controller.id, installationId: controller.installationId! },
                            actionOperationId: randomUUID(),
                            requestId: randomUUID(),
                        },
                    },
                },
            });
        }

        const teardownActionOperationId = randomUUID();
        const binding: ExternalActionExecutionAuthorizationBindingV1 = {
            serverIdentityId: serverId,
            accountId: owner.id,
            custodianAccountId: owner.id,
            authentication: { kind: 'account', tokenEpoch: 0 },
            actionId: 'deployments.teardown',
            machineId: controller.id,
            installationId: controller.installationId!,
            environmentId: env.id,
            requestId: randomUUID(),
            requestEnvelopeDigest: 'b'.repeat(43),
            target: { kind: 'machine', machineId: controller.id },
        };

        const obs = createQueryObserver();
        try {
            const result = await inTx(async tx => {
                const loaded = await loadDeploymentEnvironmentInTx(tx, owner.id, serverId, env.id);
                if (!loaded.ok) throw new Error(loaded.error);
                return prepareDeploymentTeardownDomainsInTx(tx, owner.id, teardownActionOperationId, loaded, binding);
            });
            expect(result).toEqual({ ok: true });
        } finally {
            obs.stop();
        }

        // 0 per-row DeploymentDomain.update/updateOne statements; 1 batched SQL UPDATE for all 5 domains
        expect(obs.countAction('DeploymentDomain', 'update', 'updateOne')).toBe(0);
        expect(obs.countExecuteRaw()).toBe(1);

        const updatedDomains = await db.deploymentDomain.findMany({
            where: { environmentId: env.id },
            orderBy: { id: 'asc' },
        });
        expect(updatedDomains).toHaveLength(5);
        const byId = new Map(updatedDomains.map(row => [row.id, row]));

        for (const domainId of nativeDomainIds) {
            const row = byId.get(domainId)!;
            expect(row.state).toBe('removing');
            expect(row.revision).toBe(3);
            expect(row.updatedAt).toBeInstanceOf(Date);
            const placements = row.capturedPlacements as Array<Record<string, unknown>>;
            expect(Array.isArray(placements)).toBe(true);
            expect(placements).toHaveLength(1);
            expect(placements[0]!.desired).toBe(false);
            expect(placements[0]!.retireSharedTunnel).toBe(domainId === 'dom-native-3');
            expect(placements[0]!.placement).toMatchObject({
                accountId: owner.id,
                domainId,
                actionOperationId: teardownActionOperationId,
                requestId: binding.requestId,
            });
            expect(placements[0]!.execution).toMatchObject({
                controller: { machineId: controller.id, installationId: controller.installationId },
                requestEnvelopeDigest: binding.requestEnvelopeDigest,
                actionId: 'deployments.domains.remove',
            });
        }

        for (const domainId of providerDomainIds) {
            const row = byId.get(domainId)!;
            expect(row.state).toBe('removing');
            expect(row.revision).toBe(4);
            expect(row.updatedAt).toBeInstanceOf(Date);
            expect(row.capturedPlacements).toMatchObject({
                kind: 'provider',
                installationPublicKey: controllerPubKeyB64,
                requestEnvelopeDigest: binding.requestEnvelopeDigest,
                placement: {
                    accountId: owner.id,
                    domainId,
                    controller: { machineId: controller.id, installationId: controller.installationId },
                    actionOperationId: teardownActionOperationId,
                    requestId: binding.requestId,
                },
            });
        }
    });
});
