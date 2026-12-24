import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { ModalProvider } from '@/modal/ModalProvider';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createVoiceSettingsAccountTestHarness } from '@/voice/settings/panels/voiceSettingsAccountTestHarness';
import * as metadataEngine from '@/sync/engine/settings/connectedMetadataCatalogEngine';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { storage } from '@/sync/domains/state/storageStore';

vi.mock('socket.io-client', async (importOriginal) => (
  await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();

vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock().module;
});
vi.mock('expo-router/build/react-navigation/native/index', async (importOriginal) => {
  const actual = await importOriginal<typeof import('expo-router/build/react-navigation/native/index')>();
  return {
    ...actual,
    useNavigation: () => ({
      setOptions: vi.fn(),
      addListener: () => () => {},
      isFocused: () => true,
      canGoBack: () => false,
      goBack: vi.fn(),
    }),
    useIsFocused: () => true,
    usePreventRemove: vi.fn(),
  };
});
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
  Platform: { OS: 'ios', select: (values: Record<string, unknown>) => values.ios ?? values.native ?? values.default },
  useWindowDimensions: () => ({ width: 1024, height: 768, scale: 1, fontScale: 1 }),
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
  splitStreamingRevealTextParts: () => [],
}));

describe('W19 useConnectedMetadataCatalog Providers & Connected Accounts demand gating', () => {
  afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
  });

  it('reads no account labels for a provider connection that shows no account', async () => {
    const accountHarness = await createVoiceSettingsAccountTestHarness(settingsDefaults);
    onTestFinished(accountHarness.dispose);
    const observeSpy = vi.spyOn(metadataEngine, 'observeConnectedMetadataCatalog').mockImplementation(() => () => {});
    const { ProviderConnectionDetailScreen } = await import('@/components/settings/providers/ProviderConnectionDetailScreen');

    await act(async () => {
      storage.setState((state) => ({
        profile: AccountProfileSchema.parse({
          ...state.profile,
          connectedAccountsV4: [],
          connectedAccountGroupsV4: [],
          connectedServicesV2: [],
        }),
      }));
    });

    const screen = await renderScreen(
      <InjectedAuthProvider credentials={accountHarness.credentials}>
        <ModalProvider>
          <ProviderConnectionDetailScreen connectionId="pc_empty_test" />
        </ModalProvider>
      </InjectedAuthProvider>,
    );
    await flushHookEffects();
    expect(observeSpy).toHaveBeenCalledTimes(0);

    await act(async () => {
      storage.setState((state) => ({
        profile: AccountProfileSchema.parse({
          ...state.profile,
          connectedAccountsV4: [{
            ref: { service: { pluginId: 'happier.openai', localId: 'openai-codex' }, accountId: 'work' },
            status: 'connected',
            authenticationModeId: 'oauth',
            revisionSemantics: 'revisioned',
            credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
            configurationReady: true,
            configurationRevision: null,
            scopes: [],
          }],
        }),
      }));
    });
    await flushHookEffects();
    // This connection has no account purpose, so another connected account is no reason to read.
    // ProviderConnectionDetailScreen.test.tsx covers the gateway that names its account.
    expect(observeSpy).toHaveBeenCalledTimes(0);
    await screen.unmount();
  });

  it('gates ConnectedAccountServiceView so empty connected entities issue 0 observations and non-empty observes once', async () => {
    const accountHarness = await createVoiceSettingsAccountTestHarness(settingsDefaults);
    onTestFinished(accountHarness.dispose);
    const observeSpy = vi.spyOn(metadataEngine, 'observeConnectedMetadataCatalog').mockImplementation(() => () => {});
    const { ConnectedAccountServiceView } = await import('@/components/settings/connectedServices/account/ConnectedAccountServiceView');

    await act(async () => {
      storage.setState((state) => ({
        profile: AccountProfileSchema.parse({
          ...state.profile,
          connectedAccountsV4: [],
          connectedAccountGroupsV4: [],
          connectedServicesV2: [],
        }),
      }));
    });

    const screen = await renderScreen(
      <InjectedAuthProvider credentials={accountHarness.credentials}>
        <ModalProvider>
          <ConnectedAccountServiceView />
        </ModalProvider>
      </InjectedAuthProvider>,
    );
    await flushHookEffects();
    expect(observeSpy).toHaveBeenCalledTimes(0);

    await act(async () => {
      storage.setState((state) => ({
        profile: AccountProfileSchema.parse({
          ...state.profile,
          connectedAccountsV4: [{
            ref: { service: { pluginId: 'happier.openai', localId: 'openai-codex' }, accountId: 'work' },
            status: 'connected',
            authenticationModeId: 'oauth',
            revisionSemantics: 'revisioned',
            credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
            configurationReady: true,
            configurationRevision: null,
            scopes: [],
          }],
        }),
      }));
    });
    await flushHookEffects();
    expect(observeSpy).toHaveBeenCalledTimes(1);
    await screen.unmount();
  });
});
