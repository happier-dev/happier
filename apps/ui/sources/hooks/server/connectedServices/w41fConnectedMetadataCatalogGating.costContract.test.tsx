import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import type { QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { ModalProvider } from '@/modal/ModalProvider';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createVoiceSettingsAccountTestHarness } from '@/voice/settings/panels/voiceSettingsAccountTestHarness';
import * as metadataEngine from '@/sync/engine/settings/connectedMetadataCatalogEngine';
import { useConnectedAccountTargetLabel } from '@/components/settings/connectedServices/account/useConnectedAccountTargetLabel';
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
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
  Platform: { OS: 'ios', select: (values: Record<string, unknown>) => values.ios ?? values.native ?? values.default },
  useWindowDimensions: () => ({ width: 1024, height: 768, scale: 1, fontScale: 1 }),
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

describe('W41-F useConnectedMetadataCatalog empty-entity caller gating cost contract', () => {
  afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
  });

  it('gates useConnectedAccountTargetLabel so null account issues 0 observations and non-null account observes', async () => {
    const accountHarness = await createVoiceSettingsAccountTestHarness(settingsDefaults);
    onTestFinished(accountHarness.dispose);
    const observeSpy = vi.spyOn(metadataEngine, 'observeConnectedMetadataCatalog').mockImplementation(() => () => {});
    let targetAccount: QualifiedConnectedAccountProfileV4 | null = null;
    const hook = await renderHook(() => useConnectedAccountTargetLabel(targetAccount));
    await flushHookEffects();
    expect(hook.getCurrent()).toBeNull();
    expect(observeSpy).toHaveBeenCalledTimes(0);

    targetAccount = {
      ref: { service: { pluginId: 'example.svc', localId: 'acct' }, accountId: 'a1' },
      displayName: 'Work',
      status: 'connected',
      authenticationModeId: 'oauth',
      revisionSemantics: 'revisioned',
      credentialRevision: 'rev-1',
      configurationReady: true,
      configurationRevision: null,
      scopes: [],
    };
    await act(async () => { await hook.rerender(); });
    await flushHookEffects();
    expect(observeSpy).toHaveBeenCalledTimes(1);
    await hook.unmount();
  });

  it('gates VoiceGlobalConnectedServicesBindingField so empty Account legacy profiles issue 0 connected-metadata observations', async () => {
    const accountHarness = await createVoiceSettingsAccountTestHarness(settingsDefaults);
    onTestFinished(accountHarness.dispose);
    const observeSpy = vi.spyOn(metadataEngine, 'observeConnectedMetadataCatalog').mockImplementation(() => () => {});
    const { VoiceGlobalConnectedServicesBindingField } = await import('@/voice/settings/panels/realtime/VoiceGlobalConnectedServicesBindingField');

    await act(async () => {
      storage.setState(state => ({
        profile: AccountProfileSchema.parse({ ...state.profile, connectedServicesV2: [] }),
      }));
    });
    const screen = await renderScreen(
      <InjectedAuthProvider credentials={accountHarness.credentials}>
        <ModalProvider>
          <VoiceGlobalConnectedServicesBindingField
            agentId="codex"
            serviceIds={['openai-codex']}
            title="Codex account"
            subtitle="Account used for global Codex Voice"
            value={null}
            onChange={vi.fn()}
          />
        </ModalProvider>
      </InjectedAuthProvider>,
    );
    await flushHookEffects();
    expect(observeSpy).toHaveBeenCalledTimes(0);

    await act(async () => {
      storage.setState(state => ({
        profile: AccountProfileSchema.parse({
          ...state.profile,
          connectedServicesV2: [{
            serviceId: 'openai-codex',
            profiles: [{ profileId: 'work', status: 'connected', kind: 'oauth' }],
          }],
        }),
      }));
    });
    await flushHookEffects();
    expect(observeSpy).toHaveBeenCalledTimes(1);
    await screen.unmount();
  });
});
