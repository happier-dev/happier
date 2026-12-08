import { randomUUID } from 'node:crypto';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerSavedSecretResourceRoutes } from '@/app/api/routes/account/registerSavedSecretResourceRoutes';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

const serverId = `srv_${'c'.repeat(32)}`;
const checkPath = '/v1/deployments/targets/check';
const secretsPath = '/v1/account/saved-secrets/resources';
const tokenValue = 'fixture-provider-credential';
const repository = {
    provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
    repository: { nameWithOwner: 'example/backend' }, protocol: 'https' as const,
};
const normalEnvironment = { kind: 'native', selection: { kind: 'production' } };
const vercel = {
    target: { pluginId: 'happier.deploy.vercel', localId: 'runtime' },
    fields: { providerAccountId: 'team_exact', projectId: 'prj_exact', providerEnvironment: normalEnvironment },
};
const cases = [
    { ...vercel, origin: 'https://api.vercel.com', providerResourceId: 'prj_exact', method: 'GET', calls: 2,
        respond: (path: string) => path === '/v9/projects/prj_exact'
            ? { id: 'prj_exact', accountId: 'team_exact', name: 'backend', link: {
                type: 'github', org: 'example', repo: 'backend', repoId: 123, productionBranch: 'main' } }
            : { repos: [{ id: 123, provider: 'github', namespace: 'example', slug: 'backend' }] } },
    { target: { pluginId: 'happier.deploy.railway', localId: 'runtime' },
        fields: { providerAccountId: 'project', providerEnvironment: { kind: 'native', selection: {
            projectId: 'project', environmentId: 'environment', serviceId: 'service' } } },
        origin: 'https://backboard.railway.com', providerResourceId: 'service', method: 'POST', calls: 1,
        respond: () => ({ data: { serviceInstance: { serviceId: 'service', environmentId: 'environment',
            serviceName: 'backend', service: { projectId: 'project' }, source: { repo: 'example/backend' } },
        gitHubRepoAccessAvailable: { hasAccess: true } } }) },
    { target: { pluginId: 'happier.deploy.cloudflare', localId: 'workers' },
        fields: { providerAccountId: 'a'.repeat(32), providerEnvironment: { kind: 'native', selection: {
            kind: 'script', scriptName: 'backend', workerTag: 'b'.repeat(32) } } },
        origin: 'https://api.cloudflare.com', providerResourceId: 'b'.repeat(32), method: 'GET', calls: 2,
        respond: (path: string) => ({ success: true, result: path.endsWith('/triggers') ? [
            { trigger_uuid: 'trigger-selected', external_script_id: 'b'.repeat(32),
                repo_connection: { provider_type: 'github', provider_account_name: 'example', repo_name: 'backend', repo_id: '123' } },
        ] : { id: 'b'.repeat(32), name: 'backend' } }) },
    { target: { pluginId: 'happier.deploy.cloudflare', localId: 'pages' },
        fields: { providerAccountId: 'cf_account', providerEnvironment: normalEnvironment, preparedNative: { projectName: 'backend' } },
        origin: 'https://api.cloudflare.com', providerResourceId: 'cf_project', method: 'GET', calls: 1,
        respond: () => ({ success: true, result: { id: 'cf_project', name: 'backend', production_branch: 'main',
            source: { type: 'github', config: { owner: 'example', repo_name: 'backend' } } } }) },
];

async function withTargetFixture(verify: (fixture: Awaited<ReturnType<typeof targetFixture>>) => Promise<void>) {
    await withAuthenticatedTestApp(app => {
        registerDeploymentRoutes(app);
        registerSavedSecretResourceRoutes(app);
    }, async app => verify(await targetFixture(app)), { authentication: 'real' });
}

async function targetFixture(app: Parameters<typeof registerDeploymentRoutes>[0]) {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
    await db.userRelationship.createMany({ data: [
        { fromUserId: owner.id, toUserId: outsider.id, status: 'friend' },
        { fromUserId: outsider.id, toUserId: owner.id, status: 'friend' },
    ] });
    const createSource = (accountId: string) => inTx(tx => createProjectSourceInTx(tx, accountId, {
        serverId, requestKey: randomUUID(), name: 'Hosted target source', audience: [], repository,
    }));
    const source = await createSource(owner.id);
    const foreignSource = await createSource(outsider.id);
    if (!source.ok || !foreignSource.ok) throw new Error('Expected Git sources');
    const ownerToken = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
    const outsiderToken = await createAccountTokenForTests(outsider.id, { kind: 'account', authority: 'present_user' });
    const request = (method: 'GET' | 'POST', url: string, payload?: object, bearer = ownerToken, automation = false) => app.inject({
        method, url, headers: { authorization: `Bearer ${bearer}`, ...(automation ? { [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' } : {}) },
        ...(payload ? { payload } : {}),
    });
    async function save(purpose: 'api_deploy' | 'cloud_machine_wake', bearer = ownerToken, grants?: string[]) {
        const response = await request('POST', secretsPath, { resourceId: randomUUID(), displayName: 'Provider API token',
            kind: 'token', encryptionMode: 'plain', accountGrants: grants,
            storedContent: { t: 'plain', v: { v: 1, name: 'Provider API token', kind: 'token', value: tokenValue,
                hostedWorkerConsents: [{ service: 'always_on', purpose }] } } }, bearer);
        expect(response.statusCode, response.body).toBe(200);
        const { resourceId, revision } = response.json<{ resourceId: string; revision: number }>();
        return { resourceId, resourceRevision: revision };
    }
    const input = { serverId, projectSourceId: source.source.id, controllerMachineId: null, ...vercel };
    return { input, request, save, outsider, outsiderToken, foreignSourceId: foreignSource.source.id };
}

describe('Home platform target check', () => {
    let sqlite: LightSqliteHarness;
    beforeAll(async () => {
        sqlite = await createLightSqliteHarness({ tempDirPrefix: 'hosted-platform-check-', initEncrypt: true, initAuth: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: serverId, AUTH_REQUIRED_LOGIN_PROVIDERS: '' } });
    }, 180_000);
    afterEach(() => vi.unstubAllGlobals());
    afterAll(async () => { if (sqlite) await sqlite.close(); });

    it.each(cases)('checks a Git target on $origin with no Machine', async ({ target, fields, providerResourceId, method, origin, calls, respond }) => {
        await withTargetFixture(async ({ input, request, save }) => {
            const credential = await save('api_deploy');
            const upstream = vi.fn<typeof fetch>(async (url, init) => {
                expect(new URL(String(url)).origin).toBe(origin);
                expect(init?.method).toBe(method);
                expect(init?.redirect).toBe('error');
                expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${tokenValue}`);
                if (method === 'POST') {
                    const { query } = JSON.parse(new TextDecoder().decode(init?.body as Uint8Array));
                    expect(query).toMatch(/^query InspectRepository/);
                }
                return Response.json(respond(new URL(String(url)).pathname));
            });
            vi.stubGlobal('fetch', upstream);
            const response = await request('POST', checkPath, { ...input, target, fields, hostedCredential: credential });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ kind: 'ready', provider: {
                providerIdentity: { providerResourceId }, repositoryAccess: { status: 'ready' }, sourceMethod: 'gitIntegration',
                credentialPrincipal: { kind: 'account', target: { kind: 'hosted', hostedCredential: credential } },
            } });
            expect(response.body).not.toContain(tokenValue);
            expect(upstream).toHaveBeenCalledTimes(calls);
            expect(await db.machine.count()).toBe(0);
        });
    });

    it.each([
        { target: vercel.target, fieldPath: 'providerAccountId', fields: {}, origin: cases[0].origin,
            path: '/v10/projects',
            upstream: { projects: [{ id: 'prj_exact', name: 'backend', accountId: 'team_exact' }], pagination: { next: null } },
            value: 'team_exact' },
        { target: vercel.target, fieldPath: 'projectId', fields: { providerAccountId: 'team_exact' }, origin: cases[0].origin,
            path: '/v10/projects',
            upstream: { projects: [{ id: 'prj_exact', name: 'backend', accountId: 'team_exact' }], pagination: { next: 123 } },
            value: 'prj_exact', nextCursor: 'until:123' },
        { target: cases[1].target, fieldPath: 'providerEnvironment',
            fields: { providerAccountId: 'project', railwayEnvironmentId: 'environment' }, origin: cases[1].origin,
            path: '/graphql/v2', upstream: { data: { environment: { id: 'environment', projectId: 'project',
                serviceInstances: { edges: [{ node: { serviceId: 'service', serviceName: 'backend', deletedAt: null } }],
                    pageInfo: { hasNextPage: false, endCursor: null } } } } },
            value: { kind: 'native', selection: { projectId: 'project', environmentId: 'environment', serviceId: 'service' } } },
        { target: cases[2].target, fieldPath: 'providerEnvironment', fields: { providerAccountId: 'a'.repeat(32) },
            origin: cases[2].origin, path: `/client/v4/accounts/${'a'.repeat(32)}/workers/scripts`,
            upstream: { success: true, result: [{ id: 'backend', tag: 'b'.repeat(32) }] },
            value: { kind: 'native', selection: { kind: 'script', scriptName: 'backend', workerTag: 'b'.repeat(32) } } },
        { target: cases[3].target, fieldPath: 'providerEnvironment', fields: { providerAccountId: 'cf_account' },
            origin: cases[3].origin, path: null, upstream: null, value: normalEnvironment },
    ])('lists $target.pluginId/$target.localId $fieldPath on Home with no Machine', async ({ target, fieldPath, fields, origin, path, upstream, value, nextCursor }) => {
        await withTargetFixture(async ({ input, request, save }) => {
            const hostedCredential = await save('api_deploy');
            const fetchProvider = vi.fn<typeof fetch>(async (url, init) => {
                const address = new URL(String(url));
                expect(address.origin).toBe(origin);
                expect(address.pathname).toBe(path);
                expect(init?.redirect).toBe('error');
                expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${tokenValue}`);
                if (init?.method === 'POST') {
                    const { query } = JSON.parse(new TextDecoder().decode(init.body as Uint8Array));
                    expect(query).toMatch(/^query/);
                } else expect(init?.method).toBe('GET');
                return Response.json(upstream);
            });
            vi.stubGlobal('fetch', fetchProvider);
            const response = await request('POST', checkPath, { ...input, target, fields, fieldPath, hostedCredential });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ options: expect.arrayContaining([expect.objectContaining({ value })]),
                ...(nextCursor ? { nextCursor } : {}) });
            expect(response.body).not.toContain(tokenValue);
            expect(fetchProvider).toHaveBeenCalledTimes(path === null ? 0 : 1);
            expect(await db.machine.count()).toBe(0);
        });
    });

    it('refuses a hosted options request without consent, with foreign custody, or for a non-hosted target', async () => {
        await withTargetFixture(async ({ input, request, save, outsider, outsiderToken, foreignSourceId }) => {
            const body = { ...input, fieldPath: 'projectId' };
            const owned = await save('api_deploy', undefined, [outsider.id]);
            const wrong = await save('cloud_machine_wake');
            const upstream = vi.fn<typeof fetch>();
            vi.stubGlobal('fetch', upstream);
            for (const [payload, bearer, status, code] of [
                [body, undefined, 400, 'invalid_parameters'],
                [{ ...body, hostedCredential: wrong }, undefined, 403, 'hosted_worker_use_not_allowed'],
                [{ ...body, projectSourceId: foreignSourceId, hostedCredential: owned }, outsiderToken, 403, 'resource_not_found'],
                [{ ...body, hostedCredential: owned, target: { ...body.target, localId: 'upload' } }, undefined, 404, 'target_unavailable'],
                [{ ...body, fields: {}, hostedCredential: owned }, undefined, 400, 'missing_option_dependency'],
            ] as const) {
                const response = await request('POST', checkPath, payload, bearer);
                expect(response.statusCode, response.body).toBe(status);
                expect(response.json()).toMatchObject({ ok: false, errorCode: code,
                    ...(code === 'missing_option_dependency' ? { details: { requiredDraftPath: 'providerAccountId' } } : {}) });
            }
            expect(upstream).not.toHaveBeenCalled();
        });
    });

    it('refuses missing, wrong-purpose, and foreign credentials before provider HTTP', async () => {
        await withTargetFixture(async ({ input, request, save, outsider, outsiderToken, foreignSourceId }) => {
            const granted = await save('api_deploy', undefined, [outsider.id]);
            const wrong = await save('cloud_machine_wake');
            const outsiderCredential = await save('api_deploy', outsiderToken);
            const upstream = vi.fn<typeof fetch>();
            vi.stubGlobal('fetch', upstream);
            for (const [body, bearer, status, code] of [
                [input, undefined, 400, 'invalid_parameters'],
                [{ ...input, hostedCredential: { ...granted, resourceRevision: granted.resourceRevision + 1 } }, undefined, 409, 'resource_changed'],
                [{ ...input, hostedCredential: wrong }, undefined, 403, 'hosted_worker_use_not_allowed'],
                [{ ...input, hostedCredential: { ...granted, resourceId: randomUUID() } }, undefined, 403, 'resource_not_found'],
                [{ ...input, projectSourceId: foreignSourceId, hostedCredential: granted }, outsiderToken, 403, 'resource_not_found'],
                [{ ...input, hostedCredential: outsiderCredential }, outsiderToken, 404, 'deployment_unavailable'],
            ] as const) {
                const response = await request('POST', checkPath, body, bearer);
                expect(response.statusCode, response.body).toBe(status);
                expect(response.json()).toMatchObject({ ok: false, errorCode: code });
            }
            const automated = await request('POST', checkPath, { ...input, hostedCredential: granted }, undefined, true);
            expect(automated.statusCode, automated.body).toBe(403);
            expect(automated.json()).toMatchObject({ errorCode: 'deployment_access_denied' });
            expect(upstream).not.toHaveBeenCalled();
        });
    });

    it('lists hosted consent for the owner without listing the token or presenting a shared grant as hosted consent', async () => {
        await withTargetFixture(async ({ request, save, outsider, outsiderToken }) => {
            const credential = await save('api_deploy', undefined, [outsider.id]);
            const legacy = await request('GET', secretsPath);
            expect(legacy.statusCode, legacy.body).toBe(200);
            expect(legacy.body).not.toContain('hostedWorkerConsents');
            const selectionPath = `${secretsPath}?includeHostedWorkerConsents=true`;
            const owner = await request('GET', selectionPath);
            expect(owner.statusCode, owner.body).toBe(200);
            expect(owner.json().resources).toContainEqual(expect.objectContaining({ relationship: 'owner',
                revision: credential.resourceRevision, hostedWorkerConsents: [{ service: 'always_on', purpose: 'api_deploy' }] }));
            expect(owner.body).not.toContain(tokenValue);
            const recipient = await request('GET', selectionPath, undefined, outsiderToken);
            expect(recipient.statusCode, recipient.body).toBe(200);
            expect(recipient.json().resources).toContainEqual(expect.objectContaining({ relationship: 'recipient' }));
            expect(recipient.body).not.toContain('hostedWorkerConsents');
            expect(recipient.body).not.toContain(tokenValue);
        });
    });
});
