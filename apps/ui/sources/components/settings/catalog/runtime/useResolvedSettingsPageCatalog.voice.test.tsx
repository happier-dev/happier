import { expect, it, onTestFinished, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { settingsDefaults, settingsParse } from '@/sync/domains/settings/settings';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest';
import { projectBundledVoiceManifestContributions } from '@/voice/registry/bundledVoiceManifestProjection';
import { createVoiceProviderRegistry } from '@/voice/registry/providerRegistry';
import { commitExternalVoiceProviderRegistration, removeExternalVoiceProviderRegistration } from '@/voice/registry/externalVoiceProviderRegistrations';
import { t } from '@/text';

// The route is an environment boundary; catalog, store, registry and feature admission stay real.
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ pathname: () => '/settings/voice/conversations', params: () => ({}) }).module;
});

// Start this fixture at the actual host app-context owner so its catalog
// dependency finishes before declarations return through the store/app-shell graph.
await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
await import('../settingsPageDeclarations');
const { storage } = await import('@/sync/domains/state/storage');

it('does not re-parse the selected voice service config on renders and Store publishes that leave voice settings unchanged', async () => {
    const beforeStorage = storage.getState();
    onTestFinished(() => storage.setState(beforeStorage, true));
    const { PLUGIN_MANIFEST } = await import('../../../../../../../packages/plugins/elevenlabs/src/manifest');
    const { VOICE_PROVIDER_PRESENTATIONS } = await import('../../../../../../../packages/plugins/elevenlabs/src/ui/voice/entries');
    const registry = createVoiceProviderRegistry({ bundledContributions: projectBundledVoiceManifestContributions(PluginManifestV2Schema.parse(PLUGIN_MANIFEST)), bundledPresentations: VOICE_PROVIDER_PRESENTATIONS });
    const providerId = 'happier.voice.elevenlabs/realtime-elevenlabs';
    const entry = registry.get(providerId);
    if (entry?.kind !== 'voice.conversation-provider.v1' || !entry.providerSettings) throw new Error('Missing current language contribution');
    // The plugin's stored-config parser is the plugin boundary; counting it keeps the real parse.
    const providerSettings = entry.providerSettings;
    const parse = vi.fn((value: unknown) => providerSettings.parseStoredConfig(value));
    // An installed (non-bundled) plugin owns its descriptor, so the registry serves this exact copy.
    const countedProviderId = 'test.voice.counted/realtime';
    const descriptor = { ...entry, pluginId: 'test.voice.counted', providerId: countedProviderId,
        providerSettings: { ...providerSettings, parseStoredConfig: parse } };
    const token = {};
    commitExternalVoiceProviderRegistration({ token, pluginId: descriptor.pluginId, localId: 'realtime', providerId: countedProviderId, descriptor, adapter: null });
    onTestFinished(() => removeExternalVoiceProviderRegistration(token));
    const { voice: _derivedVoice, ...accountDefaults } = settingsDefaults;
    storage.setState({ settings: settingsParse({ ...accountDefaults, voiceSettingsV1: { ...settingsDefaults.voice, providerId: countedProviderId, assistantLanguage: 'fr' } }) });
    const { useResolvedSettingsPageCatalog } = await import('./useResolvedSettingsPageCatalog');
    const hook = await renderHook(() => useResolvedSettingsPageCatalog());
    onTestFinished(() => hook.unmount());
    expect(parse).toHaveBeenCalled();
    parse.mockClear();
    // Its consumers (the open Search palette) re-render on every key and every Store publish they follow.
    for (let i = 0; i < 20; i += 1) await hook.rerender();
    for (let i = 0; i < 20; i += 1) await act(async () => storage.setState((state) => ({ ...state })));
    expect(parse).toHaveBeenCalledTimes(0);
});

it('finds common Voice settings and refreshes the language label when the selected service envelope becomes unavailable', async () => {
    const beforeStorage = storage.getState();
    onTestFinished(() => storage.setState(beforeStorage, true));
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    // No persisted credential is needed to exercise an already observed feature response.
    onTestFinished(() => { vi.restoreAllMocks(); });
    const profiles = await import('@/sync/domains/server/serverProfiles');
    const priorView = profiles.loadHomeViewState();
    const home = await profiles.upsertServerProfile({ name: 'Language catalog', serverUrl: 'https://language-catalog.example' });
    expect(await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: home.id })).toBeNull();
    onTestFinished(async () => {
        if (priorView) await profiles.saveHomeViewState(priorView);
        await profiles.removeServerProfile(home.id);
    });
    const { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
    primeServerFeaturesSnapshot({ serverId: home.id, snapshot: { status: 'ready', features: FeaturesResponseSchema.parse({ features: { voice: { enabled: true } }, capabilities: {} }) } });
    onTestFinished(() => resetServerFeaturesClientForTests());
    await profiles.saveHomeViewState({ version: 1, groups: [], activeTargetKind: 'server', activeTargetId: home.id });
    const { PLUGIN_MANIFEST } = await import('../../../../../../../packages/plugins/elevenlabs/src/manifest');
    const { VOICE_PROVIDER_PRESENTATIONS } = await import('../../../../../../../packages/plugins/elevenlabs/src/ui/voice/entries');
    const registry = createVoiceProviderRegistry({ bundledContributions: projectBundledVoiceManifestContributions(PluginManifestV2Schema.parse(PLUGIN_MANIFEST)), bundledPresentations: VOICE_PROVIDER_PRESENTATIONS });
    const providerId = 'happier.voice.elevenlabs/realtime-elevenlabs';
    const entry = registry.get(providerId);
    if (!entry) throw new Error('Missing current language contribution');
    const token = {};
    commitExternalVoiceProviderRegistration({ token, pluginId: entry.pluginId, localId: 'realtime-elevenlabs', providerId, descriptor: entry, adapter: null });
    onTestFinished(() => removeExternalVoiceProviderRegistration(token));
    const { voice: _derivedVoice, ...accountDefaults } = settingsDefaults;
    const initial = settingsParse({ ...accountDefaults, experiments: true, featureToggles: { ...settingsDefaults.featureToggles, voice: true }, voiceSettingsV1: { ...settingsDefaults.voice, providerId, assistantLanguage: 'fr' } });
    storage.setState({ settings: initial });
    const { useResolvedSettingsPageCatalog } = await import('./useResolvedSettingsPageCatalog');
    const hook = await renderHook(() => useResolvedSettingsPageCatalog());
    onTestFinished(() => hook.unmount());
    const root = (query: string) => hook.getCurrent().search(query).find((item) => item.setting?.anchor === 'voiceConversations.assistantLanguage');
    expect(root(t('settingsVoice.pages.conversations.iSpeakTitle'))?.setting?.title).toBe(t('settingsVoice.pages.conversations.iSpeakTitle'));
    expect(hook.getCurrent().search('Waitng sound')).toEqual(expect.arrayContaining([
        expect.objectContaining({ setting: expect.objectContaining({ anchor: 'voiceConversations.audibleWaitingCue' }) }),
    ]));
    const lifetimeAnchor = 'voiceConversations.rootSessionPolicy';
    const lifetimeResults = hook.getCurrent().search(t('settingsVoice.local.conversation.rootSessionPolicy.title'))
        .filter((item) => item.setting?.anchor === lifetimeAnchor);
    expect(lifetimeResults).toHaveLength(1);
    expect(lifetimeResults[0]?.route).toBe(`/settings/voice/conversations?setting=${lifetimeAnchor}`);
    expect(lifetimeResults[0]?.setting?.path.at(-1)).toBe(t('settingsVoice.intents.conversations.title'));
    // A service's own control says which service it belongs to: "Voice conversations · ElevenLabs Voice".
    const agentId = hook.getCurrent().search('ElevenLabs Agent ID')
        .find((item) => item.setting?.anchor.startsWith(`voiceConversations.provider.${providerId}.`));
    expect(agentId?.setting?.path.at(-1)).toBe('ElevenLabs Voice');
    await act(async () => storage.setState({ settings: { ...initial, voice: { ...initial.voice, providers: {
        ...initial.voice.providers, [providerId]: { schemaVersion: 99, config: { retained: true } },
    } } } }));
    expect(root(t('settingsVoice.pages.conversations.replyInTitle'))?.setting?.title).toBe(t('settingsVoice.pages.conversations.replyInTitle'));
});
