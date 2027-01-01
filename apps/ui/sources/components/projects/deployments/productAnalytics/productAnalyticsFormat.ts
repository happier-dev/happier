import { formatHappierDuration } from '@happier-dev/plugin-ui/components';
import { ANALYTICS_DIRECT_SOURCE_KEY } from '@happier-dev/plugins-telemetry/capture-views';
import { t } from '@/text';
import {
  formatWithCachedNumberFormatter,
  getCachedNumberFormatter,
} from '@/utils/datetime/cachedIntlFormatters';

import {
  isProductRateMetric,
  type ProductMetricId,
} from './productAnalyticsModel';

/** A figure and its unit set apart, so the unit can sit smaller beside metric numerals ("412.6" + "k", "41.3" + "%"). */
export type ProductFigure = Readonly<{ value: string; unit: string }>;

export function productBreakdownKeyLabel(key: string): string {
  return key === ANALYTICS_DIRECT_SOURCE_KEY ? t('deploymentTelemetry.product.cards.direct') : key;
}

const NO_FIGURE: ProductFigure = Object.freeze({ value: '—', unit: '' });

function compactParts(value: number, locale: string): ProductFigure {
  const parts = getCachedNumberFormatter(locale, {
    notation: 'compact',
    maximumFractionDigits: value >= 1_000_000 ? 2 : 1,
  }).formatToParts(value);
  return {
    value: parts
      .filter((part) => part.type !== 'compact' && part.type !== 'literal')
      .map((part) => part.value)
      .join(''),
    unit: parts
      .filter((part) => part.type === 'compact')
      .map((part) => part.value)
      .join(''),
  };
}

/** A KPI figure: compact counts, rates as one-decimal percents; null reads "—" (0 of 0 is unknown, not 0%). */
export function formatProductFigure(
  id: ProductMetricId | 'events',
  value: number | null,
  locale: string,
): ProductFigure {
  if (value === null || !Number.isFinite(value)) return NO_FIGURE;
  if (isProductRateMetric(id)) {
    return {
      value: formatWithCachedNumberFormatter(value * 100, locale, {
        maximumFractionDigits: 1,
        minimumFractionDigits: 1,
      }),
      unit: '%',
    };
  }
  return value < 10_000
    ? {
        value: formatWithCachedNumberFormatter(value, locale, {
          maximumFractionDigits: 0,
        }),
        unit: '',
      }
    : compactParts(value, locale);
}

export function formatProductValue(
  id: ProductMetricId | 'events',
  value: number | null,
  locale: string,
): string {
  const figure = formatProductFigure(id, value, locale);
  return `${figure.value}${figure.unit}`;
}

/** Exact counts in tabular columns ("182,410"). */
export function formatProductCount(value: number, locale: string): string {
  return formatWithCachedNumberFormatter(value, locale, {
    maximumFractionDigits: 0,
  });
}

/**
 * Whole percents for breakdown shares ("52%"), one decimal below 10 % so small shares still read apart. `precise`
 * keeps one decimal at every size for the funnel's conversion and drop figures ("22.4%", "77.6% drop"), where a
 * rounded step would hide the change the ghost and the points delta draw.
 */
export function formatProductShare(
  share: number | null,
  locale: string,
  precise = false,
): string {
  if (share === null || !Number.isFinite(share)) return '—';
  return formatWithCachedNumberFormatter(share, locale, {
    style: 'percent',
    maximumFractionDigits: precise || share < 0.1 ? 1 : 0,
  });
}

/**
 * A signed change ("+12%", "−14%"); a typographic minus so columns align. A KPI tile passes one fraction digit
 * ("+1.9%"): its change is the headline's, while a breakdown row's stays whole.
 */
export function formatProductChange(
  change: number | null,
  locale: string,
  fractionDigits: 0 | 1 = 0,
): string {
  if (change === null || !Number.isFinite(change)) return '';
  const magnitude = formatWithCachedNumberFormatter(Math.abs(change), locale, {
    style: 'percent',
    maximumFractionDigits: fractionDigits,
  });
  if (Math.round(change * 100 * 10 ** fractionDigits) === 0) return magnitude;
  return `${change > 0 ? '+' : '−'}${magnitude}`;
}

/** A rate's change in points ("−0.9 pts"). */
export function formatProductPoints(change: number, locale: string): string {
  const magnitude = formatWithCachedNumberFormatter(
    Math.abs(change * 100),
    locale,
    {
      maximumFractionDigits: 1,
      minimumFractionDigits: 1,
    },
  );
  return t('deploymentTelemetry.product.points', {
    value: `${change > 0 ? '+' : change < 0 ? '−' : ''}${magnitude}`,
  });
}

/** A median time in the funnel's words ("1m 42s", "4m 48s"). */
export function formatProductMedian(
  seconds: number | null,
  locale: string,
): string {
  if (seconds === null || !Number.isFinite(seconds)) return '—';
  if (seconds < 60) return formatHappierDuration(seconds * 1000, locale);
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  if (minutes < 60) return `${minutes}m ${String(rest).padStart(2, '0')}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}

/** A window's length in its owner's words ("14 min", "2 h"). */
export function formatProductWindow(ms: number, locale: string): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 120)
    return formatWithCachedNumberFormatter(minutes, locale, {
      style: 'unit',
      unit: 'minute',
      unitDisplay: 'short',
    });
  return formatWithCachedNumberFormatter(minutes / 60, locale, {
    style: 'unit',
    unit: 'hour',
    unitDisplay: 'short',
    maximumFractionDigits: 0,
  });
}
