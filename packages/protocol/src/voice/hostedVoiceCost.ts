import type { HostedVoiceProviderUsage } from './hostedVoice';

/** Unit rates are supplied by the server; this calculation contains no operator prices. */
export interface HostedVoiceProviderCostRates {
    inputPerMillionTokens: number;
    cachedInputPerMillionTokens: number;
    imageInputPerMillionTokens?: number;
    cachedImageInputPerMillionTokens?: number;
    audioInputPerMillionTokens?: number;
    cachedAudioInputPerMillionTokens?: number;
    outputPerMillionTokens: number;
    sttPerMinute: number;
    ttsPerMillionCharacters: number;
}

export function calculateHostedVoiceProviderCost(
    usage: HostedVoiceProviderUsage,
    rates: HostedVoiceProviderCostRates,
    extraTtsCharacters = 0,
): number {
    const uncachedInput = usage.inputTokens - usage.cachedInputTokens;
    const cachedImage = usage.cachedImageInputTokens ?? 0;
    const cachedAudio = usage.cachedAudioInputTokens ?? 0;
    const uncachedImage = uncachedModalityTokens(usage.imageInputTokens, usage.cachedImageInputTokens, usage.cachedInputTokens);
    const uncachedAudio = uncachedModalityTokens(usage.audioInputTokens, usage.cachedAudioInputTokens, usage.cachedInputTokens);
    // Apply each override only to its share of the aggregate. If a partial
    // breakdown cannot fit the uncached pool, price that pool at its base rate.
    const uncachedCost = uncachedImage + uncachedAudio <= uncachedInput
        ? (uncachedInput - uncachedImage - uncachedAudio) * rates.inputPerMillionTokens
            + uncachedImage * (rates.imageInputPerMillionTokens ?? rates.inputPerMillionTokens)
            + uncachedAudio * (rates.audioInputPerMillionTokens ?? rates.inputPerMillionTokens)
        : uncachedInput * rates.inputPerMillionTokens;
    const cachedCost = (usage.cachedInputTokens - cachedImage - cachedAudio) * rates.cachedInputPerMillionTokens
        + cachedImage * (rates.cachedImageInputPerMillionTokens ?? rates.cachedInputPerMillionTokens)
        + cachedAudio * (rates.cachedAudioInputPerMillionTokens ?? rates.cachedInputPerMillionTokens);
    return (uncachedCost + cachedCost
        + (usage.interruptedInputTokens ?? 0) * rates.inputPerMillionTokens
        + (usage.outputTokens + (usage.interruptedOutputTokens ?? 0)) * rates.outputPerMillionTokens
        + (usage.ttsCharacters + extraTtsCharacters) * rates.ttsPerMillionCharacters) / 1_000_000
        + usage.sttAudioBytes / (48_000 * 60) * rates.sttPerMinute;
}

function uncachedModalityTokens(input: number | undefined, cached: number | undefined, cachedTotal: number): number {
    if (input === undefined || (cached === undefined && cachedTotal > 0)) return 0;
    return Math.max(0, input - (cached ?? 0));
}
