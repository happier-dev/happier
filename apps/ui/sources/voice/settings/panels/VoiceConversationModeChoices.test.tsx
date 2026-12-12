import * as React from 'react';
import { Text } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyVoiceConversationsMode,
  resolveVoiceConversationsMode,
} from '@happier-dev/protocol/voice/settings/providerSelection';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import {
  voiceSettingsDefaults,
  type VoiceSettings,
} from '@/sync/domains/settings/voiceSettings';
import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';
import { hostedVoiceProcessingNotice } from '@/voice/settings/confirmHostedVoiceDisclosure';
import { VoiceConversationModeChoices } from './VoiceConversationModeChoices';

afterEach(standardCleanup);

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
