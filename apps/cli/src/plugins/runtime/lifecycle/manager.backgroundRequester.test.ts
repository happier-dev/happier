import type { BackgroundServiceContext } from '@happier-dev/plugin-sdk/background-services';
import { describe, expect, it } from 'vitest';

import { ingestCanonicalPluginManifest } from '@/plugins/manifest/ingest';
import type { ResolvedContributionRegistry } from '@/plugins/projection/registry/types';
import { createUnavailablePluginInvocationServiceBinding } from '../invocation/services/factory';
import { createUnavailablePluginServices } from '../invocation/services/unavailable';
import type { PluginInvocationServicesSeed } from '../invocation/services/types';
import type { TargetInvocationServiceOwner } from './contributions/targetHooks';
import { activatePluginRuntimeRegistry } from './manager';

const pluginId = 'acme.channel-ingress';
const installedRequester = Object.freeze({
    serverId: 'server-home', accountId: 'installed-account', machineId: 'installed-machine', installationId: 'installation-1',
});
let generation = 100;

function createRegistry(): ResolvedContributionRegistry {
    const ingested = ingestCanonicalPluginManifest({
        schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Channel ingress',
        engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 }, entrypoints: { daemon: './daemon.mjs' },
        contributes: { backgroundServices: [{ id: 'ingress' }] },
    }, { sourceProvenance: 'registryCustodied' });
    if (!ingested.ok) throw new Error(ingested.diagnostics.map(item => item.message).join('\n'));
    return {
        agents: [], actions: [], resources: [],
        activationTargets: [{
            provenance: 'first_party', source: { kind: 'bundled' }, pluginId,
            manifestPath: '/virtual/happier.plugin.json', daemonEntryPath: '/virtual/daemon.mjs',
            sourceSpec: { kind: 'package', locator: '@example/channel-ingress', trustPolicy: 'bundled_trusted', installPolicy: 'copy' },
            activationEvents: [], manifest: ingested.manifest,
        }],
        catalogEntriesById: Object.freeze({}),
        agentDefinitionsById: new Map(),
        pluginDiagnosticsByPluginId: Object.freeze({}),
        pluginEnablementById: Object.freeze({ [pluginId]: { machineEnabled: true, accountEnabled: true, enabled: true } }),
    } as unknown as ResolvedContributionRegistry;
}

async function runIngressService(readBackgroundServiceRequester?: () => typeof installedRequester | undefined) {
    const seeds: PluginInvocationServicesSeed[] = [];
    const invocationServices = {
        createOrdinaryServiceBinding: () => createUnavailablePluginInvocationServiceBinding('1', 'channel-ingress'),
        createServices: (seed: PluginInvocationServicesSeed) => { seeds.push(seed); return createUnavailablePluginServices(); },
    } satisfies TargetInvocationServiceOwner;
    const serviceStarted = Promise.withResolvers<BackgroundServiceContext>();
    generation += 1;
    const registry = await activatePluginRuntimeRegistry({
        contributes: createRegistry(), generation, invocationServices,
        ...(readBackgroundServiceRequester ? { readBackgroundServiceRequester } : {}),
        resolveActivationSource: () => ({
            kind: 'bundled', moduleId: '@example/channel-ingress',
            load: async () => ({
                activate(api: { backgroundServices: { register(id: string, run: (context: BackgroundServiceContext) => Promise<void>): void } }) {
                    api.backgroundServices.register('ingress', async context => { serviceStarted.resolve(context); });
                },
            }),
        }),
    });
    try {
        registry.startAdoptedBackgroundServices();
        const context = await serviceStarted.promise;
        return { seeds: seeds.filter(seed => seed.surface === 'background'), requesterAccount: context.requesterAccount };
    } finally {
        await registry.dispose();
    }
}

describe('background service invocation requester', () => {
    it('carries the installed daemon requester into the service invocation so its Actions enter Machine admission', async () => {
        const { seeds, requesterAccount } = await runIngressService(() => installedRequester);
        expect(seeds).toHaveLength(1);
        expect(seeds[0]!.approvalContext?.requesterWorkAttributionV1).toEqual(installedRequester);
        expect(requesterAccount).toEqual({ accountId: installedRequester.accountId });
    });

    it('supplies no requester when the host has no installed daemon requester to read', async () => {
        const { seeds, requesterAccount } = await runIngressService(() => undefined);
        expect(seeds).toHaveLength(1);
        expect(seeds[0]!.approvalContext).toBeUndefined();
        expect(requesterAccount).toBeUndefined();
    });
});
