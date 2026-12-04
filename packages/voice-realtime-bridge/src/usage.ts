import {
  emptyHostedVoiceProviderUsage,
  hostedVoiceProviderUsageSchema,
  type HostedVoiceConversationStopCause,
  type HostedVoiceProviderUsage,
} from '@happier-dev/protocol/voice/hostedVoice';

export type VoiceProviderUsage = HostedVoiceProviderUsage;

export type VoiceProviderBudget = {
  maxTokens?: number;
  maxDollars?: number;
  prices?: {
    inputPerMillionTokens: number;
    outputPerMillionTokens: number;
    cachedInputPerMillionTokens: number;
    sttPerMinute: number;
    ttsPerMillionCharacters: number;
  };
};

export function createProviderUsage(initial?: VoiceProviderUsage): VoiceProviderUsage {
  return { ...(initial ?? emptyHostedVoiceProviderUsage) };
}

export function parseProviderUsage(value: unknown): VoiceProviderUsage | undefined {
  if (value === undefined || value === null) return undefined;
  const parsed = hostedVoiceProviderUsageSchema.safeParse(value);
  if (!parsed.success) throw new Error('voice_lease_claim_invalid');
  return parsed.data;
}

export function validateProviderBudget(budget: VoiceProviderBudget) {
  if (budget.maxTokens !== undefined && (!Number.isSafeInteger(budget.maxTokens) || budget.maxTokens <= 0)) {
    throw new Error('maxTokens must be a positive integer');
  }
  if (budget.maxDollars !== undefined) {
    if (!Number.isFinite(budget.maxDollars) || budget.maxDollars <= 0) throw new Error('maxDollars must be positive');
    if (!budget.prices || Object.values(budget.prices).some(value => !Number.isFinite(value) || value < 0)) {
      throw new Error('provider dollar budget requires all five nonnegative unit prices');
    }
  }
}

export function usedProviderTokens(usage: VoiceProviderUsage): number {
  return usage.inputTokens + usage.outputTokens + (usage.interruptedInputTokens ?? 0) + (usage.interruptedOutputTokens ?? 0);
}

export function providerBudgetRefusal(
  usage: VoiceProviderUsage, budget: VoiceProviderBudget, extraTtsCharacters = 0,
): HostedVoiceConversationStopCause | undefined {
  if (usage.llmUsageIncomplete) return 'voice_provider_usage_unavailable';
  if (budget.maxTokens !== undefined && usedProviderTokens(usage) >= budget.maxTokens) {
    return 'voice_provider_token_limit';
  }
  if (budget.maxDollars !== undefined && budget.prices) {
    const prices = budget.prices;
    const dollars = ((usage.inputTokens - usage.cachedInputTokens + (usage.interruptedInputTokens ?? 0)) * prices.inputPerMillionTokens +
      usage.cachedInputTokens * prices.cachedInputPerMillionTokens +
      (usage.outputTokens + (usage.interruptedOutputTokens ?? 0)) * prices.outputPerMillionTokens +
      (usage.ttsCharacters + extraTtsCharacters) * prices.ttsPerMillionCharacters) / 1_000_000 +
      usage.sttAudioBytes / (48_000 * 60) * prices.sttPerMinute;
    if (dollars >= budget.maxDollars) return 'voice_provider_dollar_limit';
  }
}
