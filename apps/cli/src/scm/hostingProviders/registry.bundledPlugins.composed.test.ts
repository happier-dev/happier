import { rm } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ScmHostingProviderContributionSchema } from '@happier-dev/protocol';
import type { PluginApi } from '@happier-dev/plugin-sdk';
import type { HostingProviderRuntimeRegistration as ScmHostingProviderRuntimeRegistration, HostingProviderRuntimeServices } from '@happier-dev/plugin-sdk/scm/hosting';
import { ScmHostingRepositoryResolveAddressResponseV1Schema } from '@happier-dev/protocol/scm/repositoryClone';
import { registerScmHandlers } from '@/rpc/handlers/scm';
import type { RpcHandler } from '@/api/rpc/types';
import {
    PLUGIN_MANIFEST as GITHUB_PLUGIN_MANIFEST,
    activate as activateGithub,
} from '@happier-dev/plugins-scm-github';
import {
    PLUGIN_MANIFEST as GITLAB_PLUGIN_MANIFEST,
    activate as activateGitlab,
} from '@happier-dev/plugins-scm-gitlab';

import { PLUGIN_MANIFEST as AZURE_MANIFEST, activate as activateAzure } from '@happier-dev/plugins-scm-azure-devops';
import { PLUGIN_MANIFEST as BITBUCKET_MANIFEST, activate as activateBitbucket } from '@happier-dev/plugins-scm-bitbucket';
import { createGitScmBackendRuntimeRegistration } from '../../../../../packages/plugins/scm-git/src/backend';
import { createScmHostingProviderRuntimeServicesForTest } from '../../../../../packages/plugins/scm-git/src/testkit/scmRuntime.test-support';
import { createScmBackendRegistry } from '@/scm/registry';
import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { executeScmActionOperation } from '@/scm/actions/executeScmActionOperation';
import { createLocalScmRepositoryFixture, runScmExecutable } from '@/testkit/scm/scmBackendContractFixtures';
import { createScmHostingProviderRegistry } from './registry';
import { resolveScmHostingRepositoryAddress } from './resolveAddress';

type PluginScmHostingProviderRuntime = Parameters<
    PluginApi['scm']['registerHostingProvider']
>[1];

const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
    vi.unstubAllGlobals();
    while (cleanups.length > 0) await cleanups.pop()?.();
});

async function createBundledRegistry(input: Readonly<{
    manifest: typeof GITHUB_PLUGIN_MANIFEST | typeof GITLAB_PLUGIN_MANIFEST | typeof AZURE_MANIFEST | typeof BITBUCKET_MANIFEST;
    activate: typeof activateGithub;
    runtimeServices?: HostingProviderRuntimeServices;
}>) {
    const registrations: ScmHostingProviderRuntimeRegistration[] = [];
    const cleanup = await input.activate({
        connectedAccounts: {
            register() {
                return { dispose() {} };
            },
        },
        // A bundled forge plugin may register Actions and background services
        // during activation; this fixture only observes the hosting-provider surface.
        actions: {
            register() {},
        },
        backgroundServices: {
            register() {},
        },
        resources: {
            registerDynamicResource() {
                return { dispose() {} };
            },
        },
        scm: {
            registerHostingProvider(id: string, registration: PluginScmHostingProviderRuntime) {
                registrations.push({ id, ...registration });
                return { dispose() {} };
            },
        },
    } as unknown as Parameters<typeof input.activate>[0]);
    if (typeof cleanup === 'function') cleanups.push(cleanup);

    return createScmHostingProviderRegistry({
        runtimeServices: input.runtimeServices,
        providers: (input.manifest.contributes.scmHostingProviders ?? []).map((provider) => {
            const definition = ScmHostingProviderContributionSchema.parse(provider);
            return {
                ...definition,
                pluginId: input.manifest.id,
                displayName: typeof definition.title === 'string'
                    ? definition.title
                    : definition.title.fallback,
            };
        }),
        runtimeRegistrations: registrations.map((registration) => ({
            pluginId: input.manifest.id,
            occurrenceId: 'test-generation',
            registration,
        })),
    });
}

describe('bundled SCM hosting-provider identity', () => {
    it('can match a local origin without contacting the hosting provider', async () => {
        const registry = await createBundledRegistry({ manifest: GITHUB_PLUGIN_MANIFEST, activate: activateGithub,
            runtimeServices: { resolveScmHostingTokenMaterialization: async () => ({ kind: 'missing', reason: 'account_unbound' }) } });
        const fetchRepository = vi.fn(async () => new Response(null, { status: 404 }));
        vi.stubGlobal('fetch', fetchRepository);
        const result = await resolveScmHostingRepositoryAddress({ address: 'https://github.com/owner/public-app', registry });
        expect(result).toMatchObject({ kind: 'resolved', selector: { repository: { nameWithOwner: 'owner/public-app' } } });
        expect(fetchRepository).not.toHaveBeenCalled();
    });

    it('returns the observed default branch of a pasted public GitHub repository without a GitHub connection', async () => {
        const registry = await createBundledRegistry({
            manifest: GITHUB_PLUGIN_MANIFEST,
            activate: activateGithub,
            runtimeServices: { resolveScmHostingTokenMaterialization: async () => ({ kind: 'missing', reason: 'account_unbound' }) },
        });
        const fetchRepository = vi.fn(async (url: string, init?: RequestInit) => {
            expect(url).toBe('https://api.github.com/repos/owner/public-app');
            expect(new Headers(init?.headers).has('authorization')).toBe(false);
            return Response.json({ full_name: 'owner/public-app', html_url: 'https://github.com/owner/public-app',
                clone_url: 'https://github.com/owner/public-app.git', visibility: 'public', private: false, default_branch: 'trunk' });
        });
        vi.stubGlobal('fetch', fetchRepository);
        const handlers = new Map<string, RpcHandler<unknown, unknown>>();
        registerScmHandlers({ registerHandler(method, callback) {
            handlers.set(method, callback as RpcHandler<unknown, unknown>);
        } }, '/unused', { hostingProviderRegistry: registry });
        const result = await handlers.get('scm.hostingRepository.resolveAddress')!({ address: 'https://github.com/owner/public-app' });
        expect(ScmHostingRepositoryResolveAddressResponseV1Schema.parse(result)).toMatchObject({
            kind: 'resolved', selector: { repository: { nameWithOwner: 'owner/public-app', defaultBranch: 'trunk' } },
        });
        expect(fetchRepository).toHaveBeenCalledTimes(1);
    });
    it.each([
        {
            name: 'GitHub',
            manifest: GITHUB_PLUGIN_MANIFEST,
            activate: activateGithub,
            remoteUrl: 'https://github.com/happier-dev/happier.git',
            expectedUrl: 'https://github.com/happier-dev/happier/compare/main...feature',
        },
        {
            name: 'GitLab',
            manifest: GITLAB_PLUGIN_MANIFEST,
            activate: activateGitlab,
            remoteUrl: 'https://gitlab.com/happier-dev/happier.git',
            expectedUrl: 'https://gitlab.com/happier-dev/happier/-/compare/main...feature',
        },
    ])('keeps the qualified $name identity usable from detection through compare URL creation', async ({
        manifest,
        activate,
        remoteUrl,
        expectedUrl,
    }) => {
        const registry = await createBundledRegistry({ manifest, activate });
        const detected = registry.detectRemote({ remoteName: 'origin', remoteUrl });

        expect(detected.kind).toBe('resolved');
        if (detected.kind !== 'resolved') return;
        expect(detected.provider.id).toBe(`${manifest.id}/${(manifest.contributes.scmHostingProviders ?? [])[0].id}`);
        expect(registry.buildCompareUrl({
            provider: detected.provider,
            base: 'main',
            head: 'feature',
        })).toEqual({
            kind: 'resolved',
            url: expectedUrl,
        });
    });

    it.each([
        { name: 'Azure DevOps', manifest: AZURE_MANIFEST, activate: activateAzure,
            remoteUrl: 'https://dev.azure.com/happier-dev/platform/_git/happier.git',
            composeUrl: 'https://dev.azure.com/happier-dev/platform/_git/happier/branchCompare?baseVersion=GBrelease%2Fstable%2B1&targetVersion=GBfeature%2Fcompose%2B2' },
        { name: 'Bitbucket', manifest: BITBUCKET_MANIFEST, activate: activateBitbucket,
            remoteUrl: 'https://bitbucket.org/happier-dev/happier.git',
            composeUrl: 'https://bitbucket.org/happier-dev/happier/branch/feature%2Fcompose%2B2?dest=release%2Fstable%2B1' },
    ])('preserves $name branch query parameters through open compose', async ({ manifest, activate, remoteUrl, composeUrl }) => {
        const hosting = await createBundledRegistry({ manifest, activate });
        const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-compose-query-' });
        cleanups.push(() => rm(fixture.rootPath, { recursive: true, force: true }));
        runScmExecutable(fixture.rootPath, 'git', ['remote', 'add', 'origin', remoteUrl]);
        const registration = createGitScmBackendRuntimeRegistration();
        const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
            definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.backend.git/git',
            executableDefinition: registration.runtime!, registration,
            hostingProviderRuntimeServices: createScmHostingProviderRuntimeServicesForTest(hosting),
        })]);
        await expect(executeScmActionOperation({
            actionId: 'scm.pullRequest.openCompose', registry, workingDirectory: fixture.rootPath,
            input: { cwd: fixture.rootPath, base: 'release/stable+1', head: 'feature/compose+2' },
        })).resolves.toMatchObject({ success: true, composeUrl });
    });

    it.each([
        'https://github.com/happier-dev/ship-pp-private',
        'github.com/happier-dev/ship-pp-private',
        'https://github.com/happier-dev/happier.git',
    ])('resolves the public-profile repository address through the bundled GitHub contribution: %s', async (address) => {
        const registry = await createBundledRegistry({
            manifest: GITHUB_PLUGIN_MANIFEST,
            activate: activateGithub,
        });

        await expect(resolveScmHostingRepositoryAddress({ address, registry })).resolves.toMatchObject({
            success: true,
            kind: 'resolved',
            selector: {
                provider: { id: `${GITHUB_PLUGIN_MANIFEST.id}/github`, kind: 'github' },
                repository: {
                    nameWithOwner: address.includes('ship-pp-private')
                        ? 'happier-dev/ship-pp-private'
                        : 'happier-dev/happier',
                },
                protocol: 'https',
            },
        });
    });

    it('resolves a pasted GitLab repository link with its nested namespace', async () => {
        const registry = await createBundledRegistry({
            manifest: GITLAB_PLUGIN_MANIFEST,
            activate: activateGitlab,
        });

        await expect(resolveScmHostingRepositoryAddress({
            address: 'https://gitlab.com/acme/platform/invoices.git', registry,
        })).resolves.toMatchObject({
            success: true, kind: 'resolved', selector: {
                provider: { id: `${GITLAB_PLUGIN_MANIFEST.id}/gitlab`, kind: 'gitlab', baseUrl: 'https://gitlab.com' },
                repository: { nameWithOwner: 'acme/platform/invoices', cloneUrl: 'https://gitlab.com/acme/platform/invoices.git' },
                protocol: 'https',
            },
        });
    });
});
