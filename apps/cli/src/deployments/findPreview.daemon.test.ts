import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import { ingestPluginManifestV2 } from '@happier-dev/protocol';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import * as cloudflarePlugin from '../../../../packages/plugins/deploy-cloudflare/src/index';
import { createDaemonDeploymentActionDeps } from './createDaemonDeploymentActionDeps';

const serverId = 'home-pf02';
const homeOrigin = 'https://home.test';
const headSha = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
const previewRepository = { kind: 'github' as const, deployment: 'https://github.com', repository: 'example/backend' };

function plainArtifactResponse(id: string, kind: string, payload: unknown) {
    return {
        status: 200,
        data: {
            id,
            kind,
            header: encodePlainArtifactStoredContent({ kind, title: id }),
            headerVersion: 1,
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(payload) }),
            bodyVersion: 1,
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            ownerAccountId: 'owner-acct',
            access: 'owner',
            publicAudience: 'none',
            encryptionMode: 'plain',
            seq: 1,
            createdAt: 1,
            updatedAt: 1,
        },
    };
}

describe('Machine-placed PF-02 findPreview typed refusal preservation', () => {
    afterEach(() => { vi.restoreAllMocks(); });

    it('returns unmatched on 0 matches and preserves typed provider refusal unchanged', async () => {
        const tokenPayload = Buffer.from(JSON.stringify({ sub: 'owner-acct' })).toString('base64url');
        const token = `hdr.${tokenPayload}.sig`;
        const credentials = { token, encryption: null };
        const ingested = ingestPluginManifestV2(cloudflarePlugin.manifest);
        if (!ingested.ok) throw new Error(`Invalid Cloudflare manifest: ${JSON.stringify(ingested.diagnostics)}`);
        const contributes = createResolvedContributionRegistry(projectLoadedPluginContributes({
            loadResult: {
                loadedPlugins: [{
                    pluginId: ingested.manifest.id,
                    manifest: ingested.manifest,
                    pluginRootPath: '/virtual/deploy-cloudflare',
                    manifestPath: '/virtual/deploy-cloudflare/plugin.json',
                    daemonEntryPath: null,
                    devDaemonEntryPath: null,
                    sourceSpec: { kind: 'bundled', locator: 'happier.deploy.cloudflare', trustPolicy: 'local_trusted', installPolicy: 'link' },
                }],
                diagnosticsByPluginId: {},
            },
            provenance: () => 'first_party',
        }));
        try {
            const envHeader = createDeploymentEnvironmentHeaderV1({
                id: 'env-std-1',
                serverId,
                projectSourceId: 'src-1',
                purpose: 'standard',
                controllerMachineId: 'controller-1',
                runtimeTargetLinkId: 'link-cf-1',
                contentArtifactId: 'art-env-1',
            });
            const linkHeader = {
                v: 1,
                id: 'link-cf-1',
                environmentId: 'env-std-1',
                revision: 1,
                role: 'runtime' as const,
                targetKind: 'cloudflare-pages',
                state: 'configured' as const,
                source: { kind: 'plugin' as const, contribution: { pluginId: 'happier.deploy.cloudflare', localId: 'pages' } },
                machines: [],
                members: [],
                createdByAccountId: 'owner-acct',
                contentArtifactId: 'art-link-1',
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
                createdAtMs: 1,
                updatedAtMs: 1,
            };
            const credentialRef = { service: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' }, accountId: 'profile-1' };
            const linkContent = {
                credentialPrincipal: {
                    kind: 'account' as const,
                    accountId: 'owner-acct',
                    purpose: { consumer: { pluginId: 'happier.deploy.cloudflare', localId: 'pages-find-preview' }, purpose: 'deploy.manage' },
                    target: { kind: 'account' as const, account: credentialRef },
                },
                providerIdentity: { providerAccountId: 'cf_acct', providerResourceId: 'cf_proj', providerEnvironment: 'production' },
                providerEnvironment: { kind: 'native' as const, selection: { kind: 'production' as const } },
                repositoryAccess: { status: 'ready' as const, repository: previewRepository },
                preparedNative: { projectName: 'backend' },
            };

            vi.spyOn(axios, 'get').mockImplementation(async (rawUrl: string) => {
                const url = new URL(rawUrl);
                if (url.pathname === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
                if (url.pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
                if (url.pathname === '/v1/artifacts/art-env-1') return plainArtifactResponse('art-env-1', DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, createDeploymentEnvironmentDetailV1().content);
                if (url.pathname === '/v1/artifacts/art-link-1') return plainArtifactResponse('art-link-1', DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, linkContent);
                throw new Error(`Unexpected GET ${rawUrl}`);
            });

            vi.spyOn(axios, 'request').mockImplementation(async request => {
                const url = new URL(String(request.url));
                if (url.pathname === '/v1/deployments/environments') {
                    const isMachineScoped = url.searchParams.get('machineId') === 'controller-1';
                    return {
                        status: 200,
                        data: isMachineScoped
                            ? { ok: true, items: [envHeader], runtimeTargetLinks: [linkHeader], nextCursor: null }
                            : { ok: true, items: [], runtimeTargetLinks: [], nextCursor: null },
                    };
                }
                if (url.pathname === '/v1/deployments/environments/env-std-1') {
                    return {
                        status: 200,
                        data: { ok: true, environment: envHeader, targetLinks: [linkHeader] },
                    };
                }
                throw new Error(`Unexpected request ${request.method} ${request.url}`);
            });

            const artifacts = createCredentialedAccountArtifactStore(credentials, { serverIdentityId: serverId });
            const deps = createDaemonDeploymentActionDeps({
                credentials,
                accountArtifacts: artifacts,
                serverId,
                serverHttpBaseUrl: homeOrigin,
                machineId: 'controller-1',
                resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
                runtime: { async acquire() { throw new Error('Finding a preview acquires no native runtime'); } },
                acquirePluginRuntimeRegistryLease: async () => ({
                    registry: { contributes } as never,
                    source: 'active',
                    durableRevision: 1,
                    release: async () => {},
                }),
            });

            const listInput = {
                serverId,
                previewRepository,
                previewPullRequestIds: ['42'],
                projection: 'findPreview' as const,
                findPreview: { pullRequestNumber: 42, headBranch: 'feat/pf02', headSha },
            };

            const prepared = await deps.prepareHostReviewedChildren!({
                actionId: 'deployments.environments.list',
                input: listInput,
                context: { surface: 'cli', signal: new AbortController().signal },
            });
            expect(prepared).not.toBeNull();
            if (!prepared || 'ok' in prepared || !('executeAdmittedAction' in prepared) || !prepared.executeAdmittedAction) {
                throw new Error(`Expected prepared children, got ${JSON.stringify(prepared)}`);
            }
            expect(prepared.children).toHaveLength(1);
            expect(prepared.children[0].role).toBe('findPreview');

            // 1. 0 matches -> result: { v: 1, kind: 'unmatched' }
            const unmatchedResult = await prepared.executeAdmittedAction({
                context: {
                    surface: 'cli',
                    signal: new AbortController().signal,
                    hostReviewedChild: {
                        invoke: async () => ({ ok: true, result: { v: 1, kind: 'unmatched' } }),
                    },
                },
            });
            expect(unmatchedResult).toMatchObject({
                ok: true,
                result: {
                    ok: true,
                    nativePreviews: [{
                        environmentId: 'env-std-1',
                        targetLinkId: 'link-cf-1',
                        result: { v: 1, kind: 'unmatched' },
                    }],
                },
            });

            // 2. Typed provider refusal -> preserved unchanged as failure, NEVER downgraded to unmatched
            const refusal: ActionExecuteResult = {
                ok: false,
                errorCode: 'deployment_access_denied',
                error: 'deployment_access_denied',
                failureCause: { phase: 'deployment.provider.observe', errorClass: 'Error', errorCode: 'forbidden', httpStatus: 403 },
            };
            const deniedResult = await prepared.executeAdmittedAction({
                context: {
                    surface: 'cli',
                    signal: new AbortController().signal,
                    hostReviewedChild: {
                        invoke: async () => refusal,
                    },
                },
            });
            expect(deniedResult).toMatchObject({
                ok: true,
                result: {
                    ok: true,
                    nativePreviews: [{
                        environmentId: 'env-std-1',
                        targetLinkId: 'link-cf-1',
                        failure: refusal,
                    }],
                },
            });

            // 3. Batch N=4 visible PRs -> prepares 1 findPreview child and invokes provider once (C9)
            const sha41 = '1'.repeat(40);
            const sha42 = '2'.repeat(40);
            const sha43 = '3'.repeat(40);
            const sha44 = '4'.repeat(40);
            const batchPrepared = await deps.prepareHostReviewedChildren!({
                actionId: 'deployments.environments.list',
                input: {
                    serverId,
                    previewRepository,
                    previewPullRequestIds: ['41', '42', '43', '44'],
                    projection: 'findPreview' as const,
                    findPreview: {
                        environmentId: 'env-std-1',
                        pullRequests: [
                            { key: 'pr:41', pullRequestNumber: 41, headBranch: 'feat/41', headSha: sha41 },
                            { key: 'pr:42', pullRequestNumber: 42, headBranch: 'feat/42', headSha: sha42 },
                            { key: 'pr:43', pullRequestNumber: 43, headBranch: 'feat/43', headSha: sha43 },
                            { key: 'pr:44', pullRequestNumber: 44, headBranch: 'feat/44', headSha: sha44 },
                        ],
                    },
                },
                context: { surface: 'cli', signal: new AbortController().signal },
            });
            if (!batchPrepared || 'ok' in batchPrepared || !('executeAdmittedAction' in batchPrepared) || !batchPrepared.executeAdmittedAction) {
                throw new Error(`Expected batch prepared children, got ${JSON.stringify(batchPrepared)}`);
            }
            expect(batchPrepared.children).toHaveLength(1);
            let childInvocations = 0;
            const batchResult = await batchPrepared.executeAdmittedAction({
                context: {
                    surface: 'cli',
                    signal: new AbortController().signal,
                    hostReviewedChild: {
                        invoke: async () => {
                            childInvocations += 1;
                            return {
                                ok: true,
                                result: {
                                    v: 1,
                                    kind: 'batch',
                                    results: [
                                        { key: 'pr:41', result: { v: 1, kind: 'matched', providerDeploymentId: 'cf-41', url: 'https://pr41.pages.dev', state: 'succeeded' } },
                                        { key: 'pr:42', result: { v: 1, kind: 'unmatched' } },
                                        { key: 'pr:43', result: { v: 1, kind: 'unmatched' } },
                                        { key: 'pr:44', result: { v: 1, kind: 'unmatched' } },
                                    ],
                                },
                            };
                        },
                    },
                },
            });
            expect(childInvocations).toBe(1);
            expect(batchResult).toMatchObject({
                ok: true,
                result: {
                    ok: true,
                    nativePreviews: [{
                        environmentId: 'env-std-1',
                        targetLinkId: 'link-cf-1',
                        result: {
                            v: 1,
                            kind: 'batch',
                            results: [
                                { key: 'pr:41', result: { kind: 'matched' } },
                                { key: 'pr:42', result: { kind: 'unmatched' } },
                                { key: 'pr:43', result: { kind: 'unmatched' } },
                                { key: 'pr:44', result: { kind: 'unmatched' } },
                            ],
                        },
                    }],
                },
            });

            // 4. needsGitAccess link -> emits { kind: 'needs_git_access' } with 0 child invocations (C9)
            linkContent.repositoryAccess = { status: 'needsGitAccess' as never, repository: previewRepository };
            const needsGitPrepared = await deps.prepareHostReviewedChildren!({
                actionId: 'deployments.environments.list',
                input: listInput,
                context: { surface: 'cli', signal: new AbortController().signal },
            });
            if (!needsGitPrepared || 'ok' in needsGitPrepared || !('executeAdmittedAction' in needsGitPrepared) || !needsGitPrepared.executeAdmittedAction) {
                throw new Error(`Expected needsGitAccess prepared result, got ${JSON.stringify(needsGitPrepared)}`);
            }
            expect(needsGitPrepared.children).toHaveLength(0);
            let needsGitInvocations = 0;
            const needsGitResult = await needsGitPrepared.executeAdmittedAction({
                context: {
                    surface: 'cli',
                    signal: new AbortController().signal,
                    hostReviewedChild: {
                        invoke: async () => {
                            needsGitInvocations += 1;
                            throw new Error('Must not invoke provider when needsGitAccess');
                        },
                    },
                },
            });
            expect(needsGitInvocations).toBe(0);
            expect(needsGitResult).toMatchObject({
                ok: true,
                result: {
                    ok: true,
                    nativePreviews: [{
                        environmentId: 'env-std-1',
                        targetLinkId: 'link-cf-1',
                        result: { v: 1, kind: 'needs_git_access' },
                    }],
                },
            });
        } finally {
            // No external runtime resources to dispose.
        }
    });
});
