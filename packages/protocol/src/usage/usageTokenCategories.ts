import type { UsageAccountingMetadata, UsageAnalyticsTokens, UsageObservationTokens, UsageTokenCategories } from './usageAnalyticsContracts.js';

export type MeasuredUsageTokenCategories = UsageTokenCategories & Record<Exclude<keyof UsageObservationTokens, 'total'>, number>;
export type UsageInputTokenCategories = Pick<UsageTokenCategories, 'input' | 'cacheRead' | 'cacheWrite'>;
type MeasuredUsageInputTokenCategories = Record<keyof UsageInputTokenCategories, number>;

export function hasMeasuredUsageInputTokenCategories<T extends UsageInputTokenCategories>(
  tokens: T | null | undefined,
): tokens is T & MeasuredUsageInputTokenCategories {
  return tokens != null && tokens.input !== null && tokens.cacheRead !== null && tokens.cacheWrite !== null;
}

export function addCompleteUsageInputTokenCategories(left: UsageInputTokenCategories,
  right: UsageInputTokenCategories | null | undefined): UsageInputTokenCategories {
  if (!right) return { input: null, cacheRead: null, cacheWrite: null };
  const add = (a: number | null, b: number | null) => a === null || b === null ? null : a + b;
  return { input: add(left.input, right.input), cacheRead: add(left.cacheRead, right.cacheRead),
    cacheWrite: add(left.cacheWrite, right.cacheWrite) };
}

/** A tariff needs each disjoint component; the vendor total is independent. */
export function hasMeasuredUsageTokenCategories<T extends UsageObservationTokens>(
  tokens: T | null | undefined,
): tokens is T & MeasuredUsageTokenCategories {
  return hasMeasuredUsageInputTokenCategories(tokens) && tokens.output !== null && tokens.reasoning !== null;
}

/** Every token is in one known category. A null reasoning part is inside `output`: its producer declared so, only the split is unknown. */
export type WholeUsageTokenCategories = UsageTokenCategories & Record<'input' | 'output' | 'cacheRead' | 'cacheWrite', number>;

export function hasWholeUsageTokenCategories<T extends UsageObservationTokens>(
  tokens: T | null | undefined,
): tokens is T & WholeUsageTokenCategories {
  return hasMeasuredUsageInputTokenCategories(tokens) && tokens.output !== null;
}

/** Use witnessed disjoint categories or raw counters that need no overlap evidence. */
export function readUsagePricingTokenCategories(contribution: Readonly<{
  tokens: UsageAnalyticsTokens;
  tokenCategories?: UsageTokenCategories | null;
}>): WholeUsageTokenCategories | null {
  const { tokenCategories } = contribution;
  return hasWholeUsageTokenCategories(tokenCategories)
    ? tokenCategories : resolveUsageTokenCategories(contribution.tokens, null);
}

/** Zero measured parts establish no usage only without a positive reported total. */
export function hasZeroUsageTokens(tokens: (Pick<UsageObservationTokens, 'total'> & Partial<UsageObservationTokens>) | null | undefined): boolean {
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
  accounting: UsageAccountingMetadata | null | undefined): UsageTokenCategories | null {
  if (!hasMeasuredUsageInputTokenCategories(tokens)) return null;
  const { input, output, reasoning, cacheRead, cacheWrite, total } = tokens;
  if ((cacheRead > 0 || cacheWrite > 0) && accounting?.inputIncludesCache === undefined) return null;
  if (accounting?.inputIncludesCache === true && cacheRead + cacheWrite > input
    || accounting?.outputIncludesReasoning === true && reasoning !== null && output !== null && reasoning > output) return null;
  const longCacheWrite = accounting?.longCacheWriteTokens ?? 0;
  if (longCacheWrite > cacheWrite) return null;
  // Without the split an output is whole only when it is declared to include reasoning. Otherwise some may be missing.
  const undeclaredSplit = reasoning !== null && reasoning > 0 && accounting?.outputIncludesReasoning === undefined;
  const disjointOutput = output === null || undeclaredSplit ? null
    : reasoning === null ? accounting?.outputIncludesReasoning === true ? output : null
      : accounting?.outputIncludesReasoning === true ? Math.max(0, output - reasoning) : output;
  return {
    input: accounting?.inputIncludesCache === true ? Math.max(0, input - cacheRead - cacheWrite) : input,
    output: disjointOutput,
    reasoning: undeclaredSplit ? null : reasoning, cacheRead, cacheWrite, total,
    ...(longCacheWrite > 0 ? { longCacheWrite } : {}),
  };
}
