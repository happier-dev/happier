import {
  emptyHostedVoiceProviderUsage,
  hostedVoiceProviderUsageSchema,
  type HostedVoiceConversationStopCause,
  type HostedVoiceProviderUsage,
} from '@happier-dev/protocol/voice/hostedVoice';
import { calculateHostedVoiceProviderCost, type HostedVoiceProviderCostRates } from '@happier-dev/protocol/voice/hostedVoiceCost';

export type VoiceProviderUsage = HostedVoiceProviderUsage;

export const promptTokenFieldsByModality = {
  TEXT: ['textInputTokens', 'cachedTextInputTokens'],
  IMAGE: ['imageInputTokens', 'cachedImageInputTokens'],
  AUDIO: ['audioInputTokens', 'cachedAudioInputTokens'],
} as const satisfies Record<string, readonly (keyof VoiceProviderUsage)[]>;
type PromptTokenField = typeof promptTokenFieldsByModality[keyof typeof promptTokenFieldsByModality][number];
export type LlmUsage = { input: number; output?: number; cached: number } & Partial<Record<PromptTokenField, number>>;
export type AccumulatedLlmUsage = LlmUsage & { output: number };

// Each provider frame is a snapshot of one model request. The lease report is cumulative.
export function accumulateLlmUsage(
  usage: VoiceProviderUsage, previous: AccumulatedLlmUsage, snapshot: LlmUsage,
): AccumulatedLlmUsage | undefined {
  const next = { ...previous, ...snapshot, output: snapshot.output ?? previous.output };
  if (Object.values(next).some(count => !Number.isSafeInteger(count) || count < 0) ||
      next.cached > next.input || next.input < previous.input || next.output < previous.output || next.cached < previous.cached) {
    return;
  }
  let promptSubtotal = 0;
  let cacheSubtotal = 0;
  for (const [inputField, cachedField] of Object.values(promptTokenFieldsByModality)) {
    const input = next[inputField];
    const cached = next[cachedField] ?? 0;
    if ((input ?? 0) < (previous[inputField] ?? 0) || cached < (previous[cachedField] ?? 0) ||
        (input !== undefined && cached > input)) return;
    promptSubtotal += input ?? 0;
    cacheSubtotal += cached;
  }
  if (promptSubtotal > next.input || cacheSubtotal > next.cached) return;
  usage.inputTokens += next.input - previous.input;
  usage.outputTokens += next.output - previous.output;
  usage.cachedInputTokens += next.cached - previous.cached;
  for (const fields of Object.values(promptTokenFieldsByModality)) {
    for (const field of fields) {
      const count = next[field];
      if (count !== undefined) usage[field] = (usage[field] ?? 0) + count - (previous[field] ?? 0);
    }
  }
  return next;
}

export type VoiceProviderBudget = {
  maxTokens?: number;
  maxDollars?: number;
  prices?: HostedVoiceProviderCostRates;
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
  if (usage.llmUsageIncomplete && (budget.maxTokens !== undefined || budget.maxDollars !== undefined)) {
    return 'voice_provider_usage_unavailable';
  }
  if (budget.maxTokens !== undefined && usedProviderTokens(usage) >= budget.maxTokens) {
    return 'voice_provider_token_limit';
  }
  if (budget.maxDollars !== undefined && budget.prices) {
    const dollars = calculateHostedVoiceProviderCost(usage, budget.prices, extraTtsCharacters);
    if (dollars >= budget.maxDollars) return 'voice_provider_dollar_limit';
  }
}
