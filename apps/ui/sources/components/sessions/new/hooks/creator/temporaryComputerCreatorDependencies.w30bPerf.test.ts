import { describe, expect, it, vi } from 'vitest';
import { InstalledPluginCapabilityEntryV1Schema } from '@happier-dev/protocol/capabilities';
import { createRegistryHostV1, RegistryFetchErrorV1, type RegistryRemoteSourceDescriptorV1 } from '@happier-dev/protocol/registries';
import { deriveMarketplaceSourceId } from '@happier-dev/protocol/marketplace/marketplaceSourceRegistryV1';
import { MarketplaceIndexSourceSnapshotV1Schema } from '@happier-dev/protocol/marketplace/marketplaceIndexV1';
import { createTemporaryComputerCreatorDependencies } from './temporaryComputerCreatorDependencies';

const EXTERNAL_AGENT = { pluginId: 'acme.reviewed-external', localId: 'assistant' } as const;

describe('W30-B Temporary Computer cloud-sandbox preset launch Pass 3 cost contract', () => {
    it('reads eligible plugin registry sources concurrently with bounded parallelism instead of N serial RTTs', async () => {
        const privateOrigin = 'https://npm.acme.example.test';
        const urls = Array.from({ length: 8 }, (_, idx) => `https://catalog-${idx}.example/index.json`);
        const sources: readonly RegistryRemoteSourceDescriptorV1[] = urls.map(url => ({
            id: deriveMarketplaceSourceId(url),
            title: url,
            format: 'happier-catalog',
            kinds: ['plugin'],
            url,
            enabled: true,
            addedAt: 0,
            origin: { kind: 'user' },
            removable: true,
            npmRegistryProfileId: 'creator_private_profile',
        }));

        const integrity = `sha512-${'A'.repeat(86)}==`;
        let activeReads = 0;
        let peakConcurrentReads = 0;
        const releaseGates: Array<() => void> = [];

        const http = vi.fn(async (url: string) => {
            const source = sources.find(candidate => candidate.url === url)!;
            activeReads += 1;
            peakConcurrentReads = Math.max(peakConcurrentReads, activeReads);
            await new Promise<void>(resolve => {
                releaseGates.push(resolve);
                setTimeout(resolve, 25);
            });
            activeReads -= 1;
            const isMatch = url === urls[6];
            return {
                ok: true as const,
                fetchedAt: 1,
                value: MarketplaceIndexSourceSnapshotV1Schema.parse({
                    source: { id: source.id, title: source.title, kind: 'user', sourceUrl: source.url },
                    freshness: { state: 'fresh', fetchedAtMs: 1 },
                    diagnostics: [],
                    entries: isMatch ? [{
                        pluginId: EXTERNAL_AGENT.pluginId,
                        publisher: { id: 'acme', displayName: 'Acme' },
                        display: { title: 'Reviewed External', description: null },
                        distribution: {
                            kind: 'npm',
                            registryOrigin: privateOrigin,
                            packageName: '@acme/reviewed-external',
                            version: '1.2.3',
                            integrity,
                        },
                        manifestDigest: `sha256:${'b'.repeat(64)}`,
                        compatibility: { platforms: ['linux', 'darwin'] },
                        summary: { contributions: ['agent'], requiredHostAccess: [], optionalHostAccess: [], executableRealms: ['daemon'] },
                        review: { status: 'unreviewed', reviewedAt: null },
                        updatePolicy: 'pinned',
                        categories: [],
                        media: [],
                        links: {},
                    }] : [],
                }),
            };
        });

        const host = createRegistryHostV1({
            host: 'node',
            readSources: async () => sources,
            http: {
                getJson: http,
                getText: async () => { throw new Error('unused'); },
                getBytes: async () => { throw new Error('unused'); },
            },
        });

        const scope = { serverId: 'srv-runner', accountId: 'account-a' };
        const inventory = InstalledPluginCapabilityEntryV1Schema.parse({
            pluginId: EXTERNAL_AGENT.pluginId,
            desiredGeneration: 'generation-installed',
            appliedGeneration: 'generation-installed',
            admittedIntegrity: integrity,
            title: 'Reviewed External',
            description: null,
            version: '1.2.3',
            enabled: true,
            source: { kind: 'package', locator: '@acme/reviewed-external' },
            install: {
                mode: 'managed',
                manifestVersion: '2',
                trust: {
                    pluginId: EXTERNAL_AGENT.pluginId,
                    state: 'trusted',
                    approvedAtMs: 1,
                    distribution: {
                        kind: 'npm',
                        registryOrigin: privateOrigin,
                        packageName: '@acme/reviewed-external',
                        registryProfileId: 'creator_private_profile',
                    },
                },
            },
            compatibility: { status: 'compatible', diagnostics: [] },
            diagnostics: [],
        });

        const composed = createTemporaryComputerCreatorDependencies({
            teamCredentialServerId: 'srv-runner',
            teamCredentialResources: [],
            teamCredentialResourceStatusByKey: new Map(),
            selectedTeamCredentialModel: null,
            agentCatalogMachineId: 'machine-1',
            projectedAgentsById: {
                assistant: {
                    id: 'assistant',
                    identity: EXTERNAL_AGENT,
                    providerOwnedEnvironmentKeys: [],
                    cli: { install: { managed: { kind: 'managed_package' } } },
                } as never,
            },
            installedPluginPackagesById: {
                [EXTERNAL_AGENT.pluginId]: {
                    id: EXTERNAL_AGENT.pluginId,
                    displayName: 'Reviewed External',
                    version: '1.2.3',
                    enabled: true,
                    immutableGenerationId: 'generation-installed',
                    source: { kind: 'package', locator: '@acme/reviewed-external' },
                } as never,
            },
            registryActionExecution: {
                scope,
                isCurrent: () => true,
                execute: async (actionId, input, options) => {
                    options?.signal?.throwIfAborted();
                    try {
                        return { ok: true, result: await host.execute(actionId as never, input as never) };
                    } catch (error) {
                        if (error instanceof RegistryFetchErrorV1) {
                            return { ok: false, errorCode: error.status.state, error: error.status.state };
                        }
                        throw error;
                    }
                },
            },
            readInstalledPlugins: async () => [inventory],
        });

        const resolved = await composed.dependencies.resolveAgentPluginDistribution({
            agentTarget: { kind: 'agent', identity: EXTERNAL_AGENT },
            signal: new AbortController().signal,
        });

        expect(resolved).toMatchObject({
            pluginId: EXTERNAL_AGENT.pluginId,
            source: { id: sources[6]!.id },
        });
        expect(http).toHaveBeenCalledTimes(8);
        // Must overlap eligible registry reads with bounded concurrency (2..6), not 8 serial RTTs (peak = 1).
        expect(peakConcurrentReads).toBeGreaterThanOrEqual(4);
        expect(peakConcurrentReads).toBeLessThanOrEqual(6);
    });
});
