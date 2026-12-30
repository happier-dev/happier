import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { accountSettingsParse, ActionsSettingsV1Schema, ProjectDeploymentDefaultsOutputV1Schema,
    decodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { ProjectSourcesReadOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { createActionExecutor, type ActionExecutorContext, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { DeploymentEnvironmentCreateStorageInputV1Schema, DeploymentEnvironmentCreateIntentInputV1Schema, DeploymentEnvironmentCreateResultV1Schema,
    DeploymentEnvironmentGetResultV1Schema, DeploymentTargetLinkInputV1Schema, DeploymentTargetLinkResultV1Schema,
    DeploymentTargetLinksListResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { DeploymentEnvironmentContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { readDeploymentEnvironmentArtifactV1 } from '@happier-dev/deployments';
import { createCommittedContributedActionInvoker, listRuntimeContributedActionDefinitions } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { normalizeStoredComposeDefinitionInput } from '@/workspaces/projectSetup/nativeComposeSource';
import { createDeploymentArtifactForHost } from './createArtifactForHost';
import { createDaemonDeploymentActionDeps } from './createDaemonDeploymentActionDeps';

import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import * as railwayData from '../../../../packages/plugins/deployment-railway/src/index.js';

import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { installCopyDataProvider } from './copyEnvironment.installedHost.testkit';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each(['ready', 'adoption'] as const)('copies through reviewed children without reprovisioning a retried Create (%s)', async mode => {
    const railway = mode === 'adoption';
    const railwayProvision = railwayData.manifest.contributes.actions!.find(action => action.id === 'postgresql-provision')!;
    const railwayWrites: unknown[] = [];
    const railwayKit = railway ? await createPluginTestkit({ manifest: railwayData.manifest, module: railwayData,
        services: { http: createPluginHttpFixture({ async request(request) {
            const { query, variables } = JSON.parse(new TextDecoder().decode(request.body));
            const data = query.includes('templateDeployV2') ? (() => {
                railwayWrites.push(variables);
                return { templateDeployV2: { projectId: 'railway-project', workflowId: 'railway-workflow' } };
            })() : {
                template: { id: 'template-pg', serializedConfig: 'fixture-config' },
                project: { id: 'railway-project', workspaceId: 'railway-workspace', name: 'Orders' },
                environment: { id: 'railway-environment', projectId: 'railway-project', name: 'Preview' },
            };
            return { status: 200, body: new TextEncoder().encode(JSON.stringify({ data })), headers: {} };
        } }) },
    }) : undefined;
    const serverHttpBaseUrl = 'https://copy-home.test';
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`, encryption: null };
    const { runtime, pluginId, account } = await installCopyDataProvider({
        credentials, serverHttpBaseUrl, serverId: 'home', machineId: 'controller',
        ...(railway ? { adoptionResultSchema: railwayProvision.resultSchema! } : {}),
    });
    try {
        expect(runtime.registry.pluginDiagnosticsByPluginId[pluginId] ?? []).toEqual([]);
        const documents = new Map<string, Record<string, unknown>>();
        const homeRequests: string[] = [];
        const boundaryFailures: unknown[] = [];
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            const path = new URL(String(url)).pathname;
            homeRequests.push(`GET ${path}`);
            if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
            if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
            const document = documents.get(decodeURIComponent(path.split('/').at(-1)!));
            if (!document) { boundaryFailures.push({ method: 'GET', path, error: 'missing_artifact' }); return { status: 404, data: { error: 'not_found' } }; }
            return { status: 200, data: document };
        });
        vi.spyOn(axios, 'post').mockImplementation(async (url, raw: unknown) => {
            const path = new URL(String(url)).pathname;
            if (path !== '/v1/artifacts') { boundaryFailures.push({ method: 'POST', path, error: 'unexpected_path' }); return { status: 404, data: { error: 'not_found' } }; }
            let body: ReturnType<typeof readCarrierMutation>;
            try { body = readCarrierMutation(raw); } catch (error) {
                boundaryFailures.push({ method: 'POST', path, errorClass: error instanceof Error ? error.name : 'unknown' });
                return { status: 400, data: { error: 'invalid_parameters' } };
            }
            const id = String(body.id);
            documents.set(id, { ...body, id, ownerAccountId: 'owner', access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
                headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
            return { status: 200, data: { id, headerVersion: 1, bodyVersion: 1 } };
        });
        const source = createDeploymentEnvironmentDetailV1();
        source.content.bindings = [];
        source.content.definition = await normalizeStoredComposeDefinitionInput({ from: 'compose', document: 'services: {}', profiles: [], services: [] });
        source.content = DeploymentEnvironmentContentV1Schema.parse(source.content);
        const sourceArtifact = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => createDeploymentArtifactForHost({
            artifacts: createCredentialedAccountArtifactStore(credentials), owner: { kind: 'account', accountId: 'owner' }, projectSourceId: 'source',
            async assertCurrent() {}, content: { header: { kind: 'deployment-environment.v1', title: 'Source' }, body: JSON.stringify(source.content) },
        }));
        Object.assign(source.environment, { id: 'source-env', projectSourceId: 'source', owner: { kind: 'account', accountId: 'owner' },
            contentArtifactId: sourceArtifact.artifactId, contentHeaderVersion: 1, contentBodyVersion: 1 });
        delete source.environment.runtimeTargetLinkId;
        const openedSource = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => createCredentialedAccountArtifactStore(credentials).read(sourceArtifact.artifactId));
        expect(readDeploymentEnvironmentArtifactV1(source.environment, openedSource), JSON.stringify(openedSource)).toMatchObject({ ok: true });
        const sourceData = createDeploymentTargetLinkHeaderV1({ id: 'source-data', environmentId: source.environment.id, role: 'data',
            source: { kind: 'plugin', contribution: { pluginId, localId: 'database' } }, targetKind: 'postgres', machines: [], members: [] });
        const destination = { ...source.environment, id: 'created-env', revision: 1 };
        let environmentWrites = 0;
        const associated: ReturnType<typeof DeploymentTargetLinkInputV1Schema.parse>[] = [];
        vi.spyOn(axios, 'request').mockImplementation(async request => {
            const path = new URL(request.url!).pathname;
            homeRequests.push(`${request.method} ${path}`);
            if (request.method === 'GET' && path === '/v1/projects/sources/source') return { status: 200, data: { ok: true, canManage: true,
                source: { id: 'source', revision: 1, name: 'Project', owner: { kind: 'account', accountId: 'owner' },
                    audience: [], createdByAccountId: 'owner' } } satisfies ReturnType<typeof ProjectSourcesReadOutputV1Schema.parse> };
            if (request.method === 'GET' && path === '/v1/projects/source/deployment-defaults') return { status: 200,
                data: { ok: true, projectSourceId: 'source', sourceRevision: 1, revision: 0, content: null } satisfies ReturnType<typeof ProjectDeploymentDefaultsOutputV1Schema.parse> };
            if (request.method === 'GET' && path.startsWith('/v1/deployments/environments/')) return { status: 200,
                data: { ok: true, environment: path.endsWith('/source-env') ? source.environment : destination,
                    secretScope: source.secretScope, targetLinks: path.endsWith('/source-env') ? [sourceData] : [] } satisfies ReturnType<typeof DeploymentEnvironmentGetResultV1Schema.parse> };
            if (request.method === 'POST' && path === '/v1/deployments/environments') {
                environmentWrites++;
                const parsed = DeploymentEnvironmentCreateStorageInputV1Schema.safeParse(request.data);
                if (!parsed.success) { boundaryFailures.push({ method: request.method, path, issues: parsed.error.issues.map(issue => ({ code: issue.code, path: issue.path })) }); return { status: 400, data: { error: 'invalid_parameters' } }; }
                const input = parsed.data;
                if (environmentWrites === 1) Object.assign(destination, { projectSourceId: input.projectSourceId,
                    protection: input.protection, purpose: input.purpose, deployerMode: input.deployerMode,
                    controllerMachineId: input.controllerMachineId, buildMachineId: input.buildMachineId, contentArtifactId: input.contentArtifactId,
                    contentHeaderVersion: input.contentHeaderVersion, contentBodyVersion: input.contentBodyVersion });
                return { status: 200, data: { ok: true, environmentId: destination.id, projectSourceId: 'source', revision: destination.revision,
                    replayed: environmentWrites > 1 } satisfies ReturnType<typeof DeploymentEnvironmentCreateResultV1Schema.parse> };
            }
            if (path === '/v1/deployments/targets/list') return { status: 200,
                data: { ok: true, items: [], coverage: 'complete', nextCursor: null } satisfies ReturnType<typeof DeploymentTargetLinksListResultV1Schema.parse> };
            if (request.method === 'POST' && path === '/v1/deployments/environments/created-env/targets') {
                const parsed = DeploymentTargetLinkInputV1Schema.safeParse(request.data);
                if (!parsed.success) { boundaryFailures.push({ method: request.method, path, issues: parsed.error.issues.map(issue => ({ code: issue.code, path: issue.path })) }); return { status: 400, data: { error: 'invalid_parameters' } }; }
                const linked = parsed.data; associated.push(linked);
                destination.revision++;
                return { status: 200, data: { ok: true, environmentId: destination.id, revision: destination.revision,
                    targetLinkId: 'created-data', targetLinkRevision: 1 } satisfies ReturnType<typeof DeploymentTargetLinkResultV1Schema.parse> };
            }
            boundaryFailures.push({ method: request.method, path, error: 'unexpected_path' });
            return { status: 404, data: { error: 'not_found' } };
        });
        const providerRequests: Record<string, JsonValue>[] = [];
        // Home HTTP and third-party provider HTTP are the only substituted boundaries.
        vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
            const endpoint = new URL(url instanceof Request ? url.url : String(url));
            const method = init?.method ?? (url instanceof Request ? url.method : 'GET');
            // Saving content asks the Home once which optional index hints it reads.
            if (endpoint.origin === serverHttpBaseUrl && endpoint.pathname === '/v1/features' && method === 'GET') return Response.json({ features: {}, capabilities: {} });
            if (endpoint.origin !== 'https://copy-provider.test' || endpoint.pathname !== '/projects' || method !== 'POST') {
                boundaryFailures.push({ method, path: endpoint.pathname, error: 'unexpected_fetch' });
                return new Response(null, { status: 404 });
            }
            try { providerRequests.push(JSON.parse(String(init?.body))); } catch (error) {
                boundaryFailures.push({ method: 'POST', path: '/projects', errorClass: error instanceof Error ? error.name : 'unknown' });
                return new Response(null, { status: 400 });
            }
            if (railwayKit) {
                const railwayAccount = { service: { pluginId: 'happier.machine.railway', localId: 'railway-account' }, accountId: 'connected' };
                const request = providerRequests.at(-1)!;
                return Response.json(await railwayKit.invokeAction('postgresql-provision', {
                    v: 1, serverId: request.serverId, environmentId: request.environmentId, expectedRevision: request.expectedRevision,
                    providerEnvironment: { kind: 'native', selection: {} }, credentialRef: railwayAccount, credentialPrincipal: {
                        kind: 'account', accountId: 'owner', purpose: { consumer: { pluginId: railwayData.manifest.id,
                            localId: 'postgresql-provision' }, purpose: 'cloud-api' }, target: { kind: 'account', account: railwayAccount },
                    }, providerAccountId: 'railway-project', railwayEnvironmentId: 'railway-environment', workspaceId: 'railway-workspace',
                }));
            }
            return new Response(JSON.stringify({ state: 'provisioned', status: 'ACTIVE', ready: true, engine: 'postgres', providerResourceOrigin: 'created',
                providerConsole: { url: 'https://copy-provider.test/projects/resource-1', label: 'Database' },
                providerIdentity: { providerAccountId: 'fresh-provider', providerResourceId: `resource-${providerRequests.length}`,
                    providerEnvironment: 'main' }, providerEnvironment: { kind: 'native', selection: { branchId: 'main' } } }),
            { status: 201, headers: { 'content-type': 'application/json' } });
        });
        const savedSecretOperationContext = runWithServerHttpBaseUrl(serverHttpBaseUrl, () => createInvocationSavedSecretOperationContextV1({
            credentials, serverHttpBaseUrl, isCurrent: async () => true, snapshot: { source: 'network', settings: accountSettingsParse({}),
                settingsVersion: 1, loadedAtMs: 1, scopeKey: resolveAccountSettingsScopeKey(credentials), settingsSecretsReadKeys: [] },
        }));
        const acquireLease = async () => runtime.controller.tryAcquireRuntimeRegistry() ?? (() => { throw new Error('Retired fixture'); })();
        const deps = createDaemonDeploymentActionDeps({ credentials, serverId: 'home', serverHttpBaseUrl, machineId: 'controller', savedSecretOperationContext,
            acquirePluginRuntimeRegistryLease: acquireLease, resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
            runtime: { async acquire() { throw new Error('Data Create has no native runtime effect'); } },
        });
        const operations = createHostActionOperationRuntime({ machineId: 'controller', resolveAccountId: async () => 'owner' });
        const reviews: { actionId: string; input: unknown; preview: unknown }[] = [];
        const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...deps,
            prepareHostReviewedChildren: deps.prepareHostReviewedChildren as ActionExecutorDeps['prepareHostReviewedChildren'],
            runActionOperation: operations.runActionOperation,
            presentUserActionConfirmation: async request => {
                reviews.push({ actionId: request.actionId, input: request.input, preview: request.preview });
                return true;
            },
            listContributedActionDefinitions: selection => listRuntimeContributedActionDefinitions(runtime.registry, selection),
            invokeContributedAction: createCommittedContributedActionInvoker({ acquireRuntimeRegistryLease: acquireLease }),
        });
        const action = { pluginId, localId: 'provision' };
        const principal = { kind: 'account', accountId: 'owner', purpose: { consumer: action, purpose: 'manage' }, target: { kind: 'account', account } };
        const context: ActionExecutorContext & RpcActionExecutorContext = { authority: 'present_user', actionCaller: { kind: 'host' }, surface: 'ui', serverId: 'home',
            serverIdentityId: 'home', runtimeAccountId: 'owner', actionRequestId: 'copy-request', signal: new AbortController().signal,
            actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {
                'deployments.environments.create': { approvalRequiredSurfaces: ['ui'] } } }),
            machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'controller', installationId: 'installation', role: 'manage', encryptionMode: 'plain' },
            verifyMachineAdmissionCurrent: async () => true,
        };
        const authoredIntent = DeploymentEnvironmentCreateIntentInputV1Schema.parse({
            serverId: 'home', projectSourceId: 'source', requestKey: 'stable-copy', name: 'Copied environment', controllerMachineId: 'controller', retainPreviousDeployments: 0,
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', copyFrom: { environmentId: source.environment.id,
                expectedRevision: source.environment.revision, choices: { secrets: [], values: [], data: [{ targetLinkId: sourceData.id,
                    kind: 'createEmpty', provision: { action, input: { v: 1, serverId: 'home', credentialRef: account,
                        credentialPrincipal: principal, providerAccountId: 'fresh-provider', providerEnvironment: { kind: 'native', selection: { branchId: 'main' } } } } }] } },
        });
        const prepared = await deps.prepareDeploymentEnvironmentCreate!({ context, input: authoredIntent });
        expect(prepared, JSON.stringify({ prepared, homeRequests })).not.toHaveProperty('errorCode');
        if ('errorCode' in prepared) throw new Error(JSON.stringify(prepared));
        const first = await executor.execute('deployments.environments.create', prepared.input, context);
        expect(boundaryFailures, JSON.stringify({ first, homeRequests, providerWrites: providerRequests.length, reviewedActionIds: reviews.map(value => value.actionId) })).toEqual([]);
        if (railway) {
            expect(railwayWrites).toEqual([{ input: { templateId: 'template-pg', serializedConfig: 'fixture-config',
                projectId: 'railway-project', workspaceId: 'railway-workspace', environmentId: 'railway-environment' } }]);
            expect(associated).toEqual([]);
            expect(first).toMatchObject({ ok: false, errorCode: 'adoption_required', details: { kind: 'partial',
                environmentId: destination.id, revision: 1, dataAdoption: {
                    contribution: { pluginId, localId: 'database' }, credentialRef: account,
                    receipt: { status: 'adoption_required', workflowId: 'railway-workflow', workspaceId: 'railway-workspace',
                        providerAccountId: 'railway-project', railwayEnvironmentId: 'railway-environment',
                        projectName: 'Orders', environmentName: 'Preview' },
                },
            } });
            expect(await executor.execute('deployments.environments.create', prepared.input, context))
                .toMatchObject({ ok: false, errorCode: 'deployment_conflict' });
            expect(railwayWrites).toHaveLength(1);
            expect(associated).toEqual([]);
            return;
        }
        expect(first, JSON.stringify({ first, homeRequests, providerWrites: providerRequests.length, reviewedActionIds: reviews.map(value => value.actionId) })).toMatchObject({ ok: true, result: { ok: true, environmentId: destination.id,
            projectSourceId: 'source', replayed: false, revision: 2 } });
        expect(providerRequests).toHaveLength(1);
        expect(providerRequests[0]).toMatchObject({ environmentId: destination.id, expectedRevision: 1, credentialPrincipal: principal });
        expect(associated).toHaveLength(1);
        const dataLinkArtifact = documents.get(associated[0]!.contentArtifactId)!;
        const dataLinkBody = decodePlainArtifactStoredContent(String(dataLinkArtifact.body));
        if (!dataLinkBody || typeof dataLinkBody !== 'object' || !('body' in dataLinkBody) || typeof dataLinkBody.body !== 'string')
            throw new Error('Expected stored target-link content');
        expect(JSON.parse(dataLinkBody.body)).toMatchObject({ providerResourceOrigin: 'created' });
        const replay = await executor.execute('deployments.environments.create', prepared.input, context);
        expect(replay).toMatchObject({ ok: false, errorCode: 'deployment_conflict', details: {
            kind: 'partial', phase: 'environment', environmentId: destination.id, revision: 2,
            requiredFact: 'data:source-data:createEmpty', remedy: expect.any(String),
        } });
        expect(providerRequests).toHaveLength(1);
        const retryContext = { ...context, actionRequestId: 'copy-request-from-new-session' };
        const retryPrepared = await deps.prepareDeploymentEnvironmentCreate!({ context: retryContext, input: authoredIntent });
        expect(retryPrepared, JSON.stringify(retryPrepared)).not.toHaveProperty('errorCode');
        if ('errorCode' in retryPrepared) throw new Error(JSON.stringify(retryPrepared));
        const retried = await executor.execute('deployments.environments.create', retryPrepared.input, retryContext);
        expect(retried).toMatchObject({ ok: false, errorCode: 'deployment_conflict', details: {
            kind: 'partial', phase: 'environment', environmentId: destination.id, revision: 2,
        } });
        expect(environmentWrites).toBeGreaterThanOrEqual(1);
        expect(providerRequests, 'The same Create requestKey must not repeat provision in another Action operation').toHaveLength(1);
        const diagnostic = JSON.stringify({ first, homeRequests, providerWrites: providerRequests.length, reviewedActionIds: reviews.map(value => value.actionId) });
        const review = reviews.find(value => value.actionId === 'deployments.environments.create');
        expect(review?.input, diagnostic).toMatchObject({ copyPlan: { data: [{ contribution: { pluginId, localId: 'database' },
                    provision: { action: { pluginId, localId: 'provision' } } }] } });
        expect(review?.preview, diagnostic).toMatchObject({ hostReviewedChildren: { children: expect.arrayContaining([
                    expect.objectContaining({ action: { pluginId, localId: 'provision' }, role: 'copy-data-provision:source-data' }),
                    expect.objectContaining({ action: 'deployments.targets.link', role: 'copy-data-link:source-data' }),
                ]) } });

    } finally { await runtime.dispose(); await railwayKit?.dispose(); }
});
