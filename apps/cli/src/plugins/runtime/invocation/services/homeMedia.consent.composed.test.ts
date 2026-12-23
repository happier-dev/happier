import { AccountSettingsSchema, FeaturesResponseSchema } from '@happier-dev/protocol';
import { definePlugin, PluginMediaSourceSearchInputV1Schema, PluginMediaSourceSearchResultV1Schema,
    PluginMediaSourceAcquireInputV1Schema, PluginMediaSourceAcquireResultV1Schema } from '@happier-dev/plugin-sdk';
import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { expect, it, onTestFinished, vi } from 'vitest';
import axios from '@/api/client/credentialAxios';
import * as klipy from '../../../../../../../packages/plugins/klipy/src/manifest';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import type { StoredCredentials } from '@/persistence';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { bindHomeMedia } from './homeMedia';
import type { PluginInvocationServicesSeed } from './types';

// ORCH Dec16 04:26: non-UI GIF requests consume the requester's existing Account preference.
const nonUiSurfaces = ['agent', 'cli', 'mcp', 'plugin'] as const;
type NonUiSurface = typeof nonUiSurfaces[number];
// This crosses the real requester snapshot -> Home media service -> installed KLIPY handler.
// Only vendor HTTP and plugin setting persistence are substituted boundaries.
async function setup(askBeforeLoadingExternalGifs: boolean, surface: NonUiSurface, requesterSettingsAvailable = true) {
    // Keep the real Axios module shape; substitute only its outbound request boundary.
    const homeRequest = vi.spyOn(axios, 'request').mockRejectedValue(new Error('Unexpected Home media HTTP'));
    onTestFinished(() => homeRequest.mockRestore());
    const token = 'synthetic-requester-media-token';
    const snapshot: ActiveAccountSettingsSnapshot = {
        source: 'network', settings: AccountSettingsSchema.parse({ askBeforeLoadingExternalGifs }),
        settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
        scopeKey: resolveAccountSettingsScopeKeyForToken(token),
    };
    // Plain Account paths hold no client E2EE material.
    const credentials: StoredCredentials = { token, encryption: null };
    const requesterAccount = createInvocationSavedSecretOperationContextV1({
        snapshot: requesterSettingsAvailable ? snapshot : null, credentials, serverHttpBaseUrl: 'https://requester-home.test',
        isCurrent: async () => true,
    });
    const seed: PluginInvocationServicesSeed = {
        plugin: { id: klipy.manifest.id, version: klipy.manifest.version },
        contribution: { id: 'klipy', qualifiedId: 'happier.klipy/mediaSource/klipy' },
        occurrenceId: 'media-consent', correlationId: 'media-consent', surface,
        signal: new AbortController().signal, isOccurrenceCurrent: () => true,
        sourceCustody: { kind: 'bundled_first_party', packagedRuntime: {
            kind: 'source_declaration', packageName: '@happier-dev/plugins-klipy',
        } }, requesterAccount,
        homeMediaReadFeatures: async () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
            features: { happierCloud: { builtInContentServices: { enabled: true } } },
            capabilities: { mediaSources: { klipyConfigured: true } },
        }) }),
    };
    const request = vi.fn<Parameters<typeof createPluginHttpFixture>[0]['request']>()
        .mockResolvedValue({ status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({
            result: true, data: { data: [{ slug: 'hello', title: 'Hello', type: 'gif', file: {
                sm: { gif: { url: 'https://static.klipy.com/preview.gif' } },
                md: { gif: { url: 'https://static.klipy.com/media.gif' } },
            } }], current_page: 1, has_next: false },
        })) });
    const unused = (): never => { throw new Error('Unexpected plugin settings operation'); };
    const kit = await createPluginTestkit({ manifest: klipy.manifest, module: klipy, services: {
        homeMedia: bindHomeMedia(seed), http: createPluginHttpFixture({ request }),
        settings: { forScope: () => ({ get: vi.fn().mockResolvedValue('synthetic-personal-key'),
            snapshot: unused, describe: unused, set: unused, reset: unused, watch: unused }) },
    } });
    onTestFinished(() => kit.dispose());
    const source = klipy.manifest.contributes.mediaSource.find(candidate => candidate.kinds.includes('gif'));
    if (!source) throw new Error('Missing bundled GIF source');
    let invokingKit = kit;
    if (surface === 'plugin') {
        // The real SDK child dispatcher stamps surface=plugin and caller provenance.
        // No diagnostic caller or originSurface is supplied by this fixture.
        const consumer = definePlugin({
            id: 'acme.gif-consumer', version: '1.0.0', displayName: 'GIF consumer',
            actions: {
                search: { title: 'Search GIFs', scopes: ['global'], surfaces: ['agent'], placementBindings: [],
                    dangerLevel: 'safe', inputSchema: PluginMediaSourceSearchInputV1Schema,
                    resultSchema: PluginMediaSourceSearchResultV1Schema,
                    async run(input, context) {
                        return PluginMediaSourceSearchResultV1Schema.parse(await context.services.actions.execute(
                            { pluginId: klipy.manifest.id, localId: source.search }, input));
                    } },
                acquire: { title: 'Load GIF', scopes: ['global'], surfaces: ['agent'], placementBindings: [],
                    dangerLevel: 'safe', inputSchema: PluginMediaSourceAcquireInputV1Schema,
                    resultSchema: PluginMediaSourceAcquireResultV1Schema,
                    async run(input, context) {
                        return PluginMediaSourceAcquireResultV1Schema.parse(await context.services.actions.execute(
                            { pluginId: klipy.manifest.id, localId: source.acquire }, input));
                    } },
            },
        });
        invokingKit = await createPluginTestkit({ manifest: consumer.manifest, module: consumer, actionTargets: [kit] });
        onTestFinished(() => invokingKit.dispose());
    }
    const invoke = (role: 'search' | 'acquire') => invokingKit.invokeAction(surface === 'plugin' ? role : source[role],
        role === 'search' ? { kind: 'gif', query: 'hello' } : { itemRef: 'hello' },
        { surface: surface === 'plugin' ? 'agent' : surface, accountScope: { serverId: 'requester-home', accountId: 'requester' } });
    return { invoke, request, homeRequest };
}

it.each(nonUiSurfaces)('refuses %s search and acquire before HTTP when the requester requires GIF consent', async surface => {
    const { invoke, request, homeRequest } = await setup(true, surface);
    expect(await invoke('search')).toMatchObject({ kind: 'refused', code: 'consent_required' });
    expect(await invoke('acquire')).toMatchObject({ kind: 'refused', code: 'consent_required' });
    expect(request).not.toHaveBeenCalled();
    expect(homeRequest).not.toHaveBeenCalled();
});

it.each(nonUiSurfaces)('allows %s search and acquire after GIF permission through the existing Account preference', async surface => {
    // The existing picker Always load action persists precisely this false value.
    const { invoke, request } = await setup(false, surface);
    expect(await invoke('search')).toMatchObject({ kind: 'results', items: [{ itemRef: 'hello' }] });
    expect(await invoke('acquire')).toMatchObject({ kind: 'link', url: 'https://static.klipy.com/media.gif' });
    expect(request).toHaveBeenCalledTimes(2);
});

it('preserves the typed missing-requester-settings failure before any media HTTP', async () => {
    const { invoke, request, homeRequest } = await setup(false, 'agent', false);
    await expect(invoke('search')).rejects.toMatchObject({ code: 'requester_account_material_unavailable' });
    expect(request).not.toHaveBeenCalled();
    expect(homeRequest).not.toHaveBeenCalled();
});
