import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { randomUUID } from 'node:crypto';
import {
  ARTIFACT_PLAIN_DATA_KEY_MARKER,
  computeDeploymentTransitionRequestDigestV1,
  encodePlainArtifactStoredContent,
} from '@happier-dev/protocol';
import { REGISTRY_UPDATES_CHECK_ACTION_ID_V1 } from '@happier-dev/protocol/registries/registryActionIdsV1';
import { PROJECT_READINESS_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/projectReadinessActionIdsV1';
import {
    DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1,
    DEPLOYMENT_PREPARE_ACTION_ID_V1,
    DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { MACHINE_SETUP_APPLY_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { decodeBase64 } from 'privacy-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';

import { purgeRetiredAccountDeploymentGraphInTx } from './deploymentAccountPurge';
import { admitDeploymentTeardownEnvironmentRemovalInTx } from './deploymentDispositionService';
import { createDeploymentDomainInTx, transitionDeploymentDomainInTx } from './deploymentDomainService';
import { loadDeploymentEnvironmentInTx, setDeploymentEnvironmentBindingsInTx } from './deploymentEnvironmentService';
import { isDeploymentPreparationAuthorizedInTx, isDeploymentPreparationHttpPurposeInTx } from './deploymentPreparationAuthorization';
import { promoteDeploymentInTx } from './deploymentPromotionService';
import { prepareDeploymentAppMachineRevocationInTx } from './deploymentAppRevocation';
import { readDeploymentReadAuthorizationInTx, readRegistryAppUpdateAuthorizationInTx } from './deploymentReadAuthorization';
import { listDeploymentEnvironmentsInTx } from './deploymentReadService';
import { admitDeploymentNativeRootEnvironmentInTx } from './deploymentRootEnvironmentAdmission';
import { transitionDeploymentInTx } from './deploymentService';

const serverId = `srv_${'d'.repeat(32)}`;
let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({
        tempDirPrefix: 'deployment-wave2-query-cost-',
        initEncrypt: true,
        env: { HAPPIER_SERVER_IDENTITY_ID: serverId },
    });
}, 600_000);

afterAll(async () => {
    await harness?.close();
});

type PrismaReq = { model?: string; action: string; args: unknown };

async function withQueryCounter<T>(run: (tx: Tx, helpers: {
    requests: PrismaReq[];
    reset: () => void;
    countReads: (model: string) => number;
    countRaw: () => number;
}) => Promise<T>) {
    const requests: PrismaReq[] = [];
    const stop = observePrismaRequests(db, { before: request => { requests.push(request as PrismaReq); } });
    const reset = () => { requests.length = 0; };
    const readActions = new Set(['findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany', 'count', 'aggregate', 'groupBy']);
    const countReads = (model: string) => requests.filter(r => r.model === model && readActions.has(r.action)).length;
    const countRaw = () => requests.filter(r => r.action === '$queryRaw' || r.action === '$queryRawUnsafe').length;
    try {
        return await inTx(async tx => run(tx, { requests, reset, countReads, countRaw }));
    } finally {
        stop();
    }
}

async function createArtifact(accountId: string, kind: string, body: unknown = {}, opaque = false) {
    return db.artifact.create({
        data: {
            id: randomUUID(),
            accountId,
            kind: `v1:other:${kind}`,
            headerVersion: 1,
            bodyVersion: 1,
            header: decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Wave2 cost test' })),
            body: decodeBase64(encodePlainArtifactStoredContent(body)),
            dataEncryptionKey: opaque ? new Uint8Array(32) : decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        },
    });
}

const installationXWingPublicKey = () => new Uint8Array(1216).fill(53);

async function createMachine(accountId: string) {
    const keys = installationKeyPairFixture();
    const machine = await db.machine.create({
        data: {
            id: randomUUID(),
            accountId,
            metadata: '{}',
            installationId: randomUUID(),
            installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
            installationXWingPublicKey: installationXWingPublicKey(),
        },
    });
    return { machine, keys };
}

describe('O-DEPLOY Wave 2 server query-cost contracts (W2-S1..W2-S7)', () => {
    it('W2-S1: batches readRegistryAppUpdateAuthorizationInTx and Project Readiness without Promise.all-in-tx or machines overfetch', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { machine } = await createMachine(owner.id);
        const s1 = await inTx(tx => createProjectSourceInTx(tx, owner.id, { serverId, requestKey: randomUUID(), name: 'S1', audience: [] }));
        const s2 = await inTx(tx => createProjectSourceInTx(tx, owner.id, { serverId, requestKey: randomUUID(), name: 'S2', audience: [] }));
        if (!s1.ok || !s2.ok) throw new Error('source create failed');

        const envs: Array<{ id: string; revision: number; projectSourceId: string }> = [];
        for (let i = 0; i < 4; i++) {
            const envArt = await createArtifact(owner.id, 'deployment-environment.v1');
            const linkArt = await createArtifact(owner.id, 'deployment-target-link.v1');
            const projectSourceId = i < 3 ? s1.source.id : s2.source.id;
            const env = await db.deploymentEnvironment.create({
                data: {
                    projectSourceId,
                    createdByAccountId: owner.id,
                    controllerMachineId: machine.id,
                    protection: 'nonProduction',
                    purpose: 'standard',
                    deployerMode: 'members',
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
            await db.deploymentTargetLinkMachine.create({
                data: { targetLinkId: link.id, machineId: machine.id, installationId: machine.installationId!, position: 0, state: 'active' },
            });
            envs.push({ id: env.id, revision: env.revision, projectSourceId });
        }

        await withQueryCounter(async (tx, { reset, countReads }) => {
            const regRes = await readRegistryAppUpdateAuthorizationInTx(tx, {
                actionId: REGISTRY_UPDATES_CHECK_ACTION_ID_V1,
                accountId: owner.id,
                serverIdentityId: serverId,
                machineId: machine.id,
                installationId: machine.installationId!,
                target: { kind: 'machine', machineId: machine.id },
                registryAppUpdateAdmission: {
                    environments: envs.map(e => ({ environmentId: e.id, expectedRevision: e.revision })),
                },
            } as any);
            expect(regRes).not.toBeNull();
            expect(regRes?.environmentIds).toHaveLength(4);
            expect(countReads('DeploymentEnvironment')).toBeLessThanOrEqual(1);
            expect(countReads('ProjectSource')).toBeLessThanOrEqual(1);

            reset();
            const readinessEnvs = envs.filter(e => e.projectSourceId === s1.source.id);
            const readinessRes = await readDeploymentReadAuthorizationInTx(tx, {
                actionId: PROJECT_READINESS_ACTION_IDS_V1[0],
                accountId: owner.id,
                serverIdentityId: serverId,
                machineId: machine.id,
                installationId: machine.installationId!,
                target: { kind: 'machine', machineId: machine.id },
            } as any, {
                actionId: PROJECT_READINESS_ACTION_IDS_V1[0],
                projectId: s1.source.id,
                machineId: machine.id,
                environments: readinessEnvs.map(e => ({ environmentId: e.id, expectedRevision: e.revision })),
            } as any);
            expect(readinessRes).toMatchObject({ ok: true });
            expect(countReads('DeploymentEnvironment')).toBeLessThanOrEqual(1);
            expect(countReads('DeploymentTargetLink')).toBeLessThanOrEqual(1);
            expect(countReads('Artifact')).toBeLessThanOrEqual(1);
        });
    });

    it('W2-S2: deduplicates MachineSecretGrant reads inside setDeploymentEnvironmentBindingsInTx', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { machine } = await createMachine(owner.id);
        const s = await inTx(tx => createProjectSourceInTx(tx, owner.id, { serverId, requestKey: randomUUID(), name: 'S-W2S2', audience: [] }));
        if (!s.ok) throw new Error('source create failed');

        const envBody = {
            name: 'Staging',
            retainPreviousDeployments: 1,
            definition: {
                kind: 'stored',
                document: 'services:\n  app:\n    image: app:1\n',
                contentRevision: 1,
                composeDigest: `sha256:${'a'.repeat(64)}`,
                profiles: [],
                services: ['app'],
            },
            bindings: [],
        };
        const envArt = await createArtifact(owner.id, 'deployment-environment.v1', { body: JSON.stringify(envBody) });
        const env = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: s.source.id,
                createdByAccountId: owner.id,
                controllerMachineId: machine.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'members',
                contentArtifactId: envArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });

        await withQueryCounter(async (tx, { countReads }) => {
            const res = await setDeploymentEnvironmentBindingsInTx(tx, owner.id, {
                serverId,
                environmentId: env.id,
                expectedRevision: env.revision,
                contentArtifactId: envArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
                referencedSavedSecretRevisions: [],
                grants: [],
            });
            expect(res).toMatchObject({ ok: true });
            expect(countReads('MachineSecretGrant')).toBeLessThanOrEqual(1);
        });
    });

    it('W2-S3: collapses transitionDeploymentInTx lookups into 1 Deployment include query while preserving proof verification', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { machine, keys } = await createMachine(owner.id);
        const s = await inTx(tx => createProjectSourceInTx(tx, owner.id, { serverId, requestKey: randomUUID(), name: 'S-W2S3', audience: [] }));
        if (!s.ok) throw new Error('source create failed');

        const envArt = await createArtifact(owner.id, 'deployment-environment.v1');
        const linkArt = await createArtifact(owner.id, 'deployment-target-link.v1');
        const receiptArt = await createArtifact(owner.id, 'deployment-receipt.v1');
        const env = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: s.source.id,
                createdByAccountId: owner.id,
                controllerMachineId: machine.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'members',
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
        await db.deploymentEnvironment.update({ where: { id: env.id }, data: { runtimeTargetLinkId: link.id } });
        await db.deploymentTargetLinkMachine.create({
            data: { targetLinkId: link.id, machineId: machine.id, installationId: machine.installationId!, position: 0, state: 'active' },
        });
        const actionOperationId = randomUUID();
        const deployment = await db.deployment.create({
            data: {
                environmentId: env.id,
                targetLinkId: link.id,
                requestedByAccountId: owner.id,
                requestKey: randomUUID(),
                actionOperationId,
                operation: 'deploy',
                state: 'queued',
                acceptedControllerMachineId: machine.id,
                acceptedControllerInstallationId: machine.installationId!,
                contentArtifactId: receiptArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });

        const body = {
            kind: 'stage' as const,
            serverId,
            environmentId: env.id,
            deploymentId: deployment.id,
            actionOperationId,
            expectedRevision: deployment.revision,
            state: 'running' as const,
            machineId: machine.id,
            installationId: machine.installationId!,
        };
        const proof = signMachineInstallationProof({
            payload: {
                version: 1,
                machineId: machine.id,
                installationId: machine.installationId!,
                accountId: owner.id,
                deploymentTransition: {
                    serverId,
                    environmentId: env.id,
                    deploymentId: deployment.id,
                    actionOperationId,
                    expectedRevision: deployment.revision,
                    requestBodyDigest: computeDeploymentTransitionRequestDigestV1(body),
                },
            },
            privateKey: keys.secretKey,
        });

        await withQueryCounter(async (tx, { countReads }) => {
            const res = await transitionDeploymentInTx(tx, owner.id, { ...body, proof });
            expect(res).toMatchObject({ ok: true, deploymentId: deployment.id, state: 'running' });
            expect(countReads('Deployment')).toBeLessThanOrEqual(1);
            expect(countReads('DeploymentTargetLink')).toBe(0);
            expect(countReads('DeploymentEnvironment')).toBe(0);
            expect(countReads('ProjectSource')).toBe(0);
        });
    });

    it('W2-S4: batches teardown removal checks and derives account erasure blockers from preloaded rows', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { machine } = await createMachine(owner.id);
        const s = await inTx(tx => createProjectSourceInTx(tx, owner.id, { serverId, requestKey: randomUUID(), name: 'S-W2S4', audience: [] }));
        if (!s.ok) throw new Error('source create failed');

        const envArt = await createArtifact(owner.id, 'deployment-environment.v1');
        const env = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: s.source.id,
                createdByAccountId: owner.id,
                controllerMachineId: machine.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'members',
                contentArtifactId: envArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });

        const links: string[] = [];
        for (let i = 0; i < 4; i++) {
            const linkArt = await createArtifact(owner.id, 'deployment-target-link.v1');
            const link = await db.deploymentTargetLink.create({
                data: i === 0 ? {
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
                } : {
                    environmentId: env.id,
                    createdByAccountId: owner.id,
                    role: 'data',
                    sourceKind: 'plugin',
                    pluginId: 'happier.deploy.supabase',
                    contributionLocalId: 'database',
                    targetKind: 'postgres',
                    state: 'configured',
                    contentArtifactId: linkArt.id,
                    contentHeaderVersion: 1,
                    contentBodyVersion: 1,
                },
            });
            if (i === 0) {
                await db.deploymentTargetLinkMachine.create({
                    data: { targetLinkId: link.id, machineId: machine.id, installationId: machine.installationId!, position: 0, state: 'active' },
                });
            }
            links.push(link.id);
        }

        await withQueryCounter(async (tx, { requests, reset, countReads, countRaw }) => {
            const loaded = await loadDeploymentEnvironmentInTx(tx, owner.id, serverId, env.id);
            if (!loaded.ok) throw new Error('load failed');
            reset();
            const res = await admitDeploymentTeardownEnvironmentRemovalInTx(tx, { loaded, targetLinkId: links[0]! });
            expect(res).toEqual({ ok: true, transferredLinkIds: [] });
            // Batched via single $queryRaw (readLatestDeploymentTeardownsInTx), zero per-link Deployment findFirst queries
            expect(countReads('Deployment')).toBe(0);
            expect(countRaw()).toBeLessThanOrEqual(1);

            reset();
            const purge = await purgeRetiredAccountDeploymentGraphInTx(tx, { accountId: owner.id });
            expect(purge).toMatchObject({ status: 'ok' });
            // Only 1 top-level Deployment findFirst (zero per-link Deployment findFirst queries for 4 links; was 5)
            expect(requests.filter(r => r.model === 'Deployment' && r.action === 'findFirst')).toHaveLength(1);
            expect(countReads('Deployment')).toBeLessThanOrEqual(3);
        });
    });

    it('W2-S5: reuses installationPublicKeys in createDeploymentDomainInTx and collapses transitionDeploymentDomainInTx 3->1', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { machine } = await createMachine(owner.id);
        const s = await inTx(tx => createProjectSourceInTx(tx, owner.id, { serverId, requestKey: randomUUID(), name: 'S-W2S5', audience: [] }));
        if (!s.ok) throw new Error('source create failed');

        const envArt = await createArtifact(owner.id, 'deployment-environment.v1');
        const linkArt = await createArtifact(owner.id, 'deployment-target-link.v1');
        const domainArt = await createArtifact(owner.id, 'deployment-domain.v1');
        const env = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: s.source.id,
                createdByAccountId: owner.id,
                controllerMachineId: machine.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'members',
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
        await db.deploymentEnvironment.update({ where: { id: env.id }, data: { runtimeTargetLinkId: link.id } });
        await db.deploymentTargetLinkMachine.create({
            data: { targetLinkId: link.id, machineId: machine.id, installationId: machine.installationId!, position: 0, state: 'active' },
        });

        const domainId = randomUUID();
        await withQueryCounter(async (tx, { reset, countReads }) => {
            const created = await createDeploymentDomainInTx(tx, owner.id, {
                serverId,
                environmentId: env.id,
                targetLinkId: link.id,
                domainId,
                requestKey: randomUUID(),
                actionOperationId: randomUUID(),
                requestId: randomUUID(),
                expectedRevision: env.revision,
                expectedTargetLinkRevision: link.revision,
                contentArtifactId: domainArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
                placements: [{
                    machineId: machine.id,
                    installationId: machine.installationId!,
                    nativeServer: 'caddy',
                    listener: 'public',
                    dockerEngineId: 'eng-1',
                }],
            });
            expect(created).toMatchObject({ ok: true });
            // Machine queried in admitDeploymentMachinesInTx + machineAccess (2), NOT re-queried for installationPublicKeys (was 3)
            expect(countReads('Machine')).toBeLessThanOrEqual(2);

            reset();
            const transitionRes = await transitionDeploymentDomainInTx(tx, {
                serverId,
                environmentId: env.id,
                domainId,
                expectedDomainRevision: 999,
                observations: [],
            });
            expect(transitionRes).toMatchObject({ ok: false, error: 'deployment_conflict' });
            expect(countReads('DeploymentDomain')).toBeLessThanOrEqual(1);
            expect(countReads('DeploymentEnvironment')).toBe(0);
            expect(countReads('ProjectSource')).toBe(0);
        });
    });

    it('W2-S6: deduplicates ProjectSource admission on same-Source Promote and lazily checks copySealRecipient', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { machine: m1 } = await createMachine(owner.id);
        const { machine: m2 } = await createMachine(owner.id);
        const s = await inTx(tx => createProjectSourceInTx(tx, owner.id, { serverId, requestKey: randomUUID(), name: 'S-W2S6', audience: [] }));
        if (!s.ok) throw new Error('source create failed');

        const envArt1 = await createArtifact(owner.id, 'deployment-environment.v1');
        const envArt2 = await createArtifact(owner.id, 'deployment-environment.v1');
        const linkArt1 = await createArtifact(owner.id, 'deployment-target-link.v1');
        const linkArt2 = await createArtifact(owner.id, 'deployment-target-link.v1');
        const receiptArt1 = await createArtifact(owner.id, 'deployment-receipt.v1');

        const srcEnv = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: s.source.id,
                createdByAccountId: owner.id,
                controllerMachineId: m1.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'members',
                contentArtifactId: envArt1.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });
        const dstEnv = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: s.source.id,
                createdByAccountId: owner.id,
                controllerMachineId: m2.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'members',
                contentArtifactId: envArt2.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });
        const srcLink = await db.deploymentTargetLink.create({
            data: {
                environmentId: srcEnv.id,
                createdByAccountId: owner.id,
                role: 'runtime',
                sourceKind: 'host',
                hostTargetId: 'own-server',
                targetKind: 'ownServer',
                state: 'deployed',
                contentArtifactId: linkArt1.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });
        const dstLink = await db.deploymentTargetLink.create({
            data: {
                environmentId: dstEnv.id,
                createdByAccountId: owner.id,
                role: 'runtime',
                sourceKind: 'host',
                hostTargetId: 'own-server',
                targetKind: 'ownServer',
                state: 'configured',
                contentArtifactId: linkArt2.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });
        await db.deploymentEnvironment.update({ where: { id: srcEnv.id }, data: { runtimeTargetLinkId: srcLink.id } });
        await db.deploymentEnvironment.update({ where: { id: dstEnv.id }, data: { runtimeTargetLinkId: dstLink.id } });
        await db.deploymentTargetLinkMachine.create({
            data: { targetLinkId: srcLink.id, machineId: m1.id, installationId: m1.installationId!, position: 0, state: 'active' },
        });
        await db.deploymentTargetLinkMachine.create({
            data: { targetLinkId: dstLink.id, machineId: m2.id, installationId: m2.installationId!, position: 0, state: 'active' },
        });
        const srcReceipt = await db.deployment.create({
            data: {
                environmentId: srcEnv.id,
                targetLinkId: srcLink.id,
                requestedByAccountId: owner.id,
                requestKey: randomUUID(),
                actionOperationId: randomUUID(),
                operation: 'deploy',
                state: 'succeeded',
                acceptedControllerMachineId: m1.id,
                acceptedControllerInstallationId: m1.installationId!,
                contentArtifactId: receiptArt1.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });
        await db.deploymentTargetLink.update({ where: { id: srcLink.id }, data: { activeDeploymentId: srcReceipt.id } });
        const dstReceiptArt = await createArtifact(owner.id, 'deployment-receipt.v1');
        const dstReceipt = await db.deployment.create({
            data: {
                environmentId: dstEnv.id,
                targetLinkId: dstLink.id,
                requestedByAccountId: owner.id,
                requestKey: randomUUID(),
                actionOperationId: randomUUID(),
                operation: 'deploy',
                state: 'succeeded',
                acceptedControllerMachineId: m2.id,
                acceptedControllerInstallationId: m2.installationId!,
                contentArtifactId: dstReceiptArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });
        await db.deploymentTargetLink.update({ where: { id: dstLink.id }, data: { activeDeploymentId: dstReceipt.id, state: 'deployed' } });

        await withQueryCounter(async (tx, { requests, reset, countReads }) => {
            // 1. Same-Source Promote deduplicates ProjectSource admission (2x -> 1x)
            const promoteRes = await promoteDeploymentInTx(tx, owner.id, {
                serverId,
                environmentId: dstEnv.id,
                targetLinkId: dstLink.id,
                expectedRevision: dstEnv.revision,
                expectedTargetLinkRevision: dstLink.revision,
                requestKey: randomUUID(),
                actionOperationId: randomUUID(),
                sourceEnvironmentId: srcEnv.id,
                sourceDeploymentId: srcReceipt.id,
                artifact: 'image',
                contentArtifactId: receiptArt1.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
                destinationContent: {
                    contentArtifactId: receiptArt1.id,
                    contentHeaderVersion: 1,
                    contentBodyVersion: 1,
                },
            });
            expect(promoteRes).toBeDefined();
            // PostgreSQL reads a Source with everything that decides access to it in one statement.
            expect(countReads('ProjectSource') + requests.filter(r => JSON.stringify(r.args)?.includes('capture_sources')).length).toBe(1);

            // 2. Copy Restore root admission calls readDeploymentTargetAuthorizationInTx once for source + once for destination
            reset();
            const copyRestoreRes = await admitDeploymentNativeRootEnvironmentInTx(tx, {
                actionId: DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1,
                accountId: owner.id,
                serverIdentityId: serverId,
                machineId: m2.id,
                installationId: m2.installationId!,
            }, {
                kind: 'restore',
                mode: 'restore',
                actionId: DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1,
                environmentId: dstEnv.id,
                targetLinkId: dstLink.id,
                deploymentId: srcReceipt.id,
                expectedRevision: dstEnv.revision,
                machineId: m2.id,
                installationId: m2.installationId!,
                source: {
                    kind: 'repository',
                    snapshotId: 'snap-1',
                    origin: { environmentId: srcEnv.id, targetLinkId: srcLink.id },
                },
            } as any, undefined);
            expect(copyRestoreRes).toMatchObject({ ok: true });
            // Source read once (2 Deployment reads) + destination read once (2 Deployment reads) = 4 (was 6 before lazy callback)
            expect(countReads('Deployment')).toBeLessThanOrEqual(4);
        });
    });

    it('W2-S7: deduplicates prepare Source admission, batches setup envs, and uses single findFirst for catalogSource defaults', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { machine } = await createMachine(owner.id);
        const sources: string[] = [];
        for (let i = 0; i < 4; i++) {
            const s = await inTx(tx => createProjectSourceInTx(tx, owner.id, { serverId, requestKey: randomUUID(), name: `S-W2S7-${i}`, audience: [] }));
            if (!s.ok) throw new Error('source create failed');
            sources.push(s.source.id);
        }

        const setupDeployments: Array<{
            machineId: string;
            environment: { id: string; revision: number };
            target: { id: string; revision: number };
            candidate: { contentArtifactId: string; contentHeaderVersion: number; contentBodyVersion: number };
        }> = [];
        for (let i = 0; i < 4; i++) {
            const envArt = await createArtifact(owner.id, 'deployment-environment.v1');
            const linkArt = await createArtifact(owner.id, 'deployment-target-link.v1');
            const env = await db.deploymentEnvironment.create({
                data: {
                    projectSourceId: sources[i % 2]!,
                    createdByAccountId: owner.id,
                    controllerMachineId: machine.id,
                    protection: 'nonProduction',
                    purpose: 'standard',
                    deployerMode: 'members',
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
            await db.deploymentEnvironment.update({ where: { id: env.id }, data: { runtimeTargetLinkId: link.id } });
            await db.deploymentTargetLinkMachine.create({
                data: { targetLinkId: link.id, machineId: machine.id, installationId: machine.installationId!, position: 0, state: 'active' },
            });
            setupDeployments.push({
                machineId: machine.id,
                environment: { id: env.id, revision: env.revision },
                target: { id: link.id, revision: link.revision },
                candidate: { contentArtifactId: envArt.id, contentHeaderVersion: 1, contentBodyVersion: 1 },
            });
        }

        await withQueryCounter(async (tx, { reset, countReads }) => {
            // 1. Prepare/env: 2x -> 1x Source admission
            const prepOk = await isDeploymentPreparationAuthorizedInTx(tx, {
                actionId: DEPLOYMENT_PREPARE_ACTION_ID_V1,
                accountId: owner.id,
                serverIdentityId: serverId,
                machineId: machine.id,
                installationId: machine.installationId!,
                target: { kind: 'machine', machineId: machine.id },
            } as any, {
                operation: 'prepare',
                source: { id: sources[0]!, revision: 1 },
                environment: { id: setupDeployments[0]!.environment.id },
            } as any);
            expect(prepOk).toBe(true);
            expect(countReads('ProjectSource')).toBeLessThanOrEqual(1);

            // 2. Setup envs: ~4D -> batched
            reset();
            const setupOk = await isDeploymentPreparationAuthorizedInTx(tx, {
                actionId: MACHINE_SETUP_APPLY_ACTION_ID_V1,
                accountId: owner.id,
                serverIdentityId: serverId,
                machineId: machine.id,
                installationId: machine.installationId!,
                admittedMachineRole: 'manage',
                target: { kind: 'machine', machineId: machine.id },
            } as any, {
                operation: 'setup',
                machineTargets: [machine.id],
                deployments: setupDeployments,
            } as any);
            expect(setupOk).toBe(true);
            expect(countReads('DeploymentEnvironment')).toBeLessThanOrEqual(1);
            expect(countReads('ProjectSource')).toBeLessThanOrEqual(1);

            // 3. Setup artifact check: S -> 1 ProjectDeploymentDefaults query
            reset();
            const artId = setupDeployments[0]!.candidate.contentArtifactId;
            const httpOk = await isDeploymentPreparationHttpPurposeInTx(tx, {
                actionId: MACHINE_SETUP_APPLY_ACTION_ID_V1,
                accountId: owner.id,
                serverIdentityId: serverId,
                machineId: machine.id,
                installationId: machine.installationId!,
                target: { kind: 'machine', machineId: machine.id },
                deploymentPreparationAdmission: {
                    operation: 'setup',
                    machineTargets: [machine.id],
                    catalogSources: sources.map(id => ({ machineId: machine.id, source: { id } })),
                    deployments: setupDeployments,
                },
            } as any, MACHINE_SETUP_APPLY_ACTION_ID_V1, {
                method: 'GET',
                path: `/v1/artifacts/${encodeURIComponent(artId)}`,
                body: undefined,
            }, {}, () => true);
            expect(httpOk).toBe(true);
            expect(countReads('ProjectDeploymentDefaults')).toBeLessThanOrEqual(1);
        });
    });

    it('W2-S8: readDeploymentReadAuthorizationInTx reuses loaded DeploymentEnvironment without a duplicate query', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { machine } = await createMachine(owner.id);
        const src = await inTx(tx => createProjectSourceInTx(tx, owner.id, { serverId, requestKey: randomUUID(), name: 'S8', audience: [] }));
        if (!src.ok) throw new Error('source create failed');
        const envArt = await createArtifact(owner.id, 'deployment-environment.v1');
        const linkArt = await createArtifact(owner.id, 'deployment-target-link.v1');
        const env = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: src.source.id,
                createdByAccountId: owner.id,
                controllerMachineId: machine.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'members',
                contentArtifactId: envArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });
        const link = await db.deploymentTargetLink.create({
            data: {
                environmentId: env.id,
                createdByAccountId: owner.id,
                role: 'data',
                sourceKind: 'plugin',
                targetKind: 'provider',
                state: 'configured',
                pluginId: 'happier.deploy.neon',
                contributionLocalId: 'neon-db',
                contentArtifactId: linkArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });

        await withQueryCounter(async (tx, { reset, countReads }) => {
            reset();
            const auth = await readDeploymentReadAuthorizationInTx(tx, {
                actionId: 'action.invoke',
                accountId: owner.id,
                serverIdentityId: serverId,
                machineId: machine.id,
                installationId: machine.installationId!,
                target: { kind: 'machine', machineId: machine.id },
            } as any, {
                actionId: 'action.invoke',
                action: { pluginId: 'happier.database', localId: 'describe' },
                environmentId: env.id,
                targetLinkId: link.id,
                databaseTarget: {
                    kind: 'managed_deployment',
                    environment: { serverId, projectSourceId: src.source.id, environmentId: env.id },
                    targetLinkId: link.id,
                    contribution: { pluginId: 'happier.deploy.neon', contributionId: 'neon-db' },
                },
            } as any);
            expect(auth).toMatchObject({ ok: true });
            expect(countReads('DeploymentEnvironment')).toBe(1);
        });
    });

    it('W2-S9: listDeploymentEnvironmentsInTx defers heavy relation hydration until after admission filtering', async () => {
        const caller = await db.account.create({ data: { encryptionMode: 'plain' } });
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { machine: otherMachine } = await createMachine(other.id);
        const otherSrc = await inTx(tx => createProjectSourceInTx(tx, other.id, { serverId, requestKey: randomUUID(), name: 'OtherS9', audience: [] }));
        if (!otherSrc.ok) throw new Error('source create failed');
        for (let i = 0; i < 3; i++) {
            const envArt = await createArtifact(other.id, 'deployment-environment.v1');
            await db.deploymentEnvironment.create({
                data: {
                    projectSourceId: otherSrc.source.id,
                    createdByAccountId: other.id,
                    controllerMachineId: otherMachine.id,
                    protection: 'nonProduction',
                    purpose: 'standard',
                    deployerMode: 'members',
                    contentArtifactId: envArt.id,
                    contentHeaderVersion: 1,
                    contentBodyVersion: 1,
                },
            });
        }

        await withQueryCounter(async (tx, { requests, reset }) => {
            reset();
            const res = await listDeploymentEnvironmentsInTx(tx, caller.id, { serverId, limit: 2 });
            expect(res).toMatchObject({ ok: true, items: [], nextCursor: null });
            const envFinds = requests.filter(r => r.model === 'DeploymentEnvironment' && r.action === 'findMany');
            // Zero admitted rows => no relation-hydrating include query should run at all.
            const hydratedFinds = envFinds.filter(r => Boolean((r.args as { include?: unknown })?.include));
            expect(hydratedFinds).toHaveLength(0);
        });
    });

    it('W2-S10: prepareDeploymentAppMachineRevocationInTx batches automation assignment removal audience reads across App Machines', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { machine: controller } = await createMachine(owner.id);
        const src = await inTx(tx => createProjectSourceInTx(tx, owner.id, { serverId, requestKey: randomUUID(), name: 'S10', audience: [] }));
        if (!src.ok) throw new Error('source create failed');
        const envArt = await createArtifact(owner.id, 'deployment-environment.v1');
        const linkArt = await createArtifact(owner.id, 'deployment-target-link.v1');
        const depArt = await createArtifact(owner.id, 'deployment-receipt.v1');
        const env = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: src.source.id,
                createdByAccountId: owner.id,
                controllerMachineId: controller.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'members',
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
                state: 'deployed',
                contentArtifactId: linkArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });
        const dep = await db.deployment.create({
            data: {
                environmentId: env.id,
                targetLinkId: link.id,
                operation: 'deploy',
                state: 'succeeded',
                requestedByAccountId: owner.id,
                requestKey: randomUUID(),
                actionOperationId: randomUUID(),
                contentArtifactId: depArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });
        for (let i = 0; i < 3; i++) {
            await db.machine.create({
                data: {
                    id: randomUUID(),
                    accountId: owner.id,
                    metadata: '{}',
                    installationId: randomUUID(),
                    deploymentAppDeploymentId: dep.id,
                },
            });
        }

        await withQueryCounter(async (tx, { reset, countReads }) => {
            reset();
            await prepareDeploymentAppMachineRevocationInTx(tx, {
                environmentId: env.id,
                publicationAccountIds: [owner.id],
            });
            expect(countReads('Automation')).toBe(1);
            expect(countReads('AutomationRunAssignment')).toBe(1);
        });
    });

    it('W2-S11: batches setup catalogApps authorization and reuses loaded Source on single template instantiation', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { machine } = await createMachine(owner.id);
        const { machine: strangerMachine } = await createMachine(stranger.id);

        const sources: string[] = [];
        for (let i = 0; i < 3; i++) {
            const s = await inTx(tx => createProjectSourceInTx(tx, owner.id, { serverId, requestKey: randomUUID(), name: `S-W2S11-${i}`, audience: [] }));
            if (!s.ok) throw new Error('source create failed');
            sources.push(s.source.id);
        }
        const strangerSource = await inTx(tx => createProjectSourceInTx(tx, stranger.id, { serverId, requestKey: randomUUID(), name: 'S-W2S11-stranger', audience: [] }));
        if (!strangerSource.ok) throw new Error('stranger source create failed');

        const existingApps: Array<{
            operation: 'template';
            machineId: string;
            source: { id: string };
            environment: { kind: 'existing'; environmentId: string };
            target: { kind: 'existing'; targetLinkId: string; installationId: string };
        }> = [];
        for (let i = 0; i < 3; i++) {
            const envArt = await createArtifact(owner.id, 'deployment-environment.v1');
            const linkArt = await createArtifact(owner.id, 'deployment-target-link.v1');
            const env = await db.deploymentEnvironment.create({
                data: {
                    projectSourceId: sources[i]!,
                    createdByAccountId: owner.id,
                    controllerMachineId: machine.id,
                    protection: 'nonProduction',
                    purpose: 'standard',
                    deployerMode: 'members',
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
            await db.deploymentEnvironment.update({ where: { id: env.id }, data: { runtimeTargetLinkId: link.id } });
            await db.deploymentTargetLinkMachine.create({
                data: { targetLinkId: link.id, machineId: machine.id, installationId: machine.installationId!, position: 0, state: 'active' },
            });
            existingApps.push({
                operation: 'template',
                machineId: machine.id,
                source: { id: sources[i]! },
                environment: { kind: 'existing', environmentId: env.id },
                target: { kind: 'existing', targetLinkId: link.id, installationId: machine.installationId! },
            });
        }

        const createApp = {
            operation: 'template' as const,
            machineId: machine.id,
            newProject: { owner: { kind: 'account' as const, accountId: owner.id } },
            environment: { kind: 'create' as const, requestKey: randomUUID(), controllerMachineId: machine.id },
            target: { kind: 'new' as const, installationId: machine.installationId! },
        };

        await withQueryCounter(async (tx, { reset, countReads }) => {
            // 1. Setup catalogApps (3 existing + 1 create): batched instead of 4x sequential
            reset();
            const setupOk = await isDeploymentPreparationAuthorizedInTx(tx, {
                actionId: MACHINE_SETUP_APPLY_ACTION_ID_V1,
                accountId: owner.id,
                serverIdentityId: serverId,
                machineId: machine.id,
                installationId: machine.installationId!,
                admittedMachineRole: 'manage',
                target: { kind: 'machine', machineId: machine.id },
            } as any, {
                operation: 'setup',
                machineTargets: [machine.id],
                deployments: [],
                catalogApps: [...existingApps, createApp],
            } as any);
            expect(setupOk).toBe(true);
            expect(countReads('ProjectSource')).toBeLessThanOrEqual(1);
            expect(countReads('DeploymentEnvironment')).toBeLessThanOrEqual(1);
            expect(countReads('DeploymentTargetLink')).toBe(0);
            expect(countReads('Machine')).toBeLessThanOrEqual(2);

            // 2. Fail-closed on foreign catalogApp in batch
            reset();
            const foreignRejected = await isDeploymentPreparationAuthorizedInTx(tx, {
                actionId: MACHINE_SETUP_APPLY_ACTION_ID_V1,
                accountId: owner.id,
                serverIdentityId: serverId,
                machineId: machine.id,
                installationId: machine.installationId!,
                admittedMachineRole: 'manage',
                target: { kind: 'machine', machineId: machine.id },
            } as any, {
                operation: 'setup',
                machineTargets: [machine.id],
                deployments: [],
                catalogApps: [
                    ...existingApps,
                    {
                        operation: 'template',
                        machineId: machine.id,
                        source: { id: strangerSource.source.id },
                        environment: { kind: 'create', requestKey: randomUUID(), controllerMachineId: machine.id },
                        target: { kind: 'new', installationId: strangerMachine.installationId! },
                    },
                ],
            } as any);
            expect(foreignRejected).toBe(false);

            // 3. Single template instantiation reuses already-resolved ProjectSource (2 -> 1)
            reset();
            const singleOk = await isDeploymentPreparationAuthorizedInTx(tx, {
                actionId: DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1,
                accountId: owner.id,
                serverIdentityId: serverId,
                machineId: machine.id,
                installationId: machine.installationId!,
                target: { kind: 'machine', machineId: machine.id },
            } as any, existingApps[0] as any);
            expect(singleOk).toBe(true);
            expect(countReads('ProjectSource')).toBeLessThanOrEqual(1);
        });
    });
});
