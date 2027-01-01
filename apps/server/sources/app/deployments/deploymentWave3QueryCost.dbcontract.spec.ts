import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createHash, randomUUID } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
    encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER,
} from '@happier-dev/protocol';
import { AutomationDefinitionCreateRequestSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { DeploymentEnvironmentContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { readDeploymentEnvironmentArtifactV1 } from '@happier-dev/deployments';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { createAutomation } from '@/app/automations/automationCrudService';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';

import { prepareDeploymentAppMachineRevocationInTx } from './deploymentAppRevocation';
import { createDeploymentEnvironmentInTx } from './deploymentEnvironmentService';
import { retireDeploymentPreviewsForSourceReplacementInTx } from './deploymentPreviewRetirement';
import { readDeploymentEnvironmentInTx } from './deploymentReadService';
import { projectPlainDeploymentStoredContent } from './deploymentStoredContent';
import { listDeploymentTargetLinksInTx } from './deploymentTargetLinkReadService';

const serverId = `srv_${'e'.repeat(32)}`;
let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({
        tempDirPrefix: 'deployment-wave3-query-cost-',
        initEncrypt: true,
        env: {
            HAPPIER_SERVER_IDENTITY_ID: serverId,
            HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
        },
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
    countRaw: (match?: RegExp | string) => number;
}) => Promise<T>) {
    const requests: PrismaReq[] = [];
    const stop = observePrismaRequests(db, { before: request => { requests.push(request as PrismaReq); } });
    const reset = () => { requests.length = 0; };
    const readActions = new Set(['findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany', 'count', 'aggregate', 'groupBy']);
    const countReads = (model: string) => requests.filter(r => r.model === model && readActions.has(r.action)).length;
    const countRaw = (match?: RegExp | string) => requests.filter(r => (r.action === 'queryRaw' || r.action === '$queryRaw' || r.action === '$queryRawUnsafe') && (!match || (typeof match === 'string' ? JSON.stringify(r.args).includes(match) : match.test(JSON.stringify(r.args))))).length;
    try {
        return await inTx(async tx => run(tx, { requests, reset, countReads, countRaw }));
    } finally {
        stop();
    }
}

async function createPlainArtifact(accountId: string, kind: string, body: unknown = {}) {
    return db.artifact.create({
        data: {
            id: randomUUID(),
            accountId,
            kind: `v1:other:${kind}`,
            headerVersion: 1,
            bodyVersion: 1,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Wave3 cost test' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent(body)),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        },
    });
}

async function createMachine(accountId: string, deploymentAppDeploymentId?: string) {
    const keys = installationKeyPairFixture();
    const machine = await db.machine.create({
        data: {
            id: randomUUID(),
            accountId,
            metadata: encodePlainMachineStoredContent({
                host: 'Wave3',
                platform: 'linux',
                happyCliVersion: 'test',
                homeDir: '/home/test',
                happyHomeDir: '/home/test/.happier',
            }),
            dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            installationId: randomUUID(),
            installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
            ...(deploymentAppDeploymentId ? { deploymentAppDeploymentId } : {}),
        },
    });
    return { machine, keys };
}

describe('O-DEPLOY Wave 3 & Server C query-cost contracts', () => {
    it('W3-5: prepareDeploymentAppMachineRevocationInTx uses 1 indexed JOIN instead of O(R) Deployment scan + chunked Machine queries', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId,
            requestKey: randomUUID(),
            name: 'W3-5 App Revocation Source',
            audience: [],
        }));
        if (!source.ok) throw new Error(source.error);

        const { machine: controllerA } = await createMachine(owner.id);
        const { machine: controllerB } = await createMachine(owner.id);
        const envArt = await createPlainArtifact(owner.id, 'deployment-environment.v1');
        const linkArt = await createPlainArtifact(owner.id, 'deployment-target-link.v1');
        const receiptArt = await createPlainArtifact(owner.id, 'deployment-receipt.v1');

        const env = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: source.source.id,
                createdByAccountId: owner.id,
                controllerMachineId: controllerA.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'members',
                contentArtifactId: envArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });
        const linkA = await db.deploymentTargetLink.create({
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
        const linkB = await db.deploymentTargetLink.create({
            data: {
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

        // Seed 20 historical deployments across linkA and linkB
        const deploymentIds: string[] = [];
        for (let i = 0; i < 20; i++) {
            const dep = await db.deployment.create({
                data: {
                    environmentId: env.id,
                    targetLinkId: i < 18 ? linkA.id : linkB.id,
                    requestedByAccountId: owner.id,
                    requestKey: randomUUID(),
                    actionOperationId: randomUUID(),
                    operation: 'deploy',
                    state: 'succeeded',
                    acceptedControllerMachineId: i === 0 ? controllerA.id : controllerB.id,
                    acceptedControllerInstallationId: i === 0 ? controllerA.installationId : controllerB.installationId,
                    contentArtifactId: receiptArt.id,
                    contentHeaderVersion: 1,
                    contentBodyVersion: 1,
                },
            });
            deploymentIds.push(dep.id);
        }

        // 0 active app machines on linkB -> 1 JOIN query, 0 Deployment.findMany
        await withQueryCounter(async (tx, { countReads, countRaw }) => {
            const revoke = await prepareDeploymentAppMachineRevocationInTx(tx, {
                environmentId: env.id,
                targetLinkId: linkB.id,
                publicationAccountIds: [owner.id],
            });
            expect(countReads('Deployment')).toBe(0);
            expect(countReads('Machine')).toBe(0);
            expect(countRaw('deploymentAppDeploymentId')).toBe(1);
            await revoke();
        });

        // Attach 2 active App Machines (on dep[0]/controllerA and dep[1]/controllerB) + 1 already revoked
        const { machine: appA } = await createMachine(owner.id, deploymentIds[0]!);
        const { machine: appB } = await createMachine(owner.id, deploymentIds[1]!);
        const { machine: appRevoked } = await createMachine(owner.id, deploymentIds[2]!);
        await db.machine.update({ where: { id: appRevoked.id }, data: { revokedAt: new Date() } });

        // Revoke only controllerA's removed machine -> revokes appA, keeps appB active, 0 Deployment.findMany
        await withQueryCounter(async (tx, { countReads, countRaw }) => {
            const revoke = await prepareDeploymentAppMachineRevocationInTx(tx, {
                environmentId: env.id,
                targetLinkId: linkA.id,
                removedMachines: [{ machineId: controllerA.id, installationId: controllerA.installationId! }],
                publicationAccountIds: [owner.id],
            });
            expect(countReads('Deployment')).toBe(0);
            expect(countRaw('deploymentAppDeploymentId')).toBe(1);
            await revoke();
        });

        expect((await db.machine.findUniqueOrThrow({ where: { id: appA.id } })).revokedAt).not.toBeNull();
        expect((await db.machine.findUniqueOrThrow({ where: { id: appB.id } })).revokedAt).toBeNull();

        // Revoke remaining active app machine appB without removedMachines filter
        await withQueryCounter(async (tx, { countReads, countRaw }) => {
            const revoke = await prepareDeploymentAppMachineRevocationInTx(tx, {
                environmentId: env.id,
                publicationAccountIds: [owner.id],
            });
            expect(countReads('Deployment')).toBe(0);
            expect(countRaw('deploymentAppDeploymentId')).toBe(1);
            await revoke();
        });
        expect((await db.machine.findUniqueOrThrow({ where: { id: appB.id } })).revokedAt).not.toBeNull();
    });

    it('W3-6: retireDeploymentPreviewsForSourceReplacementInTx batch-locks sorted templateIds in 1 ordered FOR UPDATE statement', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const repository = {
            provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.example' },
            repository: { nameWithOwner: 'owner/w3-6', cloneUrl: 'https://github.example/owner/w3-6.git' },
            protocol: 'https' as const,
        };
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId,
            requestKey: randomUUID(),
            name: 'W3-6 Preview Source',
            audience: [],
            repository,
        }));
        if (!source.ok) throw new Error(source.error);

        const { machine } = await createMachine(owner.id);
        const composeDocument = '{"services":{"app":{"image":"app:1"}}}';
        const templateIds: string[] = [];
        for (let i = 0; i < 4; i++) {
            const stored = await createArtifact({
                actorUserId: owner.id,
                artifactId: randomUUID(),
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: `Template ${i}` })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({
                    body: JSON.stringify(DeploymentEnvironmentContentV1Schema.parse({
                        name: `Template ${i}`,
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
                    })),
                })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            });
            if (!stored.ok) throw new Error(stored.error);
            const env = await inTx(tx => createDeploymentEnvironmentInTx(tx, owner.id, {
                serverId,
                projectSourceId: source.source.id,
                protection: 'nonProduction',
                deployerMode: 'managers',
                controllerMachineId: machine.id,
                purpose: 'standard',
                requestKey: randomUUID(),
                contentArtifactId: stored.artifact.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            }));
            if (!env.ok) throw new Error(env.error);
            templateIds.push(env.environmentId);

            const recipe = createAutomationWorkflowRecipeFixture({
                templateVersion: 1,
                directory: '/workspace/app',
                prompt: 'Preview admission workflow',
            });
            await createAutomation({
                accountId: owner.id,
                input: AutomationDefinitionCreateRequestSchema.parse({
                    automationId: randomUUID(),
                    name: `Preview admission ${i}`,
                    enabled: true,
                    triggers: [],
                    assignments: [{ machineId: machine.id }],
                    executionRecipe: {
                        ...recipe,
                        deploymentEnvironment: {
                            serverId,
                            projectSourceId: source.source.id,
                            environmentId: env.environmentId,
                            previewRole: 'preview_admission',
                        },
                    },
                }),
            });
        }

        const lockQueries: Array<{ sql: string; params: unknown[] }> = [];
        const previousProvider = process.env.HAPPIER_DB_PROVIDER;
        await inTx(async tx => {
            try {
                process.env.HAPPIER_DB_PROVIDER = 'postgres';
                await retireDeploymentPreviewsForSourceReplacementInTx(new Proxy(tx, {
                    get(target, prop, receiver) {
                        if (prop === '$queryRawUnsafe') {
                            return async (query: string, ...params: unknown[]) => {
                                if (query.includes('DeploymentEnvironment') && query.includes('FOR UPDATE')) {
                                    lockQueries.push({ sql: query, params });
                                    return [];
                                }
                                if (query.includes('SELECT CURRENT_TIMESTAMP') || query.includes('SELECT NOW')) {
                                    return [{ now: new Date() }];
                                }
                                return [];
                            };
                        }
                        if (prop === '$executeRawUnsafe') {
                            return async () => 0;
                        }
                        return Reflect.get(target, prop, receiver);
                    },
                }), { projectSourceId: source.source.id });
            } finally {
                if (previousProvider === undefined) delete process.env.HAPPIER_DB_PROVIDER;
                else process.env.HAPPIER_DB_PROVIDER = previousProvider;
            }
        });

        // Batch-locked in 1 ordered FOR UPDATE statement instead of 4 separate locks
        expect(lockQueries).toHaveLength(1);
        expect(lockQueries[0]!.sql).toMatch(/ORDER BY\s+"id"\s+ASC\s+FOR UPDATE/i);
        expect(lockQueries[0]!.params).toEqual([...templateIds].sort());

        // All 4 preview_admission automations disabled
        expect(await db.automation.count({
            where: { deploymentEnvironmentId: { in: templateIds }, enabled: false },
        })).toBe(4);
    });

    it('W3-7: projectPlainDeploymentStoredContent decodes plain Uint8Array directly without base64 re-encoding', () => {
        const composeDocument = '{"services":{"web":{"image":"nginx:latest"}}}';
        const headerBytes = privacyKit.decodeBase64(encodePlainArtifactStoredContent({
            kind: 'deployment-environment.v1',
            title: 'Direct UTF-8 decode',
        }));
        const bodyBytes = privacyKit.decodeBase64(encodePlainArtifactStoredContent({
            body: JSON.stringify(DeploymentEnvironmentContentV1Schema.parse({
                name: 'Direct UTF-8 decode',
                retainPreviousDeployments: 1,
                bindings: [],
                definition: {
                    kind: 'stored',
                    contentRevision: 1,
                    document: composeDocument,
                    profiles: [],
                    services: ['web'],
                    composeDigest: `sha256:${createHash('sha256').update(composeDocument).digest('hex')}`,
                },
            })),
        }));
        const artifactId = randomUUID();
        const encodeSpy = vi.spyOn(privacyKit, 'encodeBase64');
        try {
            const result = projectPlainDeploymentStoredContent(
                {
                    id: artifactId,
                    kind: 'other',
                    kindHint: 'deployment-environment.v1',
                    ownerAccountId: 'acct-1',
                    access: 'admin',
                    sharedTeamIds: [],
                    sharedWithTeamScope: false,
                    header: headerBytes,
                    headerVersion: 1,
                    body: bodyBytes,
                    bodyVersion: 1,
                    dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                    encryptionMode: 'plain',
                    seq: 1,
                    createdAt: new Date(),
                    updatedAt: new Date(),
                    publicAudience: 'none',
                } as unknown as Parameters<typeof projectPlainDeploymentStoredContent>[0],
                { contentArtifactId: artifactId, contentHeaderVersion: 1, contentBodyVersion: 1 },
                readDeploymentEnvironmentArtifactV1,
            );
            expect(result.ok).toBe(true);
            if (result.ok) {
                expect(result.content?.name).toBe('Direct UTF-8 decode');
            }
            expect(encodeSpy).not.toHaveBeenCalled();
        } finally {
            encodeSpy.mockRestore();
        }
    });

    it('Server C: folds controller presence into Environment detail Machine read and eliminates repeated Team admission on Team target list', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Server C Target List Team' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });

        const teamScope = { kind: 'team' as const, teamId: team.id };
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId,
            requestKey: randomUUID(),
            name: 'Team Source',
            owner: teamScope,
            audience: [],
        }));
        if (!source.ok) throw new Error(source.error);

        const { machine: controller } = await createMachine(owner.id);
        const { machine: runtimeMachine } = await createMachine(owner.id);
        const envArt = await createPlainArtifact(owner.id, 'deployment-environment.v1');
        const linkArt = await createPlainArtifact(owner.id, 'deployment-target-link.v1');
        await db.artifactGrant.createMany({
            data: [
                { artifactId: envArt.id, principalKind: 'team', teamId: team.id, accessLevel: 'admin', createdByAccountId: owner.id },
                { artifactId: linkArt.id, principalKind: 'team', teamId: team.id, accessLevel: 'admin', createdByAccountId: owner.id },
            ],
        });

        const env = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: source.source.id,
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
                state: 'configured',
                contentArtifactId: linkArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
                machines: {
                    create: [{ machineId: runtimeMachine.id, installationId: runtimeMachine.installationId!, position: 0, state: 'active' }],
                },
            },
        });
        await db.deploymentEnvironment.update({ where: { id: env.id }, data: { runtimeTargetLinkId: link.id } });

        // 4a: Environment detail read -> 1 Machine query total (controller presence + current installations folded)
        await withQueryCounter(async (tx, { countReads, countRaw }) => {
            const detail = await readDeploymentEnvironmentInTx(tx, owner.id, { serverId, environmentId: env.id });
            expect(detail.ok).toBe(true);
            if (!detail.ok) throw new Error(detail.error);
            expect(detail.controller).toMatchObject({ machineId: controller.id, state: 'available' });
            // Controller presence and current installations never take a Machine read each.
            expect(countReads('Machine') + countRaw(/["`]Machine["`]/)).toBeLessThanOrEqual(1);
        });

        // 4b: Team target list -> eliminates repeated Team admission between scope check and Source access
        await withQueryCounter(async (tx, { countReads }) => {
            const list = await listDeploymentTargetLinksInTx(tx, owner.id, { serverId, scope: teamScope });
            expect(list.ok).toBe(true);
            if (!list.ok) throw new Error(list.error);
            expect(list.items).toHaveLength(1);
            expect(list.items[0]!.targetLink.id).toBe(link.id);
            // 1 Team + 2 TeamMembership for scope admission, plus Artifact team-grant check; 0 repeated Source Team admission
            expect(countReads('Team')).toBeLessThanOrEqual(2);
            expect(countReads('TeamMembership')).toBeLessThanOrEqual(4);
        });

        // Revoked controller still reflected accurately by folded Machine read
        await db.machine.update({ where: { id: controller.id }, data: { revokedAt: new Date() } });
        await withQueryCounter(async (tx, { countReads, countRaw }) => {
            const detail = await readDeploymentEnvironmentInTx(tx, owner.id, { serverId, environmentId: env.id });
            expect(detail.ok).toBe(true);
            if (!detail.ok) throw new Error(detail.error);
            expect(detail.controller).toMatchObject({ machineId: controller.id, state: 'paused' });
            expect(countReads('Machine') + countRaw(/["`]Machine["`]/)).toBeLessThanOrEqual(1);
        });

        // Outsider still denied
        const denied = await inTx(tx => listDeploymentTargetLinksInTx(tx, outsider.id, { serverId, scope: teamScope }));
        expect(denied).toEqual({ ok: false, error: 'deployment_unavailable' });
    });
});
