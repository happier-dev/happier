import React from 'react';
import { Alert, Linking } from 'react-native';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { createDeferred, flushHookEffects, renderScreen, standardCleanup, waitForTestEvent } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { resetProviderOffersResourceForTests } from '@/hooks/server/useProviderOffers';
import { HAPPIER_CLOUD_SERVER_URL } from '@/sync/domains/server/serverProfiles';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import type { PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { createServerAccountConnectionProbeHttpResponse, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { ModalProvider } from '@/modal';
import { t, tLoose, setPreferredLanguageFromSettings } from '@/text';
import { settingsParse } from '@/sync/domains/settings/settings';
import { voiceSettingsParse, type VoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { normalizeVoiceSettingsLocalDelta } from '@/sync/domains/settings/voiceSettingsPersistence';
import { resolveVoiceWelcomeSelection } from '@/voice/settings/welcome';
import { storage } from '@/sync/domains/state/storage';
import { areAccountSettingsJsonValuesEqual } from '@/sync/domains/settings/accountSettingsStructuralEquality';
import { areAccountSettingsScopesEqual } from '@/sync/domains/settings/scope/accountSettingsScope';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getConnectedAccountCatalogValue } from '@/sync/store/settings/connectedAccountCatalogSnapshot';
import { getSavedSecretCatalogSnapshot, resolveSavedSecretReference, subscribeSavedSecretCatalogSnapshots } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { refreshSavedSecretCatalog } from '@/sync/engine/settings/savedSecretCatalogEngine';
import { deriveVoiceCredentialBindingIdentityV1} from '@happier-dev/protocol/plugins/contributions/voice';
import { openSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { resolveAccountVoiceCredential, resolveAccountVoiceCredentialSourceSelection } from '@/voice/credentials/accountVoiceCredential';
import { VoiceCredentialItem } from '@/voice/credentials/CredentialItem';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { OverlayPortalHost } from '@/components/ui/popover';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';
import { getExternalVoiceProviderRegistration, removeExternalVoiceProviderRegistration, subscribeExternalVoiceProviderRegistrations } from '@/voice/registry/externalVoiceProviderRegistrations';
import { getCurrentBundledConversationRuntimeHost } from '@/voice/registry/bundledConversationRuntimeHost';
import { BundledConversationSettingsSection } from './BundledConversationSettingsSection';
import { createElevenLabsSettingsRuntimeTestHarness, createVoiceSettingsAccountTestHarness, withVoiceSettingsCredentialResource } from './voiceSettingsAccountTestHarness';
import { ELEVENLABS_VOICE_PROVIDER_DEFAULT_SETTINGS } from '../../../../../../packages/plugins/elevenlabs/src/protocol/voice/index';

const packagedVoice = vi.hoisted(() => ({ bytes: new Uint8Array() as Uint8Array, projection: null as PluginProjectionV2 | null,
  snapshots: [] as unknown[], intentReads: [] as unknown[], hostPackages: [] as string[] }));
// test-policy-boundary: packaged asset IO; the current provider is compiled by
// its production compiler while declaration admission and activation stay real.
vi.mock('@/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts')>();
  const { resolve } = await import('node:path');
  const { compileUniversalPluginUiCommonJs } = await import('../../../../../../packages/plugin-sdk/src/ui/build/universalCommonJsCompiler');
  const { readWorkspacePackages, packageNameOfSpecifier, resolveWorkspaceSource } = await import('../../../../../../packages/cli-common/sourceRuntimeEntries.mjs');
  const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/elevenlabs/src/manifest');
  const { PluginPortableReleaseManifestV1Schema } = await import('@happier-dev/protocol/plugins/availability');
  const { projectPluginPortableUiDeclarationsV1 } = await import('@happier-dev/protocol/plugins/contributions/ui');
  const { createSourcePluginProjection } = await import('../../../../../../packages/tests/src/testkit/pluginPlatform/sourcePluginProjection');
  const { resolvePluginUiClientExecutablePlatform } = await import('@/sync/domains/plugins/ui/projection');
  const platform = resolvePluginUiClientExecutablePlatform();
  const { computePluginUiArtifactFileSetSha256DigestV1, computePluginUiArtifactSha256DigestV1,
    PLUGIN_UI_HOST_API_VERSION_V1, PluginUiArtifactsManifestEntryV2Schema } = await import('@happier-dev/protocol/plugins/ui');
  const root = resolve(import.meta.dirname, '../../../../../..');
  const packages = await readWorkspacePackages(root);
  const manifest = PluginPortableReleaseManifestV1Schema.parse(PLUGIN_MANIFEST);
  const definition = manifest.contributes.voiceProviders[0]!;
  if (definition.kind !== 'conversation') throw new Error('Expected the ElevenLabs conversation provider');
  const target = definition.client;
  const compiled = await compileUniversalPluginUiCommonJs({ projectRoot: resolve(root, 'packages/plugins/elevenlabs'),
    entryPath: resolve(root, 'packages/plugins/elevenlabs/src/ui/voice/index.ts'),
    artifactId: target.artifactId, requestedExports: [target.exportName], exportConditions: ['happier-source'],
    resolveSourceImport: specifier => packages.has(packageNameOfSpecifier(specifier))
      ? resolveWorkspaceSource(packages, specifier, { conditions: ['react-native', 'browser'] }) : undefined,
  });
  packagedVoice.bytes = compiled.bytes;
  packagedVoice.hostPackages = compiled.externalSpecifiers.filter(specifier => packages.has(packageNameOfSpecifier(specifier)));
  const graph = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId: compiled.artifactId, tier: 'reactNative',
    entry: compiled.relativePath, digest: computePluginUiArtifactFileSetSha256DigestV1([{ relativePath: compiled.relativePath, bytes: compiled.bytes }]),
    files: [{ relativePath: compiled.relativePath, digest: computePluginUiArtifactSha256DigestV1(compiled.bytes), byteSize: compiled.bytes.length }],
    builtWith: { bundler: 'esbuild', version: compiled.esbuildVersion }, executable: { exports: compiled.exports }, hostUiApiRange: `^${PLUGIN_UI_HOST_API_VERSION_V1}` });
  const executionOrigin = { serverIdentityId: 'srv_voice_cold_settings', sourceRef: { machineId: 'voice-cold-machine', pluginId: manifest.id,
    sourceCustody: { kind: 'development' as const, registeredRootId: resolve(root, 'packages/plugins/elevenlabs') } } };
  packagedVoice.projection = await createSourcePluginProjection({ manifest, artifact: graph,
    pluginRoot: resolve(root, 'packages/plugins/elevenlabs'), executionOrigin, platform,
  });
  const occurrenceId = packagedVoice.projection.installedPackagesById[manifest.id]?.occurrenceId;
  if (!occurrenceId) throw new Error('Current CLI producer omitted the provider occurrence');
  const materialization = { serverIdentityId: executionOrigin.serverIdentityId, machineId: executionOrigin.sourceRef.machineId,
    materializationId: occurrenceId, pluginId: manifest.id, version: manifest.version, sourceClass: 'localPath', portableRelease: false,
    declaredManifest: manifest, declaredUiEntries: projectPluginPortableUiDeclarationsV1(manifest, [graph]),
    uiArtifacts: [{ contributionId: definition.id, artifactId: graph.artifactId, tier: 'reactNative', platform,
      artifactDigest: graph.digest, hostUiApiRange: graph.hostUiApiRange }], enabled: true, trustState: 'trusted', observedAt: 1 };
  packagedVoice.snapshots = [{ serverIdentityId: executionOrigin.serverIdentityId, machineId: executionOrigin.sourceRef.machineId,
    materializations: [materialization] }];
  packagedVoice.intentReads = [{ pluginId: manifest.id, response: { availabilityCursor: 1, packageAssets: [], hostingCapability: { enabled: false },
    intent: { pluginId: manifest.id, desiredVersion: null, enabled: true, offlineUiHosting: 'disabled', writableCollections: [], revision: '1' },
    release: null, uiArtifacts: [] } }];
  return { ...original,
    BUNDLED_PLUGIN_UI_APP_ARTIFACTS: [...original.BUNDLED_PLUGIN_UI_APP_ARTIFACTS.filter(current => current.pluginId !== manifest.id),
      { pluginId: manifest.id, releaseVersion: manifest.version, artifactId: graph.artifactId, tier: graph.tier,
        digest: graph.digest, artifactGraph: graph, files: [{ relativePath: graph.entry, asset: { uri: 'file:///voice-settings-cold.bundle' } }] }],
  };
});
// test-policy-boundary: the daemon's network response; current provider-authored
// declaration and compiler output feed the production strict consumer/activation.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
  const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
  const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
  return createServerScopedMachineRpcBoundaryMock(async ({ method }) => {
    if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return { protocolVersion: 1, projection: packagedVoice.projection };
    throw new Error(`Unexpected Settings fixture RPC: ${method}`);
  });
});
// test-policy-boundary: Expo's native packaged-asset download; File bytes below
// remain the current compiler output and real Artifact admission stays active.
vi.mock('expo-asset', () => ({ Asset: { fromModule: (asset: string | Readonly<{ uri: string }>) => {
  const uri = typeof asset === 'string' ? asset : asset.uri;
  return { uri, localUri: uri, downloadAsync: async () => {} };
} } }));

vi.mock('socket.io-client', async (importOriginal) => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
vi.mock('react-native', async () => {
  const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeNativeMock({ platformOS: 'ios' }, {
    useWindowDimensions: () => ({ width: 1024, height: 768, scale: 1, fontScale: 1 }),
  });
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
vi.mock('@expo/vector-icons', async () => {
  const { createExpoVectorIconsMock } = await import('@/dev/testkit/mocks/icons');
  return createExpoVectorIconsMock();
});
vi.mock('@elevenlabs/client', () => ({ Conversation: { startSession: vi.fn() } }));
await loadSyncSingletonForTests();
const nativeAlert = vi.spyOn(Alert, 'alert');
const alertListeners = new Set<() => void>();
async function waitForAlert(title: string) {
  await waitForTestEvent(notify => {
    alertListeners.add(notify);
    return () => { alertListeners.delete(notify); };
  }, () => nativeAlert.mock.calls.at(-1), call => call?.[0] === title);
  expect(nativeAlert.mock.calls.at(-1)?.[0]).toBe(title);
}
afterAll(() => nativeAlert.mockRestore());
function ConversationProviders({ children }: React.PropsWithChildren) {
  return <ModalProvider>{children}</ModalProvider>;
}

const providerId = 'happier.voice.elevenlabs/realtime-elevenlabs';
const openAiProviderId = 'happier.voice.openai/realtime-openai';
const contribution = { pluginId: 'happier.voice.elevenlabs', localId: 'realtime-elevenlabs' };
// React Test Renderer exposes the function inside a simple React.memo wrapper.
const CredentialComponent = Reflect.get(VoiceCredentialItem, 'type') as React.ComponentType<React.ComponentProps<typeof VoiceCredentialItem>>;
const GroupComponent = Reflect.get(ItemGroup, 'type') as React.ComponentType<React.ComponentProps<typeof ItemGroup>>;
function voiceWith(patch: Readonly<Record<string, unknown>> = {}): VoiceSettings {
  return voiceSettingsParse({ providerId, privacy: { currentUiContextMode: 'on_demand', shareDeviceInventory: true }, providers: { [providerId]: { schemaVersion: 2,
    config: { ...ELEVENLABS_VOICE_PROVIDER_DEFAULT_SETTINGS, billingMode: 'byo', ...patch },
  } } });
}
function matchesVendorRequest(input: Parameters<typeof globalThis.fetch>[0], init: RequestInit | undefined, method: string, pathname: string) {
  return (init?.method ?? 'GET') === method
    && new URL(input instanceof Request ? input.url : String(input)).pathname === pathname;
}

describe('BundledConversationSettingsSection', () => {
  let account: Awaited<ReturnType<typeof createVoiceSettingsAccountTestHarness>>;
  let provider: ReturnType<typeof createElevenLabsSettingsRuntimeTestHarness>;
  const disposals: Array<() => void | Promise<void>> = [];
  const initialStorage = storage.getState();
  beforeEach(async ({ task }) => {
    vi.clearAllMocks();
    const cold = task.name.startsWith('finishes cold');
    const withOffer = task.name.startsWith('shows the configured signup offer');
    account = await createVoiceSettingsAccountTestHarness(settingsParse({
      experiments: true, featureToggles: { voice: true }, voiceSettingsV1: voiceWith(), showReferralLinks: true,
    }),
      cold ? { serverIdentityId: 'srv_voice_cold_settings', features: createRootLayoutFeaturesResponse({ features: {
        plugins: { enabled: true, ui: { enabled: true, hostedWeb: { enabled: true }, reactNativeBundles: { enabled: true } } },
      } }) } : withOffer ? {
        serverUrl: HAPPIER_CLOUD_SERVER_URL,
        features: createRootLayoutFeaturesResponse({ features: { plans: { enabled: true, paid: { enabled: true } } } }),
        handleRequest: async path => path.startsWith('/v1/provider-offers?') ? Response.json({
          offers: [{
            pluginId: contribution.pluginId, descriptorId: contribution.localId, kind: 'affiliate',
            url: 'https://elevenlabs.io/?affiliate=fixture', validUntil: '2030-01-01T00:00:00Z',
          }],
        }) : null,
      } : {});
    provider = createElevenLabsSettingsRuntimeTestHarness({ cold });
    if (!cold) await provider.register();
    nativeAlert.mockReset();
    nativeAlert.mockImplementation(() => { for (const notify of alertListeners) notify(); });
    setPreferredLanguageFromSettings('en');
  });
  afterEach(async () => {
    standardCleanup();
    resetProviderOffersResourceForTests();
    while (disposals.length) await disposals.pop()?.();
    await act(async () => provider.dispose());
    await account?.dispose();
    storage.setState(initialStorage, true);
  });
  async function saveCredential() {
    account.replaceSettings(await withVoiceSettingsCredentialResource(account, {
      settings: account.settings, declaration: provider.entry.declaration, pluginId: provider.entry.pluginId,
      resourceId: 'voice-test-secret',
    }));
    await refreshSavedSecretCatalog(account.scope);
    // Capture action authority from the real current material catalog.
    await waitForTestEvent(subscribeSavedSecretCatalogSnapshots,
      () => getSavedSecretCatalogSnapshot(account.scope),
      snapshot => snapshot?.status === 'ready' && !snapshot.stale);
    expect(getSavedSecretCatalogSnapshot(account.scope)).toMatchObject({
      status: 'ready', stale: false,
    });
    const reference = resolveAccountVoiceCredential(account.settings, contribution, 'api_key', null);
    expect(reference?.secretId).toMatch(/^happier:shared-secret:v1:/u);
    expect(resolveSavedSecretReference(account.scope, account.settings.secrets, reference?.secretId ?? ''))
      .toMatchObject({ status: 'ready', ref: reference?.secretId });
  }
  async function render(voice = account.settings.voice, content?: React.ReactElement) {
    return await renderScreen(content ?? <BundledConversationSettingsSection voice={voice} />, {
      wrapper: ConversationProviders,
      // Test Renderer has no native layout or scrolling. Keep the real measured
      // Popover and modal card mounted through their native host interfaces.
      createNodeMock: element => typeof element.type === 'string' ? ({
        measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => callback(100, 120, 280, 48),
        focus: () => {},
        scrollTo: () => {},
      }) : null,
    });
  }
  function config() { return account.settings.voice.providers[providerId]?.config; }

  it('keeps sharing defaults on this device and visual observation on the Account from the mounted Conversations settings', async ({ skip }) => {
    const { VoiceConversationsSettingsScreen } = await import('@/voice/settings/screens/VoiceConversationsSettingsScreen');
    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    const { registerVoiceVisualFeature } = await import('@/voice/visual/registerVoiceVisualFeature');
    const lookup = new AbortController();
    const optional = await registerVoiceVisualFeature({
      attemptId: 'visual-settings-availability', signal: lookup.signal, readAccountScope: () => account.scope,
    });
    lookup.abort();
    if (!optional.available) return skip();
    account.replaceVoice(voiceSettingsParse({ visual: { summonShare: 'front_window', observationMode: 'turn_snapshot' } }));
    const writesBeforeOpening = account.writes.length;
    const { getPersistenceStorage } = await import('@/sync/domains/state/persistenceStorage');
    const { LOCAL_SETTINGS_STORAGE_KEY } = await import('@/sync/domains/state/persistenceStorageKeys');
    const { saveLocalSettingsDelta } = await import('@/sync/domains/state/settingsPersistence');
    const { readVoiceVisualPreferences } = await import('@/voice/visual/readVoiceVisualPreferences');
    const device = getPersistenceStorage();
    const previous = device.getString(LOCAL_SETTINGS_STORAGE_KEY);
    const legacy = { voiceSummonShare: 'active_browser_tab', voiceDefaultAccess: 'use', voicePointOnScreenEnabled: true };
    const seeded = JSON.stringify({ ...JSON.parse(previous ?? '{}'), ...legacy });
    device.set(LOCAL_SETTINGS_STORAGE_KEY, seeded);
    disposals.push(() => {
      if (previous === undefined) device.delete(LOCAL_SETTINGS_STORAGE_KEY);
      else device.set(LOCAL_SETTINGS_STORAGE_KEY, previous);
    });
    const screen = await render(account.settings.voice,
      <InjectedAuthProvider credentials={account.credentials}><VoiceConversationsSettingsScreen /></InjectedAuthProvider>);
    await flushHookEffects();
    expect(screen.getTextContent()).toContain('When you summon Happier');
    expect(screen.getTextContent()).toContain('Window in front');
    expect(screen.getTextContent()).toContain('See only');
    expect(screen.getTextContent()).toContain('Automatic');
    expect(account.writes).toHaveLength(writesBeforeOpening);
    expect(account.persistedSettings.voice.visual.observationMode).toBe('turn_snapshot');
    expect(readVoiceVisualPreferences(account.scope)).toMatchObject({
      summonShare: 'front_window', defaultAccess: 'see', pointOnScreenEnabled: false,
    });
    expect(device.getString(LOCAL_SETTINGS_STORAGE_KEY)).toBe(seeded);

    await screen.pressByTestIdAsync('settings.voice.visual.summonShare');
    await flushHookEffects({ frames: 1 });
    await screen.pressByTestIdAsync('settings.voice.visual.summonShare:whole_display');
    // The row stays open and marks the saved choice.
    await waitForTestEvent(screen.subscribe, () => expect(screen.root.findAll(node => typeof node.type === 'string'
      && node.props.testID === 'settings.voice.visual.summonShare:whole_display'
      && (node.props['aria-checked'] ?? node.props.accessibilityState?.checked) === true)).toHaveLength(1));

    await screen.pressByTestIdAsync('settings.voice.visual.defaultAccess:use');
    await vi.waitFor(() => expect(readVoiceVisualPreferences(account.scope)).toMatchObject({
      summonShare: 'whole_display', defaultAccess: 'use',
    }));
    expect(device.getString(LOCAL_SETTINGS_STORAGE_KEY)).toBe(seeded);
    saveLocalSettingsDelta({ voiceHoldToTalkEnabled: !storage.getState().localSettings.voiceHoldToTalkEnabled });
    expect(JSON.parse(device.getString(LOCAL_SETTINGS_STORAGE_KEY)!)).toMatchObject(legacy);

    await screen.pressByTestIdAsync('settings.voice.visual.observationMode');
    await flushHookEffects({ frames: 1 });
    await screen.pressByTestIdAsync('settings.voice.visual.observationMode:live_watch');
    await waitForTestEvent(account.subscribe, () => expect(account.persistedSettings.voice.visual.observationMode).toBe('live_watch'));
    await screen.pressByTestIdAsync('settings.voice.visual.observationMode:auto');
    await waitForTestEvent(account.subscribe, () => expect(account.persistedSettings.voice.visual).toEqual({
      summonShare: 'front_window', defaultAccess: 'see', observationMode: 'auto',
    }));
    await screen.unmount();
  });
  const pictureDestination = 'Picture-capable voice';
  async function connectVoiceForSharing(seesPictures: boolean) {
    const { setVoiceSessionSnapshot, resetVoiceSessionStoreForTests } = await import('@/voice/session/voiceSessionStore');
    const { registerVoiceAdapters, resetVoiceAdapterRegistryForTests } = await import('@/voice/session/voiceAdapterRegistry');
    const { createLocalConversationVoiceAdapter } = await import('@/voice/adapters/localConversation/localConversationAdapter');
    const { VOICE_AGENT_GLOBAL_SESSION_ID: sessionId } = await import('@/voice/agent/voiceAgentGlobalSessionId');
    const local = createLocalConversationVoiceAdapter();
    const adapter = seesPictures ? { ...local, resolveVisualTurn: () => ({ nativeDestination: pictureDestination }) } : local;
    registerVoiceAdapters([adapter]);
    disposals.push(resetVoiceSessionStoreForTests, resetVoiceAdapterRegistryForTests);
    setVoiceSessionSnapshot({ adapterId: adapter.id, sessionId, status: 'connected', mode: 'idle', canStop: true },
      null, { accountScope: account.scope, conversationScope: null });
  }

  it('stages the Browser share at summon with one row per tab and asks before Voice may use it', async ({ skip }) => {
    const { VoiceSharingTrigger } = await import('@/components/voice/presence/VoiceBrowserControls');
    const { registerBrowserRuntimeControlAdapter } = await import('@/sync/domains/browser/actions/runtimeControlRegistry');
    const { applyBrowserControlEvent, createBrowserControlState } = await import('@/sync/domains/browser/control/reducer');
    const { buildBrowserAdapterCapabilities } = await import('@/sync/domains/browser/adapters/capabilities');
    const { getRegisteredVoiceVisualFeature, getVoiceSessionAttemptId } =
      await import('@/voice/session/voiceSessionStore');
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the mounted Home');
    account.replaceVoice(voiceSettingsParse({
      ...account.settings.voice, visual: { summonShare: 'active_browser_tab', defaultAccess: 'see' },
    }));
    const browserSessionId = 'browser-summon';
    const created = applyBrowserControlEvent(createBrowserControlState(), {
      kind: 'sessionCreated', eventId: 'session-created', browserSessionId, profileId: 'browser-profile', occurredAt: 1,
    });
    const state = applyBrowserControlEvent(created, {
      kind: 'viewOpened', eventId: 'view-opened', browserSessionId, viewId: 'browser-tab', occurredAt: 2,
      target: { kind: 'streamedBrowser', targetId: 'page', streamId: 'stream' },
      currentUrl: 'https://example.test/voice', platform: 'web',
      adapterKind: 'streamedBrowserSurface', engineKind: 'streamedSurface',
      adapterCapabilities: buildBrowserAdapterCapabilities({
        adapterKind: 'streamedBrowserSurface', supportedTargetKinds: ['streamedBrowser'], supportedRenderEngines: ['streamedSurface'],
      }),
    });
    disposals.push(registerBrowserRuntimeControlAdapter({
      browserSessionId, managedAutomationMachineId: 'machine',
      control: { accountLifetime: lifetime, readState: () => state, applyDispatchResult: () => {} },
    }));
    await connectVoiceForSharing(false);
    const feature = await getRegisteredVoiceVisualFeature();
    if (!feature?.available) return skip();
    const screen = await render(account.settings.voice, <VoiceSharingTrigger processor="Voice" canUseBrowserTools />);
    await flushHookEffects();
    const attemptId = getVoiceSessionAttemptId();
    if (!attemptId) throw new Error('Expected the mounted Voice attempt');
    const card = (name: string) => screen.findByTestId(`voice-show-happier-${name}`);
    // The card is already open: the preference asks for a tab.
    await vi.waitFor(() => expect(card('browser-tab')).toBeTruthy());
    expect(screen.getTextContent()).toContain('example.test/voice');
    for (const access of ['see', 'use'] as const) {
      if (access === 'use') {
        await screen.pressByTestIdAsync('voice-sharing-trigger');
        await vi.waitFor(() => expect(card('browser-tab')).toBeTruthy());
        await screen.pressByTestIdAsync('voice-show-happier-access:use');
      }
      await vi.waitFor(() => expect(card('share')!.props.disabled).toBeFalsy());
      // A Voice agent of local Voice gets no picture of the tab, so nothing promises one.
      expect(screen.getTextContent()).toContain(t('computerUse.picker.voiceShareTextOnly', { agent: 'Voice' }));
      expect(screen.getTextContent()).not.toContain(t('computerUse.picker.goesTo', { destination: 'Voice' }));
      const before = feature.readVoiceVisualSelection(attemptId);
      await screen.pressByTestIdAsync('voice-show-happier-share');
      if (access === 'use') {
        // Voice only looks unless the person says yes to more.
        await vi.waitFor(() => expect(screen.findHostByTestId('web-modal-confirm')).toBeTruthy());
        expect(screen.getTextContent()).toContain(t('voicePresence.allowControlTitle', { name: 'example.test/voice' }));
        expect(feature.readVoiceVisualSelection(attemptId)).toBe(before);
        await screen.pressByTestIdAsync('web-modal-confirm');
      }
      await vi.waitFor(() => expect(feature.readVoiceVisualSelection(attemptId)).toMatchObject({ access }));
      await vi.waitFor(() => expect(card('browser-tab')).toBeNull());
    }
    await screen.unmount();
  });

  it('proposes See only for a Machine that permits use and retains the confirmed Voice share across pane remounts', async ({ skip }) => {
    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    const { useMachineComputerVoiceShare } = await import('@/components/computer/useMachineComputerVoiceShare');
    const { publishComputerActionAnswer, publishComputerStreamReceipt } = await import('@/sync/domains/computer/computerControlClient');
    const { registerVoiceVisualFeature } = await import('@/voice/visual/registerVoiceVisualFeature');
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    if (!accountLifetime) throw new Error('Expected the mounted Home');
    const lifetime = new AbortController();
    disposals.push(() => lifetime.abort());
    const feature = await registerVoiceVisualFeature({
      attemptId: 'machine-share', signal: lifetime.signal, readAccountScope: () => account.scope,
    });
    if (!feature.available) return skip();
    const input = {
      feature,
      accountLifetime,
      scope: { machineId: 'machine', source: { kind: 'machine-person', personId: account.scope.accountId } },
      selection: {
        provider: 'cua', selectedTarget: { kind: 'display', displayId: 'display' }, sourceId: 'machine-source',
        access: 'use', consentGranted: true, approvalDisplay: { machineDisplayName: 'Machine', requiresTargetSelection: false },
      },
      execute: async () => ({ ok: false, errorCode: 'not_supported', error: 'Unused Machine transport' }),
    } satisfies Parameters<typeof useMachineComputerVoiceShare>[0];
    function MachineShare() {
      return useMachineComputerVoiceShare(input).controls;
    }
    const mountPane = () => render(account.settings.voice,
      <InjectedAuthProvider credentials={account.credentials}><MachineShare /></InjectedAuthProvider>);
    const screen = await mountPane();
    const confirmId = 'web-modal-confirm';
    const agent = t('settingsVoice.mode.local');
    await act(() => connectVoiceForSharing(false));
    await screen.pressByTestIdAsync('computer-voice-share');
    await vi.waitFor(() => expect(screen.findHostByTestId(confirmId)).toBeTruthy());
    expect(screen.getTextContent()).toContain(t('computerUse.picker.voiceShareTextOnly', { agent }));
    expect(screen.getTextContent()).not.toContain(t('computerUse.picker.voiceShareScreenshots', { agent }));
    await screen.pressByTestIdAsync('web-modal-cancel');
    await vi.waitFor(() => expect(screen.findHostByTestId(confirmId)).toBeFalsy());
    await act(() => connectVoiceForSharing(true));
    await screen.pressByTestIdAsync('computer-voice-share');
    await vi.waitFor(() => expect(screen.findHostByTestId(confirmId)).toBeTruthy());
    expect(screen.getTextContent()).toContain(t('computerUse.picker.voiceShareScreenshots', { agent: pictureDestination }));
    // Voice only looks unless the person turns this on.
    expect(screen.getTextContent()).toContain(t('computerUse.picker.voiceShareUse'));
    expect(feature.readComputerShare()).toBeNull();
    await screen.pressByTestIdAsync(confirmId);
    await vi.waitFor(() => expect(feature.readComputerShare()).toMatchObject({ access: 'see', sourceId: 'machine-source' }));
    const binding = feature.readComputerShare();
    await screen.unmount();
    expect(feature.readComputerShare()).toBe(binding);

    const split = await mountPane();
    try {
      expect(split.findByTestId('computer-voice-stop')).not.toBeNull();
      await split.pressByTestIdAsync('computer-voice-stop');
      expect(feature.readComputerShare()).toBeNull();

      await split.pressByTestIdAsync('computer-voice-share');
      await vi.waitFor(() => expect(split.findHostByTestId(confirmId)).toBeTruthy());
      await split.pressByTestIdAsync(confirmId);
      await vi.waitFor(() => expect(feature.readComputerShare()).not.toBeNull());
      await act(async () => publishComputerActionAnswer(
        { ...input.scope, serverId: account.scope.serverId }, 'computer.target.close', {
          status: 'dispatched', sourceId: 'machine-source', provider: 'cua', target: input.selection.selectedTarget,
          targetLabel: 'Display',
        },
      ));
      expect(feature.readComputerShare()).toBeNull();

      await split.pressByTestIdAsync('computer-voice-share');
      await vi.waitFor(() => expect(split.findHostByTestId(confirmId)).toBeTruthy());
      await split.pressByTestIdAsync(confirmId);
      await vi.waitFor(() => expect(feature.readComputerShare()).not.toBeNull());
      const sourceScope = { ...input.scope, serverId: account.scope.serverId };
      await act(async () => publishComputerStreamReceipt(sourceScope, 'machine-source', {
        terminal: true, reasonCode: 'machine_unreachable',
      }));
      expect(feature.readComputerShare()).not.toBeNull();
      await act(async () => publishComputerStreamReceipt(sourceScope, 'other-source', {
        terminal: true, reasonCode: 'target_not_found',
      }));
      expect(feature.readComputerShare()).not.toBeNull();
      await act(async () => publishComputerStreamReceipt(sourceScope, 'machine-source', {
        terminal: true, reasonCode: 'target_not_found',
      }));
      expect(feature.readComputerShare()).toBeNull();

      await split.pressByTestIdAsync('computer-voice-share');
      await vi.waitFor(() => expect(split.findHostByTestId(confirmId)).toBeTruthy());
      // The person lets Voice click and type for this share; the setting stays See only.
      await split.pressByTestIdAsync('web-modal-confirm-toggle');
      await split.pressByTestIdAsync(confirmId);
      await vi.waitFor(() => expect(feature.readComputerShare()).toMatchObject({ access: 'use', sourceId: 'machine-source' }));
      await act(async () => lifetime.abort());
      expect(feature.readComputerShare()).toBeNull();
      expect(split.findByTestId('computer-voice-stop')).toBeNull();
    } finally {
      await split.unmount();
    }
  });

  it('shows the configured signup offer, its disclosure and a plain link in ElevenLabs saved-key setup', async () => {
    const screen = await render();
    await vi.waitFor(() => expect(screen.findByTestId('connect-sheet:signup:disclosure')).toBeTruthy());
    expect(screen.findByTestId('connect-sheet:signup:plain')).toBeTruthy();
    await screen.unmount();
  });
  it('refuses a resource link before its OS effect when external-link Actions are disabled', async () => {
    const open = vi.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    const canOpen = vi.spyOn(Linking, 'canOpenURL').mockResolvedValue(true);
    try {
      account.replaceSettings(settingsParse({ ...account.settings,
        actionsSettingsV1: { v: 1, actions: { 'links.openExternal': { enabled: false } } },
      }));
      const screen = await render();
      const resource = screen.tree.findAll(node => node.props.title === t('settingsVoice.realtimeProviders.elevenLabs.openAccount')
        && typeof node.props.onPress === 'function')[0];
      expect(resource).toBeDefined();
      await act(async () => { resource!.props.onPress(); await flushHookEffects(); });
      expect(open).not.toHaveBeenCalled();
    } finally { open.mockRestore(); canOpen.mockRestore(); }
  });
  function configField(provider: unknown, key: string): unknown {
    if (!provider || typeof provider !== 'object' || !('config' in provider)) return undefined;
    const value = provider.config;
    return value && typeof value === 'object' && !Array.isArray(value) && key in value
      ? Reflect.get(value, key) : undefined;
  }
  function observeAdmissionMetadata() {
    const identity = deriveVoiceCredentialBindingIdentityV1({ pluginId: provider.entry.pluginId, contribution: provider.entry.declaration });
    if (!identity) throw new Error('Expected declared ElevenLabs credential identity');
    const host = getCurrentBundledConversationRuntimeHost();
    const lifetime = captureActiveServerAccountScopeLifetime();
    const registration = provider.registration;
    const read = () => {
      const state = storage.getState();
      const purpose = getConnectedAccountCatalogValue(account.scope, 'purposes');
      const reference = resolveAccountVoiceCredential(state.settings, contribution, identity.credentialSlotId, null);
      const saved = reference ? resolveSavedSecretReference(state.settingsScope, state.settings.secrets, reference.secretId) : null;
      let source: ReturnType<typeof resolveAccountVoiceCredentialSourceSelection> | null = null;
      try {
        source = resolveAccountVoiceCredentialSourceSelection({ settings: state.settings,
          connectedPurposes: purpose.status === 'ready' && !purpose.stale ? purpose.value : null,
          contribution, credentialSlotId: identity.credentialSlotId, purpose: identity.purpose, machineId: null });
      } catch { /* A diagnostic records indeterminate authority, never replaces its guard. */ }
      return { scope: state.settingsScope, version: state.settingsVersion,
        provider: state.settings.voiceSettingsV1.providers[providerId] ?? null,
        binding: state.settings.voiceSettingsV1.credentialBindings.find(candidate =>
          candidate.contribution.pluginId === contribution.pluginId && candidate.contribution.localId === contribution.localId
          && candidate.credentialSlotId === identity.credentialSlotId) ?? null,
        saved, secret: saved?.secret ?? null, source,
        purposeStatus: purpose.status, purposeStale: purpose.stale,
      };
    };
    let baseline: ReturnType<typeof read> | null = null;
    let signal: AbortSignal | null = null;
    const events: Array<Readonly<Record<string, string | number | boolean | null>>> = [];
    const capture = (phase: string, admittedSignal?: AbortSignal | null) => {
      const current = read();
      if (admittedSignal) {
        signal = admittedSignal;
        baseline ??= current;
      }
      const catalog = getSavedSecretCatalogSnapshot(account.scope);
      events.push({ phase, version: current.version, baselineVersion: baseline?.version ?? null,
        catalogStatus: catalog?.status ?? null, catalogStale: catalog?.stale ?? null,
        savedStatus: current.saved?.status ?? null, savedRevision: current.saved?.revision ?? null,
        savedRef: current.saved?.ref ?? null, sourceKind: current.source?.selection.kind ?? null,
        purposeStatus: current.purposeStatus, purposeStale: current.purposeStale,
        hostCurrent: getCurrentBundledConversationRuntimeHost() === host,
        accountLifetimeCurrent: lifetime?.isCurrent() ?? null,
        registrationCurrent: getExternalVoiceProviderRegistration(providerId) === registration,
        vendorSignalAborted: signal?.aborted ?? null,
        scopeSame: baseline ? areAccountSettingsScopesEqual(baseline.scope, current.scope) : null,
        providerSame: baseline ? areAccountSettingsJsonValuesEqual(baseline.provider, current.provider) : null,
        providerSchemaVersionSame: baseline ? baseline.provider?.schemaVersion === current.provider?.schemaVersion : null,
        providerBillingModeSame: baseline ? areAccountSettingsJsonValuesEqual(configField(baseline.provider, 'billingMode'), configField(current.provider, 'billingMode')) : null,
        providerAgentIdSame: baseline ? areAccountSettingsJsonValuesEqual(configField(baseline.provider, 'agentId'), configField(current.provider, 'agentId')) : null,
        providerTtsSame: baseline ? areAccountSettingsJsonValuesEqual(configField(baseline.provider, 'tts'), configField(current.provider, 'tts')) : null,
        bindingSame: baseline ? areAccountSettingsJsonValuesEqual(baseline.binding, current.binding) : null,
        savedReferenceSame: baseline ? areAccountSettingsJsonValuesEqual(baseline.saved, current.saved) : null,
        secretSame: baseline ? areAccountSettingsJsonValuesEqual(baseline.secret, current.secret) : null,
        sourceSame: baseline ? areAccountSettingsJsonValuesEqual(baseline.source, current.source) : null,
        settingsWrites: account.writes.length,
      });
    };
    const stop = subscribeSavedSecretCatalogSnapshots(() => capture('catalog-publication'));
    disposals.push(stop);
    capture('before-press');
    return { capture, describe: () => { capture('assertion'); return JSON.stringify({ events,
      homeRequests: account.request.mock.calls.map(([input, init]) => ({
        method: init?.method ?? 'GET', pathname: new URL(input instanceof Request ? input.url : String(input)).pathname,
      })),
    }); } };
  }
  async function requestAgentCreation(screen: Awaited<ReturnType<typeof render>>) {
    await screen.pressByTestIdAsync('voice-settings-action-create-agent');
    await waitForTestEvent(screen.subscribe, () => expect(screen.findHostByTestId('app-shell-confirmation-confirm')).not.toBeNull());
    await screen.pressByTestIdAsync('app-shell-confirmation-confirm');
  }

  it('keeps Create discoverable before the selected provider runtime has activated', async () => {
    removeExternalVoiceProviderRegistration(provider.registration.token);
    expect(getExternalVoiceProviderRegistration(providerId)).toBeNull();
    const screen = await render();
    expect(screen.findHostByTestId('voice-settings-action-create-agent')).not.toBeNull();
    await act(async () => provider.register());
    expect(screen.findHostByTestId('voice-settings-action-create-agent')).not.toBeNull();
  });

  it('finishes cold empty-agent setup through runtime-host activation and one confirmed creation', async () => {
    const { resolveVoiceSettingsRecoveryTarget } = await import('@/voice/settings/voiceSettingsRouteFocus');
    expect(resolveVoiceSettingsRecoveryTarget('open_provider_settings', providerId)).toEqual({
      pathname: '/settings/voice/conversations',
      params: { setting: 'voiceConversations.provider.happier.voice.elevenlabs/realtime-elevenlabs.action.create-agent' },
    });
    await saveCredential();
    expect(getExternalVoiceProviderRegistration(providerId)).toBeNull();
    const { VoiceConversationsSettingsScreen } = await import('@/voice/settings/screens/VoiceConversationsSettingsScreen');
    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    const { AppShellPluginUiProjectionProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
    const { VoiceSessionRuntimeHost } = await import('@/voice/session/VoiceSessionRuntimeHost');
    const { getVoiceSessionPresentedAttemptId } = await import('@/voice/session/voiceSessionStore');
    const { File } = await import('expo-file-system');
    new File('file:///voice-settings-cold.bundle').writeSync(packagedVoice.bytes);
    const { loadVitestModuleForNodeRequire, loadVitestPackageForNodeRequire } = await import('@/dev/vitestRnShim');
    const runtimeBridge = await loadVitestModuleForNodeRequire(new URL('../../session/VoiceSessionRuntime.tsx', import.meta.url),
      () => import('@/voice/session/VoiceSessionRuntime'));
    disposals.push(runtimeBridge.dispose);
    disposals.push(...await Promise.all(packagedVoice.hostPackages.map(loadVitestPackageForNodeRequire)));
    const { unloadAppShellProjectedClientExecutables } = await import('@/components/appShell/plugins/appShellClientExecutableActivation');
    disposals.push(unloadAppShellProjectedClientExecutables);
    const request = account.request.getMockImplementation()!;
    account.request.mockImplementation((input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.pathname.endsWith('/plugins/availability/materializations/read')) return Promise.resolve(Response.json({ availabilityCursor: 1, snapshots: packagedVoice.snapshots }));
      if (url.pathname.endsWith('/plugins/availability/intents/list')) return Promise.resolve(Response.json({ availabilityCursor: 1,
        pluginIds: [provider.entry.pluginId], intentReads: packagedVoice.intentReads, failedPluginIds: [] }));
      return request(input, init);
    });
    // The restored Account's HTTP fixture is Home-only. Production plugin HTTP
    // uses this same transport adapter, so add the vendor at that real boundary.
    const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    setRuntimeFetch((input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin === 'https://api.elevenlabs.io') return provider.fetch(input, init);
      return Promise.resolve(createServerAccountConnectionProbeHttpResponse(url.pathname) ?? account.request(input, init));
    });
    account.replaceVoice(voiceSettingsParse({ ...account.settings.voice, executionMachine: { kind: 'machine', machineId: 'voice-cold-machine' } }));
    await publishMachineInventoryForTest(account.scope, [createMachineFixture({ id: 'voice-cold-machine', active: true, activeAt: Date.now() })]);
    const { sync } = await import('@/sync/sync');
    await sync.refreshPluginAccountAvailability();
    const screen = await render(account.settings.voice,
      <InjectedAuthProvider credentials={account.credentials}><AppShellPluginUiProjectionProvider>
        <VoiceSessionRuntimeHost /><VoiceConversationsSettingsScreen />
      </AppShellPluginUiProjectionProvider></InjectedAuthProvider>);
    expect(getExternalVoiceProviderRegistration(providerId)).toBeNull();
    expect(getVoiceSessionPresentedAttemptId()).toBeNull();
    expect(config()).toMatchObject({ agentId: '' });
    await waitForTestEvent(screen.subscribe, () => screen.tree.findAll(node => typeof node.props.testID === 'string'
      && node.props.testID.startsWith('settings.voice.conversations.pipeline') && node.props.testID.endsWith('.recover')
      && typeof node.props.onPress === 'function')[0], control => Boolean(control));
    const recovery = screen.tree.findAll(node => typeof node.props.testID === 'string'
      && node.props.testID.startsWith('settings.voice.conversations.pipeline') && node.props.testID.endsWith('.recover')
      && typeof node.props.onPress === 'function')[0];
    await act(async () => { recovery!.props.onPress(); });
    await flushHookEffects();
    expect(provider.fetch.mock.calls.filter(([input, init]) => matchesVendorRequest(input, init, 'POST', '/v1/convai/agents/create'))).toHaveLength(0);
    const { getVoiceProviderSettingsRuntimeDemand, subscribeVoiceProviderSettingsRuntimeDemand } = await import('@/voice/session/voiceProviderRuntimeDemand');
    await waitForTestEvent(subscribeVoiceProviderSettingsRuntimeDemand, getVoiceProviderSettingsRuntimeDemand,
      demand => demand.has(providerId));
    await waitForTestEvent(subscribeExternalVoiceProviderRegistrations, () => getExternalVoiceProviderRegistration(providerId),
      registration => Boolean(registration?.settingsActions));
    await waitForTestEvent(screen.subscribe, () => expect(screen.findHostByTestId('app-shell-confirmation-confirm')).not.toBeNull());
    expect(getExternalVoiceProviderRegistration(providerId)?.settingsActions).toBeDefined();
    expect(getVoiceSessionPresentedAttemptId()).toBeNull();
    expect(provider.fetch.mock.calls.filter(([input, init]) => matchesVendorRequest(input, init, 'POST', '/v1/convai/agents/create'))).toHaveLength(0);
    await screen.pressByTestIdAsync('app-shell-confirmation-confirm');
    await waitForTestEvent(account.subscribe, () => configField(account.persistedSettings.voice.providers[providerId], 'agentId'),
      value => value === 'agent_created');
    await waitForTestEvent(storage.subscribe, () => configField(account.settings.voice.providers[providerId], 'agentId'),
      value => value === 'agent_created');
    expect(account.persistedSettings.voice.providers[providerId]?.config).toMatchObject({ agentId: 'agent_created' });
    expect(provider.fetch.mock.calls.filter(([input, init]) => matchesVendorRequest(input, init, 'POST', '/v1/convai/agents/create'))).toHaveLength(1);
    expect(createDefaultVoiceProviderRegistry().get(providerId)?.projectSettings?.(account.settings.voice.providers[providerId] ?? null)).toMatchObject({ status: 'ready' });
  });

  it('places credentials and provisioning, output voice, and greeting in their contributed groups', async () => {
    const screen = await render();
    const groups = screen.tree.findAllByType(GroupComponent);
    const accountGroup = groups.find((group) => group.findAllByType(CredentialComponent).length > 0);
    const voiceGroup = groups.find((group) => group.findAllByProps({ testID: 'voice-realtime-field-tts-voiceId' }).length > 0);
    const isGreeting = (node: { props: Record<string, unknown> }) => node.props.testIDPrefix === 'settings.voice.greeting' && Array.isArray(node.props.options);
    const conversationGroup = groups.find((group) => group.findAll(isGreeting).length > 0);
    expect(accountGroup?.findAllByType(CredentialComponent)).toHaveLength(1);
    expect(accountGroup?.findAllByProps({ testID: 'voice-settings-action-create-agent' }).length).toBeGreaterThan(0);
    expect(voiceGroup?.findAllByType(CredentialComponent)).toHaveLength(0);
    expect(conversationGroup?.findAll(isGreeting).length).toBeGreaterThan(0);
    expect(accountGroup?.findAll(isGreeting)).toHaveLength(0);
  });

  it('titles a first-party service section in words, the same way its fields are resolved', async () => {
    const base = createDefaultVoiceProviderRegistry().get(openAiProviderId);
    if (base?.kind !== 'voice.conversation-provider.v1') throw new Error('OpenAI conversation entry missing');
    const screen = await render(voiceSettingsParse({ providerId: openAiProviderId }));
    const titles = screen.tree.findAllByType(GroupComponent).map((group) => group.props.title);
    expect(titles).toContain(tLoose('settingsVoice.realtimeProviders.setup.title'));
    expect(titles).not.toContain('settingsVoice.realtimeProviders.setup.title');
  });
  it('routes an unresolved multi-source conversation SavedSecret edit through the atomic source owner', async () => {
    const screen = await render(voiceSettingsParse({ providerId: openAiProviderId }));
    expect(screen.tree.findByType(CredentialComponent).props).toMatchObject({ credentialSlotId: 'api_key', credentialSourcePurpose: 'voice.client-auth' });
  });
  it('renders no realtime-provider error panel when the selected provider is off or local', async () => {
    for (const selected of [null, 'local_conversation']) {
      const screen = await render(voiceSettingsParse({ providerId: selected }));
      expect(screen.tree.findAllByType(GroupComponent)).toHaveLength(0);
    }
  });
  it('allows opening the voice dropdown even when API key is not set', async () => {
    const screen = await render();
    const dropdown = screen.tree.findAllByType(DropdownMenu).find((node) => node.props.testID === 'voice-realtime-field-tts-voiceId');
    expect(dropdown?.props.itemTrigger.detailFormatter?.(null)).toBe(tLoose('settingsVoice.realtimeProviders.catalog.credentialRequired'));
    const triggers = dropdown?.findAll(node => typeof node.type === 'string'
      && node.props.accessibilityState?.expanded === false && typeof node.props.onPress === 'function');
    expect(triggers).toHaveLength(1);
    await act(async () => triggers![0].props.onPress());
    await flushHookEffects({ cycles: 1, turns: 6, frames: 1 });
    await waitForTestEvent(screen.subscribe, () => expect(screen.tree.findAllByType(DropdownMenu).find((node) => node.props.testID === 'voice-realtime-field-tts-voiceId')?.props.open).toBe(true));
    await waitForTestEvent(screen.subscribe, () => expect(screen.tree.findAllByType(OverlayPortalHost).some(host =>
      host.findAll(node => typeof node.type === 'string' && node.props.testID === 'dropdown-option-__status__').length > 0,
    )).toBe(true));
    expect(provider.fetch.mock.calls.some(([input, init]) => matchesVendorRequest(input, init, 'GET', '/v2/voices'))).toBe(false);
  });
  it('keeps credential deletion in the canonical credential item instead of rendering a competing disconnect action', async () => {
    await saveCredential();
    const screen = await render();
    expect(screen.tree.findAllByProps({ title: tLoose('settingsVoice.realtimeProviders.disconnect.title') })).toHaveLength(0);
    expect(screen.tree.findAllByType(CredentialComponent)).toHaveLength(1);
  });
  it('saves an own client key as an Account SavedSecret without asking', async () => {
    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    const screen = await render(account.settings.voice,
      <InjectedAuthProvider credentials={account.credentials}>
        <BundledConversationSettingsSection voice={account.settings.voice} />
      </InjectedAuthProvider>);
    const credential = screen.tree.findByType(CredentialComponent);
    expect(credential.props).toMatchObject({ credentialSlotId: 'api_key', credentialSourcePurpose: 'voice.client-auth.elevenlabs' });
    expect(credential.props).not.toHaveProperty('machineId');
    expect(credential.props).not.toHaveProperty('operations');
    const enterNew = async () => {
      const control = credential.findAll(node => node.props.title === tLoose('settingsVoice.byo.apiKeyTitle')
        && typeof node.props.onPress === 'function')[0];
      if (!control) throw new Error('Expected the ElevenLabs credential control');
      await act(async () => control.props.onPress());
      await waitForTestEvent(screen.subscribe, () => expect(screen.findByTestId('saved-secret-create-value')).not.toBeNull());
      act(() => screen.changeTextByTestId('saved-secret-create-value', 'test-only-entered-key'));
    };
    const boundReference = () => resolveAccountVoiceCredential(account.persistedSettings, contribution, 'api_key', null)?.secretId;
    nativeAlert.mockClear();
    await enterNew();
    await screen.pressByTestIdAsync('saved-secret-create-submit');
    await waitForTestEvent(account.subscribe, boundReference, reference => Boolean(reference));
    expect(nativeAlert).not.toHaveBeenCalled();
    expect(account.resources).toHaveLength(1);
    expect(account.persistedSettings.secrets).toHaveLength(0);
    const resource = account.resources[0]!;
    if (!('resourceId' in resource)) throw new Error('Expected a SavedSecret resource');
    expect(boundReference()).toBe(resource.entry.ref);
    expect(resource).toMatchObject({ encryptionMode: 'plain', entry: { relationship: 'owner' } });
    const content = openSavedSecretResourceStoredContentV1({ mode: 'plain',
      resourceId: resource.resourceId, storedContent: resource.storedContent });
    expect(content && 'value' in content ? content.value : undefined).toBe('test-only-entered-key');
    expect(account.settings.voice.providers[providerId]?.config).not.toHaveProperty('apiKey');
    expect(account.persistedSettings.voice.providers[providerId]?.config).not.toHaveProperty('apiKey');
  });
  it.each([false, true])('keeps the rendered Greeting under declared Action admission (disabled=%s)', async (disabled) => {
    if (disabled) account.replaceSettings(settingsParse({ ...account.settings, actionsSettingsV1: {
      v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui'] } },
    } }));
    const screen = await render();
    const greeting = screen.tree.findAll((node) => node.props.testIDPrefix === 'settings.voice.greeting' && Array.isArray(node.props.options))[0];
    expect(greeting).toBeTruthy();
    act(() => account.replaceVoice({ ...account.settings.voice, assistantLanguage: 'fr' }));
    await act(async () => greeting?.props.onChange('on_first_turn'));
    if (disabled) {
      expect(resolveVoiceWelcomeSelection(account.settings.voice.welcome)).toBe('off');
      expect(account.writes).toEqual([]);
    } else {
      await waitForTestEvent(account.subscribe, () => resolveVoiceWelcomeSelection(account.persistedSettings.voice.welcome), value => value === 'on_first_turn');
      expect(resolveVoiceWelcomeSelection(account.persistedSettings.voice.welcome)).toBe('on_first_turn');
      expect(account.persistedSettings.voice.assistantLanguage).toBe('fr');
    }
  });
  it('reports a bounded provisioning failure stage without persisting an unverified agent id', async () => {
    await saveCredential();
    const originalFetch = provider.fetch.getMockImplementation()!;
    provider.fetch.mockImplementation(async (input, init) => matchesVendorRequest(input, init, 'POST', '/v1/convai/tools')
      ? provider.response({ providerPrivateValue: 'must-not-reach-alert' }, 400) : originalFetch(input, init));
    const screen = await render();
    await requestAgentCreation(screen);
    await waitForAlert(t('common.error'));
    expect(nativeAlert.mock.calls.at(-1)?.[0]).toBe(t('common.error'));
    expect(nativeAlert.mock.calls.at(-1)?.[1]).toContain('voice.settings.create_tool');
    expect(nativeAlert.mock.calls.at(-1)?.[1]).toContain('400');
    expect(config()).toMatchObject({ agentId: '' });
    expect(account.writes).toHaveLength(0);
    expect(JSON.stringify(nativeAlert.mock.calls)).not.toContain('must-not-reach-alert');
    expect(screen.findHostByTestId('voice-settings-action-create-agent')?.props.disabled).toBe(true);
    await act(async () => nativeAlert.mock.calls.at(-1)?.[2]?.[0]?.onPress?.());
    await waitForTestEvent(screen.subscribe, () => screen.findHostByTestId('voice-settings-action-create-agent')?.props.disabled,
      disabled => disabled === false);
    expect(screen.findHostByTestId('voice-settings-action-create-agent')?.props.disabled).toBe(false);
  });
  it('keeps client-executed autoprovision independent of daemon selection changes', async () => {
    await saveCredential();
    const metadata = observeAdmissionMetadata();
    const existing = createDeferred<Response>();
    const requested = createDeferred<void>();
    const originalFetch = provider.fetch.getMockImplementation()!;
    provider.fetch.mockImplementation(async (input, init) => {
      metadata.capture('vendor:' + (init?.method ?? 'GET') + ':' + new URL(input instanceof Request ? input.url : String(input)).pathname, init?.signal);
      if (matchesVendorRequest(input, init, 'GET', '/v1/convai/agents')) {
        requested.resolve();
        return existing.promise;
      }
      return originalFetch(input, init);
    });
    const screen = await render();
    await requestAgentCreation(screen);
    await requested.promise;
    expect(provider.fetch.mock.calls.some(([input, init]) => matchesVendorRequest(input, init, 'GET', '/v1/convai/agents'))).toBe(true);
    const next = voiceSettingsParse({ ...account.settings.voice, executionMachine: { kind: 'machine', machineId: 'machine-b' } });
    const version = storage.getState().settingsVersion;
    if (version === null) throw new Error('Expected hydrated Account Settings revision');
    account.replaceSettings(settingsParse({ ...account.settings,
      ...normalizeVoiceSettingsLocalDelta({ voice: next }, account.settings) }), { version: version + 1 });
    metadata.capture('daemon-selection-published');
    await screen.update(<BundledConversationSettingsSection voice={next} />);
    await act(async () => { metadata.capture('agents-response-resolved'); existing.resolve(provider.response({ agents: [], has_more: false, next_cursor: null })); });
    await waitForTestEvent(account.subscribe, () => account.persistedSettings.voice.providers[providerId]?.config,
      value => configField({ config: value }, 'agentId') === 'agent_created');
    await waitForTestEvent(storage.subscribe, config, value => configField({ config: value }, 'agentId') === 'agent_created');
    expect(config(), metadata.describe()).toMatchObject({ agentId: 'agent_created' });
    expect(account.persistedSettings.voice.providers[providerId]?.config).toMatchObject({ agentId: 'agent_created' });
  });
  it('aborts a deferred autoprovision when its provider target retires without publishing stale work', async () => {
    await saveCredential();
    const existing = createDeferred<Response>();
    const requested = createDeferred<void>();
    let signal: AbortSignal | undefined;
    const originalFetch = provider.fetch.getMockImplementation()!;
    provider.fetch.mockImplementation(async (input, init) => {
      if (!matchesVendorRequest(input, init, 'GET', '/v1/convai/agents')) return originalFetch(input, init);
      signal = init?.signal ?? undefined;
      requested.resolve();
      return existing.promise;
    });
    const screen = await render();
    await requestAgentCreation(screen);
    await requested.promise;
    expect(signal).toBeDefined();
    const next = voiceSettingsParse({ ...account.settings.voice, providerId: null });
    account.replaceVoice(next);
    await screen.update(<BundledConversationSettingsSection voice={next} />);
    expect(signal?.aborted).toBe(true);
    await act(async () => existing.resolve(provider.response({ agents: [], has_more: false, next_cursor: null })));
    expect(provider.fetch.mock.calls.some(([input, init]) => matchesVendorRequest(input, init, 'POST', '/v1/convai/agents/create'))).toBe(false);
    expect(account.writes).toHaveLength(0);
  });
  it('does not let a stale legacy-secret scrub overwrite newer canonical provider settings', async () => {
    const legacy = voiceSettingsParse({ providerId, providers: { [providerId]: { schemaVersion: 1, config: {
      billingMode: 'byo', byo: { agentId: 'agent-1', apiKey: { _isSecretValue: true, value: 'legacy-key' } },
      tts: ELEVENLABS_VOICE_PROVIDER_DEFAULT_SETTINGS.tts,
    } } } });
    const screen = await render(legacy);
    const latest = voiceWith({ agentId: 'agent-new' });
    account.replaceVoice(latest);
    await screen.update(<BundledConversationSettingsSection voice={latest} />);
    expect(account.writes).toHaveLength(0);
    expect(config()).toMatchObject({ agentId: 'agent-new' });
  });
  it('preserves a changed provider config and reports an unconfirmed result instead of applying a stale action patch', async () => {
    await saveCredential();
    const metadata = observeAdmissionMetadata();
    const created = createDeferred<Response>();
    const requested = createDeferred<void>();
    const originalFetch = provider.fetch.getMockImplementation()!;
    provider.fetch.mockImplementation(async (input, init) => {
      metadata.capture('vendor:' + (init?.method ?? 'GET') + ':' + new URL(input instanceof Request ? input.url : String(input)).pathname, init?.signal);
      if (!matchesVendorRequest(input, init, 'POST', '/v1/convai/agents/create')) return originalFetch(input, init);
      await originalFetch(input, init);
      requested.resolve();
      return created.promise;
    });
    const screen = await render();
    await requestAgentCreation(screen);
    await requested.promise;
    expect(provider.fetch.mock.calls.some(([input, init]) => matchesVendorRequest(input, init, 'POST', '/v1/convai/agents/create')), metadata.describe()).toBe(true);
    const next = voiceSettingsParse({ ...account.settings.voice,
      providers: voiceWith({ tts: { ...ELEVENLABS_VOICE_PROVIDER_DEFAULT_SETTINGS.tts, voiceId: 'voice-new' } }).providers });
    const version = storage.getState().settingsVersion;
    if (version === null) throw new Error('Expected hydrated Account Settings revision');
    account.replaceSettings(settingsParse({ ...account.settings,
      ...normalizeVoiceSettingsLocalDelta({ voice: next }, account.settings) }), { version: version + 1 });
    metadata.capture('same-provider-config-published');
    await act(async () => { metadata.capture('agent-response-resolved'); created.resolve(provider.response({ agent_id: 'agent-new' })); });
    await waitForAlert(t('common.error'));
    expect(nativeAlert.mock.calls.at(-1)?.slice(0, 2), metadata.describe()).toEqual([
      t('common.error'), t('settingsProviders.errors.mutationOutcomeUnknownDescription'),
    ]);
    expect(config()).toMatchObject({ agentId: '', tts: { voiceId: 'voice-new' } });
    expect(account.writes).toHaveLength(0);
    expect(account.persistedSettings.voice.providers[providerId]?.config).toMatchObject({ agentId: '', tts: { voiceId: 'voice-new' } });
  });
  it('fails closed instead of treating secret-shaped canonical data as a legacy import source', async () => {
    const voice = voiceSettingsParse({ providerId, providers: { [providerId]: { schemaVersion: 2, config: {
      billingMode: 'byo', byo: { agentId: 'agent-1', apiKey: { _isSecretValue: true, value: 'must-not-import' } },
    } } } });
    const screen = await render(voice);
    expect(screen.tree.findAllByType(CredentialComponent)).toHaveLength(0);
    expect(screen.tree.findAllByProps({ title: tLoose('settingsVoice.realtimeProviders.unavailable.rowTitle') }).length).toBeGreaterThan(0);
    expect(account.settings.secrets).toHaveLength(0);
    expect(account.writes).toHaveLength(0);
  });
});
