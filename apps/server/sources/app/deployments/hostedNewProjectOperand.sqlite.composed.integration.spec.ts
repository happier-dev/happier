import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
    DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1,
    DeploymentTargetCheckResultV1Schema,
    type DeploymentHostedEnvironmentCreateInputV1,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentEnvironmentCreateResultV1Schema } from '@happier-dev/protocol';
import { SavedSecretResourceStoredContentV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';

import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { encodeSensitiveContentForAtRestStorage } from '@/app/encryption/sensitiveContentAtRestStorage';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

const serverId = `srv_${'b'.repeat(32)}`;
const pluginId = 'happier.deploy.vercel';
const reviewedRepository = {
    provider: { id: 'github', kind: 'github' as const, displayName: 'GitHub', baseUrl: 'https://github.com' },
    repository: { nameWithOwner: 'example/fresh-paste', defaultBranch: 'main' },
    protocol: 'https' as const,
};

async function storeCredential(accountId: string, consent = true) {
    const id = randomUUID();
    await db.savedSecretResource.create({
        data: {
            id,
            ownerAccountId: accountId,
            displayName: 'Vercel',
            kind: 'token',
            encryptionMode: 'plain',
            revision: 1,
            storedContent: encodeSensitiveContentForAtRestStorage({
                contentMode: 'plain',
                keyPath: ['storage', 'saved_secret_resource', id, 'v1'],
                content: {
                    t: 'plain',
                    v: {
                        v: 1,
                        name: 'Vercel',
                        kind: 'token',
                        value: 'fresh-paste-fixture-token',
                        hostedWorkerConsents: consent ? [{ service: 'always_on', purpose: 'api_deploy' }] : [],
                    },
                },
                contentSchema: SavedSecretResourceStoredContentV1Schema,
            }),
        },
    });
    return { resourceId: id, resourceRevision: 1 };
}

describe('hosted newProject operand (Fresh GitHub paste zero-Machine parity)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-hosted-new-project-',
            initEncrypt: true,
            initAuth: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: serverId, AUTH_REQUIRED_LOGIN_PROVIDERS: '' },
        });
    }, 300_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    afterEach(async () => {
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
        if (!harness) return;
        await harness.resetDbTables([
            () => db.homeAdministrationEvent.deleteMany(),
            () => db.deployment.deleteMany(),
            () => db.deploymentTargetLink.deleteMany(),
            () => db.deploymentEnvironment.deleteMany(),
            () => db.projectSource.deleteMany(),
            () => db.savedSecretResource.deleteMany(),
            () => db.artifact.deleteMany(),
            () => db.repeatKey.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.teamMembership.deleteMany(),
            () => db.team.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    async function withFixture<T>(run: (fixture: {
        account: { id: string };
        other: { id: string };
        credential: { resourceId: string; resourceRevision: number };
        post: (url: string, payload: unknown, actor?: { id: string }) => Promise<{ statusCode: number; body: string; json: <R = unknown>() => R }>;
    }) => Promise<T>): Promise<T> {
        vi.stubEnv('HAPPIER_SERVER_IDENTITY_ID', serverId);
        vi.stubEnv('HAPPIER_FEATURE_DEPLOYMENTS__ENABLED', '1');
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const credential = await storeCredential(account.id);
        return await withAuthenticatedTestApp(app => {
            registerDeploymentRoutes(app);
        }, async app => {
            const tokens = new Map<string, string>();
            const tokenFor = async (actorId: string) => {
                const existing = tokens.get(actorId);
                if (existing) return existing;
                const created = await createAccountTokenForTests(actorId, { kind: 'account', authority: 'present_user' });
                tokens.set(actorId, created);
                return created;
            };
            const post = async (url: string, payload: unknown, actor: { id: string } = account) => {
                const response = await app.inject({
                    method: 'POST',
                    url,
                    headers: { authorization: `Bearer ${await tokenFor(actor.id)}` },
                    payload,
                });
                return { statusCode: response.statusCode, body: response.body, json: <R = unknown>() => response.json<R>() };
            };
            return await run({ account, other, credential, post });
        }, { authentication: 'real' });
    }

    it('runs hosted Check and Options with reviewed newProject without writing any ProjectSource row', async () => {
        await withFixture(async ({ account, credential, post }) => {
            vi.stubGlobal('fetch', vi.fn<typeof fetch>(async url => {
                const path = new URL(String(url)).pathname;
                if (path === '/v9/projects/prj_exact/custom-environments') {
                    return Response.json({ environments: [] });
                }
                if (path === '/v9/projects/prj_exact') {
                    return Response.json({
                        id: 'prj_exact',
                        accountId: 'team_exact',
                        name: 'fresh-paste',
                        link: { type: 'github', org: 'example', repo: 'fresh-paste', repoId: 321, productionBranch: 'main' },
                    });
                }
                if (path.startsWith('/v1/integrations')) {
                    return Response.json({
                        repos: [{ id: 321, provider: 'github', namespace: 'example', slug: 'fresh-paste' }],
                    });
                }
                throw new Error(`Unexpected provider request: ${url}`);
            }));

            const newProject = {
                name: 'Fresh Paste',
                requestKey: randomUUID(),
                owner: { kind: 'account' as const, accountId: account.id },
                repository: reviewedRepository,
            };

            const optionsResponse = await post(DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, {
                serverId,
                newProject,
                controllerMachineId: null,
                target: { pluginId, localId: 'runtime' },
                hostedCredential: credential,
                fieldPath: 'providerEnvironment',
                fields: { providerAccountId: 'team_exact', projectId: 'prj_exact' },
            });
            expect(optionsResponse.statusCode, optionsResponse.body).toBe(200);
            expect(optionsResponse.json()).toMatchObject({
                options: [
                    { value: { kind: 'native', selection: { kind: 'production' } } },
                    { value: { kind: 'native', selection: { kind: 'preview' } } },
                ],
            });

            const checkResponse = await post(DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, {
                serverId,
                newProject,
                controllerMachineId: null,
                target: { pluginId, localId: 'runtime' },
                hostedCredential: credential,
                fields: {
                    providerAccountId: 'team_exact',
                    projectId: 'prj_exact',
                    providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
                },
            });
            expect(checkResponse.statusCode, checkResponse.body).toBe(200);
            const inspection = DeploymentTargetCheckResultV1Schema.parse(checkResponse.json());
            expect(inspection).toMatchObject({
                kind: 'ready',
                provider: { providerIdentity: { providerResourceId: 'prj_exact' } },
            });

            // Zero pre-confirmation ProjectSource persistence
            expect(await db.projectSource.count()).toBe(0);
            expect(await db.deploymentEnvironment.count()).toBe(0);
            expect(await db.machine.count()).toBe(0);
        });
    });

    it('refuses private Broker initial Check when newProject is passed (typed refusal, zero DB writes)', async () => {
        await withFixture(async ({ account, post }) => {
            const provider = vi.fn<typeof fetch>();
            vi.stubGlobal('fetch', provider);

            const newProject = {
                name: 'Fresh Paste',
                requestKey: randomUUID(),
                owner: { kind: 'account' as const, accountId: account.id },
                repository: reviewedRepository,
            };

            // Broker credential resourceId on hosted Check
            const brokerCredCheck = await post(DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, {
                serverId,
                newProject,
                controllerMachineId: null,
                target: { pluginId, localId: 'runtime' },
                hostedCredential: { resourceId: 'broker:vercel', resourceRevision: 1 },
                fields: { providerAccountId: 'team_exact', projectId: 'prj_exact' },
            });
            expect(brokerCredCheck.statusCode, brokerCredCheck.body).toBe(400);
            expect(brokerCredCheck.json()).toMatchObject({
                ok: false,
                errorCode: 'broker_operation_unavailable',
            });

            // Broker inspection payload with newProject
            const brokerInspectionCheck = await post(DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, {
                newProject,
                brokerInspection: { request: { operation: 'vercel.inspect' }, signature: 'invalid' },
            });
            expect(brokerInspectionCheck.statusCode, brokerInspectionCheck.body).toBe(400);
            expect(brokerInspectionCheck.json()).toMatchObject({
                ok: false,
                errorCode: 'invalid_parameters',
            });

            expect(provider).not.toHaveBeenCalled();
            expect(await db.projectSource.count()).toBe(0);
        });
    });

    it('refuses hosted Check with newProject when requester does not own the Account or uses another Account secret', async () => {
        await withFixture(async ({ account, other, credential, post }) => {
            const provider = vi.fn<typeof fetch>();
            vi.stubGlobal('fetch', provider);

            // Other account trying to check under account's owner
            const crossOwner = await post(DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, {
                serverId,
                newProject: {
                    name: 'Fresh Paste',
                    requestKey: randomUUID(),
                    owner: { kind: 'account', accountId: account.id },
                    repository: reviewedRepository,
                },
                controllerMachineId: null,
                target: { pluginId, localId: 'runtime' },
                hostedCredential: credential,
                fields: { providerAccountId: 'team_exact', projectId: 'prj_exact' },
            }, other);
            expect(crossOwner.statusCode, crossOwner.body).toBe(403);
            expect(crossOwner.json()).toMatchObject({ ok: false, errorCode: 'deployment_access_denied' });

            // Other account using account's saved secret with its own newProject owner
            const crossSecret = await post(DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, {
                serverId,
                newProject: {
                    name: 'Fresh Paste',
                    requestKey: randomUUID(),
                    owner: { kind: 'account', accountId: other.id },
                    repository: reviewedRepository,
                },
                controllerMachineId: null,
                target: { pluginId, localId: 'runtime' },
                hostedCredential: credential,
                fields: { providerAccountId: 'team_exact', projectId: 'prj_exact' },
            }, other);
            expect(crossSecret.statusCode, crossSecret.body).toBe(403);
            expect(crossSecret.json()).toMatchObject({ ok: false, errorCode: 'resource_not_found' });

            expect(provider).not.toHaveBeenCalled();
            expect(await db.projectSource.count()).toBe(0);
        });
    });

    it('creates a hosted Environment for a Team owner and rolls back a new Team project when its deployer selection is refused', async () => {
        await withFixture(async ({ account, other, post }) => {
            const member = await db.account.create({ data: { encryptionMode: 'plain' } });
            const team = await db.team.create({
                data: {
                    id: randomUUID(),
                    name: 'Engineering',
                    memberships: { create: [
                        { accountId: account.id, role: 'owner', status: 'active' },
                        { accountId: member.id, role: 'member', status: 'active' },
                    ] },
                },
            });
            const createPayload = {
                serverId,
                requestKey: randomUUID(),
                newProject: {
                    name: 'Team Repo',
                    requestKey: randomUUID(),
                    owner: { kind: 'team', teamId: team.id },
                    repository: reviewedRepository,
                },
                controllerMachineId: null,
                purpose: 'standard',
                protection: 'production',
                deployerMode: 'managers',
                name: 'Production',
                definition: { from: 'repository', ref: 'main' },
                intendedPlatform: { pluginId, localId: 'runtime' },
            } satisfies DeploymentHostedEnvironmentCreateInputV1;

            for (const actor of [member, other]) {
                const refused = await post('/v1/deployments/environments', createPayload, actor);
                expect(refused.statusCode, refused.body).toBe(403);
                expect(refused.json()).toMatchObject({ ok: false, error: 'deployment_access_denied' });
                expect(await db.projectSource.count()).toBe(0);
                expect(await db.deploymentEnvironment.count()).toBe(0);
            }

            // Deployer selection is admitted after creation of the new ProjectSource, inside the same transaction.
            const refusedDeployer = await post('/v1/deployments/environments', {
                ...createPayload,
                deployerMode: 'chosen',
                deployerPrincipals: [{ kind: 'account', accountId: other.id }],
            } satisfies DeploymentHostedEnvironmentCreateInputV1);
            expect(refusedDeployer.statusCode, refusedDeployer.body).toBe(403);
            expect(refusedDeployer.json()).toMatchObject({ ok: false, error: 'deployment_access_denied' });
            expect(await db.projectSource.count()).toBe(0);
            expect(await db.deploymentEnvironment.count()).toBe(0);

            const created = await post('/v1/deployments/environments', createPayload);
            expect(created.statusCode, created.body).toBe(200);
            const parsed = DeploymentEnvironmentCreateResultV1Schema.parse(created.json());
            if (!parsed.ok) throw new Error(created.body);

            expect(await db.projectSource.count()).toBe(1);
            expect(await db.deploymentEnvironment.count()).toBe(1);
            await expect(db.projectSource.findUniqueOrThrow({ where: { id: parsed.projectSourceId } }))
                .resolves.toMatchObject({ owner: { kind: 'team', teamId: team.id } });
            await expect(db.deploymentEnvironment.findUniqueOrThrow({ where: { id: parsed.environmentId } }))
                .resolves.toMatchObject({ projectSourceId: parsed.projectSourceId, controllerMachineId: null });
        });
    });

    it('atomically creates an Account ProjectSource and hosted Environment and supports idempotent replay', async () => {
        await withFixture(async ({ account, post }) => {
            // Success case: Account-owned reviewed newProject creates both ProjectSource + Environment atomically
            const createPayload = {
                serverId,
                requestKey: randomUUID(),
                newProject: {
                    name: 'Fresh Paste',
                    requestKey: randomUUID(),
                    owner: { kind: 'account', accountId: account.id },
                    repository: reviewedRepository,
                },
                controllerMachineId: null,
                purpose: 'standard',
                protection: 'production',
                deployerMode: 'managers',
                name: 'Production',
                definition: { from: 'repository', ref: 'main' },
                intendedPlatform: { pluginId, localId: 'runtime' },
            };
            const created = await post('/v1/deployments/environments', createPayload);
            expect(created.statusCode, created.body).toBe(200);
            const createdParsed = DeploymentEnvironmentCreateResultV1Schema.parse(created.json());
            if (!createdParsed.ok) throw new Error(created.body);

            expect(await db.projectSource.count()).toBe(1);
            expect(await db.deploymentEnvironment.count()).toBe(1);
            const envRow = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: createdParsed.environmentId } });
            expect(envRow.projectSourceId).toBe(createdParsed.projectSourceId);
            expect(envRow.controllerMachineId).toBeNull();

            // Idempotent replay with exact same requestKey + newProject returns same IDs and creates no duplicates
            const replayed = await post('/v1/deployments/environments', createPayload);
            expect(replayed.statusCode, replayed.body).toBe(200);
            expect(replayed.json()).toMatchObject({
                ok: true,
                environmentId: createdParsed.environmentId,
                projectSourceId: createdParsed.projectSourceId,
                replayed: true,
            });
            expect(await db.projectSource.count()).toBe(1);
            expect(await db.deploymentEnvironment.count()).toBe(1);

            // Backward compatibility: existing projectSourceId hosted create still works
            const existingSource = await inTx(tx => createProjectSourceInTx(tx, account.id, {
                serverId,
                requestKey: randomUUID(),
                name: 'Existing Repo',
                audience: [],
                repository: reviewedRepository,
            }));
            if (!existingSource.ok) throw new Error(existingSource.error);

            const legacyCreated = await post('/v1/deployments/environments', {
                serverId,
                requestKey: randomUUID(),
                projectSourceId: existingSource.source.id,
                controllerMachineId: null,
                purpose: 'standard',
                protection: 'nonProduction',
                deployerMode: 'managers',
                name: 'Staging',
                definition: { from: 'repository', ref: 'main' },
            });
            expect(legacyCreated.statusCode, legacyCreated.body).toBe(200);
            expect(legacyCreated.json()).toMatchObject({
                ok: true,
                projectSourceId: existingSource.source.id,
            });
            expect(await db.projectSource.count()).toBe(2);
            expect(await db.deploymentEnvironment.count()).toBe(2);
        });
    });
});
