import { describe, expect, it } from 'vitest';

import { calculateHostedVoiceProviderCost } from './hostedVoiceCost';

describe('hosted Voice provider cost', () => {
    it('prices uncached, cached, interrupted, speech input, and extra speech output once', () => {
        const dollars = calculateHostedVoiceProviderCost({
            inputTokens: 1_000_000,
            cachedInputTokens: 250_000,
            outputTokens: 100_000,
            interruptedInputTokens: 20_000,
            interruptedOutputTokens: 10_000,
            sttAudioBytes: 48_000 * 60,
            ttsCharacters: 40_000,
            llmUsageIncomplete: false,
        }, {
            inputPerMillionTokens: 2,
            cachedInputPerMillionTokens: 0.5,
            outputPerMillionTokens: 8,
            sttPerMinute: 0.2,
            ttsPerMillionCharacters: 10,
        }, 10_000);

        expect(dollars).toBeCloseTo(3.245);
    });
});
