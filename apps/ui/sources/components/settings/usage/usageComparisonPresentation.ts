import { readUsageCoverageTotalBound, type UsageAnalyticsQueryResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

const RATIO_FORMAT_OPTIONS: Intl.NumberFormatOptions = Object.freeze({ maximumFractionDigits: 1 });

type ComparedPeriods = Readonly<Record<'current' | 'previous', Pick<UsageAnalyticsQueryResponse, 'coverage'> | undefined>>;

/**
 * Relative change for like Usage quantities; an empty/unknown base cannot support a percentage, and neither can an
 * earlier period that is not exact. A current total that is only "at least" still proves a rise, never a fall.
 * Cost per token counts priced tokens only, so a model without a price leaves it exact; missing usage can move it either way.
 */
export function usageComparison(current: number | null, previous: number | null, measure: 'tokens' | 'cost' | 'costPerToken',
  periods: ComparedPeriods): Readonly<{ value: string; delta: number }> | null {
  if (current === null || previous === null || !Number.isFinite(current) || !Number.isFinite(previous)
    || current < 0 || previous <= 0) return null;
  const ratio = current / previous;
  if (!Number.isFinite(ratio)) return null;
  const delta = ratio - 1;
  const bound = (period: keyof ComparedPeriods) => readUsageCoverageTotalBound(periods[period]?.coverage, measure === 'cost' ? 'cost' : 'tokens');
  if (bound('previous') !== 'exact') return null;
  if (bound('current') !== 'exact' && !(bound('current') === 'at_least' && measure !== 'costPerToken' && delta > 0)) return null;
  // At twice the base, whole multiples describe the scale directly. Below it,
  // percentages keep small changes and decreases comparable without a guessed minimum base.
  const magnitude = ratio >= 2
    ? `${formatWithCachedNumberFormatter(ratio, undefined, RATIO_FORMAT_OPTIONS)}×`
    : `${Math.round(Math.abs(delta) * 100)}%`;
  return { value: `${delta >= 0 ? '▲' : '▼'} ${magnitude}`, delta };
}
