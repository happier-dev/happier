import 'fake-indexeddb/auto';
import * as React from 'react';
import { Text } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyVoiceConversationsMode,
  resolveVoiceConversationsMode,
} from '@happier-dev/protocol/voice/settings/providerSelection';

import { renderScreen, standardCleanup, waitForTestEvent } from '@/dev/testkit';
import { settingsParse } from '@/sync/domains/settings/settings';
import {
  voiceSettingsDefaults,
  type VoiceSettings,
} from '@/sync/domains/settings/voiceSettings';
import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';
import { hostedVoiceProcessingNotice } from '@/voice/settings/confirmHostedVoiceDisclosure';
import { HappierVoicePersonaField, VoiceConversationModeChoices } from './VoiceConversationModeChoices';
import { createVoiceSettingsAccountTestHarness } from './voiceSettingsAccountTestHarness';

const player = vi.hoisted(() => ({ play: vi.fn(), remove: vi.fn() }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('socket.io-client', async (original) =>
  (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
vi.mock('@/components/ui/popover', async (original) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(original));
// Expo Audio owns playback on the device. Keep the picker and its preview lifecycle real.
vi.mock('expo-audio', () => ({
  AudioModule: { setAudioModeAsync: async () => {} },
  createAudioPlayer: vi.fn(() => ({
    ...player,
    addListener: () => ({ remove: () => {} }),
  })),
}));

afterEach(standardCleanup);

const { installDisconnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
installDisconnectedServerSocketBoundary();

const registry = createDefaultVoiceProviderRegistry();

function localVoice(): VoiceSettings {
  const voice = applyVoiceConversationsMode(
    voiceSettingsDefaults,
    registry,
    'local',
  );
  if (!voice) throw new Error('expected a local Voice selection');
  return voice;
}

function render(voice: VoiceSettings, onSelectVoice = vi.fn()) {
  return renderScreen(
    <VoiceConversationModeChoices
      voice={voice}
      registry={registry}
      onSelectVoice={onSelectVoice}
      hostedDetail={<Text testID="detail.hosted">hosted</Text>}
      localDetail={<Text testID="detail.local">local</Text>}
      externalDetail={<Text testID="detail.external">external</Text>}
      externalServiceTitles={[]}
    />,
  );
}

describe('VoiceConversationModeChoices', () => {
  it('shows the three modes and Off, with the chosen mode opening only its own settings', async () => {
    const screen = await render(localVoice());
    for (const id of ['hosted', 'local', 'external', 'off']) {
      expect(screen.findByTestId(`settings.voice.mode.${id}`)).toBeTruthy();
    }
    expect(screen.findByTestId('detail.local')).toBeTruthy();
    expect(screen.findByTestId('detail.hosted')).toBeNull();
    expect(screen.findByTestId('detail.external')).toBeNull();
    expect(screen.findByTestId('settings.voice.mode.processing')).toBeNull();
    await screen.unmount();
  });

  it('switches mode through the protocol mode owner, keeping each mode its own setup', async () => {
    const onSelectVoice = vi.fn();
    const voice = localVoice();
    const screen = await render(voice, onSelectVoice);
    await screen.pressByTestIdAsync('settings.voice.mode.hosted');
    const next = onSelectVoice.mock.lastCall?.[0] as VoiceSettings | undefined;
    expect(next && resolveVoiceConversationsMode(next, registry)).toBe(
      'hosted',
    );
    expect(next).toEqual(
      applyVoiceConversationsMode(voice, registry, 'hosted'),
    );
    await screen.unmount();
  });

  it.each(['hosted', 'external'] as const)('keeps saying %s audio leaves end-to-end encryption while that mode is chosen', async (mode) => {
    const voice = applyVoiceConversationsMode(voiceSettingsDefaults, registry, mode);
    if (!voice) throw new Error(`expected the ${mode} Voice selection`);
    const screen = await render(voice);
    expect(screen.findByTestId('settings.voice.mode.processing')).toBeTruthy();
    expect(screen.getTextContent()).toContain(hostedVoiceProcessingNotice());
    await screen.unmount();
  });

  it('turns conversations off without touching any mode setup', async () => {
    const onSelectVoice = vi.fn();
    const voice = localVoice();
    const screen = await render(voice, onSelectVoice);
    await screen.pressByTestIdAsync('settings.voice.mode.off');
    expect(onSelectVoice).toHaveBeenCalledWith({ ...voice, providerId: null });
    await screen.unmount();
  });
});

describe('HappierVoicePersonaField', () => {
  it('previews the selected persona and a menu alternative without changing the saved voice', async () => {
    const voice = applyVoiceConversationsMode({ ...voiceSettingsDefaults, personaId: 'clara' }, registry, 'hosted');
    if (!voice) throw new Error('expected a hosted Voice selection');
    const account = await createVoiceSettingsAccountTestHarness(settingsParse({
      voice,
      actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'settings.invoke': ['ui'] } },
    }));
    vi.stubGlobal('navigator', { userActivation: { isActive: true } });
    player.play.mockClear();
    player.remove.mockClear();
    const setVoice = vi.fn();
    const screen = await renderScreen(
      <HappierVoicePersonaField voice={voice} setVoice={setVoice} />,
    );
    try {
      expect(screen.findHostByTestId('settings.voice.hosted.persona')?.props.accessibilityLabel).toContain('Clara');
      await screen.pressByTestIdAsync('settings.voice.hosted.persona.preview.selected');
      await vi.waitFor(() => expect(player.play).toHaveBeenCalledTimes(1));
      expect(screen.findByTestId('settings.voice.hosted.persona.preview.nora')).toBeNull();

      await screen.pressByTestIdAsync('settings.voice.hosted.persona');
      await waitForTestEvent(screen.tree.subscribe,
        () => screen.findByTestId('settings.voice.hosted.persona.preview.nora'),
        (control) => control !== null);
      await screen.pressByTestIdAsync('settings.voice.hosted.persona.preview.nora');
      await vi.waitFor(() => expect(player.play).toHaveBeenCalledTimes(2));
      expect(player.remove).toHaveBeenCalledTimes(1);
      expect(screen.findByTestId('settings.voice.hosted.persona.preview.nora')).toBeTruthy();
      expect(setVoice).not.toHaveBeenCalled();
      expect(account.writes).toHaveLength(0);

      await screen.pressByTestIdAsync('settings.voice.hosted.persona.preview.nora');
      await vi.waitFor(() => expect(player.remove).toHaveBeenCalledTimes(2));
    } finally {
      await screen.unmount();
      vi.unstubAllGlobals();
      await account.dispose();
    }
  });
});
