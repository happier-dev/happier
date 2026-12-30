import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as privacyKit from 'privacy-kit';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    DEPLOYMENT_RECEIPTS_READ_BATCH_HTTP_PATH_V1,
    DeploymentReceiptListResultV1Schema,
    DeploymentReceiptReadBatchResultV1Schema,
    DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1,
    encodePlainArtifactStoredContent,
} from '@happier-dev/protocol';
import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';

describe('POST /v1/deployments/environments/deployments/read-batch (SQLite composed)', () => {
    const serverId = `srv_${'b'.repeat(32)}`;
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'deploy-receipts-batch-',
            initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: serverId, AUTH_REQUIRED_LOGIN_PROVIDERS: '',
                HANDY_MASTER_SECRET: 'disposable-receipts-batch-contract-master' },
        });
        await auth.init();
    }, 180_000);
    afterAll(async () => {
        if (harness) await harness.close();
    });

    it('reads recent deployments for 19 authorized Environments, omits 1 foreign Environment, and uses O(1) SQL (Deployment SQL = 1)', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const foreign = await db.account.create({ data: { encryptionMode: 'plain' } });
        const ownerSource = await inTx(tx => createProjectSourceInTx(tx, owner.id,
            { serverId, requestKey: randomUUID(), name: 'Owner Source', audience: [] }));
        const foreignSource = await inTx(tx => createProjectSourceInTx(tx, foreign.id,
            { serverId, requestKey: randomUUID(), name: 'Foreign Source', audience: [] }));
        if (!ownerSource.ok || !foreignSource.ok) throw new Error('Failed to create project sources');

        const ownerMachine = await db.machine.create({
            data: { id: randomUUID(), accountId: owner.id, metadata: '{}', installationId: randomUUID() },
        });
        const foreignMachine = await db.machine.create({
            data: { id: randomUUID(), accountId: foreign.id, metadata: '{}', installationId: randomUUID() },
        });

        const ownerArtifact = await createArtifact({
            actorUserId: owner.id,
            artifactId: randomUUID(),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Owner' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: 'owner' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        });
        const foreignArtifact = await createArtifact({
            actorUserId: foreign.id,
            artifactId: randomUUID(),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Foreign' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: 'foreign' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        });
        if (!ownerArtifact.ok || !foreignArtifact.ok) throw new Error('Failed to create artifacts');

        const ownerContent = { contentArtifactId: ownerArtifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        const foreignContent = { contentArtifactId: foreignArtifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };

        // Create 19 authorized Environments (env 0..17 have 3 deployments each; env 18 has 0 deployments).
        const authorizedEnvIds: string[] = [];
        const expectedTopTwoByEnv = new Map<string, readonly [string, string]>();
        for (let envIndex = 0; envIndex < 19; envIndex++) {
            const environment = await db.deploymentEnvironment.create({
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
            authorizedEnvIds.push(environment.id);
            const target = await db.deploymentTargetLink.create({
                data: {
                    environmentId: environment.id,
                    role: 'runtime',
                    sourceKind: 'host',
                    hostTargetId: 'own-server',
                    targetKind: 'ownServer',
                    state: 'configured',
                    createdByAccountId: owner.id,
                    ...ownerContent,
                },
            });
            if (envIndex < 18) {
                const oldestId = randomUUID();
                const middleId = randomUUID();
                const newestId = randomUUID();
                const baseMs = 1_700_000_000_000 + envIndex * 10_000;
                await db.deployment.createMany({
                    data: [
                        {
                            id: oldestId, environmentId: environment.id, targetLinkId: target.id,
                            operation: 'deploy', state: 'succeeded', requestKey: randomUUID(),
                            actionOperationId: randomUUID(), requestedByAccountId: owner.id,
                            requestedAt: new Date(baseMs + 100), settledAt: new Date(baseMs + 150),
                            ...ownerContent,
                        },
                        {
                            id: middleId, environmentId: environment.id, targetLinkId: target.id,
                            operation: 'deploy', state: 'failed', requestKey: randomUUID(),
                            actionOperationId: randomUUID(), requestedByAccountId: owner.id,
                            requestedAt: new Date(baseMs + 200), settledAt: new Date(baseMs + 250),
                            ...ownerContent,
                        },
                        {
                            id: newestId, environmentId: environment.id, targetLinkId: target.id,
                            operation: 'deploy', state: 'succeeded', requestKey: randomUUID(),
                            actionOperationId: randomUUID(), requestedByAccountId: owner.id,
                            requestedAt: new Date(baseMs + 300), settledAt: new Date(baseMs + 350),
                            ...ownerContent,
                        },
                    ],
                });
                expectedTopTwoByEnv.set(environment.id, [newestId, middleId]);
            }
        }

        // Create 1 unauthorized foreign Environment (N = 20 total).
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
        const foreignTarget = await db.deploymentTargetLink.create({
            data: {
                environmentId: foreignEnv.id,
                role: 'runtime',
                sourceKind: 'host',
                hostTargetId: 'own-server',
                targetKind: 'ownServer',
                state: 'configured',
                createdByAccountId: foreign.id,
                ...foreignContent,
            },
        });
        await db.deployment.create({
            data: {
                id: randomUUID(), environmentId: foreignEnv.id, targetLinkId: foreignTarget.id,
                operation: 'deploy', state: 'succeeded', requestKey: randomUUID(),
                actionOperationId: randomUUID(), requestedByAccountId: foreign.id,
                requestedAt: new Date(1_700_000_999_000), settledAt: new Date(1_700_000_999_500),
                ...foreignContent,
            },
        });

        const accountHeaders = async (id: string) => ({
            authorization: `Bearer ${await auth.createToken(id, undefined, {
                kind: 'account', authority: 'present_user', signIn: { none: 'readiness' },
            })}`,
        });
        const ownerHeaders = await accountHeaders(owner.id);
        const foreignHeaders = await accountHeaders(foreign.id);
        const app = createAuthenticatedTestApp();
        registerDeploymentRoutes(app);

        let deploymentSqlCount = 0;
        let deploymentEnvironmentSqlCount = 0;
        let totalSqlCount = 0;
        const stop = observeSqliteRequests({
            before: request => {
                totalSqlCount += 1;
                if (request.model === 'DeploymentEnvironment') deploymentEnvironmentSqlCount += 1;
                const rawQuery = request.args && typeof request.args === 'object' && 'query' in request.args
                    ? String((request.args as { query?: unknown }).query ?? '')
                    : '';
                if (request.model === 'Deployment'
                    || (rawQuery.includes('"Deployment"') || rawQuery.includes('`Deployment`'))) {
                    deploymentSqlCount += 1;
                }
            },
        });

        try {
            // Interleave the foreign Environment and include a duplicate authorized ID.
            const requestedIds = [
                ...authorizedEnvIds.slice(0, 10),
                foreignEnv.id,
                ...authorizedEnvIds.slice(10),
                authorizedEnvIds[0]!,
            ];
            const response = await app.inject({
                method: 'POST',
                url: DEPLOYMENT_RECEIPTS_READ_BATCH_HTTP_PATH_V1,
                headers: { 'x-test-user-id': owner.id },
                payload: {
                    serverId,
                    environmentIds: requestedIds,
                    limitPerEnvironment: 2,
                },
            });

            expect(response.statusCode, response.body).toBe(200);
            const parsed = DeploymentReceiptReadBatchResultV1Schema.parse(response.json());
            expect(parsed.ok).toBe(true);
            if (!parsed.ok) throw new Error(parsed.error);

            // Exactly 19 authorized Environments returned in deduplicated request order; foreign omitted.
            expect(parsed.results.map(item => item.environmentId)).toEqual(authorizedEnvIds);
            expect(parsed.results.some(item => item.environmentId === foreignEnv.id)).toBe(false);

            for (let envIndex = 0; envIndex < 18; envIndex++) {
                const entry = parsed.results[envIndex]!;
                const expectedIds = expectedTopTwoByEnv.get(entry.environmentId)!;
                expect(entry.items.map(item => item.id)).toEqual([...expectedIds]);
                expect(entry.nextCursor).toBe(expectedIds[1]);
            }
            const emptyEntry = parsed.results[18]!;
            expect(emptyEntry.items).toEqual([]);
            expect(emptyEntry.nextCursor).toBeNull();

            // O(1) SQL guarantees: Deployment table queried <= 1 time for N = 20 Environments!
            expect(deploymentSqlCount).toBe(1);
            expect(deploymentEnvironmentSqlCount).toBe(1);
            expect(totalSqlCount).toBeLessThanOrEqual(8);
        } finally {
            stop();
            await app.close();
        }

        // Bind the production bearer outside the route's SQL count. It must see
        // the requester's history and never a different Account's Environment.
        const authenticated = createAuthenticatedTestApp({ authentication: 'real' });
        registerDeploymentRoutes(authenticated);
        try {
            const payload = { serverId, environmentIds: authorizedEnvIds };
            const response = await authenticated.inject({
                method: 'POST', url: DEPLOYMENT_RECEIPTS_READ_BATCH_HTTP_PATH_V1, headers: ownerHeaders, payload,
            });
            expect(response.statusCode).toBe(200);
            const read = DeploymentReceiptReadBatchResultV1Schema.parse(response.json());
            expect(read.ok && read.results.map(entry => entry.environmentId).sort()).toEqual([...authorizedEnvIds].sort());
            const refused = await authenticated.inject({
                method: 'POST', url: DEPLOYMENT_RECEIPTS_READ_BATCH_HTTP_PATH_V1, headers: foreignHeaders, payload,
            });
            expect(refused.statusCode).toBe(200);
            expect(DeploymentReceiptReadBatchResultV1Schema.parse(refused.json())).toEqual({ ok: true, results: [] });
        } finally {
            await authenticated.close();
        }
    });

    it.each([2, 20, 1002])('matches single-Environment history with %i granted Links', async linkCount => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id,
            { serverId, requestKey: randomUUID(), name: 'Shared history', audience: [] }));
        if (!source.ok) throw new Error(source.error);
        const artifact = await db.artifact.create({
            data: {
                id: randomUUID(), accountId: owner.id, kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1,
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: 'Shared Link' })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({})),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                headerVersion: 1, bodyVersion: 1,
            },
        });
        const versions = { contentHeaderVersion: 1, contentBodyVersion: 1 };
        const content = { contentArtifactId: artifact.id, ...versions };
        const environment = await db.deploymentEnvironment.create({
            data: { projectSourceId: source.source.id, createdByAccountId: owner.id,
                protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', ...content },
        });
        const prefix = randomUUID();
        const linkIds = Array.from({ length: linkCount }, (_, index) => prefix + '-' + String(index).padStart(4, '0'));
        await db.deploymentTargetLink.createMany({ data: linkIds.map((id, index) => ({
            id, environmentId: environment.id, role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server',
            targetKind: 'ownServer', state: 'configured', createdByAccountId: owner.id,
            predecessorTargetLinkId: linkIds[index - 1], contentArtifactId: index === 0 ? artifact.id : null, ...versions,
        })) });
        await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: artifact.id,
            accountId: guest.id, accessLevel: 'view', createdByAccountId: owner.id } });
        const id = () => randomUUID().slice(1);
        const ids = ['0' + id(), '1' + id(), '2' + id(), '3' + id()];
        await db.deployment.createMany({ data: [
            { id: ids[0]!, targetLinkId: linkIds[0]!, requestedAt: new Date(500), settledAt: new Date(900) },
            { id: ids[1]!, targetLinkId: linkIds[0]!, requestedAt: new Date(600), settledAt: new Date(1000) },
            { id: ids[2]!, targetLinkId: linkIds.at(-1)!, requestedAt: new Date(600), settledAt: new Date(1000) },
            { id: ids[3]!, targetLinkId: linkIds.at(-1)!, requestedAt: new Date(700), settledAt: new Date(950) },
        ].map(row => ({ ...row, environmentId: environment.id, operation: 'deploy', state: 'succeeded',
            requestKey: randomUUID(), actionOperationId: randomUUID(), requestedByAccountId: owner.id, ...content })) });

        const app = createAuthenticatedTestApp();
        registerDeploymentRoutes(app);
        const headers = { 'x-test-user-id': guest.id };
        try {
            for (const orderBy of ['requestedAt', 'settledAt'] as const) {
                const single = await app.inject({
                    method: 'GET', url: '/v1/deployments/environments/' + environment.id + '/deployments',
                    query: { serverId, orderBy, limit: '2' }, headers,
                });
                expect(single.statusCode, single.body).toBe(200);
                const page = DeploymentReceiptListResultV1Schema.parse(single.json());
                if (!page.ok) throw new Error(page.error);
                expect(page.items.map(row => row.id)).toEqual(orderBy === 'requestedAt' ? [ids[3], ids[2]] : [ids[2], ids[1]]);

                const batch = await app.inject({
                    method: 'POST', url: DEPLOYMENT_RECEIPTS_READ_BATCH_HTTP_PATH_V1, headers,
                    payload: { serverId, environmentIds: [environment.id], orderBy, limitPerEnvironment: 2 },
                });
                expect(batch.statusCode, batch.body).toBe(200);
                expect(DeploymentReceiptReadBatchResultV1Schema.parse(batch.json())).toEqual({
                    ok: true, results: [{ environmentId: environment.id, items: page.items, nextCursor: page.nextCursor }],
                });
            }
        } finally {
            await app.close();
        }
    });

    it('supports filters (actorAccountId, requestedAtFromMs, requestedAtToMs, attemptsOnly, inProgressOnly) and returns empty for empty environmentIds', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id,
            { serverId, requestKey: randomUUID(), name: 'Filter Source', audience: [] }));
        if (!source.ok) throw new Error(source.error);
        const machine = await db.machine.create({
            data: { id: randomUUID(), accountId: owner.id, metadata: '{}', installationId: randomUUID() },
        });
        const artifact = await createArtifact({
            actorUserId: owner.id,
            artifactId: randomUUID(),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Filter' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: 'filter' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        });
        if (!artifact.ok) throw new Error(artifact.error);
        const content = { contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        const environment = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: source.source.id, createdByAccountId: owner.id,
                protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
                controllerMachineId: machine.id, ...content,
            },
        });
        const target = await db.deploymentTargetLink.create({
            data: {
                environmentId: environment.id, role: 'runtime', sourceKind: 'host',
                hostTargetId: 'own-server', targetKind: 'ownServer', state: 'configured',
                createdByAccountId: owner.id, ...content,
            },
        });
        const idOutside = randomUUID();
        const idMatched = randomUUID();
        const idOtherActor = randomUUID();
        const idSkipped = randomUUID();
        const idRunning = randomUUID();
        await db.deployment.createMany({
            data: [
                {
                    id: idOutside, environmentId: environment.id, targetLinkId: target.id,
                    operation: 'deploy', state: 'succeeded', requestKey: randomUUID(),
                    actionOperationId: randomUUID(), requestedByAccountId: owner.id,
                    requestedAt: new Date(999), ...content,
                },
                {
                    id: idMatched, environmentId: environment.id, targetLinkId: target.id,
                    operation: 'deploy', state: 'succeeded', requestKey: randomUUID(),
                    actionOperationId: randomUUID(), requestedByAccountId: owner.id,
                    requestedAt: new Date(1500), ...content,
                },
                {
                    id: idOtherActor, environmentId: environment.id, targetLinkId: target.id,
                    operation: 'deploy', state: 'succeeded', requestKey: randomUUID(),
                    actionOperationId: randomUUID(), requestedByAccountId: other.id,
                    requestedAt: new Date(1600), ...content,
                },
                {
                    id: idSkipped, environmentId: environment.id, targetLinkId: target.id,
                    operation: 'deploy', state: 'skipped', requestKey: randomUUID(),
                    actionOperationId: randomUUID(), requestedByAccountId: owner.id,
                    requestedAt: new Date(1700), ...content,
                },
                {
                    id: idRunning, environmentId: environment.id, targetLinkId: target.id,
                    operation: 'deploy', state: 'running', requestKey: randomUUID(),
                    actionOperationId: randomUUID(), requestedByAccountId: owner.id,
                    requestedAt: new Date(2500), ...content,
                },
            ],
        });

        const app = createAuthenticatedTestApp();
        registerDeploymentRoutes(app);
        try {
            const emptyRes = await app.inject({
                method: 'POST',
                url: DEPLOYMENT_RECEIPTS_READ_BATCH_HTTP_PATH_V1,
                headers: { 'x-test-user-id': owner.id },
                payload: { serverId, environmentIds: [] },
            });
            expect(emptyRes.statusCode).toBe(200);
            expect(emptyRes.json()).toEqual({ ok: true, results: [] });

            const filteredRes = await app.inject({
                method: 'POST',
                url: DEPLOYMENT_RECEIPTS_READ_BATCH_HTTP_PATH_V1,
                headers: { 'x-test-user-id': owner.id },
                payload: {
                    serverId,
                    environmentIds: [environment.id],
                    actorAccountId: owner.id,
                    requestedAtFromMs: 1000,
                    requestedAtToMs: 2000,
                    attemptsOnly: true,
                    limitPerEnvironment: 5,
                },
            });
            expect(filteredRes.statusCode, filteredRes.body).toBe(200);
            const filtered = DeploymentReceiptReadBatchResultV1Schema.parse(filteredRes.json());
            expect(filtered.ok).toBe(true);
            if (!filtered.ok) throw new Error(filtered.error);
            expect(filtered.results).toHaveLength(1);
            expect(filtered.results[0]!.items.map(item => item.id)).toEqual([idMatched]);
            expect(filtered.results[0]!.nextCursor).toBeNull();

            const runningRes = await app.inject({
                method: 'POST',
                url: DEPLOYMENT_RECEIPTS_READ_BATCH_HTTP_PATH_V1,
                headers: { 'x-test-user-id': owner.id },
                payload: {
                    serverId,
                    environmentIds: [environment.id],
                    inProgressOnly: true,
                },
            });
            expect(runningRes.statusCode, runningRes.body).toBe(200);
            const running = DeploymentReceiptReadBatchResultV1Schema.parse(runningRes.json());
            expect(running.ok).toBe(true);
            if (!running.ok) throw new Error(running.error);
            expect(running.results[0]!.items.map(item => item.id)).toEqual([idRunning]);
            expect(running.results[0]!.nextCursor).toBeNull();
        } finally {
            await app.close();
        }
    });
});
