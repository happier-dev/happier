import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { renderScreen } from '@/dev/testkit';
import { ModalProvider } from '@/modal';
import { WebAlertModal } from '@/modal/components/WebAlertModal';
import { settingsParse } from '@/sync/domains/settings/settings';
import { readLocalConversationVoiceSettings, voiceSettingsDefaults, writeLocalConversationVoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { createVoiceSettingsAccountTestHarness } from '@/voice/settings/panels/voiceSettingsAccountTestHarness';
import { VoicePrivacySettingsScreen } from './VoicePrivacySettingsScreen';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('@/utils/web/reactDomCjs', () => ({ requireReactDOM: () => ({ createPortal: (children: React.ReactNode) => children }) }));

it('withdraws a pending Forget confirmation when another Home opens', async () => {
  const local = readLocalConversationVoiceSettings(voiceSettingsDefaults);
  const homeA = await createVoiceSettingsAccountTestHarness(settingsParse({ voice: writeLocalConversationVoiceSettings(voiceSettingsDefaults, {
    ...local, agent: { ...local.agent, transcript: { persistenceMode: 'persistent' } },
  }) }), { accountId: 'remembering-account' });
  let homeB: typeof homeA | undefined;
  const screen = await renderScreen(<InjectedAuthProvider credentials={homeA.credentials}>
    <ModalProvider><VoicePrivacySettingsScreen /></ModalProvider>
  </InjectedAuthProvider>);
  const remember = () => screen.findByTestId('settings.voice.memory.remember')?.props.value;
  const confirmationIsVisible = () => screen.findAllByType(WebAlertModal).some(dialog => dialog.props.visible !== false);
  try {
    expect(remember()).toBe(true);
    await act(async () => { screen.pressByTestId('settings.voice.memory.forget'); });
    await vi.waitFor(() => expect(confirmationIsVisible()).toBe(true));
    await act(async () => {
      homeB = await createVoiceSettingsAccountTestHarness(settingsParse({ voice: writeLocalConversationVoiceSettings(voiceSettingsDefaults, {
        ...local, agent: { ...local.agent, transcript: { persistenceMode: 'ephemeral' } },
      }) }), { accountId: 'ephemeral-account', serverUrl: 'https://other-voice-memory.test' });
    });
    await vi.waitFor(() => {
      expect(remember()).toBe(false);
      expect(confirmationIsVisible()).toBe(false);
    });
    expect(homeA.writes).toHaveLength(0);
    expect(homeB?.writes).toHaveLength(0);
  } finally {
    await screen.unmount();
    await homeB?.dispose();
    await homeA.dispose();
  }
});
