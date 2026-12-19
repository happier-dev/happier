import { describe, expect, it } from 'vitest';

import { emptyHostedVoiceProviderUsage } from './hostedVoice';
import { calculateHostedVoiceProviderCost, type HostedVoiceProviderCostRates } from './hostedVoiceCost';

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

    it('replaces the aggregate price for cached and uncached media with their configured rates', () => {
        const rates = {
            inputPerMillionTokens: 2,
            cachedInputPerMillionTokens: 1,
            imageInputPerMillionTokens: 6,
            cachedImageInputPerMillionTokens: 3,
            audioInputPerMillionTokens: 10,
            outputPerMillionTokens: 0,
            sttPerMinute: 0,
            ttsPerMillionCharacters: 0,
        } satisfies HostedVoiceProviderCostRates;
        const usage = {
            ...emptyHostedVoiceProviderUsage,
            inputTokens: 1_000_000, cachedInputTokens: 300_000,
            textInputTokens: 400_000, cachedTextInputTokens: 100_000,
            imageInputTokens: 300_000, cachedImageInputTokens: 100_000,
            audioInputTokens: 200_000, cachedAudioInputTokens: 50_000,
        };
        const { imageInputPerMillionTokens, cachedImageInputPerMillionTokens, audioInputPerMillionTokens, ...baseRates } = rates;
        expect(calculateHostedVoiceProviderCost(usage, baseRates)).toBeCloseTo(1.7);
        expect(calculateHostedVoiceProviderCost(usage, rates)).toBeCloseTo(3.9);
    });
});
