import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { readLocalConversationVoiceSettings, voiceSettingsParse, writeLocalConversationVoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { resolveLocalVoiceAdapterSettingsFromVoice } from '@/voice/local/localVoiceSettings';
import { VoiceDuringConversationSection } from './VoiceProviderSection';

// Icons are a native rendering boundary; settings controls and declarations remain real.
vi.mock('@expo/vector-icons', async () => {
    const { createExpoVectorIconsMock } = await import('@/dev/testkit/mocks/icons');
    return createExpoVectorIconsMock();
});

it('chooses when Voice speaks once for every service, and says when a service always speaks', async () => {
    const setVoice = vi.fn();
    const render = (voice: ReturnType<typeof voiceSettingsParse>) => <VoiceDuringConversationSection voice={voice} setVoice={setVoice} />;
    // A Local choice stored before this preference existed.
    const local = voiceSettingsParse({ providerId: 'local_conversation' });
    const config = readLocalConversationVoiceSettings(local);
    const silent = writeLocalConversationVoiceSettings(local, { ...config, tts: { ...config.tts, autoSpeakReplies: false } });
    const screen = await renderScreen(render(silent));
    const row = () => screen.root.findAll((node) => node.props.testIDPrefix === 'settings.voice.spokenReplies'
        && typeof node.props.onChange === 'function')[0]!;
    try {
        expect(row().props).toMatchObject({ value: 'off', disabled: false });
        await act(async () => { row().props.onChange('always'); });
        expect(setVoice).toHaveBeenCalledOnce();
        const chosen = voiceSettingsParse(setVoice.mock.calls[0]![0]);
        expect(chosen.spokenReplies).toBe('always');
        expect(resolveLocalVoiceAdapterSettingsFromVoice(chosen).config.tts.autoSpeakReplies).toBe(true);

        await screen.update(render(voiceSettingsParse({ providerId: 'happier.voice.openai/realtime-openai' })));
        expect(row().props).toMatchObject({ value: 'automatic', disabled: false });
        await screen.update(render(voiceSettingsParse({ providerId: 'happier.voice.elevenlabs/realtime-elevenlabs' })));
        expect(row().props).toMatchObject({ value: 'always', disabled: true });
    } finally { await screen.unmount(); }
});
