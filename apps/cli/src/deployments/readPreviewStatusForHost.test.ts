import { describe, expect, it, vi } from 'vitest';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import {
    DeploymentEnvironmentHeaderV1Schema,
    DeploymentEnvironmentListResultV1Schema,
    DeploymentReceiptGetResultV1Schema,
    DeploymentReceiptHeaderV1Schema,
    DeploymentTargetLinkHeaderV1Schema,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import {
    DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
    DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1,
} from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { projectDeploymentPreviewPublicationStatusV1 } from '@happier-dev/protocol/deployments/deploymentPreviewProvenanceV1';
import {
    readDeploymentEnvironmentListPreviewHeadsForHost,
    readDeploymentPreviewStatusForHost,
} from './readPreviewStatusForHost';

const SHA = '9f2c1a7d4b6e08f3a5c9d2e1b0847af63d5c1e29';
const REPOSITORY = { kind: 'github' as const, deployment: 'https://github.com', repository: 'octo-org/example-app' };
const ARTIFACT_REF = { contentArtifactId: 'artifact-1', contentHeaderVersion: 1, contentBodyVersion: 1 };

function makeReceiptDetail() {
    const deployment = DeploymentReceiptHeaderV1Schema.parse({
        v: 1,
        id: 'dep-1',
        environmentId: 'env-preview',
        targetLinkId: 'link-preview',
        revision: 1,
        operation: 'deploy',
        state: 'succeeded',
        requestKey: 'req-1',
        requestedByAccountId: 'acct-1',
        actionOperationId: 'op-1',
        requestedAtMs: 1,
        startedAtMs: 1,
        settledAtMs: 2,
        ...ARTIFACT_REF,
    });
    return DeploymentReceiptGetResultV1Schema.parse({ ok: true, deployment });
}

function makeOpenedEnvironment() {
    const environment = DeploymentEnvironmentHeaderV1Schema.parse({
        v: 1,
        id: 'env-preview',
        serverId: 'srv-1',
        projectSourceId: 'src-1',
        revision: 1,
        owner: { kind: 'account', accountId: 'acct-1' },
        protection: 'nonProduction',
        purpose: 'preview',
        deployerMode: 'managers',
        dataEditorMode: 'off',
        dataAgentAccess: 'none',
        controllerMachineId: 'machine-controller',
        runtimeTargetLinkId: 'link-preview',
        previewTemplateEnvironmentId: 'env-template',
        previewRepositoryId: 'src-1',
        previewPullRequestId: '142',
        previewTargetLinkId: 'link-template',
        ...ARTIFACT_REF,
        createdByAccountId: 'acct-1',
        createdAtMs: 1,
        updatedAtMs: 1,
        capabilities: {
            role: 'manager',
            read: true,
            deploy: true,
            editData: false,
            manage: true,
            manageBindings: true,
            manageTargets: true,
            delete: true,
        },
    });
    const link = DeploymentTargetLinkHeaderV1Schema.parse({
        v: 1,
        id: 'link-preview',
        environmentId: 'env-preview',
        revision: 1,
        role: 'runtime',
        source: { kind: 'host', id: 'own-server' },
        targetKind: 'ownServer',
        state: 'deployed',
        machines: ['machine-runtime'],
        members: [{ machineId: 'machine-runtime', installationId: 'inst-1', state: 'active' }],
        activeDeploymentId: 'dep-1',
        ...ARTIFACT_REF,
        createdByAccountId: 'acct-1',
        createdAtMs: 1,
        updatedAtMs: 1,
    });
    return {
        environment,
        targetLinks: [link],
        content: {
            v: 1 as const,
            previewProvenance: {
                v: 1 as const,
                templateEnvironmentId: 'env-template',
                runtimeTargetLinkId: 'link-template',
                repository: REPOSITORY,
                pullRequestId: '142',
                pullRequestNumber: 142,
                author: { id: 'author-1', login: 'octocat' },
                headRepository: REPOSITORY,
            },
        },
    };
}

function makeReceiptArtifact(overrides: Readonly<{
    machines?: readonly string[];
    machineResults?: readonly Readonly<{
        machineId: string;
        installationId: string;
        activation: 'succeeded';
        health: 'unknown' | 'healthy' | 'unhealthy' | 'unverified';
        steps: [];
    }>[];
    composeServices?: readonly string[];
    approvedServices?: readonly string[];
}> = {}) {
    const machines = overrides.machines ?? ['machine-runtime'];
    const composeServices = overrides.composeServices ?? ['app'];
    const body = {
        sourceIntent: {
            kind: 'repository',
            projectSourceId: 'src-1',
            sourceRevision: 1,
            sha: SHA,
            compose: { path: 'compose.yaml', services: [...composeServices], profiles: [] },
            pullRequestHead: { number: 142 },
        },
        machines: [...machines],
        buildMachineId: machines[0] ?? 'machine-runtime',
        onFailure: 'rollbackAll',
        images: [],
        machineResults: overrides.machineResults ? [...overrides.machineResults] : [],
        steps: [],
        ...(overrides.approvedServices ? {
            ownServer: {
                approvedInputBasis: {
                    v: 1,
                    environmentId: 'env-preview',
                    environmentRevision: 1,
                    targetLinkId: 'link-preview',
                    targetLinkRevision: 1,
                    sourceIntent: {
                        kind: 'repository',
                        projectSourceId: 'src-1',
                        sourceRevision: 1,
                        sha: SHA,
                        compose: { path: 'compose.yaml', services: [...composeServices], profiles: [] },
                        pullRequestHead: { number: 142 },
                    },
                    manifestFingerprint: 'fp-1',
                    configInputDigests: [],
                    physicalProjectName: 'pr-142',
                    toolVersion: '2.0.0',
                    services: [...overrides.approvedServices],
                    profiles: [],
                    members: [{ machineId: 'machine-runtime', installationId: 'inst-1' }],
                    bindings: [],
                    images: [],
                    health: undefined,
                },
            },
        } : {}),
    };
    return {
        artifactId: 'artifact-1',
        header: { kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, title: 'Deployment' },
        revision: { headerVersion: 1, bodyVersion: 1 },
        body: JSON.stringify(body),
    };
}

describe('readDeploymentPreviewStatusForHost runtime facts', () => {
    const context = {} as ActionExecutorContext;

    it('projects machineId, healthy status, and approved services from the already-opened receipt and link with zero extra calls', async () => {
        const detail = makeReceiptDetail();
        if (!detail.ok) throw new Error('Expected ok receipt');
        const readEnvironment = vi.fn(async () => makeOpenedEnvironment());
        const open = vi.fn(async () => makeReceiptArtifact({
            machineResults: [{
                machineId: 'machine-runtime',
                installationId: 'inst-1',
                activation: 'succeeded',
                health: 'healthy',
                steps: [],
            }],
            approvedServices: ['web', 'worker', 'postgres'],
        }));
        const listDomains = vi.fn(async () => ({
            ok: true as const,
            environmentId: 'env-preview',
            revision: 1,
            domains: [],
            nextCursor: null,
        }));

        const result = await readDeploymentPreviewStatusForHost(
            { serverId: 'srv-1', deploymentId: 'dep-1', environmentId: 'env-preview' },
            detail,
            context,
            { readEnvironment, open, listDomains, assertCurrent: async () => undefined } as never,
        );

        expect(result).toMatchObject({
            ok: true,
            previewStatus: {
                machineId: 'machine-runtime',
                health: 'healthy',
                services: ['web', 'worker', 'postgres'],
            },
        });
        // Only a preview without a domain row asks its template whether that was the choice.
        expect(readEnvironment.mock.calls).toEqual([['env-preview'], ['env-template']]);
        expect(open).toHaveBeenCalledTimes(1);
        expect(listDomains).toHaveBeenCalledTimes(1);
    });

    it('serves the address of a preview whose app has no health checks', async () => {
        const detail = makeReceiptDetail();
        if (!detail.ok) throw new Error('Expected ok receipt');
        const result = await readDeploymentPreviewStatusForHost(
            { serverId: 'srv-1', deploymentId: 'dep-1', environmentId: 'env-preview' },
            { ...detail, deployment: { ...detail.deployment, state: 'running_unverified' } },
            context,
            {
                readEnvironment: async () => makeOpenedEnvironment(),
                open: async () => makeReceiptArtifact(),
                listDomains: async () => ({ ok: true as const, environmentId: 'env-preview', revision: 1, domains: [], nextCursor: null }),
                assertCurrent: async () => undefined,
            } as never,
        );
        expect(result).toMatchObject({ ok: true, previewStatus: { deployedSha: SHA, domainless: true } });
    });

    it('keeps a preview pending while the domain its template chose is missing', async () => {
        const detail = makeReceiptDetail();
        if (!detail.ok) throw new Error('Expected ok receipt');
        const template = { ...makeOpenedEnvironment(), content: { previewTemplate: {
            domain: { domainId: 'template-domain', templateSlug: 'app', hostnamePattern: 'pr-{number}.example.test' } } } };
        const result = await readDeploymentPreviewStatusForHost(
            { serverId: 'srv-1', deploymentId: 'dep-1', environmentId: 'env-preview' }, detail, context,
            {
                readEnvironment: async (environmentId: string) => environmentId === 'env-preview' ? makeOpenedEnvironment() : template,
                open: async () => makeReceiptArtifact(),
                listDomains: async () => ({ ok: true as const, environmentId: 'env-preview', revision: 1, domains: [], nextCursor: null }),
                assertCurrent: async () => undefined,
            } as never,
        );
        if (!('ok' in result) || !result.ok || !result.previewStatus) throw new Error('Expected previewStatus');
        expect(projectDeploymentPreviewPublicationStatusV1(result.deployment, result.previewStatus.targetUrl, result.previewStatus.domainless)).toBe('pending');
    });

    it('reports the retained address failure for a successful preview deployment', async () => {
        const detail = makeReceiptDetail();
        if (!detail.ok) throw new Error('Expected ok receipt');
        const result = await readDeploymentPreviewStatusForHost(
            { serverId: 'srv-1', deploymentId: 'dep-1', environmentId: 'env-preview' }, detail, context,
            {
                readEnvironment: async () => makeOpenedEnvironment(),
                open: async () => makeReceiptArtifact(),
                listDomains: async () => ({
                    ok: true as const, environmentId: 'env-preview', revision: 1, nextCursor: null,
                    domains: [
                        { v: 1, id: 'preview-domain', environmentId: 'env-preview', targetLinkId: 'link-preview',
                            revision: 1, state: 'failed', createdByAccountId: 'acct-1', createdAtMs: 1, updatedAtMs: 1, ...ARTIFACT_REF },
                    ],
                }),
                assertCurrent: async () => undefined,
            } as never,
        );
        expect(result).toMatchObject({ ok: true, deployment: { state: 'succeeded' },
            previewStatus: { deployedSha: SHA, targetUrl: null, domainFailed: true } });
    });

    it('keeps a preview pending while only its database runs', async () => {
        const detail = makeReceiptDetail();
        if (!detail.ok) throw new Error('Expected ok receipt');
        const read = (requestKey: string) => readDeploymentPreviewStatusForHost(
            { serverId: 'srv-1', deploymentId: 'dep-1', environmentId: 'env-preview' },
            { ...detail, deployment: { ...detail.deployment, requestKey } },
            context,
            {
                readEnvironment: async () => makeOpenedEnvironment(),
                open: async () => makeReceiptArtifact(),
                listDomains: async () => ({ ok: true as const, environmentId: 'env-preview', revision: 1, domains: [], nextCursor: null }),
                assertCurrent: async () => undefined,
            } as never,
        );
        const publication = async (requestKey: string) => {
            const result = await read(requestKey);
            if (!('ok' in result) || !result.ok || !result.previewStatus) throw new Error('Expected previewStatus');
            return projectDeploymentPreviewPublicationStatusV1(result.deployment, result.previewStatus.targetUrl, result.previewStatus.domainless);
        };
        expect(await publication('preview-1-provision-repository')).toBe('pending');
        expect(await publication('preview-1')).toBe('ready');
    });

    it('projects unhealthy when any member reports unhealthy', async () => {
        const detail = makeReceiptDetail();
        if (!detail.ok) throw new Error('Expected ok receipt');
        const result = await readDeploymentPreviewStatusForHost(
            { serverId: 'srv-1', deploymentId: 'dep-1', environmentId: 'env-preview' },
            detail,
            context,
            {
                readEnvironment: async () => makeOpenedEnvironment(),
                open: async () => makeReceiptArtifact({
                    machines: ['machine-runtime', 'machine-2'],
                    machineResults: [
                        { machineId: 'machine-runtime', installationId: 'inst-1', activation: 'succeeded', health: 'healthy', steps: [] },
                        { machineId: 'machine-2', installationId: 'inst-2', activation: 'succeeded', health: 'unhealthy', steps: [] },
                    ],
                    composeServices: ['web', 'worker'],
                }),
                listDomains: async () => ({ ok: true as const, environmentId: 'env-preview', revision: 1, domains: [], nextCursor: null }),
                assertCurrent: async () => undefined,
            } as never,
        );

        expect(result).toMatchObject({
            ok: true,
            previewStatus: {
                machineId: 'machine-runtime',
                health: 'unhealthy',
                services: ['web', 'worker'],
            },
        });
    });

    it('omits health cleanly when machine health is unknown or absent', async () => {
        const detail = makeReceiptDetail();
        if (!detail.ok) throw new Error('Expected ok receipt');
        const result = await readDeploymentPreviewStatusForHost(
            { serverId: 'srv-1', deploymentId: 'dep-1', environmentId: 'env-preview' },
            detail,
            context,
            {
                readEnvironment: async () => makeOpenedEnvironment(),
                open: async () => makeReceiptArtifact({
                    machineResults: [{
                        machineId: 'machine-runtime',
                        installationId: 'inst-1',
                        activation: 'succeeded',
                        health: 'unknown',
                        steps: [],
                    }],
                    composeServices: ['app'],
                }),
                listDomains: async () => ({ ok: true as const, environmentId: 'env-preview', revision: 1, domains: [], nextCursor: null }),
                assertCurrent: async () => undefined,
            } as never,
        );

        expect(result).toMatchObject({
            ok: true,
            previewStatus: {
                machineId: 'machine-runtime',
                services: ['app'],
            },
        });
        if (!('ok' in result) || !result.ok || !result.previewStatus) {
            throw new Error('Expected previewStatus');
        }
        expect(result.previewStatus.health).toBeUndefined();
    });
});

describe('readDeploymentEnvironmentListPreviewHeadsForHost', () => {
    const context = {} as ActionExecutorContext;

    it.each(['succeeded', 'running_unverified'] as const)(
        'batch-opens active %s preview receipts and skips a receipt without the active pointer', async (state) => {
        const base = makeOpenedEnvironment();
        const baseReceipt = makeReceiptDetail();
        if (!baseReceipt.ok) throw new Error('Expected ok receipt');
        const indices = Array.from({ length: 10 }, (_, i) => i);

        const page = DeploymentEnvironmentListResultV1Schema.parse({
            ok: true,
            coverage: 'complete',
            nextCursor: null,
            items: indices.map((i) => ({
                ...base.environment,
                id: `env-${i}`,
                runtimeTargetLinkId: `link-${i}`,
                previewPullRequestId: String(1000 + i),
                contentArtifactId: `env-art-${i}`,
            })),
            runtimeTargetLinks: indices.map((i) => ({
                ...base.targetLinks[0]!,
                id: `link-${i}`,
                environmentId: `env-${i}`,
                activeDeploymentId: i === 9 ? 'another-deployment' : `dep-${i}`,
                contentArtifactId: `link-art-${i}`,
            })),
            servingDeployments: indices.map((i) => ({
                ...baseReceipt.deployment,
                state,
                id: `dep-${i}`,
                environmentId: `env-${i}`,
                targetLinkId: `link-${i}`,
                contentArtifactId: `dep-art-${i}`,
            })),
        });
        if (!page.ok) throw new Error('Expected ok page');

        const artifacts = new Map<string, unknown>();
        for (const i of indices) {
            artifacts.set(`env-art-${i}`, {
                artifactId: `env-art-${i}`,
                header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: `Preview #${100 + i}` },
                revision: { headerVersion: 1, bodyVersion: 1 },
                body: JSON.stringify({
                    name: `Preview #${100 + i}`,
                    retainPreviousDeployments: 1,
                    definition: {
                        kind: 'repository',
                        ref: SHA,
                        compose: { path: 'compose.yaml', services: ['app'], profiles: [] },
                    },
                    bindings: [],
                    previewProvenance: {
                        ...base.content.previewProvenance,
                        pullRequestId: String(1000 + i),
                        pullRequestNumber: 100 + i,
                    },
                }),
            });
            artifacts.set(`dep-art-${i}`, {
                ...makeReceiptArtifact(),
                artifactId: `dep-art-${i}`,
            });
        }

        const open = vi.fn(async () => { throw new Error('should not call single open when openMany is available'); });
        const openMany = vi.fn(async (ids: readonly string[]) =>
            ids.map((id) => ({ status: 'fulfilled' as const, value: artifacts.get(id) ?? null })),
        );

        const projected = await readDeploymentEnvironmentListPreviewHeadsForHost(page, context, {
            open,
            openMany,
            assertCurrent: async () => undefined,
        } as never);

        expect(open).not.toHaveBeenCalled();
        expect(openMany).toHaveBeenCalledTimes(1);
        expect(openMany.mock.calls[0]?.[0]).toHaveLength(18);
        expect(projected.ok).toBe(true);
        if (!projected.ok) throw new Error('Expected ok projected page');
        expect(projected.servingDeployments?.map((d) => d.previewHead)).toEqual(indices.map((i) => i === 9 ? undefined : ({
            templateEnvironmentId: 'env-template',
            repository: REPOSITORY,
            pullRequestId: String(1000 + i),
            pullRequestNumber: 100 + i,
            deployedSha: SHA,
        })));
    });
});
