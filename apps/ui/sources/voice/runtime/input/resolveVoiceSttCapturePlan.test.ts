import { describe, expect, it } from 'vitest';

import {
    readLocalConversationVoiceSettings,
    voiceSettingsDefaults,
    writeLocalConversationVoiceSettings,
} from '@/sync/domains/settings/voiceSettings';
import { resolveLocalVoiceDaemonSpeechModels } from '@/voice/local/localVoiceSettings';
import { readNativeSherpaSttPackRefusal } from '@/voice/sherpa/stt/sherpaStreamingSttPacks';
import { getDefaultModelPackId } from '@happier-dev/protocol/modelPacks/catalog';
import { resolveVoiceSttCapturePlan } from './resolveVoiceSttCapturePlan';

const streamingPack = getDefaultModelPackId('stt_sherpa', 'streaming')!;

describe('local recognition capture', () => {
    it.each([
        { language: 'fr', provider: 'recorded_audio', mode: 'batch' },
        { language: 'en', provider: 'local_neural', mode: 'streaming' },
    ] as const)('uses the daemon capture mode of the pack that can hear $language', ({ language, provider, mode }) => {
        const defaults = readLocalConversationVoiceSettings(voiceSettingsDefaults);
        const voice = writeLocalConversationVoiceSettings(voiceSettingsDefaults, {
            ...defaults,
            stt: { ...defaults.stt, provider: 'local_neural', localNeural: {
                assetId: streamingPack, execution: 'daemon', language,
            } },
        });

        expect(resolveVoiceSttCapturePlan({ voice })).toEqual({ provider, localNeuralExecution: 'daemon' });
        expect(resolveLocalVoiceDaemonSpeechModels(voice, { recognition: true, synthesis: false })).toMatchObject({
            requireStt: true,
            selectedSttPackId: getDefaultModelPackId('stt_sherpa', mode),
        });
    });

    it('reports an incompatible device model for a supported runtime with the wrong language', () => {
        expect(readNativeSherpaSttPackRefusal(streamingPack, 'fr')).toBe('model_incompatible');
    });
});
