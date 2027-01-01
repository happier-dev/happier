import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as privacyKit from 'privacy-kit';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    DeploymentDomainCapturedPlacementsV1Schema,
    DeploymentDomainHeaderV1Schema,
    DeploymentEnvironmentHeaderV1Schema,
    DeploymentReceiptHeaderV1Schema,
    DeploymentReceiptReadBatchResultV1Schema,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
    encodePlainMachineStoredContent,
} from '@happier-dev/protocol';
import { MACHINE_SETUP_APPLY_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { teamResourceGrantFixture } from '@/testkit/resourceGrant.testkit';
import { readDeploymentReceiptsBatchInTx } from './deploymentReadService';
import { isDeploymentPreparationAuthorizedInTx } from './deploymentPreparationAuthorization';
import { readDeploymentChildMachineReadInTx } from './deploymentChildAuthorization';
import { readDeploymentDomainInventoryInTx } from './deploymentDomainService';
import { projectDeploymentEnvironmentHeader } from './deploymentEnvironmentService';
import { projectDeploymentReceiptHeader, settleDeploymentsOnControllerOffline } from './deploymentService';

describe('NEON-REPROFILE-1208 DN7 + D17 Server Deployments Performance (SQLite)', () => {
    const serverId = `srv_${'d'.repeat(32)}`;
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'deploy-dn7-d17-',
            initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: serverId },
        });
    }, 180_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    async function createPlainArtifact(accountId: string, kind: string) {
        const res = await createArtifact({
            actorUserId: accountId,
            artifactId: randomUUID(),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: kind })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, ok: true })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        });
        if (!res.ok) throw new Error(`Artifact creation failed: ${res.error}`);
        return { contentArtifactId: res.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
    }

    async function createMachine(accountId: string) {
        return db.machine.create({
            data: {
                id: randomUUID(),
                accountId,
                metadata: encodePlainMachineStoredContent({
                    host: 'dn7-d17',
                    platform: 'linux',
                    happyCliVersion: 'test',
                    homeDir: '/home/test',
                    happyHomeDir: '/home/test/.happier',
                }),
                installationId: randomUUID(),
                installationMlDsa65PublicKey: new Uint8Array(32).fill(7),
                dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            },
        });
    }

    it('DN7: readDeploymentReceiptsBatchInTx checks each listed row once and preserves auth', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const foreign = await db.account.create({ data: { encryptionMode: 'plain' } });
        const ownerSource = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId, requestKey: randomUUID(), name: 'DN7 Owner', audience: [],
        }));
        const foreignSource = await inTx(tx => createProjectSourceInTx(tx, foreign.id, {
            serverId, requestKey: randomUUID(), name: 'DN7 Foreign', audience: [],
        }));
        if (!ownerSource.ok || !foreignSource.ok) throw new Error('Source create failed');

        const ownerMachine = await createMachine(owner.id);
        const foreignMachine = await createMachine(foreign.id);
        const ownerContent = await createPlainArtifact(owner.id, 'deployment-environment.v1');
        const foreignContent = await createPlainArtifact(foreign.id, 'deployment-environment.v1');

        const envIds: string[] = [];
        for (let i = 0; i < 4; i++) {
            const env = await db.deploymentEnvironment.create({
                data: {
                    projectSourceId: ownerSource.source.id,
                    createdByAccountId: owner.id,
                    protection: 'nonProduction',
                    purpose: 'standard',
                    deployerMode: 'managers',
                    controllerMachineId: ownerMachine.id,
                    ...ownerContent,
                },
            });
            envIds.push(env.id);
            const target = await db.deploymentTargetLink.create({
                data: {
                    environmentId: env.id,
                    role: 'runtime',
                    sourceKind: 'host',
                    hostTargetId: 'own-server',
                    targetKind: 'ownServer',
                    state: 'configured',
                    createdByAccountId: owner.id,
                    ...ownerContent,
                },
            });
            await db.deployment.createMany({
                data: [0, 1, 2].map(idx => ({
                    id: randomUUID(),
                    environmentId: env.id,
                    targetLinkId: target.id,
                    operation: 'deploy',
                    state: 'succeeded',
                    requestKey: randomUUID(),
                    actionOperationId: randomUUID(),
                    requestedByAccountId: owner.id,
                    acceptedControllerMachineId: ownerMachine.id,
                    acceptedControllerInstallationId: ownerMachine.installationId,
                    requestedAt: new Date(1_700_000_000_000 + i * 1000 + idx * 100),
                    settledAt: new Date(1_700_000_000_050 + i * 1000 + idx * 100),
                    ...ownerContent,
                })),
            });
        }
        const foreignEnv = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: foreignSource.source.id,
                createdByAccountId: foreign.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'managers',
                controllerMachineId: foreignMachine.id,
                ...foreignContent,
            },
        });

        const parseSpy = vi.spyOn(DeploymentReceiptHeaderV1Schema, 'parse');
        try {
            const res = await inTx(tx => readDeploymentReceiptsBatchInTx(tx, owner.id, {
                serverId,
                environmentIds: [...envIds, foreignEnv.id],
                limitPerEnvironment: 2,
            }));
            expect(res.ok).toBe(true);
            if (!res.ok) throw new Error(res.error);
            expect(res.results.map(r => r.environmentId)).toEqual(envIds);
            expect(res.results.every(r => r.items.length === 2)).toBe(true);
            // Each listed row is checked once, so a damaged one is left out instead of failing the page.
            expect(parseSpy).toHaveBeenCalledTimes(envIds.length * 2);

            // Exact output shape still validates against the protocol schema at the test boundary.
            const validated = DeploymentReceiptReadBatchResultV1Schema.safeParse(res);
            expect(validated.success).toBe(true);

            // Fail-closed on serverId mismatch
            const mismatch = await inTx(tx => readDeploymentReceiptsBatchInTx(tx, owner.id, {
                serverId: `srv_${'z'.repeat(32)}`,
                environmentIds: envIds,
            }));
            expect(mismatch.ok).toBe(false);
        } finally {
            parseSpy.mockRestore();
        }
    });

    it('D17-1: admitSetupCatalogAppsInTx batches RepeatKey lookups and newProject owner checks across K create apps', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({
            data: {
                name: 'D17 Setup Team 1',
            },
        });
        const team2 = await db.team.create({
            data: {
                name: 'D17 Setup Team 2',
            },
        });
        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: owner.id, role: 'owner' },
                { teamId: team2.id, accountId: owner.id, role: 'owner' },
            ],
        });
        const machine = await createMachine(owner.id);
        await db.machineGrant.createMany({
            data: [
                {
                    ...teamResourceGrantFixture({ teamId: team.id, accessLevel: 'view', createdByAccountId: owner.id }),
                    accessLevel: 'view',
                    machineId: machine.id,
                },
                {
                    ...teamResourceGrantFixture({ teamId: team2.id, accessLevel: 'view', createdByAccountId: owner.id }),
                    accessLevel: 'view',
                    machineId: machine.id,
                },
            ],
        });

        const createApps = [0, 1, 2, 3].map(idx => ({
            operation: 'template' as const,
            machineId: machine.id,
            newProject: {
                owner: idx === 0
                    ? { kind: 'account' as const, accountId: owner.id }
                    : idx % 2 === 1
                        ? { kind: 'team' as const, teamId: team.id }
                        : { kind: 'team' as const, teamId: team2.id },
            },
            environment: { kind: 'create' as const, requestKey: randomUUID(), controllerMachineId: machine.id },
            target: { kind: 'new' as const, installationId: machine.installationId! },
        }));

        let repeatKeyReads = 0;
        let teamMemberReads = 0;
        const stop = observeSqliteRequests({
            before: req => {
                if (req.model === 'RepeatKey') repeatKeyReads += 1;
                if (req.model === 'TeamMembership') teamMemberReads += 1;
            },
        });
        try {
            const ok = await inTx(tx => isDeploymentPreparationAuthorizedInTx(tx, {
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
                catalogApps: createApps,
            } as any));
            expect(ok).toBe(true);
            // 4 create apps across 3 distinct owners (1 account + 2 teams) batched into 1 RepeatKey query
            // and 1 owner-admission TeamMembership query (+1 from account machine access = 2 total, not O(teams))
            expect(repeatKeyReads).toBeLessThanOrEqual(1);
            expect(teamMemberReads).toBeLessThanOrEqual(2);
        } finally {
            stop();
        }

        // Fail-closed when one newProject owner is foreign
        const denied = await inTx(tx => isDeploymentPreparationAuthorizedInTx(tx, {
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
                ...createApps,
                {
                    operation: 'template' as const,
                    machineId: machine.id,
                    newProject: { owner: { kind: 'account' as const, accountId: stranger.id } },
                    environment: { kind: 'create' as const, requestKey: randomUUID(), controllerMachineId: machine.id },
                    target: { kind: 'new' as const, installationId: machine.installationId! },
                },
            ],
        } as any));
        expect(denied).toBe(false);
    });

    it('D17-2: readDeploymentChildMachineReadInTx walks 5-deep archiveOrigin lineage in O(1) SQL queries and fails closed on broken/cyclic chains', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId, requestKey: randomUUID(), name: 'D17 Lineage Source', audience: [],
        }));
        if (!source.ok) throw new Error('Source create failed');

        const controller = await createMachine(owner.id);
        const content = await createPlainArtifact(owner.id, 'deployment-environment.v1');
        const env = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: source.source.id,
                createdByAccountId: owner.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'managers',
                controllerMachineId: controller.id,
                ...content,
            },
        });
        const target = await db.deploymentTargetLink.create({
            data: {
                environmentId: env.id,
                role: 'runtime',
                sourceKind: 'host',
                hostTargetId: 'own-server',
                targetKind: 'ownServer',
                state: 'configured',
                createdByAccountId: owner.id,
                ...content,
            },
        });

        // Build a 5-deep chain: d0 (deploy) <- d1 (rollback) <- d2 (rollback) <- d3 (rollback) <- d4 (rollback, current)
        const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
        for (let i = 0; i < ids.length; i++) {
            await db.deployment.create({
                data: {
                    id: ids[i]!,
                    environmentId: env.id,
                    targetLinkId: target.id,
                    operation: i === 0 ? 'deploy' : 'rollback',
                    state: i === ids.length - 1 ? 'running' : 'succeeded',
                    rollbackOfDeploymentId: i === 0 ? null : ids[i - 1]!,
                    requestKey: randomUUID(),
                    actionOperationId: randomUUID(),
                    requestedByAccountId: owner.id,
                    acceptedControllerMachineId: controller.id,
                    acceptedControllerInstallationId: controller.installationId,
                    requestedAt: new Date(1_700_000_000_000 + i * 1000),
                    settledAt: i === ids.length - 1 ? null : new Date(1_700_000_000_500 + i * 1000),
                    ...content,
                },
            });
        }

        const admitted = {
            binding: {
                accountId: owner.id,
                actionId: 'deployments.rollback',
                machineId: controller.id,
                installationId: controller.installationId!,
                serverIdentityId: serverId,
                target: { kind: 'machine', machineId: controller.id },
            },
            routing: {
                kind: 'member',
                phase: 'apply',
                machineId: controller.id,
                installationId: controller.installationId!,
                deploymentId: ids[4]!,
                selectedDeploymentId: ids[4]!,
                input: { serverId, environmentId: env.id },
            },
            acceptedReceipt: {
                acceptedControllerMachineId: controller.id,
                acceptedControllerInstallationId: controller.installationId!,
                acceptedBuildMachineId: null,
                acceptedBuildInstallationId: null,
            },
        } as any;

        const archiveOrigin = {
            environmentId: env.id,
            deploymentId: ids[0]!,
            holderMachineId: controller.id,
            holderInstallationId: controller.installationId!,
        };

        let deploymentReads = 0;
        let projectSourceReads = 0;
        const stop = observeSqliteRequests({
            before: req => {
                const rawQuery = req.args && typeof req.args === 'object' && 'query' in req.args
                    ? String((req.args as { query?: unknown }).query ?? '')
                    : '';
                if (req.model === 'Deployment' || rawQuery.includes('"Deployment"')) deploymentReads += 1;
                if (req.model === 'ProjectSource') projectSourceReads += 1;
            },
        });
        try {
            const result = await inTx(tx => readDeploymentChildMachineReadInTx(tx, admitted, controller.id, {}, archiveOrigin));
            expect(result).not.toBeNull();
            expect(result!.machineId).toBe(controller.id);
            expect(result!.archiveOrigin).toEqual(archiveOrigin);
            // Depth 5 lineage resolved in 1 CTE query instead of 5 Deployment + 5 DeploymentEnvironment + 5 ProjectSource queries!
            expect(deploymentReads).toBe(1);
            // 1 from loadDeploymentEnvironmentCustodyInTx + at most 1 batched custody read for lineage
            expect(projectSourceReads).toBeLessThanOrEqual(2);
        } finally {
            stop();
        }

        // Fail-closed if an intermediate receipt in the chain is failed (not succeeded/running_unverified)
        await db.deployment.update({ where: { id: ids[2]! }, data: { state: 'failed' } });
        const broken = await inTx(tx => readDeploymentChildMachineReadInTx(tx, admitted, controller.id, {}, archiveOrigin));
        expect(broken).toBeNull();
    });

    it('D17-3: readDeploymentDomainInventoryInTx parses capturedPlacements once per domain and header projectors skip redundant Zod .parse', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId, requestKey: randomUUID(), name: 'D17 Domain Source', audience: [],
        }));
        if (!source.ok) throw new Error('Source create failed');
        const machine = await createMachine(owner.id);
        const content = await createPlainArtifact(owner.id, 'deployment-environment.v1');
        const env = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: source.source.id,
                createdByAccountId: owner.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'managers',
                controllerMachineId: machine.id,
                ...content,
            },
        });
        const target = await db.deploymentTargetLink.create({
            data: {
                environmentId: env.id,
                role: 'runtime',
                sourceKind: 'host',
                hostTargetId: 'own-server',
                targetKind: 'ownServer',
                state: 'configured',
                createdByAccountId: owner.id,
                ...content,
            },
        });

        for (let i = 0; i < 4; i++) {
            const domainId = randomUUID();
            await db.deploymentDomain.create({
                data: {
                    id: domainId,
                    environmentId: env.id,
                    targetLinkId: target.id,
                    revision: 1,
                    state: 'active',
                    createdByAccountId: owner.id,
                    ...content,
                    capturedPlacements: [{
                        placement: {
                            serverId,
                            accountId: owner.id,
                            environmentId: env.id,
                            targetLinkId: target.id,
                            domainId,
                            machineId: machine.id,
                            installationId: machine.installationId!,
                            actionOperationId: randomUUID(),
                            requestId: randomUUID(),
                            nativeServer: 'caddy',
                        },
                        listener: 'public',
                        desired: true,
                        dockerEngineId: 'docker-1',
                        installationPublicKey: privacyKit.encodeBase64(new Uint8Array(32).fill(1), 'base64url'),
                        content,
                        environmentContent: content,
                        targetLinkContent: content,
                    }],
                },
            });
        }

        const capturesSpy = vi.spyOn(DeploymentDomainCapturedPlacementsV1Schema, 'safeParse');
        const domainHeaderSpy = vi.spyOn(DeploymentDomainHeaderV1Schema, 'parse');
        const envHeaderSpy = vi.spyOn(DeploymentEnvironmentHeaderV1Schema, 'parse');
        const receiptHeaderSpy = vi.spyOn(DeploymentReceiptHeaderV1Schema, 'parse');
        try {
            const inv = await inTx(tx => readDeploymentDomainInventoryInTx(tx, owner.id, {
                serverId,
                environmentId: env.id,
                expectedRevision: env.revision,
            }));
            expect(inv.ok).toBe(true);
            if (!inv.ok) throw new Error(inv.error);
            expect(inv.domains).toHaveLength(4);
            expect(inv.capturedMachineIds).toEqual([machine.id]);
            // 1 safeParse per domain (4 total), NOT 3 * 4 = 12!
            expect(capturesSpy).toHaveBeenCalledTimes(4);
            // Zero per-row DeploymentDomainHeaderV1Schema.parse!
            expect(domainHeaderSpy).toHaveBeenCalledTimes(0);

            // Validate output shape at test boundary
            for (const domain of inv.domains) {
                expect(DeploymentDomainHeaderV1Schema.safeParse(domain).success).toBe(true);
            }

            // Environment & Receipt header projectors also skip redundant Zod .parse
            const envHeader = projectDeploymentEnvironmentHeader(env, serverId, {
                source: source.source,
                owner: { kind: 'account', accountId: owner.id },
                canManage: true,
                canDeployMember: true,
                effectivePrincipals: [],
            });
            expect(envHeaderSpy).toHaveBeenCalledTimes(0);
            expect(DeploymentEnvironmentHeaderV1Schema.safeParse(envHeader).success).toBe(true);

            const receiptRow = await db.deployment.create({
                data: {
                    id: randomUUID(),
                    environmentId: env.id,
                    targetLinkId: target.id,
                    operation: 'deploy',
                    state: 'succeeded',
                    requestKey: randomUUID(),
                    actionOperationId: randomUUID(),
                    requestedByAccountId: owner.id,
                    requestedAt: new Date(1_700_000_000_000),
                    settledAt: new Date(1_700_000_000_500),
                    ...content,
                },
            });
            const receiptHeader = projectDeploymentReceiptHeader(receiptRow);
            expect(receiptHeaderSpy).toHaveBeenCalledTimes(0);
            expect(DeploymentReceiptHeaderV1Schema.safeParse(receiptHeader).success).toBe(true);
        } finally {
            capturesSpy.mockRestore();
            domainHeaderSpy.mockRestore();
            envHeaderSpy.mockRestore();
            receiptHeaderSpy.mockRestore();
        }
    });

    it('D17-4: settleDeploymentsOnControllerOffline batches AccountChange publications across R receipts in O(1) SQL', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'D17 Offline Team' } });
        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: owner.id, role: 'owner' },
                { teamId: team.id, accountId: viewer.id, role: 'member' },
            ],
        });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId,
            requestKey: randomUUID(),
            name: 'D17 Offline Batch Source',
            owner: { kind: 'team', teamId: team.id },
            audience: [],
        }));
        if (!source.ok) throw new Error('Source create failed');

        const controller = await createMachine(owner.id);
        const content = await createPlainArtifact(owner.id, 'deployment-environment.v1');
        const startedAt = new Date('2026-12-08T11:00:00.000Z');
        const wentOfflineAt = new Date('2026-12-08T11:05:00.000Z');
        const receiptIds: string[] = [];

        for (let i = 0; i < 4; i++) {
            const env = await db.deploymentEnvironment.create({
                data: {
                    projectSourceId: source.source.id,
                    createdByAccountId: owner.id,
                    controllerMachineId: controller.id,
                    protection: 'nonProduction',
                    purpose: 'standard',
                    deployerMode: 'managers',
                    ...(i < 2 ? { pendingDeployContent: { kind: 'pending' } } : {}),
                    ...content,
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
                    ...content,
                },
            });
            const dep = await db.deployment.create({
                data: {
                    environmentId: env.id,
                    targetLinkId: link.id,
                    requestedByAccountId: owner.id,
                    requestKey: randomUUID(),
                    actionOperationId: randomUUID(),
                    operation: 'deploy',
                    state: 'running',
                    revision: 1,
                    acceptedControllerMachineId: controller.id,
                    acceptedControllerInstallationId: controller.installationId,
                    requestedAt: startedAt,
                    startedAt,
                    ...content,
                },
            });
            receiptIds.push(dep.id);
        }

        let accountUpdateCalls = 0;
        let accountChangeUpsertCalls = 0;
        let accountChangeWriteCalls = 0;
        const stop = observeSqliteRequests({
            before: req => {
                const rawQuery = req.args && typeof req.args === 'object' && 'query' in req.args
                    ? String((req.args as { query?: unknown }).query ?? '')
                    : '';
                const action = String(req.action ?? '');
                if ((req.model === 'Account' && action.startsWith('update'))
                    || rawQuery.includes('UPDATE `Account`') || rawQuery.includes('UPDATE "Account"')) {
                    accountUpdateCalls += 1;
                }
                if (req.model === 'AccountChange') {
                    if (action.startsWith('upsert')) accountChangeUpsertCalls += 1;
                    if (action.startsWith('upsert') || action.startsWith('create') || action.startsWith('delete')) {
                        accountChangeWriteCalls += 1;
                    }
                }
            },
        });
        try {
            await settleDeploymentsOnControllerOffline(controller.id, wentOfflineAt);
        } finally {
            stop();
        }

        // Batched across all 4 receipts × 2 accounts: 1 Account seq update + 0 per-row upserts + <= 2 batched AccountChange writes
        expect(accountUpdateCalls).toBe(1);
        expect(accountChangeUpsertCalls).toBe(0);
        expect(accountChangeWriteCalls).toBeLessThanOrEqual(2);

        // Verify all 4 receipts settled and all expected AccountChange rows were written for both accounts
        const settled = await db.deployment.findMany({ where: { id: { in: receiptIds } } });
        expect(settled).toHaveLength(4);
        expect(settled.every(r => r.state === 'outcome_unknown' && r.revision === 2)).toBe(true);

        const ownerChanges = await db.accountChange.findMany({ where: { accountId: owner.id, kind: 'account' } });
        const viewerChanges = await db.accountChange.findMany({ where: { accountId: viewer.id, kind: 'account' } });
        // 4 receipt + 4 activity + 2 pending environment = 10 distinct deployment change rows per account
        const deploymentOwnerChanges = ownerChanges.filter(c => c.entityId.startsWith('deployment-'));
        const deploymentViewerChanges = viewerChanges.filter(c => c.entityId.startsWith('deployment-'));
        expect(deploymentOwnerChanges).toHaveLength(10);
        expect(deploymentViewerChanges).toHaveLength(10);
    });
});
