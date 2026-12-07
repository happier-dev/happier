import { randomUUID } from 'node:crypto';
import nacl from 'tweetnacl';
import * as privacyKit from 'privacy-kit';
import fastify, { type FastifyRequest } from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    computeDeploymentTransitionRequestDigestV1,
    encodePlainArtifactStoredContent,
    encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    signMachineInstallationProof,
} from '@happier-dev/protocol';
import {
    DeploymentDataPageSuccessV1Schema,
    DeploymentDomainPageSuccessV1Schema,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { initEncrypt } from '@/modules/encrypt';
import { db, getDbProviderFromEnv, initDbPostgres } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDbMaintenanceClient } from '@/storage/prisma';
import { teamResourceGrantFixture } from '@/testkit/resourceGrant.testkit';
import { recordDriverStatements } from '@/testkit/driverStatements';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import {
    listDeploymentEnvironmentsInTx,
    readDeploymentEnvironmentAccessInTx,
    readDeploymentEnvironmentControllerInTx,
    readDeploymentReceiptInTx,
} from './deploymentReadService';
import { linkDeploymentTargetInTx } from './deploymentTargetLinkService';
import { createDeploymentInTx, transitionDeploymentInTx } from './deploymentService';

const provider = getDbProviderFromEnv(process.env, 'postgres');

describe.skipIf(provider !== 'postgres')('W21-A Deployments PG17 P0 fix and read/write SQL & TX collapse', () => {
    const serverId = `srv_${'a'.repeat(32)}`;
    const previousIdentity = process.env.HAPPIER_SERVER_IDENTITY_ID;
    const previousSecret = process.env.HANDY_MASTER_SECRET;
    const previousTelemetry = process.env.HAPPIER_SQL_TELEMETRY;
    let connected = false;

    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error('An explicit isolated PostgreSQL test connection is required');
        }
        process.env.HAPPIER_SERVER_IDENTITY_ID = serverId;
        process.env.HANDY_MASTER_SECRET ??= 'w21a-deployments-pg17-test-only';
        process.env.HAPPIER_SQL_TELEMETRY = '1';
        await initEncrypt();
        initDbPostgres();
        await db.$connect();
        connected = true;
    });

    afterAll(async () => {
        if (connected) await db.$disconnect();
        if (previousIdentity === undefined) delete process.env.HAPPIER_SERVER_IDENTITY_ID;
        else process.env.HAPPIER_SERVER_IDENTITY_ID = previousIdentity;
        if (previousSecret === undefined) delete process.env.HANDY_MASTER_SECRET;
        else process.env.HANDY_MASTER_SECRET = previousSecret;
        if (previousTelemetry === undefined) delete process.env.HAPPIER_SQL_TELEMETRY;
        else process.env.HAPPIER_SQL_TELEMETRY = previousTelemetry;
    });

    async function createArtifactFixture(accountId: string, kind: string, teamId?: string) {
        const artifact = await db.artifact.create({
            data: {
                id: randomUUID(),
                accountId,
                kind: `v1:other:${kind}`,
                headerVersion: 1,
                bodyVersion: 1,
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: `W21-A ${kind}` })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: '{}' })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            },
        });
        if (teamId) {
            await db.artifactGrant.create({
                data: {
                    ...teamResourceGrantFixture({ teamId, accessLevel: 'admin', createdByAccountId: accountId }),
                    artifactId: artifact.id,
                },
            });
        }
        return { contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
    }

    async function createMachineFixture(accountId: string) {
        const keys = nacl.sign.keyPair();
        const machine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId,
                installationId: randomUUID(),
                installationPublicKey: new Uint8Array(keys.publicKey),
                metadata: encodePlainMachineStoredContent({
                    host: 'W21-A PG17 Host',
                    platform: 'linux',
                    happyCliVersion: 'test',
                    homeDir: '/home/test',
                    happyHomeDir: '/home/test/.happier',
                }),
                dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                active: true,
                lastActiveAt: new Date(),
            },
        });
        return { machine, keys };
    }

    it('fixes P0 PG17 42P18 on account pages, collapses DEP-01/02/03/07/08/15 reads, and collapses DEP-10/11/12/13 writes', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const member = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'W21-A Team' } });
        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: owner.id, role: 'owner' },
                { teamId: team.id, accountId: member.id, role: 'member' },
            ],
        });

        const personalSourceRes = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId,
            requestKey: randomUUID(),
            name: 'W21-A Personal',
            audience: [],
        }));
        const teamSourceRes = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId,
            requestKey: randomUUID(),
            name: 'W21-A Team Source',
            owner: { kind: 'team', teamId: team.id },
            audience: [],
        }));
        const privateSourceRes = await inTx(tx => createProjectSourceInTx(tx, outsider.id, {
            serverId,
            requestKey: randomUUID(),
            name: 'W21-A Outsider',
            audience: [],
        }));
        if (!personalSourceRes.ok || !teamSourceRes.ok || !privateSourceRes.ok) {
            throw new Error('Failed to create ProjectSource fixtures');
        }

        const { machine: controller, keys: controllerKeys } = await createMachineFixture(owner.id);
        const { machine: outsiderMachine } = await createMachineFixture(outsider.id);

        // Seed 5 environments (3 personal, 2 team) + 1 outsider environment, each with runtime link, data link, domain, and deployment
        const ownerEnvIds: string[] = [];
        const teamEnvIds: string[] = [];
        let sampleReceiptId = '';
        let sampleReceiptEnvId = '';

        for (let i = 0; i < 6; i++) {
            const isTeam = i >= 3 && i < 5;
            const isOutsider = i === 5;
            const accountId = isOutsider ? outsider.id : owner.id;
            const sourceId = isOutsider ? privateSourceRes.source.id : isTeam ? teamSourceRes.source.id : personalSourceRes.source.id;
            const machine = isOutsider ? outsiderMachine : controller;
            const teamId = isTeam ? team.id : undefined;

            const envContent = await createArtifactFixture(accountId, 'deployment-environment.v1', teamId);
            const runtimeContent = await createArtifactFixture(accountId, 'deployment-target-link.v1', teamId);
            const dataContent = await createArtifactFixture(accountId, 'deployment-target-link.v1', teamId);
            const domainContent = await createArtifactFixture(accountId, 'deployment-domain.v1', teamId);
            const receiptContent = await createArtifactFixture(accountId, 'deployment-receipt.v1', teamId);

            const env = await db.deploymentEnvironment.create({
                data: {
                    projectSourceId: sourceId,
                    createdByAccountId: accountId,
                    controllerMachineId: machine.id,
                    buildMachineId: machine.id,
                    protection: 'nonProduction',
                    purpose: 'standard',
                    deployerMode: 'members',
                    ...envContent,
                },
            });
            const runtimeLink = await db.deploymentTargetLink.create({
                data: {
                    environmentId: env.id,
                    createdByAccountId: accountId,
                    role: 'runtime',
                    sourceKind: 'host',
                    hostTargetId: 'own-server',
                    targetKind: 'ownServer',
                    state: 'deployed',
                    ...runtimeContent,
                    machines: {
                        create: [{ machineId: machine.id, installationId: machine.installationId!, position: 0, state: 'active' }],
                    },
                },
            });
            await db.deploymentTargetLink.create({
                data: {
                    environmentId: env.id,
                    createdByAccountId: accountId,
                    role: 'data',
                    sourceKind: 'plugin',
                    pluginId: 'happier.deploy.supabase',
                    contributionLocalId: 'database',
                    targetKind: 'postgres',
                    state: 'configured',
                    ...dataContent,
                },
            });
            const depTime = new Date();
            const dep = await db.deployment.create({
                data: {
                    environmentId: env.id,
                    targetLinkId: runtimeLink.id,
                    requestedByAccountId: accountId,
                    requestKey: randomUUID(),
                    actionOperationId: randomUUID(),
                    operation: 'deploy',
                    state: 'succeeded',
                    requestedAt: depTime,
                    startedAt: depTime,
                    settledAt: depTime,
                    ...receiptContent,
                },
            });
            await db.deploymentTargetLink.update({ where: { id: runtimeLink.id }, data: { activeDeploymentId: dep.id } });
            await db.deploymentEnvironment.update({ where: { id: env.id }, data: { runtimeTargetLinkId: runtimeLink.id } });
            await db.deploymentDomain.create({
                data: {
                    environmentId: env.id,
                    targetLinkId: runtimeLink.id,
                    createdByAccountId: accountId,
                    state: 'active',
                    ...domainContent,
                },
            });

            if (!isOutsider) {
                ownerEnvIds.push(env.id);
                if (isTeam) teamEnvIds.push(env.id);
                if (i === 0) {
                    sampleReceiptId = dep.id;
                    sampleReceiptEnvId = env.id;
                }
            }
        }

        // 1. Verify P0 PG17 HTTP routes (/domains, /data-services, /access, /controller) return 200 and execute with 0 TX / 1 SQL
        const app = fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        let activeUserId = owner.id;
        app.decorate('authenticate', async (request: FastifyRequest) => {
            request.userId = activeUserId;
            request.authAuthority = 'present_user';
        });
        registerDeploymentRoutes(app);

        try {
            const { result: domRes, summary: domTel } = await captureSqlTelemetry(() =>
                app.inject({ method: 'GET', url: `/v1/deployments/domains?serverId=${serverId}&limit=50` }));
            expect(domRes.statusCode, domRes.body).toBe(200);
            const domPage = DeploymentDomainPageSuccessV1Schema.parse(domRes.json());
            expect(domPage.items).toHaveLength(5);
            console.info('W21A_PG17_DEP02', domTel);
            expect(domTel?.txCount).toBe(0);
            expect(domTel?.sqlCount).toBe(1);

            const { result: dataRes, summary: dataTel } = await captureSqlTelemetry(() =>
                app.inject({ method: 'GET', url: `/v1/deployments/data-services?serverId=${serverId}&limit=50` }));
            expect(dataRes.statusCode, dataRes.body).toBe(200);
            const dataPage = DeploymentDataPageSuccessV1Schema.parse(dataRes.json());
            expect(dataPage.items).toHaveLength(5);
            console.info('W21A_PG17_DEP03', dataTel);
            expect(dataTel?.txCount).toBe(0);
            expect(dataTel?.sqlCount).toBe(1);

            const { result: accessRes, summary: accessTel } = await captureSqlTelemetry(() =>
                app.inject({
                    method: 'POST',
                    url: '/v1/deployments/environments/access',
                    payload: { serverId, environmentIds: ownerEnvIds },
                }));
            expect(accessRes.statusCode, accessRes.body).toBe(200);
            expect(accessRes.json()).toMatchObject({ ok: true, items: expect.arrayContaining(ownerEnvIds.map(id => ({ environmentId: id, read: true, deploy: true }))) });
            console.info('W21A_PG17_DEP07', accessTel);
            expect(accessTel?.txCount).toBe(0);
            expect(accessTel?.sqlCount).toBe(1);

            const { result: ctrlRes, summary: ctrlTel } = await captureSqlTelemetry(() =>
                app.inject({
                    method: 'GET',
                    url: `/v1/deployments/environments/${ownerEnvIds[0]!}/controller?serverId=${serverId}`,
                }));
            expect(ctrlRes.statusCode, ctrlRes.body).toBe(200);
            expect(ctrlRes.json()).toMatchObject({ ok: true, controllerMachineId: controller.id });
            console.info('W21A_PG17_DEP08', ctrlTel);
            expect(ctrlTel?.txCount).toBe(0);
            expect(ctrlTel?.sqlCount).toBe(1);

            const { result: listHttpRes, summary: listHttpTel } = await captureSqlTelemetry(() =>
                app.inject({
                    method: 'GET',
                    url: `/v1/deployments/environments?serverId=${serverId}&limit=50&includeTotal=true&dataTargetLinks=true`,
                }));
            expect(listHttpRes.statusCode, listHttpRes.body).toBe(200);
            console.info('W21A_PG17_DEP01_HTTP', listHttpTel);
            expect(listHttpTel?.ormCount).toBe(1);
            expect(listHttpTel?.sqlCount).toBeLessThanOrEqual(3);

            // Revocation check: suspended member cannot see team domains/data-services
            activeUserId = member.id;
            const memberBefore = await app.inject({ method: 'GET', url: `/v1/deployments/domains?serverId=${serverId}&limit=50` });
            expect(memberBefore.statusCode).toBe(200);
            expect(DeploymentDomainPageSuccessV1Schema.parse(memberBefore.json()).items).toHaveLength(2);

            await db.teamMembership.updateMany({ where: { teamId: team.id, accountId: member.id }, data: { status: 'suspended' } });
            const memberAfter = await app.inject({ method: 'GET', url: `/v1/deployments/domains?serverId=${serverId}&limit=50` });
            expect(memberAfter.statusCode).toBe(200);
            expect(DeploymentDomainPageSuccessV1Schema.parse(memberAfter.json()).items).toHaveLength(0);
            await db.teamMembership.updateMany({ where: { teamId: team.id, accountId: member.id }, data: { status: 'active' } });
            activeUserId = owner.id;
        } finally {
            await app.close();
        }

        // 2. Measure exact physical SQL statements on PG17 via driver instrumentation
        const statements: string[] = [];
        const client = await createDbMaintenanceClient('postgres', undefined, {
            onDriverStatement: recordDriverStatements(({ query }) => statements.push(query)),
        });
        await client.$connect();
        const dataSql = () => statements.filter(sql => !/^(BEGIN|COMMIT|ROLLBACK|SET TRANSACTION|SET LOCAL|SHOW )/i.test(sql.trim()));

        try {
            // DEP-01: GET /v1/deployments/environments?limit=50&includeTotal=true&dataTargetLinks=true -> 1 data SQL (was 17 ORM / 19 SQL!)
            statements.length = 0;
            const listed = await client.$transaction(tx => listDeploymentEnvironmentsInTx(tx, owner.id, {
                serverId,
                limit: 50,
                includeTotal: true,
                dataTargetLinks: true,
            }), { isolationLevel: 'RepeatableRead' });
            expect(listed.ok).toBe(true);
            if (!listed.ok || !('servingDeployments' in listed)) throw new Error(listed.ok ? 'expected inventory projection' : listed.error);
            expect(listed.items).toHaveLength(5);
            expect(listed.totalCount).toBe(5);
            expect(listed.dataTargetLinks).toHaveLength(5);
            expect(listed.runtimeTargetLinks).toHaveLength(5);
            expect(listed.currentDeployments).toHaveLength(5);
            expect(listed.servingDeployments).toHaveLength(5);
            expect(listed.liveAddressDomains).toHaveLength(5);
            expect(dataSql(), 'DEP-01 collapsed to 1 PG17 CTE statement').toHaveLength(1);

            // DEP-01 Fail-closed isolation & revocation for team member
            await db.teamMembership.updateMany({ where: { teamId: team.id, accountId: member.id }, data: { status: 'suspended' } });
            statements.length = 0;
            const revokedList = await client.$transaction(tx => listDeploymentEnvironmentsInTx(tx, member.id, {
                serverId,
                limit: 50,
                includeTotal: true,
                dataTargetLinks: true,
            }), { isolationLevel: 'RepeatableRead' });
            expect(revokedList).toMatchObject({ ok: true, items: [], totalCount: 0, dataTargetLinks: [] });
            expect(dataSql()).toHaveLength(1);
            await db.teamMembership.updateMany({ where: { teamId: team.id, accountId: member.id }, data: { status: 'active' } });

            // DEP-07: readDeploymentEnvironmentAccessInTx -> 1 data SQL
            statements.length = 0;
            const access = await readDeploymentEnvironmentAccessInTx(client as unknown as Parameters<Parameters<typeof inTx>[0]>[0], owner.id, {
                serverId,
                environmentIds: ownerEnvIds,
            });
            expect(access).toMatchObject({ ok: true, items: expect.arrayContaining(ownerEnvIds.map(id => ({ environmentId: id, read: true, deploy: true }))) });
            expect(dataSql(), 'DEP-07 collapsed to 1 PG17 statement').toHaveLength(1);

            // DEP-08: readDeploymentEnvironmentControllerInTx -> 1 data SQL
            statements.length = 0;
            const ctrl = await readDeploymentEnvironmentControllerInTx(client as unknown as Parameters<Parameters<typeof inTx>[0]>[0], owner.id, {
                serverId,
                environmentId: ownerEnvIds[0]!,
            }, {});
            expect(ctrl).toMatchObject({ ok: true, controllerMachineId: controller.id });
            expect(dataSql(), 'DEP-08 collapsed to 1 PG17 statement').toHaveLength(1);

            // DEP-15 / DEP-16: readDeploymentReceiptInTx -> 1 data SQL
            statements.length = 0;
            const receiptRead = await client.$transaction(tx => readDeploymentReceiptInTx(tx, owner.id, {
                serverId,
                environmentId: sampleReceiptEnvId,
                deploymentId: sampleReceiptId,
            }), { isolationLevel: 'RepeatableRead' });
            expect(receiptRead).toMatchObject({ ok: true, deployment: { id: sampleReceiptId } });
            expect(dataSql(), 'DEP-15/16 collapsed to 1 PG17 statement').toHaveLength(1);

            // Outsider refusal on DEP-15
            const outsiderReceipt = await client.$transaction(tx => readDeploymentReceiptInTx(tx, outsider.id, {
                serverId,
                deploymentId: sampleReceiptId,
            }), { isolationLevel: 'RepeatableRead' });
            expect(outsiderReceipt).toMatchObject({ ok: false, error: 'deployment_unavailable' });

            // 3. Write-TX SQL collapse: DEP-10 (link target), DEP-11 (deploy), DEP-12 (running), DEP-13 (succeeded)
            const freshEnvArt = await createArtifactFixture(owner.id, 'deployment-environment.v1');
            const freshLinkArt = await createArtifactFixture(owner.id, 'deployment-target-link.v1');
            const freshReceiptArt = await createArtifactFixture(owner.id, 'deployment-receipt.v1');
            const freshEnv = await db.deploymentEnvironment.create({
                data: {
                    projectSourceId: personalSourceRes.source.id,
                    createdByAccountId: owner.id,
                    controllerMachineId: controller.id,
                    buildMachineId: controller.id,
                    protection: 'nonProduction',
                    purpose: 'standard',
                    deployerMode: 'managers',
                    ...freshEnvArt,
                },
            });

            // Outsider cannot link target (fail-closed)
            const outsiderLink = await inTx(tx => linkDeploymentTargetInTx(tx, outsider.id, {
                serverId,
                environmentId: freshEnv.id,
                expectedRevision: 1,
                requestKey: randomUUID(),
                targetId: 'own-server',
                role: 'runtime',
                machines: [{ machineId: controller.id, installationId: controller.installationId! }],
                ...freshLinkArt,
            }));
            expect(outsiderLink).toMatchObject({ ok: false, error: 'deployment_unavailable' });

            // Measure DEP-10 on real PG17 via sqlTelemetry (exact same counter as live server)
            const linkRequestKey = randomUUID();
            const { result: linked, summary: linkTel } = await captureSqlTelemetry(() =>
                inTx(tx => linkDeploymentTargetInTx(tx, owner.id, {
                    serverId,
                    environmentId: freshEnv.id,
                    expectedRevision: 1,
                    requestKey: linkRequestKey,
                    targetId: 'own-server',
                    role: 'runtime',
                    machines: [{ machineId: controller.id, installationId: controller.installationId! }],
                    ...freshLinkArt,
                }), { isolationLevel: 'ReadCommitted' }));
            expect(linked.ok).toBe(true);
            if (!linked.ok) throw new Error(linked.error);
            const targetLinkId = linked.targetLinkId;
            const targetLinkRevision = linked.targetLinkRevision;
            const envRevision = linked.revision;
            console.info('W21A_PG17_DEP10', linkTel);
            expect(linkTel?.sqlCount, 'DEP-10 SQL collapsed from 23 SQL baseline').toBeLessThanOrEqual(12);
            expect(linkTel?.n1).toEqual([]);

            // Repeat-key replay works identically
            const replayedLink = await inTx(tx => linkDeploymentTargetInTx(tx, owner.id, {
                serverId,
                environmentId: freshEnv.id,
                expectedRevision: 1,
                requestKey: linkRequestKey,
                targetId: 'own-server',
                role: 'runtime',
                machines: [{ machineId: controller.id, installationId: controller.installationId! }],
                ...freshLinkArt,
            }), { isolationLevel: 'ReadCommitted' });
            expect(replayedLink).toMatchObject({ ok: true, targetLinkId, targetLinkRevision });

            // DEP-11: createDeploymentInTx
            const actionOperationId = randomUUID();
            const { result: deployed, summary: deployTel } = await captureSqlTelemetry(() =>
                inTx(tx => createDeploymentInTx(tx, owner.id, {
                    serverId,
                    environmentId: freshEnv.id,
                    targetLinkId,
                    expectedRevision: envRevision,
                    expectedTargetLinkRevision: targetLinkRevision,
                    requestKey: randomUUID(),
                    actionOperationId,
                    ...freshReceiptArt,
                }, 'deploy'), { isolationLevel: 'ReadCommitted' }));
            expect(deployed.ok).toBe(true);
            if (!deployed.ok || !('deploymentId' in deployed)) throw new Error('Expected deployment receipt');
            const deploymentId = deployed.deploymentId;
            let deploymentRevision = deployed.deploymentRevision;
            console.info('W21A_PG17_DEP11', deployTel);
            expect(deployTel?.sqlCount, 'DEP-11 SQL collapsed from 22 SQL baseline').toBeLessThanOrEqual(11);
            expect(deployTel?.n1).toEqual([]);

            // Stamp accepted execution for signed transitions (DEP-12 & DEP-13)
            await db.deployment.update({
                where: { id: deploymentId },
                data: {
                    acceptedControllerMachineId: controller.id,
                    acceptedControllerInstallationId: controller.installationId,
                    acceptedBuildMachineId: controller.id,
                    acceptedBuildInstallationId: controller.installationId,
                },
            });

            // DEP-12: transition -> running
            const runningBody = {
                serverId,
                environmentId: freshEnv.id,
                deploymentId,
                actionOperationId,
                machineId: controller.id,
                installationId: controller.installationId!,
                expectedRevision: deploymentRevision,
                kind: 'stage' as const,
                state: 'running' as const,
            };
            const runningProof = signMachineInstallationProof({
                privateKey: controllerKeys.secretKey,
                payload: {
                    version: 1,
                    machineId: controller.id,
                    installationId: controller.installationId!,
                    accountId: owner.id,
                    deploymentTransition: {
                        serverId,
                        environmentId: freshEnv.id,
                        deploymentId,
                        actionOperationId,
                        expectedRevision: deploymentRevision,
                        requestBodyDigest: computeDeploymentTransitionRequestDigestV1(runningBody),
                    },
                },
            });
            const { result: runRes, summary: runTel } = await captureSqlTelemetry(() =>
                inTx(tx => transitionDeploymentInTx(tx, owner.id, { ...runningBody, proof: runningProof }), { isolationLevel: 'ReadCommitted' }));
            expect(runRes.ok).toBe(true);
            if (!runRes.ok || !('deploymentRevision' in runRes)) throw new Error('Expected running revision');
            deploymentRevision = runRes.deploymentRevision;
            console.info('W21A_PG17_DEP12', runTel);
            expect(runTel?.sqlCount, 'DEP-12 SQL collapsed from 11 SQL baseline').toBeLessThanOrEqual(7);

            // DEP-13: transition -> succeeded
            const settleBody = {
                serverId,
                environmentId: freshEnv.id,
                deploymentId,
                actionOperationId,
                machineId: controller.id,
                installationId: controller.installationId!,
                expectedRevision: deploymentRevision,
                expectedTargetLinkRevision: targetLinkRevision,
                kind: 'settle' as const,
                state: 'succeeded' as const,
            };
            const settleProof = signMachineInstallationProof({
                privateKey: controllerKeys.secretKey,
                payload: {
                    version: 1,
                    machineId: controller.id,
                    installationId: controller.installationId!,
                    accountId: owner.id,
                    deploymentTransition: {
                        serverId,
                        environmentId: freshEnv.id,
                        deploymentId,
                        actionOperationId,
                        expectedRevision: deploymentRevision,
                        requestBodyDigest: computeDeploymentTransitionRequestDigestV1(settleBody),
                    },
                },
            });
            const { result: settleRes, summary: settleTel } = await captureSqlTelemetry(() =>
                inTx(tx => transitionDeploymentInTx(tx, owner.id, { ...settleBody, proof: settleProof }), { isolationLevel: 'ReadCommitted' }));
            expect(settleRes).toMatchObject({ ok: true, state: 'succeeded' });
            console.info('W21A_PG17_DEP13', settleTel);
            expect(settleTel?.sqlCount, 'DEP-13 SQL collapsed from 16 SQL baseline').toBeLessThanOrEqual(12);
        } finally {
            await client.$disconnect();
        }
    });
});
