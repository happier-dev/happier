import axios from 'axios';
import fastify from 'fastify';
import { readFile } from 'node:fs/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { createConnectedAccountHttpPurposeHost, createStablePluginHttpHost } from '@happier-dev/cli-common/plugins/http';
import { ActionExecuteResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { readPluginActionError } from '@happier-dev/protocol/plugins/actions/invocation';
import { createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { DeploymentTargetLinkCreateIntentInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, readDeploymentTargetLinkArtifactV1 } from '@happier-dev/deployment-protocol';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createPlainAccountArtifactHttpBoundary } from '@/api/artifacts/accountArtifactStore.testkit';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createRuntimeTargetForHost, prepareRuntimeTargetCreateForHost, resolveRuntimeTargetCreateInputForHost } from './runtimeTargetCreateForHost';
import { projectContributedActionFailure } from '@/plugins/runtime/invocation/actions/contributedActionFailure';
import { createDaemonDeploymentActionDeps } from './createDaemonDeploymentActionDeps';
import { createOwnServerDeploymentRuntimeForHost } from './targets/ownServer/ownServerDeploymentHostRuntime';
import { prepareTargetLinkForHost } from './prepareTargetLinkForHost';
import { readDeploymentTargetV1 } from './targets/deploymentTargetCatalog';
import { createContributedDeploymentTargetForHost } from './targets/contributedDeploymentTargetForHost';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import * as cloudflare from '../../../../packages/plugins/deploy-cloudflare/src/index';
import * as vercel from '../../../../packages/plugins/deploy-vercel/src/index';
import { PLUGIN_MANIFEST as machineVercel } from '../../../../packages/plugins/machine-vercel/src/manifest';
import * as railway from '../../../../packages/plugins/deploy-railway/src/index';
import { PLUGIN_MANIFEST as machineRailway } from '../../../../packages/plugins/machine-railway/src/manifest';

afterEach(() => vi.restoreAllMocks());

async function authoredFixtureFiles(
    packageName: 'deploy-cloudflare' | 'deploy-vercel' | 'deploy-railway' | 'machine-railway',
    manifest: typeof vercel.manifest,
) {
    const assets = (manifest.contributes.resources ?? []).filter(resource => resource.kind === 'asset');
    return {
        [manifest.entrypoints!.daemon!]: 'export function activate() {}',
        ...Object.fromEntries(await Promise.all(assets.map(async resource => [resource.path,
            await readFile(new URL(`../../../../packages/plugins/${packageName}/${resource.path}`, import.meta.url))]))),
    };
}

it('uses the same Pages connection after granting repository access, and distinguishes a refused API key', async () => {
    const target = cloudflare.manifest.contributes.deploymentTargets?.find(item => item.id === 'pages');
    if (target?.role !== 'runtime') throw new Error('Expected the Pages runtime target');
    const source = { kind: 'plugin' as const, contribution: { pluginId: cloudflare.manifest.id, localId: target.id } };
    const account = { service: { pluginId: cloudflare.manifest.id, localId: 'cloudflare' }, accountId: 'profile' };
    const request = DeploymentTargetLinkCreateIntentInputV1Schema.parse({ serverId: 'home', environmentId: 'environment',
        expectedRevision: 1, requestKey: 'cloudflare-pages-review', targetId: target.id, targetKind: target.targetKind,
        role: 'runtime', machines: [], source, providerCreate: {
            credentialRef: account, credentialPrincipal: { kind: 'account', accountId: 'requester',
                purpose: { consumer: { pluginId: cloudflare.manifest.id, localId: 'pages-create' }, purpose: 'deploy.manage' },
                target: { kind: 'account', account } },
            providerAccountId: 'workspace', resourceName: 'new-pages', sourceMethod: 'gitIntegration', productionBranch: 'release/stable',
            repository: { kind: 'github', deployment: 'https://github.com', repository: 'owner/repo' },
            providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
        } });
    const nativeSource = { type: 'github', config: { owner: 'owner', repo_name: 'repo', production_branch: 'release/stable' } };
    let access: 'missing' | 'granted' | 'key-refused' = 'missing';
    const authorization = 'Bearer fixture-pages-token';
    const requests = vi.fn(async (http: import('@happier-dev/plugin-sdk/http').HttpRequest) => {
        expect(http.headers?.authorization).toBe(authorization);
        expect(http.method).toBe('POST');
        expect(new URL(http.url).pathname).toBe('/client/v4/accounts/workspace/pages/projects');
        expect(JSON.parse(new TextDecoder().decode(http.body))).toMatchObject({
            name: 'new-pages', production_branch: 'release/stable', source: nativeSource,
        });
        return { status: access === 'granted' ? 200 : 401, headers: {}, finalUrl: http.url,
            body: new TextEncoder().encode(JSON.stringify(access === 'granted'
                ? { success: true, result: { id: 'new-pages-id', name: 'new-pages', production_branch: 'release/stable', source: nativeSource } }
                : { success: false, errors: [access === 'missing'
                    ? { code: 8000011, message: 'There is an internal issue with your Cloudflare Pages Git installation' }
                    : { code: 10000, message: 'Authentication error' }] })) };
    });
    const host = createStablePluginHttpHost({
        purposeHost: createConnectedAccountHttpPurposeHost({ bind: () => ({
            async materialize() { return { kind: 'httpHeaders', headers: { authorization } }; },
        }) }),
        adapter: { request: requests, async openWebSocket() { throw new Error('Not used'); } },
    });
    const http = host.bind({ plugin: { id: cloudflare.manifest.id }, signal: new AbortController().signal,
        isOccurrenceCurrent: () => true }, {});
    const kit = await createPluginTestkit({ manifest: cloudflare.manifest, module: cloudflare, services: { http } });
    const mounted = await createAuthoredAdmittedPluginRuntimeFixture({
        plugins: [{ manifest: cloudflare.manifest, files: await authoredFixtureFiles('deploy-cloudflare', cloudflare.manifest),
            instantiateCommittedModule: () => ({ activate: cloudflare.activate }) }],
        resolveContributes: async happyHomeDir => createResolvedContributionRegistry(projectLoadedPluginContributes({
            loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external' })),
    });
    try {
        const declaration = readDeploymentTargetV1(source, mounted.registry.contributes.deploymentTargets);
        const signal = new AbortController().signal;
        const prepare = (input: typeof request) => resolveRuntimeTargetCreateInputForHost(input, declaration, {
            context: { signal },
            async readRepository() { throw new Error('The review cannot use the requester’s own Forge visibility'); },
            async executeSourceReadAction(action, input, context) {
                expect(context.signal).toBe(signal);
                expect(input).toMatchObject({ credentialPrincipal: { kind: 'account', accountId: 'requester' } });
                try {
                    return { ok: true, result: await kit.invokeAction(action.localId, StrictJsonValueSchema.parse(input)) };
                } catch (error) {
                    const failure = readPluginActionError(error);
                    if (!failure) throw error;
                    return projectContributedActionFailure({ errorCode: failure.code, error: failure.message,
                        retryable: failure.retryable, data: failure.data });
                }
            },
        });
        const upload = { ...request, providerCreate: { ...request.providerCreate, sourceMethod: 'upload' as const } };
        expect(prepareRuntimeTargetCreateForHost(await prepare(upload), declaration).children)
            .toContainEqual(expect.objectContaining({ role: 'create', input: expect.objectContaining({ sourceMethod: 'upload' }) }));
        const reviewedInput = await prepare(request);
        const plan = prepareRuntimeTargetCreateForHost(reviewedInput, declaration);
        expect(plan.approvalPreview.deploymentReview).toMatchObject({ platformCreate: {
            resourceName: 'new-pages', repository: 'owner/repo', productionBranch: 'release/stable', followsBranch: true,
        } });
        expect(requests).not.toHaveBeenCalled();

        const createPort = (input: typeof reviewedInput) => createHostReviewedChildPortV1({
            actionId: 'deployments.targets.link', input, context: {},
            plan: prepareRuntimeTargetCreateForHost(input, declaration), reviewAdmitted: true, async execute(envelope) {
                const invocation = getActionSpec('action.invoke').inputSchema.parse(envelope);
                try {
                    return { ok: true, result: await kit.invokeAction(invocation.action.localId, StrictJsonValueSchema.parse(invocation.input)) };
                } catch (error) {
                    const failure = readPluginActionError(error);
                    if (!failure) throw error;
                    return projectContributedActionFailure({ errorCode: failure.code, error: failure.message,
                        retryable: failure.retryable, data: failure.data });
                }
            } });
        const operations = createHostActionOperationRuntime({ machineId: 'machine-a', serverId: 'home',
            resolveAccountId: async () => 'requester' });
        const create = (input = reviewedInput) => operations.runActionOperation({
            actionId: 'deployments.targets.link', input,
            context: { actionRequestId: input.requestKey, hostReviewedChild: createPort(input) },
            async execute(context) {
                const created = await createRuntimeTargetForHost(input, context);
                return created.ok ? { ok: true, result: created.recovery } : created;
            },
        });
        const refused = await create();
        expect(refused).toMatchObject({ ok: false, errorCode: 'needsGitAccess', effectAttempted: false,
            details: { grantUrl: 'https://dash.cloudflare.com/?to=/workspace/workers-and-pages/create/pages' },
            failureCause: { httpStatus: 401, nativeErrorCode: '8000011' },
        });

        access = 'granted';
        await expect(create()).resolves.toMatchObject({ ok: true, result: { provisioned: true, provider: {
            sourceMethod: 'gitIntegration', providerResourceOrigin: 'created',
            providerIdentity: { providerResourceId: 'new-pages-id' },
            repositoryAccess: { status: 'ready', repository: request.providerCreate.repository },
        } } });

        access = 'key-refused';
        const unauthorized = await create({ ...reviewedInput, requestKey: 'cloudflare-pages-key-refused' });
        expect(unauthorized).toMatchObject({ ok: false, errorCode: 'credential_unavailable',
            failureCause: { httpStatus: 401, nativeErrorCode: '10000' },
        });
        expect(unauthorized).not.toHaveProperty('details.grantUrl');
        expect(requests).toHaveBeenCalledTimes(3);
    } finally { await mounted.dispose(); await kit.dispose(); }
});

it('carries a Cloudflare Workers repository refusal through reviewed Link without a provider write', async () => {
    const source = { kind: 'plugin' as const, contribution: { pluginId: cloudflare.manifest.id, localId: 'workers' } };
    const account = { service: { pluginId: cloudflare.manifest.id, localId: 'cloudflare' }, accountId: 'profile' };
    const request = DeploymentTargetLinkCreateIntentInputV1Schema.parse({ serverId: 'home', environmentId: 'environment',
        expectedRevision: 1, requestKey: 'cloudflare-git-create', targetId: 'workers', targetKind: 'cloudflare-workers',
        role: 'runtime', machines: [], source, providerCreate: {
            credentialRef: account, credentialPrincipal: { kind: 'account', accountId: 'requester',
                purpose: { consumer: { pluginId: cloudflare.manifest.id, localId: 'workers-create' }, purpose: 'deploy.manage' },
                target: { kind: 'account', account } },
            providerAccountId: 'workspace', resourceName: 'new-worker', sourceMethod: 'gitIntegration', productionBranch: 'release/stable',
            repository: { kind: 'github', deployment: 'https://github.com', repository: 'owner/repo' },
            providerEnvironment: { kind: 'native', selection: { kind: 'script', scriptName: 'new-worker',
                builds: { namespaceId: '301', repositoryId: '702' } } },
        } });
    const nativeWrites: string[] = [];
    const kit = await createPluginTestkit({ manifest: cloudflare.manifest, module: cloudflare, services: {
        http: createPluginHttpFixture({ async request(http) {
            const url = new URL(http.url);
            if (http.method !== 'GET') nativeWrites.push(url.pathname);
            if (url.pathname.endsWith('/builds/tokens')) return { status: 200, headers: {},
                body: new TextEncoder().encode(JSON.stringify({ success: true,
                    result: [{ build_token_uuid: '42c231bf-fa21-41e4-94e8-5de1b555ba20' }], result_info: { total_pages: 1 } })) };
            if (http.method === 'GET') {
                expect(url.pathname).toBe('/client/v4/accounts/workspace/builds/repos/github/301/702/config_autofill');
                expect(url.searchParams.get('branch')).toBe('release/stable');
            }
            return { status: 404, headers: {},
                body: new TextEncoder().encode(JSON.stringify({ success: false, errors: [{ code: 8000008 }] })) };
        } }),
    } });
    const mounted = await createAuthoredAdmittedPluginRuntimeFixture({
        plugins: [{ manifest: cloudflare.manifest, files: await authoredFixtureFiles('deploy-cloudflare', cloudflare.manifest),
            instantiateCommittedModule: () => ({ activate: cloudflare.activate }) }],
        resolveContributes: async happyHomeDir => createResolvedContributionRegistry(projectLoadedPluginContributes({
            loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external' })),
    });
    try {
        const target = readDeploymentTargetV1(source, mounted.registry.contributes.deploymentTargets);
        const plan = prepareRuntimeTargetCreateForHost(request, target);
        const port = createHostReviewedChildPortV1({ actionId: 'deployments.targets.link', input: request, context: {}, plan,
            reviewAdmitted: true, async execute(envelope) {
                const invocation = getActionSpec('action.invoke').inputSchema.parse(envelope);
                try {
                    return { ok: true, result: await kit.invokeAction(invocation.action.localId, StrictJsonValueSchema.parse(invocation.input)) };
                } catch (error) {
                    const failure = readPluginActionError(error);
                    if (!failure) throw error;
                    return projectContributedActionFailure({ errorCode: failure.code, error: failure.message,
                        retryable: failure.retryable, data: failure.data });
                }
            } });
        const operations = createHostActionOperationRuntime({ machineId: 'machine-a', serverId: 'home',
            resolveAccountId: async () => 'requester' });
        const result = await operations.runActionOperation({ actionId: 'deployments.targets.link', input: request,
            context: { actionRequestId: 'cloudflare-git-create', hostReviewedChild: port },
            async execute(context) {
                const created = await createRuntimeTargetForHost(request, context);
                return created.ok ? { ok: true, result: created.recovery } : created;
            },
        });
        expect(nativeWrites).toEqual([]);
        expect(result).toMatchObject({ ok: false, errorCode: 'needsGitAccess',
            details: { grantUrl: expect.stringContaining('dash.cloudflare.com') },
            failureCause: { httpStatus: 404, nativeErrorCode: '8000008' } });
        expect(result).not.toHaveProperty('effectAttempted', true);
    } finally { await mounted.dispose(); await kit.dispose(); }
});

it('retains a real Vercel Create choice through protected storage and omitted-method preparation', async () => {
    const boundary = createPlainAccountArtifactHttpBoundary();
    // The external Account-mode read is plain; the Artifact codec and storage path remain real.
    const artifacts = createAccountArtifactStore({ credentials: boundary.credentials, getAccountEncryptionMode: async () => 'plain' });
    const origin = 'https://source-method.test';
    const environment = createDeploymentEnvironmentDetailV1();
    environment.environment.owner = { kind: 'account', accountId: 'owner' };
    environment.environment.controllerMachineId = 'machine-a';
    environment.content.definition = { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'a'.repeat(64)}`,
        document: 'services: {}', profiles: [], services: [] };
    const account = { service: { pluginId: machineVercel.id, localId: 'vercel-account' }, accountId: 'profile' };
    const principal = { kind: 'account' as const, accountId: 'owner', purpose: {
        consumer: { pluginId: vercel.manifest.id, localId: 'project-create' }, purpose: 'deploy.manage' },
        target: { kind: 'account' as const, account } };
    const source = { kind: 'plugin' as const, contribution: { pluginId: vercel.manifest.id, localId: 'runtime' } };
    const request = DeploymentTargetLinkCreateIntentInputV1Schema.parse({ serverId: 'home',
        environmentId: environment.environment.id, expectedRevision: environment.environment.revision,
        requestKey: 'upload-create', targetId: 'runtime', targetKind: 'vercel', role: 'runtime', machines: [], source,
        providerCreate: { credentialRef: account, credentialPrincipal: principal, providerAccountId: 'team_exact',
            providerEnvironment: { kind: 'native', selection: { kind: 'production' } }, resourceName: 'upload-app', sourceMethod: 'upload' } });
    const kit = await createPluginTestkit({ manifest: vercel.manifest, module: vercel, services: {
        http: createPluginHttpFixture({ async request() { return { status: 200, headers: {},
            body: new TextEncoder().encode(JSON.stringify({ id: 'prj_created', accountId: 'team_exact', name: 'upload-app' })) }; } }),
    } });
    const mounted = await createAuthoredAdmittedPluginRuntimeFixture({
        plugins: [{ manifest: vercel.manifest, files: await authoredFixtureFiles('deploy-vercel', vercel.manifest),
            instantiateCommittedModule: () => ({ activate: vercel.activate }) }],
        resolveContributes: async happyHomeDir => createResolvedContributionRegistry(projectLoadedPluginContributes({
            loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external' })),
    });
    const app = fastify();
    // The reviewed child crosses HTTP; Vercel's Action and HTTP result mapping remain real.
    app.post('/child', async req => {
        const { input } = req.body as { input: unknown };
        const invocation = getActionSpec('action.invoke').inputSchema.parse(input);
        return { ok: true, result: await kit.invokeAction(invocation.action.localId, StrictJsonValueSchema.parse(invocation.input)) };
    });
    try {
        const target = readDeploymentTargetV1(source, mounted.registry.contributes.deploymentTargets);
        const { sourceMethod: _upload, ...providerCreate } = request.providerCreate;
        const gitPlan = prepareRuntimeTargetCreateForHost({ ...request, providerCreate: {
            ...providerCreate, repository: { kind: 'github', deployment: 'https://github.com', repository: 'owner/repo' },
            productionBranch: 'main',
        } }, target);
        expect(gitPlan.children[0]?.input).toMatchObject({ sourceMethod: 'gitIntegration' });
        expect(gitPlan.approvalPreview.deploymentReview).toMatchObject({ platformCreate: { followsBranch: true } });
        const plan = prepareRuntimeTargetCreateForHost(request, target);
        // Every provider's create reads as the same decision: the new resource and its platform, never provider ids.
        expect(plan.approvalPreview).toEqual({ deploymentReview: { platformCreate: { platformName: 'Vercel', resourceName: 'upload-app' } } });
        const operations = createHostActionOperationRuntime({ machineId: 'machine-a', serverId: 'home', resolveAccountId: async () => 'owner' });
        const result = await operations.runActionOperation({ actionId: 'deployments.targets.link', input: request,
            context: { actionRequestId: 'create-upload', hostReviewedChild: createHostReviewedChildPortV1({
                actionId: 'deployments.targets.link', input: request, context: {}, plan,
                async execute(input) {
                    const response = await app.inject({ method: 'POST', url: '/child', payload: { input } });
                    expect(response.statusCode, response.body).toBe(200);
                    return ActionExecuteResultSchema.parse(response.json());
                },
            }) },
            execute: async context => {
                // Execution may only use the exact child retained at admission.
                const created = await createRuntimeTargetForHost({ ...request, providerCreate: {
                    ...request.providerCreate, resourceName: 'unreviewed-name',
                } }, context);
                if (!created.ok) return created;
                return { ok: true, result: created.recovery };
            },
        });
        expect.soft(result).toMatchObject({ ok: true, result: { provider: { sourceMethod: 'upload', providerResourceOrigin: 'created' } } });
        if (!result.ok) throw new Error(result.errorCode);
        const { DeploymentTargetLinkProviderIntentInputV1Schema } = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
        const intent = DeploymentTargetLinkProviderIntentInputV1Schema.parse(result.result);
        vi.spyOn(axios, 'request').mockImplementation(async request => {
            const path = new URL(request.url!).pathname;
            if (path === '/v1/deployments/targets/list') return { status: 200, data: { ok: true, items: [], nextCursor: null, coverage: 'complete' } };
            throw new Error(`Unexpected Home request: ${path}`);
        });
        const prepared = await prepareTargetLinkForHost({ input: intent, context: {}, acknowledgedCreate: true }, {
            serverHttpBaseUrl: origin, artifacts, assertCurrent: async () => {},
            artifactAuthorization: () => async () => ({ Authorization: `Bearer ${boundary.credentials.token}` }),
            readMetadata: async () => ({ ok: true, environment: environment.environment, targetLinks: [] }),
        });
        if ('ok' in prepared) throw new Error('Expected a new provider association');
        const link = createDeploymentTargetLinkHeaderV1({ id: 'created-link', environmentId: prepared.environmentId,
            source, role: 'runtime', targetKind: 'vercel', machines: [], members: [], createdByAccountId: 'owner',
            contentArtifactId: prepared.contentArtifactId, contentHeaderVersion: prepared.contentHeaderVersion,
            contentBodyVersion: prepared.contentBodyVersion });
        const artifact = await runWithServerHttpBaseUrl(origin, () => artifacts.read(link.contentArtifactId,
            { prepareRecipients: false, includeSharedAudience: false }));
        const reopened = readDeploymentTargetLinkArtifactV1(link, artifact);
        expect.soft(reopened).toMatchObject({ ok: true, content: { sourceMethod: 'upload', providerResourceOrigin: 'created' } });
        if (!reopened.ok) throw new Error('Expected reopened protected provider content');
        environment.environment.runtimeTargetLinkId = link.id;
        environment.targetLinks = [{ targetLink: link, content: reopened.content }];
        const targetHost = createContributedDeploymentTargetForHost({ credentials: boundary.credentials, serverId: 'home',
            machineId: 'machine-a', serverHttpBaseUrl: origin, readEnvironment: async () => environment,
            readEnvironmentMetadata: async () => { throw new Error('Preparation already has Environment custody'); },
            readTargetLink: async () => { throw new Error('Preparation already has Link custody'); },
            readReceipt: async () => { throw new Error('Preparation must not read a receipt'); },
            readPreparedDeploymentContent: async () => { throw new Error('Preparation authors a candidate'); },
            assertCurrent: async () => {}, resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
            acquirePluginRuntimeRegistryLease: () => mounted.controller.acquireRuntimeRegistry({ resolveRuntimeRegistry: async () => mounted.registry }),
            createCandidate: async () => ({ contentArtifactId: 'candidate', contentHeaderVersion: 1, contentBodyVersion: 1 }),
            writeTransition: async () => { throw new Error('Preparation must not write a transition'); },
        });
        const prepare = (sourceMethod?: 'upload' | 'gitIntegration') => targetHost.prepareCandidate({
            environmentId: environment.environment.id, targetLinkId: link.id, context: {}, ...(sourceMethod ? { sourceMethod } : {}),
        }, environment);
        expect.soft(await prepare()).toMatchObject({ ok: true, content: { sourceMethod: 'upload' } });
        expect(await prepare('gitIntegration')).toMatchObject({ ok: true, content: { sourceMethod: 'gitIntegration' } });
        // COR4-164 (#164): an agent Session's Home-minted root reaches preparation with the Session host's
        // projected same-Account custody (requesterAccountProjection), not a dispatched requester context.
        const sessionCarrier = (accountId: string) => {
            const carrier = { v: 1, token: 'session-root', binding: { accountId, actionId: 'deployments.deploy' } };
            Object.defineProperty(carrier, 'requesterAccountProjection', { value: { accountId }, enumerable: false });
            return carrier as unknown as NonNullable<Parameters<typeof targetHost.prepareCandidate>[0]['context']['externalActionExecutionAuthorization']>;
        };
        const ownerAccountId = readAccountIdFromToken(boundary.credentials.token);
        if (!ownerAccountId) throw new Error('Expected a credential owner');
        expect.soft(await targetHost.prepareCandidate({ environmentId: environment.environment.id, targetLinkId: link.id,
            context: { externalActionExecutionAuthorization: sessionCarrier(ownerAccountId) } }, environment))
            .toMatchObject({ ok: true, content: { sourceMethod: 'upload' } });
        // Another Account's carrier never borrows this host's credentials, and a bare root without custody stays refused.
        await expect(targetHost.prepareCandidate({ environmentId: environment.environment.id, targetLinkId: link.id,
            context: { externalActionExecutionAuthorization: sessionCarrier('someone-else') } }, environment))
            .rejects.toMatchObject({ code: 'action_forbidden' });
        const bare = sessionCarrier(ownerAccountId);
        await expect(targetHost.prepareCandidate({ environmentId: environment.environment.id, targetLinkId: link.id,
            context: { externalActionExecutionAuthorization: { ...bare } } }, environment))
            .rejects.toMatchObject({ code: 'action_forbidden' });
        delete reopened.content.sourceMethod;
        expect(await prepare()).toMatchObject({ ok: true, content: { sourceMethod: 'gitIntegration' } });
    } finally { await app.close(); await mounted.dispose(); await kit.dispose(); }
});

it.each([
    { targetKind: 'vercel', localId: 'runtime', plugin: vercel, packageName: 'deploy-vercel', stored: false },
    { targetKind: 'vercel', localId: 'runtime', plugin: vercel, packageName: 'deploy-vercel', stored: true },
    { targetKind: 'cloudflare-pages', localId: 'pages', plugin: cloudflare, packageName: 'deploy-cloudflare', stored: true },
    { targetKind: 'cloudflare-workers', localId: 'workers', plugin: cloudflare, packageName: 'deploy-cloudflare', stored: true },
] as const)('admits $targetKind Link from the Environment definition (stored Compose: $stored)', async ({ targetKind, localId, plugin, packageName, stored }) => {
    const boundary = createPlainAccountArtifactHttpBoundary();
    const artifacts = createAccountArtifactStore({ credentials: boundary.credentials, getAccountEncryptionMode: async () => 'plain' });
    const environment = createDeploymentEnvironmentDetailV1();
    environment.environment.owner = { kind: 'account', accountId: 'owner' };
    if (stored) environment.content.definition = { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'a'.repeat(64)}`,
        document: 'services: {}', profiles: [], services: [] };
    const { contentArtifactId: id, contentHeaderVersion: headerVersion, contentBodyVersion: bodyVersion } = environment.environment;
    boundary.rows.set(id, { id, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion, bodyVersion, seq: 1, createdAt: 1, updatedAt: 1,
        header: encodePlainArtifactStoredContent({ kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: environment.content.name }),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(environment.content) }) });
    const account = { service: { pluginId: machineVercel.id, localId: 'vercel-account' }, accountId: 'profile' };
    const productionBranchOutcome = { status: 'defaultKept' as const, branch: 'main', requestedBranch: 'release',
        failureCause: { phase: 'deployment.provider.branch', errorClass: 'Error', errorCode: 'branch_missing', httpStatus: 400 } };
    const source = { kind: 'plugin' as const, contribution: { pluginId: plugin.manifest.id, localId } };
    const provider = { credentialPrincipal: { kind: 'account' as const, accountId: 'owner', purpose: {
        consumer: { pluginId: vercel.manifest.id, localId: 'project-create' }, purpose: 'deploy.manage' },
        target: { kind: 'account' as const, account } },
        providerIdentity: { providerAccountId: 'team_exact', providerResourceId: 'prj_created', providerEnvironment: 'production' },
        providerEnvironment: { kind: 'native' as const, selection: { kind: 'production' as const } }, sourceMethod: 'gitIntegration' as const,
        preparedNative: { projectName: 'created-app', productionBranchOutcome } };
    const requests: string[] = [];
    vi.spyOn(axios, 'request').mockImplementation(async request => {
        const path = new URL(request.url!).pathname;
        requests.push(path);
        if (path === '/v1/deployments/targets/list') return { status: 200,
            data: { ok: true, items: [], nextCursor: null, coverage: 'complete' } };
        if (path.endsWith('/targets')) return { status: 200, data: { ok: true,
            environmentId: environment.environment.id, revision: 2, targetLinkId: 'created-link', targetLinkRevision: 1 } };
        if (request.method === 'GET') return { status: 200, data: { ok: true, environment: environment.environment, targetLinks: [] } };
        throw new Error(`Unexpected Home request: ${path}`);
    });
    const host = { credentials: boundary.credentials, serverId: 'home', serverHttpBaseUrl: 'https://branch-result.test', machineId: 'machine-a' };
    const runtime = createOwnServerDeploymentRuntimeForHost({ ...host,
        resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }) });
    const mounted = await createAuthoredAdmittedPluginRuntimeFixture({
        plugins: [{ manifest: plugin.manifest, files: await authoredFixtureFiles(packageName, plugin.manifest),
            instantiateCommittedModule: () => ({ activate: plugin.activate }) }],
        resolveContributes: async happyHomeDir => createResolvedContributionRegistry(projectLoadedPluginContributes({
            loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external' })),
    });
    try {
        const deps = createDaemonDeploymentActionDeps({ ...host, accountArtifacts: artifacts, runtime,
            acquirePluginRuntimeRegistryLease: () => mounted.controller.acquireRuntimeRegistry({ resolveRuntimeRegistry: async () => mounted.registry }),
            resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }) });
        const result = await deps.deploymentAction('deployments.targets.link', { serverId: 'home',
            environmentId: environment.environment.id, expectedRevision: environment.environment.revision, requestKey: 'branch-created',
            targetId: localId, targetKind, role: 'runtime', machines: [], source, provider, ...(stored ? {} : { provisioned: true }) }, {});
        if (stored) {
            expect(result, JSON.stringify({ result, requests })).toMatchObject({
                ok: false, errorCode: 'deployment_target_requires_repository_definition',
            });
            expect(requests.filter(path => path.endsWith('/targets'))).toHaveLength(0);
            expect(boundary.rows.size).toBe(1);
        } else {
            expect(result, JSON.stringify({ result, requests })).toMatchObject({ ok: true, targetLinkId: 'created-link', productionBranchOutcome });
            expect(requests.filter(path => path.endsWith('/targets'))).toHaveLength(1);
            expect(boundary.rows.size).toBe(2);
        }
    } finally { await mounted.dispose(); }
});

it('reviews Railway Create as branch HEAD through the admitted target catalog', async () => {
    const source = { kind: 'plugin' as const, contribution: { pluginId: railway.manifest.id, localId: 'runtime' } };
    const account = { service: { pluginId: machineRailway.id, localId: 'railway-account' }, accountId: 'profile' };
    const credentialPrincipal = { kind: 'account' as const, accountId: 'owner', purpose: {
        consumer: { pluginId: railway.manifest.id, localId: 'service-create' }, purpose: 'cloud-api' },
        target: { kind: 'account' as const, account } };
    const request = DeploymentTargetLinkCreateIntentInputV1Schema.parse({
        serverId: 'home', environmentId: 'app-staging', expectedRevision: 1, requestKey: 'railway-create',
        targetId: 'runtime', targetKind: 'railway', role: 'runtime', machines: [], source,
        providerCreate: { credentialRef: account, credentialPrincipal, providerAccountId: 'project',
            providerEnvironment: { kind: 'native', selection: { projectId: 'project', environmentId: 'staging' } },
            resourceName: 'backend', productionBranch: 'release',
            repository: { kind: 'github', deployment: 'https://github.com', repository: 'acme/backend' } },
    });
    const mounted = await createAuthoredAdmittedPluginRuntimeFixture({
        plugins: [
            { manifest: machineRailway, files: await authoredFixtureFiles('machine-railway', machineRailway) },
            { manifest: railway.manifest, files: await authoredFixtureFiles('deploy-railway', railway.manifest),
                instantiateCommittedModule: () => ({ activate: railway.activate }) },
        ],
        resolveContributes: async happyHomeDir => createResolvedContributionRegistry(projectLoadedPluginContributes({
            loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external' })),
    });
    try {
        const target = readDeploymentTargetV1(source, mounted.registry.contributes.deploymentTargets);
        const review = prepareRuntimeTargetCreateForHost(request, target);
        expect(review.approvalPreview?.summary).toBe(
            'Create service backend from acme/backend on branch release. Railway builds the latest commit on that branch and redeploys when it changes.',
        );
        expect(review.approvalPreview?.deploymentReview).toEqual({ summary: review.approvalPreview?.summary, platformCreate: {
            platformName: 'Railway', resourceName: 'backend', repository: 'acme/backend', productionBranch: 'release', followsBranch: true } });
    } finally { await mounted.dispose(); }
});
