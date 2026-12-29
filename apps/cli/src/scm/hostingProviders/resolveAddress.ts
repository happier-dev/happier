import {
    parseScmHostingRepositoryAddressV1,
    projectScmHostingRepositoryAddressV1,
    type ScmHostingRepositoryResolveAddressResponseV1,
} from '@happier-dev/protocol/scm/repositoryClone';
import { parseScmRemoteUrl } from '@happier-dev/plugin-sdk/scm/remote-identity';
import {
    readScmHostingRepositoryIdentity,
    sameScmHostingRepositoryIdentity,
    type ScmHostingRepositoryIdentityV1,
} from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import { ScmHostingProviderRefSchema } from '@happier-dev/protocol/scm/pullRequests';
import type { HostingProviderResolvedRegistry } from '@happier-dev/plugin-sdk/scm/hosting';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { createHostScmHostingProviderRuntimeServices } from './runtimeServices';

export type ScmHostingAddressRegistry = Pick<HostingProviderResolvedRegistry, 'detectRemote' | 'getRepositoryClone'>;

/** Acquire the authoritative hosting-provider registry once across a batch of remote resolutions. */
export async function withScmHostingProviderRegistry<T>(
    input: Readonly<{
        registry?: ScmHostingAddressRegistry;
        signal?: AbortSignal;
    }>,
    run: (registry: ScmHostingAddressRegistry) => Promise<T>,
): Promise<T> {
    input.signal?.throwIfAborted();
    if (input.registry) return await run(input.registry);
    const lease = await acquireAuthoritativePluginRuntimeRegistryLease({});
    try {
        // Only hosting routing is demanded, rather than every SCM backend.
        await lease.registry.activateContributionsOnDemand((lease.registry.contributes.scmHostingProviders ?? []).flatMap(entry =>
            entry.pluginId ? [{ pluginId: entry.pluginId, family: 'scmHostingProviders' as const, localId: entry.definition.id }] : []));
        input.signal?.throwIfAborted();
        const services = createHostScmHostingProviderRuntimeServices(lease.registry);
        const registry = await services.resolveScmHostingProviderRegistry!();
        return await run(registry);
    } finally { await lease.release(); }
}

/** Resolve the locator through hosting routing. An interactive address read can also request the provider's default branch. */
export async function resolveScmHostingRepositoryAddress(input: Readonly<{
    address: string;
    includeDefaultBranch?: true;
    registry?: ScmHostingAddressRegistry;
    signal?: AbortSignal;
}>): Promise<ScmHostingRepositoryResolveAddressResponseV1> {
    input.signal?.throwIfAborted();
    const { withoutAzureOrganizationPrefix } = await import('@happier-dev/plugins-scm-azure-devops');
    const remote = parseScmHostingRepositoryAddressV1(withoutAzureOrganizationPrefix(input.address), parseScmRemoteUrl);
    if (remote.kind !== 'remote') return remote;
    const resolve = async (registry: Pick<HostingProviderResolvedRegistry, 'detectRemote' | 'getRepositoryClone'>): Promise<ScmHostingRepositoryResolveAddressResponseV1> => {
        input.signal?.throwIfAborted();
        const detected = registry.detectRemote({ remoteName: null, remoteUrl: remote.url });
        const provider = detected.kind === 'resolved' ? ScmHostingProviderRefSchema.parse(detected.provider) : null;
        const result = projectScmHostingRepositoryAddressV1(remote, provider);
        if (result.kind !== 'resolved' || !provider || !input.includeDefaultBranch) return result;
        // A missing metadata read leaves the resolved address usable with a person-supplied ref.
        const clone = registry.getRepositoryClone(provider.id);
        const description = await clone?.describeCloneTargets({ provider, repository: result.selector.repository, signal: input.signal })
            .catch(() => null);
        input.signal?.throwIfAborted();
        const defaultBranch = description?.repository.defaultBranch;
        return defaultBranch ? { ...result, selector: { ...result.selector, repository: { ...result.selector.repository, defaultBranch } } } : result;
    };
    return await withScmHostingProviderRegistry({ registry: input.registry, signal: input.signal }, resolve);
}

export async function managedOriginMatchesRepository(
    remote: string,
    repository: ScmHostingRepositoryIdentityV1,
    signal?: AbortSignal,
): Promise<boolean> {
    const url = new URL(remote);
    const deployment = new URL(repository.deployment);
    if (url.protocol !== 'https:' || url.username || url.password || url.origin !== deployment.origin) return false;
    const basePath = deployment.pathname.replace(/\/+$/, '');
    if (basePath && !url.pathname.startsWith(`${basePath}/`)) return false;
    const address = await resolveScmHostingRepositoryAddress({ address: `${url.origin}${url.pathname}`, signal });
    if (!address.success || address.kind !== 'resolved') return false;
    const actual = readScmHostingRepositoryIdentity({ ...address.selector.provider,
        nameWithOwner: address.selector.repository.nameWithOwner });
    return sameScmHostingRepositoryIdentity(actual, repository);
}
