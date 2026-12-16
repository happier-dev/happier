import type { UsageAccountingMetadata, UsageAnalyticsTokens, UsageObservationTokens } from './usageAnalyticsContracts.js';

export type MeasuredUsageTokenCategories = UsageObservationTokens & Record<Exclude<keyof UsageObservationTokens, 'total'>, number>;
type MeasuredUsageInputTokenCategories = Record<'input' | 'cacheRead' | 'cacheWrite', number>;

export function hasMeasuredUsageInputTokenCategories<T extends UsageObservationTokens>(
  tokens: T | null | undefined,
): tokens is T & MeasuredUsageInputTokenCategories {
  return tokens != null && tokens.input !== null && tokens.cacheRead !== null && tokens.cacheWrite !== null;
}

/** A tariff needs each disjoint component; the vendor total is independent. */
export function hasMeasuredUsageTokenCategories<T extends UsageObservationTokens>(
  tokens: T | null | undefined,
): tokens is T & MeasuredUsageTokenCategories {
  return hasMeasuredUsageInputTokenCategories(tokens) && tokens.output !== null && tokens.reasoning !== null;
}

/** Use witnessed disjoint categories or raw counters that need no overlap evidence. */
export function readUsagePricingTokenCategories(contribution: Readonly<{
  tokens: UsageAnalyticsTokens;
  tokenCategories?: UsageObservationTokens | null;
}>): MeasuredUsageTokenCategories | null {
  const { tokenCategories } = contribution;
  return hasMeasuredUsageTokenCategories(tokenCategories)
    ? tokenCategories : resolveUsageTokenCategories(contribution.tokens, null);
}

/** Zero measured parts establish no usage only without a positive reported total. */
export function hasZeroUsageTokens(tokens: UsageObservationTokens | null | undefined): boolean {
  return tokens != null && (tokens.total === null || tokens.total === 0)
    && tokens.input === 0 && tokens.output === 0 && tokens.reasoning === 0
    && tokens.cacheRead === 0 && tokens.cacheWrite === 0;
}

/** Disjoint chart categories require producer-witnessed vendor counter semantics. */
export function resolveUsageTokenCategories(tokens: UsageAnalyticsTokens, accounting: UsageAccountingMetadata | null | undefined): MeasuredUsageTokenCategories | null {
  if (!hasMeasuredUsageTokenCategories(tokens)) return null;
  const categories = resolveObservedUsageTokenCategories(tokens, accounting);
  return hasMeasuredUsageTokenCategories(categories) ? categories : null;
}

/** Preserve measured disjoint request inputs even when the vendor's output split is incomplete. */
export function resolveObservedUsageTokenCategories(tokens: UsageAnalyticsTokens,
  accounting: UsageAccountingMetadata | null | undefined): UsageObservationTokens | null {
  if (!hasMeasuredUsageInputTokenCategories(tokens)) return null;
  const { input, output, reasoning, cacheRead, cacheWrite, total } = tokens;
  if ((cacheRead > 0 || cacheWrite > 0) && accounting?.inputIncludesCache === undefined) return null;
  if (reasoning !== null && reasoning > 0 && accounting?.outputIncludesReasoning === undefined) return null;
  if (accounting?.inputIncludesCache === true && cacheRead + cacheWrite > input
    || accounting?.outputIncludesReasoning === true && reasoning !== null && output !== null && reasoning > output) return null;
  const disjointOutput = accounting?.outputIncludesReasoning === false ? output
    : output === null || reasoning === null ? null
      : accounting?.outputIncludesReasoning === true ? Math.max(0, output - reasoning) : output;
  return {
    input: accounting?.inputIncludesCache === true ? Math.max(0, input - cacheRead - cacheWrite) : input,
    output: disjointOutput,
    reasoning, cacheRead, cacheWrite, total,
  };
}
