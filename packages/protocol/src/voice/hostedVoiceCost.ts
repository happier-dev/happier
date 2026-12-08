import type { HostedVoiceProviderUsage } from './hostedVoice';

/** Unit rates are supplied by the server; this calculation contains no operator prices. */
export interface HostedVoiceProviderCostRates {
    inputPerMillionTokens: number;
    cachedInputPerMillionTokens: number;
    outputPerMillionTokens: number;
    sttPerMinute: number;
    ttsPerMillionCharacters: number;
}

export function calculateHostedVoiceProviderCost(
    usage: HostedVoiceProviderUsage,
    rates: HostedVoiceProviderCostRates,
    extraTtsCharacters = 0,
): number {
    return ((usage.inputTokens - usage.cachedInputTokens + (usage.interruptedInputTokens ?? 0)) * rates.inputPerMillionTokens
        + usage.cachedInputTokens * rates.cachedInputPerMillionTokens
        + (usage.outputTokens + (usage.interruptedOutputTokens ?? 0)) * rates.outputPerMillionTokens
        + (usage.ttsCharacters + extraTtsCharacters) * rates.ttsPerMillionCharacters) / 1_000_000
        + usage.sttAudioBytes / (48_000 * 60) * rates.sttPerMinute;
}
