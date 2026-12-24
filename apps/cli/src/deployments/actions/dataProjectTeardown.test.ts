import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeploymentTeardownInputV1Schema, encodeBase64, type ActionExecutorContext } from '@happier-dev/protocol';
import { createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { normalizeStrictJsonValue, StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { DeploymentProviderTeardownContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import * as installationStore from '@/daemon/identity/store';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import * as railway from '../../../../../packages/plugins/deployment-railway/src/index';
import * as neon from '../../../../../packages/plugins/deployment-neon/src/index';
import * as supabase from '../../../../../packages/plugins/deployment-supabase/src/index';
import { actionIds, deleteActionId, observeRemovalActionId } from '../../../../../packages/plugins/deployment-railway/src/actions';
import { projectDeploymentReceiptFailure } from '../deploymentFailure';
import { createDataProjectTeardownForHost } from './dataProjectTeardown';
import type { DataTeardownHost } from './dataTeardown';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

afterEach(() => vi.restoreAllMocks());

it('carries the provider scope from the linked database preview into the Delete review', async () => {
    const mounted = await createAdmittedPluginRuntimeFixture({
        runtimeOptions: { pluginIds: [railway.manifest.id, 'happier.machine.railway'] },
    });
    try {
        const accountId = 'account-owner';
        const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
        const base = createDeploymentEnvironmentDetailV1();
        const serverId = base.environment.serverId;
        const machineId = base.environment.controllerMachineId;
        if (!machineId) throw new Error('Expected a controller');
        const targetLink = createDeploymentTargetLinkHeaderV1({
            environmentId: base.environment.id, role: 'data', targetKind: 'railway-postgresql',
            source: { kind: 'plugin', contribution: { pluginId: railway.manifest.id, localId: 'postgresql' } },
            machines: [], members: [], createdByAccountId: accountId,
        });
        const environment = createDeploymentEnvironmentDetailV1({ ...base, targetLinks: [{
            targetLink, content: {
                providerResourceOrigin: 'created',
                credentialPrincipal: { kind: 'account', accountId,
                    purpose: { consumer: { pluginId: railway.manifest.id, localId: actionIds('postgresql').link }, purpose: 'cloud-api' },
                    target: { kind: 'account', account: {
                        service: { pluginId: 'happier.machine.railway', localId: 'railway-account' }, accountId: 'connected',
                    } },
                },
                providerIdentity: { providerAccountId: 'provider-project-id', providerResourceId: 'database-id', providerEnvironment: 'provider-environment-id' },
                providerEnvironment: { kind: 'native', selection: { projectId: 'provider-project-id', environmentId: 'provider-environment-id', serviceId: 'database-id' } },
            },
        }] });
        const unexpected = async (): Promise<never> => { throw new Error('Unexpected host operation'); };
        const owner = createDataProjectTeardownForHost({ machineId, serverId, serverHttpBaseUrl: 'https://home.example',
            credentials: { token, encryption: null }, resolveRequesterIdentity: unexpected, assertCurrent: async () => {},
            readEnvironment: async () => environment, readReceipt: unexpected, findReceipt: async () => null,
            readContent: unexpected, writeTransition: unexpected,
            createCandidate: async () => ({ contentArtifactId: 'candidate', contentHeaderVersion: 1, contentBodyVersion: 1 }),
            acquirePluginRuntimeRegistryLease: () => mounted.controller.acquireRuntimeRegistry({ resolveRuntimeRegistry: async () => mounted.registry }),
        });
        const providerScope = { projectName: 'Billing', environmentName: 'EU staging' };
        const prepared = await owner.prepareProject({
            input: { serverId, environmentId: environment.environment.id, targetLinkId: targetLink.id, reason: 'manual', providerRemoval: 'delete' },
            context: { surface: 'cli', serverId },
            invokePreview: async () => ({ ok: true, result: { volumeRemoval: { kind: 'removed' }, providerScope } }),
            readWorkflowInvocation: unexpected,
        }, environment);
        expect(prepared).toMatchObject({ preview: { removal: { providerScope, environment: base.content.name, volumeRemoval: { kind: 'removed' } } } });
    } finally { await mounted.dispose(); }
});

describe('Railway teardown receipt observation', () => {
    it.each([
        { description: 'names the kept volume once Railway confirms the service delete', serviceDeleteConfirmed: true, unconfirmedAttempts: 0 },
        { description: 'keeps the volume line when the service is only seen absent on the next observation', serviceDeleteConfirmed: false, unconfirmedAttempts: 1 },
        { description: 'keeps the volume line across a repeated observation that still sees the service', serviceDeleteConfirmed: false, unconfirmedAttempts: 2 },
        { description: 'keeps an earlier Receipt\'s volume line and its volume delete failure', serviceDeleteConfirmed: false, unconfirmedAttempts: 0, earlierVolumeDeleteFailed: true },
    ])('$description', async ({ serviceDeleteConfirmed, unconfirmedAttempts, earlierVolumeDeleteFailed }) => {
        const installationId = 'fixture-installation';
        const machineId = 'fixture-machine';
        vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
        vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({
            version: 1, installationId, createdAt: 1,
            publicKey: encodeBase64(new Uint8Array(32), 'base64url'),
            privateKey: encodeBase64(new Uint8Array(64), 'base64url'),
        });
        const credentialRef = { service: { pluginId: 'happier.machine.railway', localId: 'railway-account' }, accountId: 'connected' };
        const content = DeploymentProviderTeardownContentV1Schema.parse({
            machines: [], images: [], machineResults: [], steps: [],
            teardown: { reason: 'manual', targetLinkRevision: 1, machines: [], resources: [], proofs: [] },
            platform: { targetLinkRevision: 1, providerResourceOrigin: 'created',
                credentialPrincipal: { kind: 'account', accountId: 'account-owner',
                    purpose: { consumer: { pluginId: railway.manifest.id, localId: actionIds('postgresql').link }, purpose: 'cloud-api' },
                    target: { kind: 'account', account: credentialRef } },
                providerIdentity: { providerAccountId: 'project-one', providerResourceId: 'database-one', providerEnvironment: 'production' },
                providerEnvironment: { kind: 'native', selection: { projectId: 'project-one', environmentId: 'production', serviceId: 'database-one' } },
                observation: { v: 1, state: 'queued', observedAtMs: 1000 } },
        });
        const rawDeployment = createDeploymentReceiptHeaderV1({ operation: 'teardown', state: 'queued',
            acceptedExecution: { v: 1, controller: { machineId, installationId } } });
        const deployment = { ...rawDeployment, contentArtifactId: rawDeployment.contentArtifactId ?? 'artifact-teardown' };
        const receipt = createDeploymentReceiptDetailV1({ deployment, content });
        const input = DeploymentTeardownInputV1Schema.parse({ serverId: 'home', environmentId: deployment.environmentId,
            expectedRevision: 1, targetLinkId: deployment.targetLinkId, expectedTargetLinkRevision: 1,
            requestKey: deployment.requestKey, reason: 'manual', contentArtifactId: deployment.contentArtifactId,
            contentHeaderVersion: deployment.contentHeaderVersion, contentBodyVersion: deployment.contentBodyVersion });
        const result = { ok: true, environmentId: deployment.environmentId, revision: 2, deploymentId: deployment.id,
            deploymentRevision: 2, state: 'succeeded' } as const;
        let observations = 0;
        let volumeDeletes = 0;
        const provider = await createPluginTestkit({ manifest: railway.manifest, module: railway, services: {
            http: createPluginHttpFixture({ async request(request) {
                const { query } = JSON.parse(new TextDecoder().decode(request.body));
                const reply = (data: unknown) => ({ status: 200, headers: {},
                    body: new TextEncoder().encode(JSON.stringify({ data })) });
                const pageInfo = { endCursor: null, hasNextPage: false };
                if (query.includes('volumeInstances')) return reply({ project: { id: 'project-one', environments: {
                    edges: [{ node: { id: 'production', volumeInstances: { edges: [{ node: {
                        environmentId: 'production', serviceId: 'database-one', volumeId: 'volume-one',
                        isPendingDeletion: false, deletedAt: null, volume: { id: 'volume-one', name: 'billing-data' },
                    } }], pageInfo } } }], pageInfo,
                } } });
                if (query.includes('serviceDelete')) return reply({ serviceDelete: serviceDeleteConfirmed });
                if (query.includes('volumeDelete')) { volumeDeletes++; return reply({ volumeDelete: true }); }
                if (!query.includes('serviceInstances')) throw new Error('Unexpected Railway query');
                const edges = ++observations <= unconfirmedAttempts
                    ? [{ node: { serviceId: 'database-one', serviceName: 'Database', deletedAt: null, service: { templateId: 'pg-template' } } }]
                    : [];
                return reply({ environment: { id: 'production', projectId: 'project-one',
                    serviceInstances: { edges, pageInfo } } });
            } }),
        } });
        const mounted = await createAdmittedPluginRuntimeFixture({
            runtimeOptions: { pluginIds: [railway.manifest.id, 'happier.machine.railway'] },
        });
        try {
            const remove = { pluginId: railway.manifest.id, localId: deleteActionId };
            const observe = { pluginId: railway.manifest.id, localId: observeRemovalActionId };
            const context: ActionExecutorContext = { surface: 'cli', serverId: 'home',
                operationAcceptance: { operationId: deployment.actionOperationId, accept() {} } };
            const hostReviewedChild = createHostReviewedChildPortV1({ actionId: 'deployments.teardown', input, context,
                reviewAdmitted: true, plan: { children: [
                    { action: remove, role: 'projects.delete' }, { action: observe, role: 'projects.observe' },
                ] },
                execute: async (envelope) => {
                    const { input: child, action } = envelope as { input: unknown; action: typeof remove };
                    try {
                        return { ok: true, result: normalizeStrictJsonValue(await provider.invokeAction(action.localId, StrictJsonValueSchema.parse(child))) };
                    } catch (error) {
                        return { ok: false, ...normalizeActionExecutorThrownError(error) };
                    }
                },
            });
            const writeTransition = vi.fn<DataTeardownHost['writeTransition']>().mockResolvedValue(result);
            const unexpected = async (): Promise<never> => { throw new Error('Observation should only write the retained receipt'); };
            const owner = createDataProjectTeardownForHost({ machineId, serverId: 'home', serverHttpBaseUrl: 'https://home.example',
                credentials: { token: 'fixture', encryption: null }, resolveRequesterIdentity: unexpected, assertCurrent: unexpected,
                readEnvironment: unexpected, readReceipt: unexpected, findReceipt: unexpected, readContent: unexpected, createCandidate: unexpected,
                writeTransition, acquirePluginRuntimeRegistryLease: () => mounted.controller.acquireRuntimeRegistry({
                    resolveRuntimeRegistry: async () => mounted.registry,
                }),
            });
            const execute = (current: typeof receipt) => owner.executeProject({
                actionId: 'deployments.teardown', input, receipt: result, context: { ...context, hostReviewedChild },
            }, current, { role: 'data', targetKind: 'railway-postgresql',
                source: { kind: 'plugin', contribution: { pluginId: railway.manifest.id, localId: 'postgresql' } } });
            function stored() {
                const transition = writeTransition.mock.lastCall?.[0];
                if (!transition) throw new Error('Expected a receipt transition');
                return createDeploymentReceiptDetailV1({
                    deployment: { ...deployment, state: transition.state },
                    content: DeploymentProviderTeardownContentV1Schema.parse(transition.content),
                });
            }

            // Railway's template acknowledgment does not prove who created the volume, so Delete keeps it and names it.
            const kept = { kind: 'kept-unchecked', unverifiedCreation: { name: 'billing-data',
                url: 'https://railway.com/project/project-one/volume/volume-one?environmentId=production' } };
            let current = receipt;
            if (earlierVolumeDeleteFailed) {
                const failure = projectDeploymentReceiptFailure({ ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown',
                    failureCause: projectActionFailureCauseV1(new TypeError('volume response lost'), 'deployment.railway.data.volume_delete') }, 'teardown');
                current = createDeploymentReceiptDetailV1({ deployment: { ...deployment, state: 'outcome_unknown' },
                    content: DeploymentProviderTeardownContentV1Schema.parse({ ...content, failure, platform: { ...content.platform,
                        observation: { ...content.platform.observation, volumeRemoval: { kind: 'kept-unchecked' } } } }) });
            }
            const earlier = current.content;
            for (let attempt = 0; attempt < unconfirmedAttempts; attempt++) {
                await expect(execute(current)).resolves.toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
                current = stored();
                expect(current.deployment.state).toBe('outcome_unknown');
                expect(current.content).toHaveProperty('platform.observation.volumeRemoval', kept);
            }
            await expect(execute(current)).resolves.toEqual(result);
            const settled = stored();
            expect(settled.deployment.state).toBe('succeeded');
            expect(settled.content).toHaveProperty('platform.observation.volumeRemoval', earlierVolumeDeleteFailed ? { kind: 'kept-unchecked' } : kept);
            if (earlierVolumeDeleteFailed) {
                expect(settled.content).toHaveProperty('failure', DeploymentProviderTeardownContentV1Schema.parse(earlier).failure);
            } else expect(settled.content).not.toHaveProperty('failure');
            expect(volumeDeletes).toBe(0);
        } finally {
            await mounted.dispose();
            await provider.dispose();
        }
    });
});

describe('provider data teardown provenance enforcement (release blocker)', () => {
    it.each([
        { label: 'Neon legacy/unproven linked project', plugin: neon, localId: 'database', targetKind: 'neon', origin: undefined },
        { label: 'Neon adopted linked project', plugin: neon, localId: 'database', targetKind: 'neon', origin: 'adopted' as const },
        { label: 'Supabase legacy/unproven linked project', plugin: supabase, localId: 'database', targetKind: 'supabase', origin: undefined },
        { label: 'Railway legacy/unproven linked database', plugin: railway, localId: 'postgresql', targetKind: 'railway-postgresql', origin: undefined },
    ])('refuses providerRemoval=delete for $label so linked projects survive teardown', async ({ plugin, localId, targetKind, origin }) => {
        const runtimePluginIds = plugin === railway ? [railway.manifest.id, 'happier.machine.railway'] : [plugin.manifest.id];
        const mounted = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: runtimePluginIds } });
        try {
            const accountId = 'account-owner';
            const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
            const base = createDeploymentEnvironmentDetailV1();
            const serverId = base.environment.serverId;
            const machineId = base.environment.controllerMachineId!;
            const targetLink = createDeploymentTargetLinkHeaderV1({
                environmentId: base.environment.id, role: 'data', targetKind,
                source: { kind: 'plugin', contribution: { pluginId: plugin.manifest.id, localId } },
                machines: [], members: [], createdByAccountId: accountId,
            });
            const service = plugin === railway
                ? { pluginId: 'happier.machine.railway', localId: 'railway-account' }
                : { pluginId: plugin.manifest.id, localId: targetKind };
            const purposeAction = plugin === railway ? actionIds('postgresql').link : 'projects-link';
            const purposeName = plugin === railway ? 'cloud-api' : 'deploy-manage';
            const environment = createDeploymentEnvironmentDetailV1({ ...base, targetLinks: [{
                targetLink, content: {
                    ...(origin ? { providerResourceOrigin: origin } : {}),
                    credentialPrincipal: { kind: 'account', accountId,
                        purpose: { consumer: { pluginId: plugin.manifest.id, localId: purposeAction }, purpose: purposeName },
                        target: { kind: 'account', account: { service, accountId: 'connected' } } },
                    providerIdentity: { providerAccountId: 'org-1', providerResourceId: 'proj-linked', providerEnvironment: 'br-main' },
                    providerEnvironment: { kind: 'native', selection: { branchId: 'br-main' } },
                },
            }] });
            const unexpected = async (): Promise<never> => { throw new Error('Unexpected host operation'); };
            const owner = createDataProjectTeardownForHost({ machineId, serverId, serverHttpBaseUrl: 'https://home.example',
                credentials: { token, encryption: null }, resolveRequesterIdentity: unexpected, assertCurrent: async () => {},
                readEnvironment: async () => environment, readReceipt: unexpected, findReceipt: async () => null,
                readContent: unexpected, writeTransition: unexpected, createCandidate: unexpected,
                acquirePluginRuntimeRegistryLease: () => mounted.controller.acquireRuntimeRegistry({ resolveRuntimeRegistry: async () => mounted.registry }),
            });
            const prepared = await owner.prepareProject({
                input: { serverId, environmentId: environment.environment.id, targetLinkId: targetLink.id, reason: 'manual', providerRemoval: 'delete' },
                context: { surface: 'cli', serverId },
                readWorkflowInvocation: unexpected,
            }, environment);
            expect(prepared).toMatchObject({ ok: false, errorCode: 'deployment_target_role_unavailable' });
        } finally { await mounted.dispose(); }
    });

    it('stamps createdBranch from real Neon branches-create producer and deletes ONLY the created branch on a standard Environment (never DELETE /api/v2/projects/<id>)', async () => {
        const installationId = 'fixture-installation';
        const machineId = 'fixture-machine';
        vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
        vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({
            version: 1, installationId, createdAt: 1,
            publicKey: encodeBase64(new Uint8Array(32), 'base64url'),
            privateKey: encodeBase64(new Uint8Array(64), 'base64url'),
        });
        const requests: { method: string; path: string }[] = [];
        const provider = await createPluginTestkit({ manifest: neon.manifest, module: neon, services: {
            http: createPluginHttpFixture({ async request(req) {
                const url = new URL(req.url);
                requests.push({ method: req.method ?? 'GET', path: url.pathname });
                if (req.method === 'DELETE' && url.pathname === '/api/v2/projects/proj-existing') {
                    throw new Error('MUST NEVER DELETE LINKED NEON PROJECT');
                }
                if (req.method === 'POST' && url.pathname === '/api/v2/projects/proj-existing/branches') {
                    return { status: 201, headers: {}, body: new TextEncoder().encode(JSON.stringify({
                        branch: { id: 'br-child', project_id: 'proj-existing', name: 'env-branch', current_state: 'ready', default: false, protected: false },
                        operations: [{ id: 'op-create', status: 'finished' }],
                    })) };
                }
                if (req.method === 'GET' && url.pathname === '/api/v2/projects/proj-existing/branches/br-child') {
                    return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({
                        branch: { id: 'br-child', project_id: 'proj-existing', name: 'env-branch', current_state: 'ready', default: false, protected: false },
                        annotation: { object: { id: 'br-child' }, value: { 'happier.environment': 'env-std' } },
                    })) };
                }
                if (req.method === 'DELETE' && url.pathname === '/api/v2/projects/proj-existing/branches/br-child') {
                    return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({
                        operations: [{ id: 'op-1', status: 'finished' }],
                    })) };
                }
                throw new Error(`Unexpected Neon HTTP ${req.method} ${url.pathname}`);
            } }),
        } });
        const mounted = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: [neon.manifest.id] } });
        try {
            const accountId = 'account-owner';
            const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
            const base = createDeploymentEnvironmentDetailV1();
            const serverId = base.environment.serverId;
            const targetLink = createDeploymentTargetLinkHeaderV1({
                environmentId: 'env-std', role: 'data', targetKind: 'neon',
                source: { kind: 'plugin', contribution: { pluginId: neon.manifest.id, localId: 'database' } },
                machines: [], members: [], createdByAccountId: accountId,
            });
            const credentialRef = { service: { pluginId: neon.manifest.id, localId: 'neon' }, accountId: 'connected' };
            const credentialPrincipal = { kind: 'account' as const, accountId,
                purpose: { consumer: { pluginId: neon.manifest.id, localId: 'branches-create' }, purpose: 'deploy-manage' },
                target: { kind: 'account' as const, account: credentialRef } };
            // Run the real Neon branches-create producer and verify it stamps providerResourceOrigin: 'createdBranch'.
            const produced = await provider.invokeAction('branches-create', {
                v: 1, serverId, environmentId: 'env-std', expectedRevision: 1,
                targetLinkId: targetLink.id, expectedTargetLinkRevision: 1,
                credentialRef, credentialPrincipal,
                providerIdentity: { providerAccountId: 'org-1', providerResourceId: 'proj-existing', providerEnvironment: 'br-main' },
                providerEnvironment: { kind: 'native', selection: { branchId: 'br-main' } },
                name: 'env-branch', initialization: 'parent-schema',
                correlation: { repository: { kind: 'github', deployment: 'https://github.com', repository: 'acme/app' }, pullRequestId: 'std-1' },
            }) as {
                providerResourceOrigin?: 'created' | 'adopted' | 'createdBranch';
                providerIdentity: { providerAccountId: string; providerResourceId: string; providerEnvironment: string };
                providerEnvironment: { kind: 'native'; selection: { branchId: string } };
            };
            expect(produced.providerResourceOrigin).toBe('createdBranch');
            const linkContent = {
                providerResourceOrigin: produced.providerResourceOrigin,
                credentialPrincipal,
                providerIdentity: produced.providerIdentity,
                providerEnvironment: produced.providerEnvironment,
            };
            const environment = createDeploymentEnvironmentDetailV1({
                environment: { ...base.environment, id: 'env-std', controllerMachineId: machineId, purpose: 'standard' },
                targetLinks: [{ targetLink, content: linkContent }],
            });
            let capturedContent: unknown;
            const unexpected = async (): Promise<never> => { throw new Error('Unexpected host operation'); };
            const writeTransition = vi.fn<DataTeardownHost['writeTransition']>().mockResolvedValue({
                ok: true, environmentId: 'env-std', revision: 2, deploymentId: 'dep-1', deploymentRevision: 2, state: 'succeeded',
            });
            const owner = createDataProjectTeardownForHost({ machineId, serverId, serverHttpBaseUrl: 'https://home.example',
                credentials: { token, encryption: null }, resolveRequesterIdentity: unexpected, assertCurrent: async () => {},
                readEnvironment: async () => environment, readReceipt: unexpected, findReceipt: async () => null,
                readContent: unexpected, writeTransition,
                createCandidate: async (_env, content) => {
                    capturedContent = content;
                    return { contentArtifactId: 'cand-1', contentHeaderVersion: 1, contentBodyVersion: 1 };
                },
                acquirePluginRuntimeRegistryLease: () => mounted.controller.acquireRuntimeRegistry({ resolveRuntimeRegistry: async () => mounted.registry }),
            });
            const prepared = await owner.prepareProject({
                input: { serverId, environmentId: 'env-std', targetLinkId: targetLink.id, reason: 'manual', providerRemoval: 'delete' },
                context: { surface: 'cli', serverId },
                readWorkflowInvocation: unexpected,
            }, environment);
            expect(prepared).toMatchObject({
                hostReviewedChildren: { children: [{ action: { pluginId: neon.manifest.id, localId: 'branches-delete' }, role: 'branches.delete' }] },
            });
            if (!prepared || !('input' in prepared) || !('contentArtifactId' in prepared.input)) throw new Error(JSON.stringify(prepared));
            const rawDeployment = createDeploymentReceiptHeaderV1({
                id: 'dep-1', environmentId: 'env-std', targetLinkId: targetLink.id, operation: 'teardown', state: 'queued',
                requestKey: prepared.input.requestKey,
                acceptedExecution: { v: 1, controller: { machineId, installationId } },
            });
            const deployment = { ...rawDeployment, contentArtifactId: prepared.input.contentArtifactId };
            const receipt = createDeploymentReceiptDetailV1({ deployment, content: DeploymentProviderTeardownContentV1Schema.parse(capturedContent) });
            const context: ActionExecutorContext = { surface: 'cli', serverId,
                operationAcceptance: { operationId: deployment.actionOperationId, accept() {} } };
            const hostReviewedChild = createHostReviewedChildPortV1({
                actionId: 'deployments.teardown', input: prepared.input, context, reviewAdmitted: true,
                plan: prepared.hostReviewedChildren!,
                execute: async envelope => {
                    const { input: child, action } = envelope as { input: unknown; action: { localId: string } };
                    try {
                        return { ok: true, result: normalizeStrictJsonValue(await provider.invokeAction(action.localId, StrictJsonValueSchema.parse(child))) };
                    } catch (error) {
                        return { ok: false, ...normalizeActionExecutorThrownError(error) };
                    }
                },
            });
            const executed = await owner.executeProject({
                actionId: 'deployments.teardown', input: prepared.input,
                receipt: { ok: true, environmentId: 'env-std', revision: 1, deploymentId: 'dep-1', deploymentRevision: 1, state: 'queued' },
                context: { ...context, hostReviewedChild },
            }, receipt, targetLink);
            expect(executed).toMatchObject({ ok: true, state: 'succeeded' });
            expect(requests).toEqual([
                { method: 'POST', path: '/api/v2/projects/proj-existing/branches' },
                { method: 'GET', path: '/api/v2/projects/proj-existing/branches/br-child' },
                { method: 'DELETE', path: '/api/v2/projects/proj-existing/branches/br-child' },
            ]);
            expect(writeTransition).toHaveBeenCalledWith(expect.objectContaining({
                state: 'succeeded',
                teardownProof: expect.objectContaining({ retainedProviderResource: true }),
            }));
        } finally {
            await mounted.dispose();
            await provider.dispose();
        }
    });

    it('deletes a Happier-provisioned whole Neon project cleanly when providerResourceOrigin is created', async () => {
        const installationId = 'fixture-installation';
        const machineId = 'fixture-machine';
        vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
        vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({
            version: 1, installationId, createdAt: 1,
            publicKey: encodeBase64(new Uint8Array(32), 'base64url'),
            privateKey: encodeBase64(new Uint8Array(64), 'base64url'),
        });
        const requests: { method: string; path: string }[] = [];
        const provider = await createPluginTestkit({ manifest: neon.manifest, module: neon, services: {
            http: createPluginHttpFixture({ async request(req) {
                const url = new URL(req.url);
                requests.push({ method: req.method ?? 'GET', path: url.pathname });
                if (req.method === 'DELETE' && url.pathname === '/api/v2/projects/proj-created') {
                    return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ project: { id: 'proj-created' } })) };
                }
                if (req.method === 'GET' && url.pathname === '/api/v2/projects/proj-created') {
                    return { status: 404, headers: {}, body: new TextEncoder().encode(JSON.stringify({ message: 'not found' })) };
                }
                throw new Error(`Unexpected Neon HTTP ${req.method} ${url.pathname}`);
            } }),
        } });
        const mounted = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: [neon.manifest.id] } });
        try {
            const accountId = 'account-owner';
            const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
            const base = createDeploymentEnvironmentDetailV1();
            const serverId = base.environment.serverId;
            const targetLink = createDeploymentTargetLinkHeaderV1({
                environmentId: 'env-std', role: 'data', targetKind: 'neon',
                source: { kind: 'plugin', contribution: { pluginId: neon.manifest.id, localId: 'database' } },
                machines: [], members: [], createdByAccountId: accountId,
            });
            const credentialRef = { service: { pluginId: neon.manifest.id, localId: 'neon' }, accountId: 'connected' };
            const environment = createDeploymentEnvironmentDetailV1({
                environment: { ...base.environment, id: 'env-std', controllerMachineId: machineId, purpose: 'standard' },
                targetLinks: [{
                    targetLink, content: {
                        providerResourceOrigin: 'created',
                        credentialPrincipal: { kind: 'account', accountId,
                            purpose: { consumer: { pluginId: neon.manifest.id, localId: 'projects-provision' }, purpose: 'deploy-manage' },
                            target: { kind: 'account', account: credentialRef } },
                        providerIdentity: { providerAccountId: 'org-1', providerResourceId: 'proj-created', providerEnvironment: 'br-main' },
                        providerEnvironment: { kind: 'native', selection: { branchId: 'br-main' } },
                    },
                }],
            });
            let capturedContent: unknown;
            const unexpected = async (): Promise<never> => { throw new Error('Unexpected host operation'); };
            const writeTransition = vi.fn<DataTeardownHost['writeTransition']>().mockResolvedValue({
                ok: true, environmentId: 'env-std', revision: 2, deploymentId: 'dep-2', deploymentRevision: 2, state: 'succeeded',
            });
            const owner = createDataProjectTeardownForHost({ machineId, serverId, serverHttpBaseUrl: 'https://home.example',
                credentials: { token, encryption: null }, resolveRequesterIdentity: unexpected, assertCurrent: async () => {},
                readEnvironment: async () => environment, readReceipt: unexpected, findReceipt: async () => null,
                readContent: unexpected, writeTransition,
                createCandidate: async (_env, content) => {
                    capturedContent = content;
                    return { contentArtifactId: 'cand-2', contentHeaderVersion: 1, contentBodyVersion: 1 };
                },
                acquirePluginRuntimeRegistryLease: () => mounted.controller.acquireRuntimeRegistry({ resolveRuntimeRegistry: async () => mounted.registry }),
            });
            const prepared = await owner.prepareProject({
                input: { serverId, environmentId: 'env-std', targetLinkId: targetLink.id, reason: 'manual', providerRemoval: 'delete' },
                context: { surface: 'cli', serverId },
                readWorkflowInvocation: unexpected,
            }, environment);
            expect(prepared).toMatchObject({
                hostReviewedChildren: { children: [
                    { action: { pluginId: neon.manifest.id, localId: 'projects-delete' }, role: 'projects.delete' },
                    { action: { pluginId: neon.manifest.id, localId: 'projects-observe' }, role: 'projects.observe' },
                ] },
            });
            if (!prepared || !('input' in prepared) || !('contentArtifactId' in prepared.input)) throw new Error(JSON.stringify(prepared));
            const rawDeployment = createDeploymentReceiptHeaderV1({
                id: 'dep-2', environmentId: 'env-std', targetLinkId: targetLink.id, operation: 'teardown', state: 'queued',
                requestKey: prepared.input.requestKey,
                acceptedExecution: { v: 1, controller: { machineId, installationId } },
            });
            const deployment = { ...rawDeployment, contentArtifactId: prepared.input.contentArtifactId };
            const receipt = createDeploymentReceiptDetailV1({ deployment, content: DeploymentProviderTeardownContentV1Schema.parse(capturedContent) });
            const context: ActionExecutorContext = { surface: 'cli', serverId,
                operationAcceptance: { operationId: deployment.actionOperationId, accept() {} } };
            const hostReviewedChild = createHostReviewedChildPortV1({
                actionId: 'deployments.teardown', input: prepared.input, context, reviewAdmitted: true,
                plan: prepared.hostReviewedChildren!,
                execute: async envelope => {
                    const { input: child, action } = envelope as { input: unknown; action: { localId: string } };
                    try {
                        return { ok: true, result: normalizeStrictJsonValue(await provider.invokeAction(action.localId, StrictJsonValueSchema.parse(child))) };
                    } catch (error) {
                        return { ok: false, ...normalizeActionExecutorThrownError(error) };
                    }
                },
            });
            const executed = await owner.executeProject({
                actionId: 'deployments.teardown', input: prepared.input,
                receipt: { ok: true, environmentId: 'env-std', revision: 1, deploymentId: 'dep-2', deploymentRevision: 1, state: 'queued' },
                context: { ...context, hostReviewedChild },
            }, receipt, targetLink);
            expect(executed).toMatchObject({ ok: true, state: 'succeeded' });
            expect(requests).toEqual([
                { method: 'DELETE', path: '/api/v2/projects/proj-created' },
                { method: 'GET', path: '/api/v2/projects/proj-created' },
            ]);
            expect(writeTransition).toHaveBeenCalledWith(expect.objectContaining({
                state: 'succeeded',
                teardownProof: expect.objectContaining({ retainedProviderResource: false }),
            }));
        } finally {
            await mounted.dispose();
            await provider.dispose();
        }
    });

    it('deletes ONLY the Happier-created Supabase branch on a standard Environment and NEVER calls DELETE /v1/projects/<id>', async () => {
        const installationId = 'fixture-installation';
        const machineId = 'fixture-machine';
        vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
        vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({
            version: 1, installationId, createdAt: 1,
            publicKey: encodeBase64(new Uint8Array(32), 'base64url'),
            privateKey: encodeBase64(new Uint8Array(64), 'base64url'),
        });
        const requests: { method: string; path: string }[] = [];
        const provider = await createPluginTestkit({ manifest: supabase.manifest, module: supabase, services: {
            http: createPluginHttpFixture({ async request(req) {
                const url = new URL(req.url);
                requests.push({ method: req.method ?? 'GET', path: url.pathname });
                if (req.method === 'DELETE' && url.pathname === '/v1/projects/proj-existing') {
                    throw new Error('MUST NEVER DELETE LINKED SUPABASE PROJECT');
                }
                if (req.method === 'POST' && url.pathname === '/v1/projects/proj-existing/branches') {
                    return { status: 201, headers: {}, body: new TextEncoder().encode(JSON.stringify({
                        id: 'br-id-1', name: 'env-branch', project_ref: 'child-ref', parent_project_ref: 'proj-existing', persistent: false, status: 'ACTIVE_HEALTHY',
                    })) };
                }
                if (req.method === 'GET' && url.pathname === '/v1/projects/proj-existing/branches') {
                    return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify([
                        { id: 'br-id-1', name: 'env-branch', project_ref: 'child-ref', parent_project_ref: 'proj-existing', persistent: false },
                    ])) };
                }
                if (req.method === 'DELETE' && url.pathname === '/v1/branches/child-ref') {
                    return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ message: 'ok' })) };
                }
                throw new Error(`Unexpected Supabase HTTP ${req.method} ${url.pathname}`);
            } }),
        } });
        const mounted = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: [supabase.manifest.id] } });
        try {
            const accountId = 'account-owner';
            const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
            const base = createDeploymentEnvironmentDetailV1();
            const serverId = base.environment.serverId;
            const targetLink = createDeploymentTargetLinkHeaderV1({
                environmentId: 'env-std', role: 'data', targetKind: 'supabase',
                source: { kind: 'plugin', contribution: { pluginId: supabase.manifest.id, localId: 'database' } },
                machines: [], members: [], createdByAccountId: accountId,
            });
            const credentialRef = { service: { pluginId: supabase.manifest.id, localId: 'supabase' }, accountId: 'connected' };
            const credentialPrincipal = { kind: 'account' as const, accountId,
                purpose: { consumer: { pluginId: supabase.manifest.id, localId: 'branches-create' }, purpose: 'deploy-manage' },
                target: { kind: 'account' as const, account: credentialRef } };
            const produced = await provider.invokeAction('branches-create', {
                v: 1, serverId, environmentId: 'env-std', expectedRevision: 1,
                targetLinkId: targetLink.id, expectedTargetLinkRevision: 1,
                credentialRef, credentialPrincipal,
                providerIdentity: { providerAccountId: 'org-1', providerResourceId: 'proj-existing', providerEnvironment: 'proj-existing' },
                providerEnvironment: { kind: 'native', selection: { branchId: 'proj-existing' } },
                name: 'env-branch', withData: false,
            }) as {
                providerResourceOrigin?: 'created' | 'adopted' | 'createdBranch';
                providerIdentity: { providerAccountId: string; providerResourceId: string; providerEnvironment: string };
                providerEnvironment: { kind: 'native'; selection: { branchId: string } };
            };
            expect(produced.providerResourceOrigin).toBe('createdBranch');
            const environment = createDeploymentEnvironmentDetailV1({
                environment: { ...base.environment, id: 'env-std', controllerMachineId: machineId, purpose: 'standard' },
                targetLinks: [{
                    targetLink, content: {
                        providerResourceOrigin: produced.providerResourceOrigin,
                        credentialPrincipal,
                        providerIdentity: produced.providerIdentity,
                        providerEnvironment: produced.providerEnvironment,
                    },
                }],
            });
            let capturedContent: unknown;
            const unexpected = async (): Promise<never> => { throw new Error('Unexpected host operation'); };
            const writeTransition = vi.fn<DataTeardownHost['writeTransition']>().mockResolvedValue({
                ok: true, environmentId: 'env-std', revision: 2, deploymentId: 'dep-3', deploymentRevision: 2, state: 'succeeded',
            });
            const owner = createDataProjectTeardownForHost({ machineId, serverId, serverHttpBaseUrl: 'https://home.example',
                credentials: { token, encryption: null }, resolveRequesterIdentity: unexpected, assertCurrent: async () => {},
                readEnvironment: async () => environment, readReceipt: unexpected, findReceipt: async () => null,
                readContent: unexpected, writeTransition,
                createCandidate: async (_env, content) => {
                    capturedContent = content;
                    return { contentArtifactId: 'cand-3', contentHeaderVersion: 1, contentBodyVersion: 1 };
                },
                acquirePluginRuntimeRegistryLease: () => mounted.controller.acquireRuntimeRegistry({ resolveRuntimeRegistry: async () => mounted.registry }),
            });
            const prepared = await owner.prepareProject({
                input: { serverId, environmentId: 'env-std', targetLinkId: targetLink.id, reason: 'manual', providerRemoval: 'delete' },
                context: { surface: 'cli', serverId },
                readWorkflowInvocation: unexpected,
            }, environment);
            expect(prepared).toMatchObject({
                hostReviewedChildren: { children: [{ action: { pluginId: supabase.manifest.id, localId: 'branches-delete' }, role: 'branches.delete' }] },
            });
            if (!prepared || !('input' in prepared) || !('contentArtifactId' in prepared.input)) throw new Error(JSON.stringify(prepared));
            const rawDeployment = createDeploymentReceiptHeaderV1({
                id: 'dep-3', environmentId: 'env-std', targetLinkId: targetLink.id, operation: 'teardown', state: 'queued',
                requestKey: prepared.input.requestKey,
                acceptedExecution: { v: 1, controller: { machineId, installationId } },
            });
            const deployment = { ...rawDeployment, contentArtifactId: prepared.input.contentArtifactId };
            const receipt = createDeploymentReceiptDetailV1({ deployment, content: DeploymentProviderTeardownContentV1Schema.parse(capturedContent) });
            const context: ActionExecutorContext = { surface: 'cli', serverId,
                operationAcceptance: { operationId: deployment.actionOperationId, accept() {} } };
            const hostReviewedChild = createHostReviewedChildPortV1({
                actionId: 'deployments.teardown', input: prepared.input, context, reviewAdmitted: true,
                plan: prepared.hostReviewedChildren!,
                execute: async envelope => {
                    const { input: child, action } = envelope as { input: unknown; action: { localId: string } };
                    try {
                        return { ok: true, result: normalizeStrictJsonValue(await provider.invokeAction(action.localId, StrictJsonValueSchema.parse(child))) };
                    } catch (error) {
                        return { ok: false, ...normalizeActionExecutorThrownError(error) };
                    }
                },
            });
            const executed = await owner.executeProject({
                actionId: 'deployments.teardown', input: prepared.input,
                receipt: { ok: true, environmentId: 'env-std', revision: 1, deploymentId: 'dep-3', deploymentRevision: 1, state: 'queued' },
                context: { ...context, hostReviewedChild },
            }, receipt, targetLink);
            expect(executed).toMatchObject({ ok: true, state: 'succeeded' });
            expect(requests).toEqual([
                { method: 'POST', path: '/v1/projects/proj-existing/branches' },
                { method: 'GET', path: '/v1/projects/proj-existing/branches' },
                { method: 'DELETE', path: '/v1/branches/child-ref' },
            ]);
            expect(writeTransition).toHaveBeenCalledWith(expect.objectContaining({
                state: 'succeeded',
                teardownProof: expect.objectContaining({ retainedProviderResource: true }),
            }));
        } finally {
            await mounted.dispose();
            await provider.dispose();
        }
    });
});
