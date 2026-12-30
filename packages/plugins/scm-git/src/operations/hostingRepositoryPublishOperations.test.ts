import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';

import {
  SCM_OPERATION_ERROR_CODES,
  type ScmHostingRepositoryPublishRequest,
  type ScmHostingRepositorySummary,
  type ScmRemoteManagementResponse,
  type ScmRemotePublishResponse,
  type ScmWorkingSnapshot,
} from '@happier-dev/plugin-sdk/scm';
import {
  type HostingProviderRepositoryPublishingCapability,
  type HostingProviderRuntimeServices,
  type ScmHostingProviderRef } from '@happier-dev/plugin-sdk/scm/hosting';
import { describe, expect, it, vi } from 'vitest';

import type { ScmBackendContext } from '../types.js';
import { createRealGitScmBackendRuntimeServices, runWithGitScmCommandRunner, runWithRealGitScmRuntime } from '../testkit/scmRuntime.test-support.js';
import { defaultPrStatusCache } from '../hostingProviders/prStatusCache.js';
import { createGitHostingRepositoryPublishOperation } from './hostingRepositoryPublishOperations.js';
import {
    cloneWithRealGitRuntime,
    createBareRemoteRepository,
    getRepositoryCloneOperation,
    makeCloneTargetDescription,
    makeContext,
    makeProviderRegistry,
    makeRequest,
} from './repositoryCloneOperations.test-support.js';
import { createGithubRepositoryRestAdapter } from '../../../scm-github/src/repositoryProvisioning/githubRepositoryRestAdapter.js';
import { createGithubRepositoryProvisioningAdapter, githubRepositoryProvisioningAdapter } from '../../../scm-github/src/repositoryProvisioning/createRepositoryWithAuthFallback.js';
import { createGithubScmHostingProviderAdapter, githubHostingProviderAdapter, GITHUB_SCM_HOSTING_PROVIDER_ID } from '../../../scm-github/src/adapter.js';
import { GITHUB_PLUGIN, PLUGIN_MANIFEST as GITHUB_PLUGIN_MANIFEST } from '../../../scm-github/src/manifest.js';
import { createStubGithubTransport } from '../../../scm-github/src/triage/testkit/githubTriage.test-support.js';
import { readPluginActionError } from '@happier-dev/protocol/plugins/actions/invocation';
import { projectContributedActionFailure } from '../../../../../apps/cli/src/plugins/runtime/invocation/actions/contributedActionFailure';
import { createScmHostingProviderRegistry } from '../../../../../apps/cli/src/scm/hostingProviders/registry';
import { createPluginTestkit, type PluginTestkitOptions, type PluginTestkitRegistrationByFamily } from '@happier-dev/plugin-sdk/testing';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { PLUGIN_MANIFEST as AZURE_PLUGIN_MANIFEST } from '../../../scm-azure-devops/src/manifest.js';
import { azureDevopsOperationsAdapter } from '../../../scm-azure-devops/src/operations/azureDevopsAdapter.js';
import { createAzureDevopsCommandRuntime } from '../../../scm-azure-devops/testkit/azureDevopsRuntime.js';
import { PLUGIN_MANIFEST as BITBUCKET_PLUGIN_MANIFEST } from '../../../scm-bitbucket/src/manifest.js';
import { bitbucketApiAdapter } from '../../../scm-bitbucket/src/operations/bitbucketApiAdapter.js';
import { createGithubForgeHttpFixture } from '../../../../../apps/cli/src/testkit/scm/githubForgeHttp';

const provider: ScmHostingProviderRef = {
    id: GITHUB_SCM_HOSTING_PROVIDER_ID,
    kind: 'github',
    displayName: 'GitHub',
    baseUrl: 'https://github.com',
    urlSafety: { allowedSchemes: ['https:'] },
};

const repository: ScmHostingRepositorySummary = {
    provider,
    nameWithOwner: 'happier-dev/project',
    webUrl: 'https://github.com/happier-dev/project',
    cloneUrl: 'https://github.com/happier-dev/project.git',
    sshUrl: 'git@github.com:happier-dev/project.git',
    visibility: 'private',
    defaultBranch: 'main',
};

const context: ScmBackendContext = {
    cwd: '/workspace',
    projectKey: 'machine:/workspace',
    detection: {
        isRepo: true,
        rootPath: '/workspace',
        mode: '.git',
    },
};

async function captureHostingProviderRuntime(
    manifest: PluginTestkitOptions['manifest'],
    localId: string,
    runtime: PluginTestkitRegistrationByFamily['scmHostingProviders'],
) {
    const declaration = manifest.contributes?.scmHostingProviders?.find(provider => provider.id === localId);
    if (!declaration) throw new Error('Hosting provider declaration missing');
    // Capture the supplied real adapter through public authoring. The registry
    // below still consumes the forge's complete, actual provider declaration.
    const authored = definePlugin({ id: manifest.id, version: manifest.version, scmHostingProviders: {
        [localId]: { declaration: { kind: declaration.kind, title: declaration.title, capabilities: declaration.capabilities }, runtime },
    } });
    const plugin = await createPluginTestkit({ manifest: authored.manifest, module: authored });
    try {
        const captured = plugin.registration('scmHostingProviders', localId);
        if (!captured) throw new Error('Hosting provider registration missing');
        return captured;
    } finally { await plugin.dispose(); }
}

function git(cwd: string, args: readonly string[]): string {
    return execFileSync('git', [...args], {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
}

function gitExitStatus(cwd: string, args: readonly string[]): number {
    const result = spawnSync('git', [...args], {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    return result.status ?? 1;
}

function publishWithRealGitRuntime(
    operation: ReturnType<typeof createGitHostingRepositoryPublishOperation>,
    input: Parameters<ReturnType<typeof createGitHostingRepositoryPublishOperation>['publish']>[0],
) {
    return runWithRealGitScmRuntime(() => operation.publish(input));
}

function snapshot(overrides: Partial<ScmWorkingSnapshot> = {}): ScmWorkingSnapshot {
    return {
        projectKey: context.projectKey,
        fetchedAt: 1000,
        repo: {
            isRepo: true,
            rootPath: '/workspace',
            backendId: 'git',
            mode: '.git',
            worktrees: [],
            remotes: [],
        },
        capabilities: {
            capabilityScope: 'local-backend',
            readStatus: true,
            readDiffFile: true,
            readDiffCommit: true,
            readLog: true,
            writeInclude: true,
            writeExclude: true,
            writeCommit: true,
            writeCommitPathSelection: true,
            writeCommitLineSelection: true,
            writeBackout: true,
            writeRemoteFetch: true,
            writeRemotePull: true,
            writeRemotePush: true,
            writeRemotePublish: true,
            writeHostingRepositoryPublish: true,
            worktreeCreate: true,
            changeSetModel: 'index',
            supportedDiffAreas: ['included', 'pending', 'both'],
        },
        branch: {
            head: 'feature/publish',
            upstream: null,
            ahead: 0,
            behind: 0,
            detached: false,
        },
        hostingProvider: provider,
        hasConflicts: false,
        entries: [],
        totals: {
            includedFiles: 0,
            pendingFiles: 0,
            untrackedFiles: 0,
            includedAdded: 0,
            includedRemoved: 0,
            pendingAdded: 0,
            pendingRemoved: 0,
        },
        ...overrides,
    };
}

function completePublishingCapability(
    adapter: Partial<HostingProviderRepositoryPublishingCapability>,
): HostingProviderRepositoryPublishingCapability {
    return {
        describePublishTargets: async () => ({
            auth: { state: 'unknown', profileKind: 'unknown' },
            targets: [],
        }),
        createRepository: async () => {
            throw new Error('Repository creation is not configured by this fixture');
        },
        getRepository: async () => null,
        ...adapter,
    };
}

function createRegistry(adapter: Partial<HostingProviderRepositoryPublishingCapability>) {
    return createFixtureRegistry([{ provider, adapter }]);
}

function createFixtureRegistry(bindings: readonly Readonly<{
    provider: ScmHostingProviderRef;
    adapter: Partial<HostingProviderRepositoryPublishingCapability>;
}>[]) {
    return createScmHostingProviderRegistry({
        providers: bindings.map(({ provider: ref }) => ({
            id: ref.id.split('/').at(-1)!, pluginId: GITHUB_PLUGIN_MANIFEST.id, kind: ref.kind,
            displayName: ref.displayName, capabilities: [],
        })),
        runtimeRegistrations: bindings.map(({ provider: ref, adapter }) => ({
            pluginId: GITHUB_PLUGIN_MANIFEST.id, occurrenceId: ref.id,
            registration: { id: ref.id.split('/').at(-1)!, adapter: {
                routing: createGithubScmHostingProviderAdapter({ exactHosts: [new URL(ref.baseUrl).hostname] }),
                repositoryPublishing: completePublishingCapability(adapter),
            } },
        })),
    });
}

function createMultiProviderRegistry(
    adapters: Readonly<Record<string, Partial<HostingProviderRepositoryPublishingCapability>>>,
) {
    const providerTwo: ScmHostingProviderRef = {
        ...provider,
        id: `${GITHUB_SCM_HOSTING_PROVIDER_ID}.enterprise`,
        displayName: 'GitHub Enterprise',
        baseUrl: 'https://ghe.example.com',
    };
    return createFixtureRegistry([provider, providerTwo].map((ref) => ({ provider: ref, adapter: adapters[ref.id] ?? {} })));
}

function remoteSuccess(remoteUrl: string): ScmRemoteManagementResponse {
    return {
        success: true,
        remotes: [{
            name: 'origin',
            fetchUrl: remoteUrl,
            pushUrl: remoteUrl,
        }],
    };
}

function publishRequest(overrides: Partial<ScmHostingRepositoryPublishRequest> = {}): ScmHostingRepositoryPublishRequest {
    return {
        cwd: '/workspace',
        providerKind: 'github',
        owner: 'happier-dev',
        repositoryName: 'project',
        visibility: 'private',
        remoteName: 'origin',
        pushCurrentBranch: false,
        ...overrides,
    };
}

describe('git hosting repository publish operation', { timeout: 20_000 }, () => {
    it('attaches the Azure fixture URL after repository creation', async () => {
        const cloneUrl = 'https://happier-dev@dev.azure.com/happier-dev/platform/_git/next-repo';
        const declaration = AZURE_PLUGIN_MANIFEST.contributes.scmHostingProviders![0]!;
        const { title, ...definition } = declaration;
        const providerId = `${AZURE_PLUGIN_MANIFEST.id}/${declaration.id}`;
        let created = false;
        const registry = createScmHostingProviderRegistry({
            providers: [{ ...definition, pluginId: AZURE_PLUGIN_MANIFEST.id, displayName: typeof title === 'string' ? title : title.fallback }],
            runtimeRegistrations: [{ pluginId: AZURE_PLUGIN_MANIFEST.id, occurrenceId: 'fixture', registration: {
                id: declaration.id, adapter: { routing: azureDevopsOperationsAdapter, repositoryPublishing: azureDevopsOperationsAdapter },
            } }],
            configuredDeploymentsByProviderId: new Map([[providerId, { bases: ['https://dev.azure.com/happier-dev'], status: 'complete' }]]),
        });
        const runtimeServices: HostingProviderRuntimeServices = {
            executeCommand: async ({ args }) => {
                if (args[0] === 'devops') return { ok: true, exitCode: 0, stderr: '', stdout: JSON.stringify({ name: 'platform', visibility: 'private' }) };
                if (args[0] === 'repos' && args[1] === 'create') {
                    created = true;
                    return { ok: true, exitCode: 0, stderr: '', stdout: JSON.stringify({ name: 'next-repo', project: { name: 'platform', visibility: 'private' }, remoteUrl: cloneUrl,
                        webUrl: 'https://dev.azure.com/happier-dev/platform/_git/next-repo', defaultBranch: 'refs/heads/main' }) };
                }
                return { ok: false, exitCode: 1, stdout: '', stderr: 'synthetic repository not found' };
            },
        };
        const cwd = mkdtempSync(join(tmpdir(), 'happier-azure-url-'));
        try {
            git(cwd, ['init']);
            const actualContext = { ...context, cwd, detection: { ...context.detection, rootPath: cwd } };
            const operation = createGitHostingRepositoryPublishOperation({ registry, runtimeServices });
            const result = await publishWithRealGitRuntime(operation, { context: actualContext, request: publishRequest({ cwd, providerId,
                providerKind: 'azure-devops', providerBaseUrl: 'https://dev.azure.com/happier-dev', owner: 'happier-dev/platform', repositoryName: 'next-repo' }) });
            expect(created, JSON.stringify(result)).toBe(true);
            expect(result).toMatchObject({ success: true, pushed: false, remote: { fetchUrl: cloneUrl } });
            expect(git(cwd, ['config', '--get', 'remote.origin.url'])).toBe(cloneUrl);
        } finally { rmSync(cwd, { recursive: true, force: true }); }
    });

    it.each([
        { existingVisibility: 'public', requestedVisibility: 'private' },
        { existingVisibility: 'private', requestedVisibility: 'public' },
        { existingVisibility: 'private', requestedVisibility: 'private' },
        { existingVisibility: 'public', requestedVisibility: 'public' },
    ] as const)('reuses an existing $existingVisibility repository only for a $requestedVisibility publication', async ({ existingVisibility, requestedVisibility }) => {
        const workspace = mkdtempSync(join(tmpdir(), 'happier-publish-visibility-'));
        const bareRemote = mkdtempSync(join(tmpdir(), 'happier-publish-visibility-remote-'));
        const cloneUrl = 'https://github.com/happier-dev/project.git';
        try {
            git(bareRemote, ['init', '--bare']);
            git(workspace, ['init', '-b', 'main']);
            git(workspace, ['config', 'user.email', 'test@example.com']);
            git(workspace, ['config', 'user.name', 'Test User']);
            git(workspace, ['config', `url.${pathToFileURL(bareRemote).href}.insteadOf`, cloneUrl]);
            writeFileSync(join(workspace, 'private.txt'), 'application contents\n');
            git(workspace, ['add', 'private.txt']);
            git(workspace, ['commit', '-m', 'initial']);
            const forge = createGithubForgeHttpFixture({ nameWithOwner: 'happier-dev/project', cloneUrl,
                repositoryVisibility: existingVisibility });
            const operation = createGitHostingRepositoryPublishOperation({ registry: forge.hosting, runtimeServices: {} });
            const response = await publishWithRealGitRuntime(operation, {
                context: { ...context, cwd: workspace, detection: { ...context.detection, rootPath: workspace } },
                request: publishRequest({ cwd: workspace, visibility: requestedVisibility, pushCurrentBranch: true }),
            });
            if (existingVisibility !== requestedVisibility) {
                expect(response).toMatchObject({ success: false, errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST });
                expect(git(workspace, ['remote'])).toBe('');
                expect(gitExitStatus(bareRemote, ['show-ref'])).toBe(1);
            } else {
                expect(response).toMatchObject({ success: true, pushed: true, repository: { visibility: existingVisibility } });
                expect(git(bareRemote, ['show-ref', '--verify', 'refs/heads/main'])).toContain('refs/heads/main');
            }
            // Reuse admits from the one existing repository read, without creating another repository.
            expect(forge.httpRequests).toEqual([{ method: 'GET', path: '/repos/happier-dev/project' }]);
        } finally {
            rmSync(workspace, { recursive: true, force: true });
            rmSync(bareRemote, { recursive: true, force: true });
        }
    });
    it('refuses an existing repository when a new one is required, before any remote change', async () => {
        const workspace = mkdtempSync(join(tmpdir(), 'happier-publish-new-only-'));
        const cloneUrl = 'https://github.com/happier-dev/project.git';
        try {
            git(workspace, ['init', '-b', 'main']);
            const forge = createGithubForgeHttpFixture({ nameWithOwner: 'happier-dev/project', cloneUrl, repositoryVisibility: 'private' });
            const operation = createGitHostingRepositoryPublishOperation({ registry: forge.hosting, runtimeServices: {} });
            const response = await publishWithRealGitRuntime(operation, {
                context: { ...context, cwd: workspace, detection: { ...context.detection, rootPath: workspace } },
                request: publishRequest({ cwd: workspace, visibility: 'private', requireNewRepository: true }),
            });
            expect(response).toMatchObject({ success: false, errorCode: SCM_OPERATION_ERROR_CODES.REMOTE_ALREADY_EXISTS });
            // Naming the repository here would let a caller continue with it.
            expect(response).not.toHaveProperty('repository');
            expect(git(workspace, ['remote'])).toBe('');
            expect(forge.httpRequests).toEqual([{ method: 'GET', path: '/repos/happier-dev/project' }]);
        } finally {
            rmSync(workspace, { recursive: true, force: true });
        }
    });
    it('retains the exact reconciliation ref when the published branch reaches the remote before transport fails', async () => {
        const root = mkdtempSync(join(tmpdir(), 'happier-hosted-publish-uncertain-'));
        const bareRemote = join(root, 'remote.git');
        const cwd = join(root, 'checkout');
        try {
            git(root, ['init', '--bare', '--initial-branch=main', bareRemote]);
            git(root, ['init', '--initial-branch=main', cwd]);
            git(cwd, ['-c', 'user.name=Test User', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', 'initial']);
            const cloneUrl = 'https://github.com/happier-dev/project.git';
            git(cwd, ['config', `url.${pathToFileURL(bareRemote).href}.insteadOf`, cloneUrl]);
            const forge = createGithubForgeHttpFixture({ nameWithOwner: 'happier-dev/project', cloneUrl });
            const operation = createGitHostingRepositoryPublishOperation({ registry: forge.hosting, runtimeServices: {} });
            const real = createRealGitScmBackendRuntimeServices();
            const response = await runWithRealGitScmRuntime(() => runWithGitScmCommandRunner(async command => {
                const result = await real.runCommand(command);
                return command.args[0] === 'push' && result.success
                    ? { ...result, success: false, exitCode: 128, stderr: 'fatal: unable to access remote: Failed to connect to server' }
                    : result;
            }, () => operation.publish({
                context: { ...context, cwd, detection: { ...context.detection, rootPath: cwd } },
                request: publishRequest({ cwd, pushCurrentBranch: true }),
            })));

            expect(git(bareRemote, ['rev-parse', 'refs/heads/main'])).toBe(git(cwd, ['rev-parse', 'HEAD']));
            expect(response).toMatchObject({ success: false, errorCode: SCM_OPERATION_ERROR_CODES.REMOTE_NETWORK_FAILED,
                repository: { nameWithOwner: 'happier-dev/project' },
                outcome: { kind: 'outcome_unknown', reconciliation: { kind: 'remote_ref', remote: 'origin', branch: 'main' } },
            });
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    it.each([
        { manifest: AZURE_PLUGIN_MANIFEST, adapter: azureDevopsOperationsAdapter,
            remoteUrl: 'https://dev.azure.com/happier-dev/platform/_git/happier',
            baseUrl: 'https://dev.azure.com/happier-dev', owner: 'happier-dev/platform',
            nameWithOwner: 'happier-dev/platform/happier' },
        { manifest: BITBUCKET_PLUGIN_MANIFEST, adapter: bitbucketApiAdapter,
            remoteUrl: 'https://bitbucket.org/happier-dev/happier.git',
            baseUrl: 'https://bitbucket.org', owner: 'happier-dev', nameWithOwner: 'happier-dev/happier' },
    ])('retains known-remote publishing coordinates for $manifest.id through the real registry', async (fixture) => {
        const declaration = fixture.manifest.contributes.scmHostingProviders?.[0];
        if (!declaration) throw new Error('Hosting provider declaration missing');
        const { title, ...definition } = declaration;
        const providerId = `${fixture.manifest.id}/${declaration.id}`;
        const registry = createScmHostingProviderRegistry({
            providers: [{ ...definition, pluginId: fixture.manifest.id,
                displayName: typeof title === 'string' ? title : title.fallback }],
            runtimeRegistrations: [{ pluginId: fixture.manifest.id, occurrenceId: 'fixture', registration: {
                id: declaration.id, ...await captureHostingProviderRuntime(fixture.manifest, declaration.id, {
                    adapter: { routing: fixture.adapter, repositoryPublishing: fixture.adapter },
                }),
            } }],
        });
        const runtimeServices: HostingProviderRuntimeServices = {
            resolveScmHostingProviderRegistry: async () => registry,
            ...(fixture.adapter === azureDevopsOperationsAdapter ? createAzureDevopsCommandRuntime(args => {
                if (args[0] === 'account' && args[1] === 'show') return { user: { name: 'fixture' } };
                expect(args.slice(0, 3)).toEqual(['devops', 'project', 'list']);
                return { value: [{ id: '11111111-1111-4111-8111-111111111111', name: 'platform', state: 'wellFormed', visibility: 'private' }] };
            }) : {}),
            resolveScmHostingBasicAuthMaterialization: async () => ({ kind: 'available', username: 'fixture', password: 'fixture' }),
        };
        const workspace = mkdtempSync(join(tmpdir(), 'happier-publish-known-remote-'));
        git(workspace, ['init', '-b', 'main']);
        git(workspace, ['remote', 'add', 'origin', fixture.remoteUrl]);
        const actualContext = { ...context, cwd: workspace, detection: { ...context.detection, rootPath: workspace } };
        const operation = createGitHostingRepositoryPublishOperation({ registry, runtimeServices });
        const response = await runWithRealGitScmRuntime(() => operation.describePublishTargets({
            context: actualContext, request: { providerId },
        }), { hostingProviderRuntimeServices: runtimeServices });
        expect(response).toMatchObject({ success: true, targets: [expect.objectContaining({
            owner: fixture.owner, provider: expect.objectContaining({
                id: providerId, baseUrl: fixture.baseUrl, nameWithOwner: fixture.nameWithOwner,
            }),
        })] });
        expect(await runWithRealGitScmRuntime(() => operation.publish({
            context: actualContext, request: publishRequest({
                providerId, providerKind: declaration.kind, providerBaseUrl: 'https://attacker.example',
            }),
        }), { hostingProviderRuntimeServices: runtimeServices }))
            .toMatchObject({ success: false, errorCode: 'INVALID_REQUEST' });
        expect(await runWithRealGitScmRuntime(() => operation.publish({
            context: actualContext, request: publishRequest({ providerId, providerKind: 'github' }),
        }), { hostingProviderRuntimeServices: runtimeServices }))
            .toMatchObject({ success: false, errorCode: 'FEATURE_UNSUPPORTED' });
        expect(git(workspace, ['remote', 'get-url', 'origin'])).toBe(fixture.remoteUrl);
    });
    it('discovers and publishes an explicit deployment from a real registered declaration without an existing remote', async () => {
        const requests: string[] = [];
        const restAdapter = createGithubRepositoryRestAdapter({
            resolveToken: async () => ({ kind: 'available', token: 'fixture-token' }),
            fetcher: async (url) => {
                requests.push(url);
                const body = url.endsWith('/user/orgs') ? []
                    : url.endsWith('/user') ? { login: 'happier-dev' }
                    : { full_name: 'happier-dev/project', html_url: 'https://github.com/happier-dev/project',
                        clone_url: 'https://github.com/happier-dev/project.git', private: true, visibility: 'private' };
                return {
                    ok: true, status: 200, statusText: 'OK',
                    json: async () => body,
                    text: async () => JSON.stringify(body),
                };
            },
        });
        const declaration = GITHUB_PLUGIN_MANIFEST.contributes.scmHostingProviders?.[0];
        if (!declaration) throw new Error('GitHub declaration missing');
        const { title, ...definition } = declaration;
        const registry = createScmHostingProviderRegistry({
            providers: [{ ...definition, pluginId: GITHUB_PLUGIN_MANIFEST.id,
                displayName: typeof title === 'string' ? title : title.fallback }],
            runtimeRegistrations: [{ pluginId: GITHUB_PLUGIN_MANIFEST.id, occurrenceId: 'fixture',
                registration: { id: declaration.id, ...await captureHostingProviderRuntime(GITHUB_PLUGIN_MANIFEST, declaration.id, { adapter: { routing: githubHostingProviderAdapter,
                    repositoryPublishing: createGithubRepositoryProvisioningAdapter({ restAdapter }) } }) } }],
            configuredDeploymentsByProviderId: new Map([[GITHUB_SCM_HOSTING_PROVIDER_ID,
                { bases: ['https://ghe.example.com'], status: 'complete' }]]),
        });
        const workspace = mkdtempSync(join(tmpdir(), 'happier-publish-registry-'));
        git(workspace, ['init', '-b', 'main']);
        const actualContext = { ...context, cwd: workspace, detection: { ...context.detection, rootPath: workspace } };
        const operation = createGitHostingRepositoryPublishOperation({ registry, runtimeServices: {} });
        const targets = await runWithRealGitScmRuntime(() => operation.describePublishTargets({
            context: actualContext, request: { providerId: GITHUB_SCM_HOSTING_PROVIDER_ID },
        }));
        expect(targets).toMatchObject({ success: true, targets: [expect.objectContaining({
            owner: 'happier-dev', provider: expect.objectContaining({ id: GITHUB_SCM_HOSTING_PROVIDER_ID, baseUrl: 'https://github.com' }),
        })] });
        const result = await publishWithRealGitRuntime(operation, { context: actualContext,
            request: publishRequest({ providerId: GITHUB_SCM_HOSTING_PROVIDER_ID, providerBaseUrl: 'https://github.com', pushCurrentBranch: false }) });
        expect(result).toMatchObject({ success: true, pushed: false });
        expect(git(workspace, ['remote', 'get-url', 'origin'])).toBe('https://github.com/happier-dev/project.git');
        expect(await publishWithRealGitRuntime(operation, { context: actualContext,
            request: publishRequest({ providerId: GITHUB_SCM_HOSTING_PROVIDER_ID, providerBaseUrl: 'https://attacker.example' }) }))
            .toMatchObject({ success: false, errorCode: 'INVALID_REQUEST' });
        expect(await publishWithRealGitRuntime(operation, { context: actualContext,
            request: publishRequest({ providerId: GITHUB_SCM_HOSTING_PROVIDER_ID }) }))
            .toMatchObject({ success: false, errorCode: 'INVALID_REQUEST' });
        expect(await publishWithRealGitRuntime(operation, { context: actualContext,
            request: publishRequest({ providerId: 'missing/provider', providerBaseUrl: 'https://github.com' }) }))
            .toMatchObject({ success: false, errorCode: 'FEATURE_UNSUPPORTED' });
        expect(await publishWithRealGitRuntime(operation, { context: actualContext,
            request: publishRequest({ providerId: GITHUB_SCM_HOSTING_PROVIDER_ID, providerKind: 'gitlab', providerBaseUrl: 'https://github.com' }) }))
            .toMatchObject({ success: false, errorCode: 'FEATURE_UNSUPPORTED' });
        expect(await publishWithRealGitRuntime(operation, { context: actualContext,
            request: publishRequest({ providerId: GITHUB_SCM_HOSTING_PROVIDER_ID, providerBaseUrl: 'https://ghe.example.com' }) }))
            .toMatchObject({ success: false, errorCode: 'REMOTE_AUTH_REQUIRED' });
        expect(requests.every((url) => url.startsWith('https://api.github.com/'))).toBe(true);
    });
    it('carries GitHub reconnect guidance from a routed lookup into the publish result', async () => {
        const transport = createStubGithubTransport({
            nativeMaterialization: { kind: 'httpHeaders', headers: { authorization: 'Bearer fixture' } },
            respond: () => undefined,
        });
        const plugin = await createPluginTestkit({
            manifest: GITHUB_PLUGIN_MANIFEST, module: GITHUB_PLUGIN,
            services: { connectedAccounts: transport.context.services.connectedAccounts },
        });
        const workspace = mkdtempSync(join(tmpdir(), 'happier-publish-auth-'));
        const requests: string[] = [];
        const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
            const path = new URL(String(url)).pathname;
            requests.push(`${init?.method ?? 'GET'} ${path}`);
            if (path === '/user') return Response.json({ login: 'happier-dev' });
            if (path === '/user/orgs') return Response.json([]);
            return Response.json({ message: 'Bad credentials' }, { status: 401 });
        });
        try {
            const declaration = GITHUB_PLUGIN_MANIFEST.contributes.scmHostingProviders?.[0];
            if (!declaration) throw new Error('GitHub declaration missing');
            const { title, ...definition } = declaration;
            const registry = createScmHostingProviderRegistry({
                providers: [{ ...definition, pluginId: GITHUB_PLUGIN_MANIFEST.id, displayName: typeof title === 'string' ? title : title.fallback }],
                runtimeRegistrations: [{ pluginId: GITHUB_PLUGIN_MANIFEST.id, occurrenceId: 'fixture',
                    registration: { id: declaration.id, adapter: { routing: githubHostingProviderAdapter, repositoryPublishing: githubRepositoryProvisioningAdapter } } }],
                prepareHostingProviderOperation: async ({ action, input }) => {
                    if (!action) throw new Error('Hosting Action missing');
                    return async () => {
                        try {
                            return { ok: true, result: await plugin.invokeAction(action.localId, input) };
                        } catch (error) {
                            const failure = readPluginActionError(error);
                            if (!failure) throw error;
                            return projectContributedActionFailure({
                                error: failure.message, errorCode: failure.code, retryable: failure.retryable, data: failure.data,
                            });
                        }
                    };
                },
            });
            git(workspace, ['init', '-b', 'main']);
            const actualContext = { ...context, cwd: workspace, detection: { ...context.detection, rootPath: workspace } };
            const operation = createGitHostingRepositoryPublishOperation({ registry, runtimeServices: {} });
            await expect(runWithRealGitScmRuntime(() => operation.describePublishTargets({
                context: actualContext, request: { providerId: GITHUB_SCM_HOSTING_PROVIDER_ID },
            }))).resolves.toMatchObject({ success: true, targets: [{ owner: 'happier-dev' }] });
            const result = await publishWithRealGitRuntime(operation, {
                context: actualContext, request: publishRequest({ pushCurrentBranch: false }),
            });
            expect(requests).toContain('GET /repos/happier-dev/project');
            expect(result).toMatchObject({
                success: false, errorCode: 'REMOTE_AUTH_REQUIRED', failureCause: { httpStatus: 401 },
                remediation: { kind: 'auth_required', action: 'connect_github' },
            });
        } finally {
            fetchMock.mockRestore();
            await plugin.dispose();
            rmSync(workspace, { recursive: true, force: true });
        }
    });
    it('retains forge throttle details through publishing and target discovery before Git effects', async () => {
        const workspace = mkdtempSync(join(tmpdir(), 'happier-publish-throttle-'));
        // The HTTP reset header has second precision; pin the genuine clock
        // boundary so conversion to an absolute retry time is deterministic.
        const clock = vi.spyOn(Date, 'now').mockReturnValue(1800000000000);
        try {
            git(workspace, ['init', '-b', 'main']);
            const actualContext = { ...context, cwd: workspace, detection: { ...context.detection, rootPath: workspace } };
            const adapter = createGithubRepositoryRestAdapter({
                resolveToken: async () => ({ kind: 'available', token: 'fixture-token' }),
                fetcher: async () => ({
                    ok: false, status: 403, statusText: 'Forbidden',
                    headers: new Headers({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1900000000' }),
                    json: async () => ({ message: 'API rate limit exceeded.' }),
                    text: async () => JSON.stringify({ message: 'API rate limit exceeded.' }),
                }),
            });
            const operation = createGitHostingRepositoryPublishOperation({
                registry: createRegistry(adapter), runtimeServices: {},
            });
            const expected = {
                success: false, errorCode: 'REMOTE_RATE_LIMITED', retryNotBeforeMs: 1900000000000,
                remediation: { kind: 'retry' },
            };
            expect(await publishWithRealGitRuntime(operation, { context: actualContext, request: publishRequest({ cwd: workspace }) })).toMatchObject(expected);
            expect(await runWithRealGitScmRuntime(() => operation.describePublishTargets({
                context: actualContext, request: { providerId: provider.id },
            }))).toMatchObject(expected);
        } finally {
            clock.mockRestore();
            rmSync(workspace, { recursive: true, force: true });
        }
    });
    it('resolves default hosting provider registries from host-injected runtime services only', () => {
        const source = readFileSync(new URL('./hostingRepositoryPublishOperations.ts', import.meta.url), 'utf8');

        expect(source).not.toContain('../hostingProviders/runtimeServices');
        expect(source).not.toContain('createScmHostingProviderRuntimeServices');
    });

    it('returns the published repository and remote without scanning status after a successful push', async () => {
        const workspace = mkdtempSync(join(tmpdir(), 'happier-git-hosting-publish-op-'));
        const bareRemote = mkdtempSync(join(tmpdir(), 'happier-git-hosting-publish-remote-'));
        git(bareRemote, ['init', '--bare']);
        git(workspace, ['init', '-b', 'main']);
        git(workspace, ['config', 'user.email', 'test@example.com']);
        git(workspace, ['config', 'user.name', 'Test User']);
        writeFileSync(join(workspace, 'README.md'), 'hello\n');
        git(workspace, ['add', 'README.md']);
        git(workspace, ['commit', '-m', 'initial']);
        git(workspace, ['checkout', '-b', 'feature/publish']);

        const repositoryWithLocalRemote: ScmHostingRepositorySummary = {
            ...repository,
            cloneUrl: bareRemote,
        };
        const operation = createGitHostingRepositoryPublishOperation({
            registry: createRegistry({
                createRepository: vi.fn(async () => repositoryWithLocalRemote),
            }),
        });

        let pushes = 0;
        const real = createRealGitScmBackendRuntimeServices();
        const result = await runWithRealGitScmRuntime(() => runWithGitScmCommandRunner(async command => {
            if (command.args[0] === 'status' && pushes > 0) throw new Error('Checkout is no longer readable');
            const result = await real.runCommand(command);
            if (command.args[0] === 'push' && result.success) pushes += 1;
            return result;
        }, () => operation.publish({
            context: {
                cwd: workspace,
                projectKey: `test:${workspace}`,
                detection: {
                    isRepo: true,
                    rootPath: workspace,
                    mode: '.git',
                },
            },
            request: {
                cwd: '.',
                providerKind: 'github',
                owner: 'happier-dev',
                repositoryName: 'project',
                visibility: 'private',
                remoteName: 'origin',
                pushCurrentBranch: true,
            },
        })));

        expect(pushes).toBe(1);

        expect(result).toMatchObject({
            success: true,
            repository: repositoryWithLocalRemote,
            remote: {
                name: 'origin',
                fetchUrl: bareRemote,
                pushUrl: bareRemote,
            },
            pushed: true,
        });
        expect(git(workspace, ['remote', 'get-url', 'origin'])).toBe(bareRemote);
        expect(git(workspace, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'])).toBe('origin/feature/publish');
        expect(git(bareRemote, ['show-ref', '--verify', 'refs/heads/feature/publish'])).toContain('refs/heads/feature/publish');
    });

    it('reuses the selected remote when existing URLs already match the target repository', async () => {
        const createRepository = vi.fn(async () => repository);
        const remoteAdd = vi.fn();
        const remoteSetUrl = vi.fn();
        const remotePublish = vi.fn();
        const operation = createGitHostingRepositoryPublishOperation({
            registry: createRegistry({ createRepository }),
            readSnapshot: async () => snapshot({
                repo: {
                    ...snapshot().repo,
                    remotes: [{
                        name: 'origin',
                        fetchUrl: repository.cloneUrl!,
                        pushUrl: repository.cloneUrl!,
                    }],
                },
            }),
            hasCurrentCommit: async () => true,
            remoteAdd,
            remoteSetUrl,
            remotePublish,
        });

        const result = await publishWithRealGitRuntime(operation, {
            context,
            request: publishRequest(),
        });

        expect(result).toMatchObject({
            success: true,
            repository,
            remote: {
                name: 'origin',
                fetchUrl: repository.cloneUrl,
                pushUrl: repository.cloneUrl,
            },
            pushed: false,
        });
        expect(createRepository).toHaveBeenCalledTimes(1);
        expect(remoteAdd).not.toHaveBeenCalled();
        expect(remoteSetUrl).not.toHaveBeenCalled();
        expect(remotePublish).not.toHaveBeenCalled();
    });

    it('publishes through the concrete selected provider id when multiple providers share a kind', async () => {
        const githubCreate = vi.fn(async () => repository);
        const enterpriseRepository: ScmHostingRepositorySummary = {
            ...repository,
            provider: {
                ...provider,
                id: `${GITHUB_SCM_HOSTING_PROVIDER_ID}.enterprise`,
                displayName: 'GitHub Enterprise',
                baseUrl: 'https://ghe.example.com',
            },
            webUrl: 'https://ghe.example.com/happier-dev/project',
            cloneUrl: 'https://ghe.example.com/happier-dev/project.git',
        };
        const enterpriseCreate = vi.fn(async () => enterpriseRepository);
        const operation = createGitHostingRepositoryPublishOperation({
            registry: createMultiProviderRegistry({
                [provider.id]: { createRepository: githubCreate },
                [`${GITHUB_SCM_HOSTING_PROVIDER_ID}.enterprise`]: { createRepository: enterpriseCreate },
            }),
            readSnapshot: async () => snapshot(),
            hasCurrentCommit: async () => true,
            remoteAdd: vi.fn(async () => remoteSuccess(enterpriseRepository.cloneUrl!)),
        });

        const result = await publishWithRealGitRuntime(operation, {
            context,
            request: publishRequest({ providerId: `${GITHUB_SCM_HOSTING_PROVIDER_ID}.enterprise` }),
        });

        expect(result).toMatchObject({
            success: true,
            repository: enterpriseRepository,
        });
        expect(githubCreate).not.toHaveBeenCalled();
        expect(enterpriseCreate).toHaveBeenCalledTimes(1);
    });

    it('passes registry-normalized deployment URL safety fences to repository publish adapters', async () => {
        const urlSafety = {
            allowedSchemes: ['https:'],
            allowedBaseUrls: ['https://github.com'],
            allowedOrigins: ['https://github.com'],
        } as const;
        const getRepository = vi.fn(async () => null);
        const createRepository = vi.fn(async () => repository);
        const operation = createGitHostingRepositoryPublishOperation({
            registry: createRegistry({ getRepository, createRepository }),
            readSnapshot: async () => snapshot(),
            hasCurrentCommit: async () => true,
            remoteAdd: vi.fn(async () => remoteSuccess(repository.cloneUrl!)),
        });

        const result = await publishWithRealGitRuntime(operation, {
            context,
            request: publishRequest(),
        });

        expect(result).toMatchObject({ success: true });
        expect(getRepository).toHaveBeenCalledWith(expect.objectContaining({
            provider: expect.objectContaining({ urlSafety }),
        }));
        expect(createRepository).toHaveBeenCalledWith(expect.objectContaining({
            provider: expect.objectContaining({ urlSafety }),
        }));
    });

    it('describes publish targets through the concrete selected provider id', async () => {
        const githubDescribe = vi.fn(async () => ({
            auth: { state: 'authenticated' as const, profileKind: 'connected_account' as const },
            targets: [],
        }));
        const enterpriseDescribe = vi.fn(async () => ({
            auth: { state: 'authenticated' as const, profileKind: 'provider_cli' as const },
            targets: [{
                provider: {
                    ...provider,
                    id: `${GITHUB_SCM_HOSTING_PROVIDER_ID}.enterprise`,
                    displayName: 'GitHub Enterprise',
                    baseUrl: 'https://ghe.example.com',
                },
                owner: 'happier-dev',
                ownerKind: 'org' as const,
                label: 'happier-dev',
                supportedVisibilities: ['private' as const],
                supportedRemoteUrlKinds: ['https' as const],
            }],
        }));
        const operation = createGitHostingRepositoryPublishOperation({
            registry: createMultiProviderRegistry({
                [provider.id]: { describePublishTargets: githubDescribe },
                [`${GITHUB_SCM_HOSTING_PROVIDER_ID}.enterprise`]: { describePublishTargets: enterpriseDescribe },
            }),
        });

        const result = await runWithRealGitScmRuntime(() => operation.describePublishTargets({
            context,
            request: {
                cwd: '/workspace',
                providerId: `${GITHUB_SCM_HOSTING_PROVIDER_ID}.enterprise`,
                providerKind: 'github',
            },
        }));

        expect(result).toMatchObject({
            success: true,
            auth: { profileKind: 'provider_cli' },
            defaultRepositoryName: 'workspace',
            targets: [expect.objectContaining({
                provider: expect.objectContaining({ id: `${GITHUB_SCM_HOSTING_PROVIDER_ID}.enterprise` }),
            })],
        });
        expect(githubDescribe).not.toHaveBeenCalled();
        expect(enterpriseDescribe).toHaveBeenCalledTimes(1);
    });

    it('fails existing remote conflicts by default after resolving the target repository', async () => {
        const createRepository = vi.fn(async () => repository);
        const remoteSetUrl = vi.fn();
        const remotePublish = vi.fn();
        const operation = createGitHostingRepositoryPublishOperation({
            registry: createRegistry({ createRepository }),
            readSnapshot: async () => snapshot({
                repo: {
                    ...snapshot().repo,
                    remotes: [{ name: 'origin', fetchUrl: 'https://example.com/old.git' }],
                },
            }),
            hasCurrentCommit: async () => true,
            remoteSetUrl,
            remotePublish,
        });

        const result = await publishWithRealGitRuntime(operation, {
            context,
            request: {
                cwd: '/workspace',
                providerKind: 'github',
                owner: 'happier-dev',
                repositoryName: 'project',
                visibility: 'private',
                remoteName: 'origin',
                pushCurrentBranch: true,
            },
        });

        expect(result).toMatchObject({
            success: false,
            errorCode: SCM_OPERATION_ERROR_CODES.REMOTE_ALREADY_EXISTS,
            remediation: { kind: 'set_url_required' },
        });
        expect(createRepository).toHaveBeenCalledTimes(1);
        expect(remoteSetUrl).not.toHaveBeenCalled();
        expect(remotePublish).not.toHaveBeenCalled();
    });

    it('rejects invalid remote names before provider mutation', async () => {
        const createRepository = vi.fn(async () => repository);
        const remoteAdd = vi.fn();
        const operation = createGitHostingRepositoryPublishOperation({
            registry: createRegistry({ createRepository }),
            readSnapshot: async () => snapshot(),
            hasCurrentCommit: async () => true,
            remoteAdd,
        });

        const result = await publishWithRealGitRuntime(operation, {
            context,
            request: {
                cwd: '/workspace',
                providerKind: 'github',
                owner: 'happier-dev',
                repositoryName: 'project',
                visibility: 'private',
                remoteName: '--upload-pack=hack',
                pushCurrentBranch: false,
            },
        });

        expect(result).toMatchObject({
            success: false,
            errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
        });
        expect(createRepository).not.toHaveBeenCalled();
        expect(remoteAdd).not.toHaveBeenCalled();
    });

    it('sets an existing remote URL only when explicitly requested', async () => {
        const createRepository = vi.fn(async () => repository);
        const remoteSetUrl = vi.fn(async () => remoteSuccess(repository.cloneUrl!));
        const remoteAdd = vi.fn();
        const remotePublish = vi.fn();
        const operation = createGitHostingRepositoryPublishOperation({
            registry: createRegistry({ createRepository }),
            readSnapshot: async () => snapshot({
                repo: {
                    ...snapshot().repo,
                    remotes: [{ name: 'origin', fetchUrl: 'https://example.com/old.git' }],
                },
            }),
            hasCurrentCommit: async () => true,
            remoteAdd,
            remoteSetUrl,
            remotePublish,
        });

        const result = await publishWithRealGitRuntime(operation, {
            context,
            request: {
                cwd: '/workspace',
                providerKind: 'github',
                owner: 'happier-dev',
                repositoryName: 'project',
                visibility: 'private',
                remoteName: 'origin',
                remoteConflictStrategy: 'set-url',
                pushCurrentBranch: false,
            },
        });

        expect(result).toMatchObject({
            success: true,
            repository,
            remote: {
                name: 'origin',
                fetchUrl: repository.cloneUrl,
            },
            pushed: false,
        });
        expect(createRepository).toHaveBeenCalledTimes(1);
        expect(remoteSetUrl).toHaveBeenCalledWith({
            context,
            request: {
                cwd: '/workspace',
                name: 'origin',
                fetchUrl: repository.cloneUrl,
                pushUrl: null,
            },
        });
        expect(remoteAdd).not.toHaveBeenCalled();
        expect(remotePublish).not.toHaveBeenCalled();
    });

    it.each([
        { scenario: 'one old push URL', oldPushRepositories: ['old.git'] },
        { scenario: 'several old push URLs', oldPushRepositories: ['old.git', 'other.git'] },
        { scenario: 'a pushInsteadOf rule', oldPushRepositories: ['old.git'], rewrite: true },
        { scenario: 'no old push URL', oldPushRepositories: [] },
    ])('publishes after replacing a remote with $scenario', async ({ oldPushRepositories, rewrite }) => {
        const root = mkdtempSync(join(tmpdir(), 'happier-git-hosting-publish-destination-'));
        const workspace = join(root, 'workspace');
        const oldRemote = join(root, 'old.git');
        const otherRemote = join(root, 'other.git');
        const newRemote = join(root, 'selected.git');
        const fetchUrl = rewrite ? join(root, 'fetch-only.git') : newRemote;
        try {
            for (const remote of new Set([oldRemote, otherRemote, newRemote, fetchUrl])) {
                git(root, ['init', '--bare', remote]);
            }
            git(root, ['init', '-b', 'main', workspace]);
            git(workspace, ['-c', 'user.name=Test User', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', 'Initial commit']);
            git(workspace, ['remote', 'add', 'origin', oldRemote]);
            for (const oldPushRepository of oldPushRepositories) {
                git(workspace, ['config', '--add', 'remote.origin.pushurl', join(root, oldPushRepository)]);
            }
            const pushUrl = rewrite ? pathToFileURL(newRemote).href : newRemote;
            if (rewrite) {
                git(workspace, ['config', `url.${pushUrl}.pushInsteadOf`, fetchUrl]);
            }
            git(workspace, ['remote', 'add', 'other', oldRemote]);
            git(workspace, ['config', 'remote.other.pushurl', otherRemote]);
            const oldRefs = git(oldRemote, ['for-each-ref']);
            const otherRefs = git(otherRemote, ['for-each-ref']);

            const operation = createGitHostingRepositoryPublishOperation({
                registry: createRegistry({
                    createRepository: async () => ({ ...repository, cloneUrl: fetchUrl }),
                }),
            });
            const result = await publishWithRealGitRuntime(operation, {
                context: makeContext(workspace),
                request: publishRequest({
                    cwd: '.',
                    pushCurrentBranch: true,
                    remoteConflictStrategy: 'set-url',
                }),
            });

            expect(git(oldRemote, ['for-each-ref'])).toBe(oldRefs);
            expect(git(otherRemote, ['for-each-ref'])).toBe(otherRefs);
            expect(result).toMatchObject({
                success: true,
                repository: { cloneUrl: fetchUrl },
                remote: { name: 'origin', fetchUrl, pushUrl },
                pushed: true,
            });
            expect(git(newRemote, ['rev-parse', 'refs/heads/main'])).toBe(git(workspace, ['rev-parse', 'HEAD']));
            if (rewrite) {
                expect(git(fetchUrl, ['for-each-ref'])).toBe('');
            }
            expect(git(workspace, ['remote', 'get-url', '--push', '--all', 'origin'])).toBe(pushUrl);
            expect(gitExitStatus(workspace, ['config', '--get-all', 'remote.origin.pushurl'])).toBe(1);
            expect(git(workspace, ['config', '--get', 'remote.other.pushurl'])).toBe(otherRemote);
        } finally {
            rmSync(root, { force: true, recursive: true });
        }
    });

    it('fails a real Git existing remote conflict by default without rewriting the remote', async () => {
        const workspace = mkdtempSync(join(tmpdir(), 'happier-git-hosting-publish-conflict-'));
        const oldRemote = mkdtempSync(join(tmpdir(), 'happier-git-hosting-publish-conflict-old-'));
        const newRemote = mkdtempSync(join(tmpdir(), 'happier-git-hosting-publish-conflict-new-'));
        git(oldRemote, ['init', '--bare']);
        git(newRemote, ['init', '--bare']);
        git(workspace, ['init', '-b', 'main']);
        git(workspace, ['remote', 'add', 'origin', oldRemote]);

        const repositoryWithLocalRemote: ScmHostingRepositorySummary = {
            ...repository,
            cloneUrl: newRemote,
        };
        const operation = createGitHostingRepositoryPublishOperation({
            registry: createRegistry({
                createRepository: vi.fn(async () => repositoryWithLocalRemote),
            }),
        });

        const result = await publishWithRealGitRuntime(operation, {
            context: {
                cwd: workspace,
                projectKey: `test:${workspace}`,
                detection: {
                    isRepo: true,
                    rootPath: workspace,
                    mode: '.git',
                },
            },
            request: publishRequest({
                cwd: '.',
                pushCurrentBranch: false,
            }),
        });

        expect(result).toMatchObject({
            success: false,
            errorCode: SCM_OPERATION_ERROR_CODES.REMOTE_ALREADY_EXISTS,
            remediation: { kind: 'set_url_required' },
        });
        expect(git(workspace, ['remote', 'get-url', 'origin'])).toBe(oldRemote);
    });

    it('returns commit-required before repository or remote mutation when push is requested without history', async () => {
        const createRepository = vi.fn(async () => repository);
        const remoteAdd = vi.fn();
        const operation = createGitHostingRepositoryPublishOperation({
            registry: createRegistry({ createRepository }),
            readSnapshot: async () => snapshot(),
            hasCurrentCommit: async () => false,
            remoteAdd,
        });

        const result = await publishWithRealGitRuntime(operation, {
            context,
            request: {
                cwd: '/workspace',
                providerKind: 'github',
                owner: 'happier-dev',
                repositoryName: 'project',
                visibility: 'private',
                remoteName: 'origin',
                pushCurrentBranch: true,
            },
        });

        expect(result).toMatchObject({
            success: false,
            errorCode: SCM_OPERATION_ERROR_CODES.COMMIT_REQUIRED,
            remediation: { kind: 'commit_required' },
        });
        expect(createRepository).not.toHaveBeenCalled();
        expect(remoteAdd).not.toHaveBeenCalled();
    });

    it('rejects detached HEAD before repository or remote mutation when push is requested', async () => {
        const createRepository = vi.fn(async () => repository);
        const remoteAdd = vi.fn(async () => remoteSuccess(repository.cloneUrl!));
        const remotePublish = vi.fn(async (): Promise<ScmRemotePublishResponse> => ({ success: true }));
        const operation = createGitHostingRepositoryPublishOperation({
            registry: createRegistry({ createRepository }),
            readSnapshot: async () => snapshot({
                branch: {
                    head: null,
                    upstream: null,
                    ahead: 0,
                    behind: 0,
                    detached: true,
                },
            }),
            hasCurrentCommit: async () => true,
            remoteAdd,
            remotePublish,
        });

        const result = await publishWithRealGitRuntime(operation, {
            context,
            request: publishRequest({ pushCurrentBranch: true }),
        });

        expect(result).toMatchObject({
            success: false,
            errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
        });
        expect(createRepository).not.toHaveBeenCalled();
        expect(remoteAdd).not.toHaveBeenCalled();
        expect(remotePublish).not.toHaveBeenCalled();
    });

    it('rejects conflicted worktrees before repository or remote mutation when push is requested', async () => {
        const createRepository = vi.fn(async () => repository);
        const remoteAdd = vi.fn(async () => remoteSuccess(repository.cloneUrl!));
        const operation = createGitHostingRepositoryPublishOperation({
            registry: createRegistry({ createRepository }),
            readSnapshot: async () => snapshot({ hasConflicts: true }),
            hasCurrentCommit: async () => true,
            remoteAdd,
        });

        const result = await publishWithRealGitRuntime(operation, {
            context,
            request: publishRequest({ pushCurrentBranch: true }),
        });

        expect(result).toMatchObject({
            success: false,
            errorCode: SCM_OPERATION_ERROR_CODES.CONFLICTING_WORKTREE,
        });
        expect(createRepository).not.toHaveBeenCalled();
        expect(remoteAdd).not.toHaveBeenCalled();
    });

    it('publishes the stable starter on new main even after the source main advances', async () => {
        const upstream = createBareRemoteRepository();
        const root = dirname(upstream);
        const source = join(root, 'source');
        const stable = git(source, ['rev-parse', 'main']);
        const destination = join(root, 'published.git');
        const cloneUrl = repository.cloneUrl!;
        try {
            git(source, ['tag', '-a', 'v1.0.0', '-m', 'Stable release']);
            git(source, ['commit', '--allow-empty', '-m', 'Advance main after stable']);
            git(source, ['push', upstream, 'main', '--tags']);
            const advanced = git(upstream, ['rev-parse', 'main']);
            expect(advanced).not.toBe(stable);
            git(root, ['init', '--bare', '-b', 'main', destination]);

            const description = { ...makeCloneTargetDescription(upstream), initialCheckoutRef: 'refs/tags/v1.0.0' };
            const clone = await cloneWithRealGitRuntime(
                getRepositoryCloneOperation({ registry: makeProviderRegistry(description) }),
                { context: makeContext(root), request: { ...makeRequest(root, upstream), initialCheckout: { branch: 'main', revision: 'latest-stable' } } },
            );
            expect(clone).toMatchObject({ success: true, snapshot: { branch: { head: 'main', headOid: stable } } });
            if (!clone.success) throw new Error(clone.error);
            const cwd = clone.destinationPath;
            // Route the fixture forge's HTTPS Git transport to a real local bare repository.
            git(cwd, ['config', `url.${pathToFileURL(destination).href}.insteadOf`, cloneUrl]);
            const forge = createGithubForgeHttpFixture({ nameWithOwner: repository.nameWithOwner, cloneUrl, repositoryExists: false });
            const operation = createGitHostingRepositoryPublishOperation({ registry: forge.hosting, runtimeServices: {} });
            const published = await publishWithRealGitRuntime(operation, {
                context: { ...context, cwd, detection: { isRepo: true, rootPath: cwd, mode: '.git' } },
                request: publishRequest({ cwd, pushCurrentBranch: true, remoteConflictStrategy: 'set-url', requireNewRepository: true }),
            });
            expect(published, JSON.stringify(published)).toMatchObject({ success: true, pushed: true });
            expect(forge.repositoryCreated()).toBe(true);
            expect(git(destination, ['rev-parse', 'main'])).toBe(stable);
            expect(git(cwd, ['rev-parse', 'main'])).toBe(stable);
            expect(git(cwd, ['rev-parse', '--abbrev-ref', 'main@{upstream}'])).toBe('origin/main');
            expect(git(cwd, ['config', '--get', 'remote.origin.url'])).toBe(cloneUrl);
            expect(git(upstream, ['rev-parse', 'main'])).toBe(advanced);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    it('rejects branches behind upstream before repository or remote mutation when push is requested', async () => {
        const createRepository = vi.fn(async () => repository);
        const remoteAdd = vi.fn(async () => remoteSuccess(repository.cloneUrl!));
        const operation = createGitHostingRepositoryPublishOperation({
            registry: createRegistry({ createRepository }),
            readSnapshot: async () => snapshot({
                branch: {
                    head: 'feature/publish',
                    upstream: 'origin/feature/publish',
                    ahead: 0,
                    behind: 1,
                    detached: false,
                },
            }),
            hasCurrentCommit: async () => true,
            remoteAdd,
        });

        const result = await publishWithRealGitRuntime(operation, {
            context,
            request: publishRequest({ pushCurrentBranch: true }),
        });

        expect(result).toMatchObject({
            success: false,
            errorCode: SCM_OPERATION_ERROR_CODES.REMOTE_NON_FAST_FORWARD,
        });
        expect(createRepository).not.toHaveBeenCalled();
        expect(remoteAdd).not.toHaveBeenCalled();
    });

    it('attaches the remote without pushing when publish is requested without history', async () => {
        const createRepository = vi.fn(async () => repository);
        const remoteAdd = vi.fn(async () => remoteSuccess(repository.cloneUrl!));
        const remotePublish = vi.fn();
        const operation = createGitHostingRepositoryPublishOperation({
            registry: createRegistry({ createRepository }),
            readSnapshot: async () => snapshot(),
            hasCurrentCommit: async () => false,
            remoteAdd,
            remotePublish,
        });

        const result = await publishWithRealGitRuntime(operation, {
            context,
            request: {
                cwd: '/workspace',
                providerKind: 'github',
                owner: 'happier-dev',
                repositoryName: 'project',
                visibility: 'private',
                remoteName: 'origin',
                pushCurrentBranch: false,
            },
        });

        expect(result).toMatchObject({
            success: true,
            repository,
            remote: {
                name: 'origin',
                fetchUrl: repository.cloneUrl,
            },
            pushed: false,
        });
        expect(createRepository).toHaveBeenCalledTimes(1);
        expect(remoteAdd).toHaveBeenCalledWith({
            context,
            request: {
                cwd: '/workspace',
                name: 'origin',
                fetchUrl: repository.cloneUrl,
            },
        });
        expect(remotePublish).not.toHaveBeenCalled();
    });

    it('attaches a remote through real Git without pushing when the repository has no history', async () => {
        const workspace = mkdtempSync(join(tmpdir(), 'happier-git-hosting-publish-empty-no-push-'));
        const bareRemote = mkdtempSync(join(tmpdir(), 'happier-git-hosting-publish-empty-remote-'));
        git(bareRemote, ['init', '--bare']);
        git(workspace, ['init', '-b', 'main']);

        const repositoryWithLocalRemote: ScmHostingRepositorySummary = {
            ...repository,
            cloneUrl: bareRemote,
        };
        const operation = createGitHostingRepositoryPublishOperation({
            registry: createRegistry({
                createRepository: vi.fn(async () => repositoryWithLocalRemote),
            }),
        });

        const result = await publishWithRealGitRuntime(operation, {
            context: {
                cwd: workspace,
                projectKey: `test:${workspace}`,
                detection: {
                    isRepo: true,
                    rootPath: workspace,
                    mode: '.git',
                },
            },
            request: publishRequest({
                cwd: '.',
                pushCurrentBranch: false,
            }),
        });

        expect(result).toMatchObject({
            success: true,
            pushed: false,
            remote: {
                name: 'origin',
                fetchUrl: bareRemote,
            },
        });
        expect(git(workspace, ['remote', 'get-url', 'origin'])).toBe(bareRemote);
        expect(gitExitStatus(bareRemote, ['show-ref'])).toBe(1);
    });

    it('rejects invalid remote names against a real Git repository before provider mutation', async () => {
        const workspace = mkdtempSync(join(tmpdir(), 'happier-git-hosting-publish-invalid-remote-'));
        git(workspace, ['init', '-b', 'main']);
        const createRepository = vi.fn(async () => repository);
        const operation = createGitHostingRepositoryPublishOperation({
            registry: createRegistry({ createRepository }),
        });

        const result = await publishWithRealGitRuntime(operation, {
            context: {
                cwd: workspace,
                projectKey: `test:${workspace}`,
                detection: {
                    isRepo: true,
                    rootPath: workspace,
                    mode: '.git',
                },
            },
            request: publishRequest({
                cwd: '.',
                remoteName: '--upload-pack=hack',
            }),
        });

        expect(result).toMatchObject({
            success: false,
            errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
        });
        expect(createRepository).not.toHaveBeenCalled();
        expect(git(workspace, ['remote'])).toBe('');
    });

    it('reuses a matching existing remote through real Git without rewriting it', async () => {
        const workspace = mkdtempSync(join(tmpdir(), 'happier-git-hosting-publish-matching-remote-'));
        const bareRemote = mkdtempSync(join(tmpdir(), 'happier-git-hosting-publish-matching-bare-'));
        git(bareRemote, ['init', '--bare']);
        git(workspace, ['init', '-b', 'main']);
        git(workspace, ['remote', 'add', 'origin', bareRemote]);

        const repositoryWithLocalRemote: ScmHostingRepositorySummary = {
            ...repository,
            cloneUrl: bareRemote,
        };
        const operation = createGitHostingRepositoryPublishOperation({
            registry: createRegistry({
                createRepository: vi.fn(async () => repositoryWithLocalRemote),
            }),
        });

        const result = await publishWithRealGitRuntime(operation, {
            context: {
                cwd: workspace,
                projectKey: `test:${workspace}`,
                detection: {
                    isRepo: true,
                    rootPath: workspace,
                    mode: '.git',
                },
            },
            request: publishRequest({
                cwd: '.',
                pushCurrentBranch: false,
            }),
        });

        expect(result).toMatchObject({
            success: true,
            pushed: false,
            remote: {
                name: 'origin',
                fetchUrl: bareRemote,
            },
        });
        expect(git(workspace, ['remote', 'get-url', 'origin'])).toBe(bareRemote);
    });

    it('invalidates PR status cache when remote mutation succeeds before a failed push returns', async () => {
        defaultPrStatusCache.clear();
        const cacheKey = {
            workspaceKey: context.projectKey,
            repoRootPath: context.detection.rootPath!,
            provider,
            headBranch: 'feature/publish',
            state: 'open' as const,
        };
        defaultPrStatusCache.setSuccess({
            key: cacheKey,
            pullRequests: [],
        });

        const createRepository = vi.fn(async () => repository);
        const remoteAdd = vi.fn(async () => remoteSuccess(repository.cloneUrl!));
        const remotePublish = vi.fn(async (): Promise<ScmRemotePublishResponse> => ({
            success: false,
            errorCode: SCM_OPERATION_ERROR_CODES.REMOTE_NON_FAST_FORWARD,
            error: 'push rejected',
        }));
        const operation = createGitHostingRepositoryPublishOperation({
            registry: createRegistry({ createRepository }),
            readSnapshot: async () => snapshot(),
            hasCurrentCommit: async () => true,
            remoteAdd,
            remotePublish,
        });

        const result = await publishWithRealGitRuntime(operation, {
            context,
            request: publishRequest({ pushCurrentBranch: true }),
        });

        expect(result).toMatchObject({
            success: false,
            errorCode: SCM_OPERATION_ERROR_CODES.REMOTE_NON_FAST_FORWARD,
        });
        expect(defaultPrStatusCache.getFresh(cacheKey)).toBeNull();
    });

    it('publishes the current branch through the existing publish primitive without force options', async () => {
        const createRepository = vi.fn(async () => repository);
        const remoteAdd = vi.fn(async () => remoteSuccess(repository.cloneUrl!));
        const remotePublish = vi.fn(async (): Promise<ScmRemotePublishResponse> => ({ success: true }));
        const operation = createGitHostingRepositoryPublishOperation({
            registry: createRegistry({ createRepository }),
            readSnapshot: async () => snapshot(),
            hasCurrentCommit: async () => true,
            remoteAdd,
            remotePublish,
        });

        const result = await publishWithRealGitRuntime(operation, {
            context,
            request: {
                cwd: '/workspace',
                providerKind: 'github',
                owner: 'happier-dev',
                repositoryName: 'project',
                visibility: 'private',
                remoteName: 'origin',
                pushCurrentBranch: true,
            },
        });

        expect(result).toMatchObject({
            success: true,
            pushed: true,
        });
        expect(remotePublish).toHaveBeenCalledWith({
            context,
            request: {
                cwd: '/workspace',
                remote: 'origin',
            },
        });
        const source = readFileSync(new URL('./hostingRepositoryPublishOperations.ts', import.meta.url), 'utf8');
        expect(source).not.toMatch(/--force|push --force|push -f|force-push/i);
    });
});
