import axios, { AxiosHeaders, type AxiosResponse } from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { PLUGIN_COLLECTION_PRESENCE_HTTP_PATH_V1, PluginCollectionPresenceRequestV1Schema } from '@happier-dev/protocol/plugins/data/collectionPresenceV1';
import { plugin as SEO_PLUGIN } from '../../../../../packages/plugins/seo/src/manifest';

import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import * as persistence from '@/persistence';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { publishPluginAccountCollectionWatchInvalidation } from './context/pluginAccountSettingsChangeBroker';
import { dispatchPluginHookEvent } from './hooks/execution/dispatchPluginHookEvent';

const pluginId = 'example.site-hook';
const installedAccountId = 'site-hook-account';
const machineId = 'site-hook-machine';
const [seoHook] = SEO_PLUGIN.manifest.contributes.hooks;
const collections = SEO_PLUGIN.manifest.activation!.configuration!.accountCollections!.map(({ collectionId }) => ({ pluginId, collectionId }));
const credentials = { token: 'fixture.' + Buffer.from(JSON.stringify({ sub: installedAccountId })).toString('base64url') + '.signature', encryption: null } as const;
function response<T>(data: T): AxiosResponse<T> {
    return { data, status: 200, statusText: 'OK', headers: new AxiosHeaders(), config: { headers: new AxiosHeaders() } };
}

/** A plugin with the SEO plugin's own activation and hook declaration; only credentials and HTTP are substituted. */
async function siteHookFixture(params: Readonly<{ readPresent(): Promise<boolean> | boolean; onlyWhenConfigured?: boolean }>) {
    const observed = { loads: 0, turns: 0 };
    await updateMachineRegistration(() => ({ machineId }));
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
    vi.spyOn(axios, 'get').mockImplementation(async raw => {
        const url = new URL(String(raw));
        if (url.pathname === '/v1/account/profile') return response({ id: installedAccountId });
        if (url.pathname === '/v1/account/encryption/currentness') return response({ mode: 'plain', version: 1,
            signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
            recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } });
        throw new Error(`Unexpected GET ${url.pathname}`);
    });
    const plugin = definePlugin({ id: pluginId, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' },
        activation: { events: [], configuration: { accountCollections: collections } },
        hooks: { context: {
            declaration: { on: seoHook!.on, priority: seoHook!.priority, onlyWhenConfigured: params.onlyWhenConfigured ?? seoHook!.onlyWhenConfigured },
            handler: () => { observed.turns += 1; return {}; },
        } },
    });
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ coldStart: true,
        plugins: [{ manifest: plugin.manifest, includeAvailability: true, files: { 'daemon.mjs': 'export function activate() {}' },
            instantiateCommittedModule: () => ({ activate: async (...args: Parameters<typeof plugin.activate>) => {
                observed.loads += 1;
                return await plugin.activate(...args);
            } }) }],
        async resolveContributes(happyHomeDir) {
            return createResolvedContributionRegistry(projectLoadedPluginContributes({
                loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'first_party',
            }));
        },
        runtimeOptions: { resolveCurrentMachineId: () => machineId,
            resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'server-site-hook', machineId }),
            accountStorageDependencies: {
                readCredentials: async () => credentials, isCurrentAccount: () => true,
                resolveAccountScopeKey: () => installedAccountId, resolveBaseUrl: () => 'https://data.example.test',
                http: { get: async () => { throw new Error('Unexpected Collection GET'); },
                    post: async (url, encoded) => {
                        if (!url.endsWith(PLUGIN_COLLECTION_PRESENCE_HTTP_PATH_V1)) throw new Error(`Unexpected Collection POST ${url}`);
                        const request = PluginCollectionPresenceRequestV1Schema.parse(JSON.parse(encoded));
                        const present = await params.readPresent();
                        return { status: 200, data: { collections: request.collections.map(ref => ({ ...ref, present })), changeCursor: 1 } };
                    } },
            },
        },
    });
    const turn = (accountId?: string) => dispatchPluginHookEvent({
        runtimeRegistry: fixture.registry,
        event: { hookVersion: 1, eventId: 'agent.composition.resolve', category: 'augmentation', scope: 'agent', timestampMs: 1,
            payload: { sessionId: 'session', agentId: 'claude', runtimeFamily: 'hostSession', declaredToolIds: [], declaredPromptAssetIds: [] } },
        context: accountId ? { sessionRequester: { sessionId: 'session', attribution: { accountId } } } : {},
    });
    return { fixture, observed, turn };
}

afterEach(() => vi.restoreAllMocks());

describe('a hook that is only for a configured plugin', () => {
    it('leaves the plugin unloaded for an Account with nothing configured, until the first Site is there', async () => {
        let present = false;
        const { fixture, observed, turn } = await siteHookFixture({ readPresent: () => present });
        try {
            await fixture.registry.startConfiguredActivation();
            await turn(installedAccountId);
            expect(observed).toEqual({ loads: 0, turns: 0 });

            present = true;
            publishPluginAccountCollectionWatchInvalidation({ kind: 'collection', accountScopeKey: installedAccountId,
                ...collections[0]!, contractDigest: 'site-contract', full: true, changeCursor: 2 });
            await vi.waitFor(() => expect(observed.loads).toBe(1));
            await turn(installedAccountId);
            expect(observed).toEqual({ loads: 1, turns: 1 });
        } finally { await fixture.dispose(); }
    });

    it('loads the plugin while the Home has not answered yet', async () => {
        let answer!: (present: boolean) => void;
        const { fixture, observed, turn } = await siteHookFixture({ readPresent: () => new Promise<boolean>(resolve => { answer = resolve; }) });
        const starting = fixture.registry.startConfiguredActivation();
        try {
            await vi.waitFor(() => expect(answer).toBeTypeOf('function'));
            await turn(installedAccountId);
            expect(observed).toEqual({ loads: 1, turns: 1 });
        } finally { answer(false); await starting; await fixture.dispose(); }
    });

    it.each([
        ['the read failed', { readPresent: () => { throw new Error('home_unavailable'); } }, installedAccountId],
        ['another person runs the Session', { readPresent: () => false }, 'invited-person'],
        ['nobody is named for the Session', { readPresent: () => false }, undefined],
        ['the hook does not ask for it', { readPresent: () => false, onlyWhenConfigured: false }, installedAccountId],
    ] as const)('loads the plugin when %s', async (_case, params, accountId) => {
        const { fixture, observed, turn } = await siteHookFixture(params);
        try {
            await fixture.registry.startConfiguredActivation();
            await turn(accountId);
            expect(observed).toEqual({ loads: 1, turns: 1 });
        } finally { await fixture.dispose(); }
    });
});
