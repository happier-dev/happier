import { hasCompleteCostMeasurement, measuredVoice, type HomeEconomicsOverviewV1 } from '@happier-dev/protocol/home/economics';

import { formatMinorAmount } from '@/components/plans/planSurfaceCopy';
import { t } from '@/text';
import {
  formatWithCachedDateTimeFormatter,
  getCachedNumberFormatter,
} from '@/utils/datetime/cachedIntlFormatters';

/**
 * Economics › one month's statement, read from the owner Overview totals. Every
 * figure is a sum of the fields the Home returned; a figure the source cannot give (a profit across currencies, a
 * margin without revenue) is an em dash, never a zero.
 */

/** The months the picker offers, newest first: this month so far and the eleven before it. */
export const HOME_ECONOMICS_MONTHS_SHOWN = 12;

export type HomeEconomicsMonth = Readonly<{
  /** `2027-06` */
  key: string;
  /** "June 2027" */
  label: string;
  /** First day, inclusive. */
  fromDay: string;
  /** Day after the last one, exclusive; this month reads through today. */
  toDay: string;
  current: boolean;
}>;

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Calendar months in UTC, the days the source keys its daily costs by. */
export function listHomeEconomicsMonths(
  nowMs: number,
  locale: string | undefined = undefined,
): HomeEconomicsMonth[] {
  const now = new Date(nowMs);
  const tomorrow = isoDay(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1),
  );
  return Array.from({ length: HOME_ECONOMICS_MONTHS_SHOWN }, (_, back) => {
    const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1);
    const next = Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth() - back + 1,
      1,
    );
    return {
      key: isoDay(start).slice(0, 7),
      label: formatWithCachedDateTimeFormatter(start, locale, {
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
      }),
      fromDay: isoDay(start),
      toDay: back === 0 ? tomorrow : isoDay(next),
      current: back === 0,
    };
  });
}

export type HomeEconomicsLine = Readonly<{
  id: string;
  label: string;
  sub?: string;
  amount: string;
  amountSub?: string;
  aux?: string;
  weight?: 'subtotal' | 'total';
  indent?: boolean;
  tone?: 'negative';
  estimated?: boolean;
}>;

export type HomeEconomicsFact = Readonly<{
  key: string;
  label: string;
  value: string;
  detail?: string;
  tone?: 'danger';
}>;

export type HomeEconomicsStatement = Readonly<{
  facts: readonly HomeEconomicsFact[];
  lines: readonly HomeEconomicsLine[];
  /** Cost of service by feature, largest first, with its share of the cost. */
  costLines: readonly HomeEconomicsLine[];
  /** Fixed costs by category. */
  fixedLines: readonly HomeEconomicsLine[];
  /** A daily cost snapshot is missing for part of the period: costs are low and profits high until it is in. */
  incomplete: boolean;
  /** Nothing was earned or spent in the period. */
  empty: boolean;
}>;

const USD = 'usd';
const DASH = '—';

type CostPart =
  | 'voiceCents'
  | 'storageCents'
  | 'analyticsCents'
  | 'growthCents'
  | 'alwaysOnCents'
  | 'sandboxCents'
  | 'relayCents'
  | 'resetsEstimatedCents';
const COST_PARTS: readonly Readonly<{
  part: CostPart;
  label: () => string;
  estimated?: true;
}>[] = [
  { part: 'voiceCents', label: () => t('homeGovernance.economics.costVoice') },
  {
    part: 'storageCents',
    label: () => t('homeGovernance.economics.costStorage'),
  },
  {
    part: 'analyticsCents',
    label: () => t('homeGovernance.economics.costAnalytics'),
  },
  {
    part: 'growthCents',
    label: () => t('homeGovernance.economics.costGrowth'),
  },
  {
    part: 'alwaysOnCents',
    label: () => t('homeGovernance.economics.costAlwaysOn'),
  },
  {
    part: 'sandboxCents',
    label: () => t('homeGovernance.economics.costSandboxes'),
  },
  { part: 'relayCents', label: () => t('homeGovernance.economics.costRelay') },
  {
    part: 'resetsEstimatedCents',
    label: () => t('homeGovernance.economics.costResets'),
    estimated: true,
  },
];

function sumBy<T>(rows: readonly T[], read: (row: T) => number): number {
  return rows.reduce((total, row) => total + read(row), 0);
}

const PERCENT_ONE_DECIMAL_OPTIONS: Intl.NumberFormatOptions = Object.freeze({
  style: 'percent',
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
const WHOLE_PERCENT_OPTIONS: Intl.NumberFormatOptions = Object.freeze({
  style: 'percent',
});

/** Partially measured cost can report a recorded subtotal, but cannot prove a zero. */
export function hasReportableServiceCost(costCents: number, incomplete: boolean): boolean {
  return !incomplete || costCents !== 0;
}

export function buildHomeEconomicsStatement(
  period: HomeEconomicsOverviewV1,
  locale: string | undefined = undefined,
): HomeEconomicsStatement {
  const money = (cents: number, currency = USD) =>
    formatMinorAmount(cents, currency, locale, { exact: true });
  const cost = (cents: number, currency = USD) =>
    cents === 0 ? money(0, currency) : `−${money(Math.abs(cents), currency)}`;
  const signed = (cents: number) =>
    cents < 0 ? `−${money(-cents)}` : money(cents);
  const percent = getCachedNumberFormatter(locale, PERCENT_ONE_DECIMAL_OPTIONS);
  // The whole itself reads "100%", as a statement prints it; every share keeps one decimal so the column lines up.
  const wholePercent = getCachedNumberFormatter(locale, WHOLE_PERCENT_OPTIONS);
  const pct = (part: number, whole: number) =>
    whole > 0
      ? (part === whole ? wholePercent : percent).format(part / whole).replace('-', '−')
      : undefined;

  const revenueByCurrency = new Map<
    string,
    { gross: number; fee: number; net: number; feeEstimated: boolean }
  >();
  for (const row of period.revenue) {
    const currency = row.currency.toLowerCase();
    const previous = revenueByCurrency.get(currency) ?? {
      gross: 0,
      fee: 0,
      net: 0,
      feeEstimated: false,
    };
    revenueByCurrency.set(currency, {
      gross: previous.gross + row.grossCents,
      fee: previous.fee + row.feeCents,
      net: previous.net + row.netCents,
      feeEstimated: previous.feeEstimated || row.feeEstimated,
    });
  }
  const fixedByCurrency = new Map<string, Map<string, number>>();
  for (const row of period.fixedCosts) {
    const currency = row.currency.toLowerCase();
    const categories =
      fixedByCurrency.get(currency) ?? new Map<string, number>();
    categories.set(
      row.category,
      (categories.get(row.category) ?? 0) + row.amountCents,
    );
    fixedByCurrency.set(currency, categories);
  }
  const currencies = [
    ...new Set([...revenueByCurrency.keys(), ...fixedByCurrency.keys()]),
  ].sort((a, b) => (a === USD ? -1 : b === USD ? 1 : a.localeCompare(b)));
  // Service costs are in USD. Only operating profit also subtracts fixed bills.
  const revenueInUsd = [...revenueByCurrency.keys()].every((currency) => currency === USD);
  const fixedCostsInUsd = [...fixedByCurrency.keys()].every((currency) => currency === USD);
  const operatingInUsd = revenueInUsd && fixedCostsInUsd;
  const multiple = currencies.length > 1;

  const costTotal = period.costs?.totalCents ?? 0;
  // A month with money in it and no daily cost snapshot has costs nobody has counted, not costs of zero.
  const incomplete = period.costs === null
    ? period.revenue.length > 0 || period.fixedCosts.length > 0
    : !hasCompleteCostMeasurement(period.costs.measuredMask);
  const profitAvailable = hasReportableServiceCost(costTotal, incomplete);
  const usd = revenueByCurrency.get(USD) ?? {
    gross: 0,
    fee: 0,
    net: 0,
    feeEstimated: false,
  };
  const profitEstimated = incomplete || usd.feeEstimated;
  const profitAmount = (value: string) => profitEstimated ? `≈${value}` : value;
  const fixedUsd = sumBy(
    [...(fixedByCurrency.get(USD)?.values() ?? [])],
    (cents) => cents,
  );
  const grossProfit = usd.net - costTotal;
  const operatingProfit = grossProfit - fixedUsd;
  const revenueBase = revenueInUsd ? usd.gross : 0;

  const lines: HomeEconomicsLine[] = [];
  const revenueCurrencies = currencies.filter((currency) =>
    revenueByCurrency.has(currency),
  );
  for (const currency of revenueCurrencies.length ? revenueCurrencies : [USD]) {
    const revenue = revenueByCurrency.get(currency) ?? usd;
    lines.push({
      id: `revenue-${currency}`,
      label: t('homeGovernance.economics.revenue'),
      sub: multiple
        ? currency.toUpperCase()
        : t('homeGovernance.economics.revenueSub'),
      amount: money(revenue.gross, currency),
      aux: pct(revenue.gross, revenueBase),
      weight: 'subtotal',
    });
    lines.push({
      id: `fees-${currency}`,
      label: t('homeGovernance.economics.paymentFees'),
      indent: true,
      amount: cost(revenue.fee, currency),
      aux: pct(revenue.fee, revenueBase),
      ...(revenue.feeEstimated
        ? { estimated: true, amountSub: t('homeGovernance.economics.estimate') }
        : {}),
    });
  }
  lines.push({
    id: 'cost-of-service',
    label: t('homeGovernance.economics.costOfService'),
    indent: true,
    sub: t('homeGovernance.economics.costOfServiceSub'),
    amount: profitAvailable ? cost(costTotal) : DASH,
    aux: profitAvailable ? pct(costTotal, revenueBase) : undefined,
    ...(incomplete
      ? { estimated: true, amountSub: t('homeGovernance.economics.incomplete') }
      : {}),
  });
  const profitLine = (
    id: string,
    label: string,
    cents: number,
    weight: 'subtotal' | 'total',
    comparable: boolean,
  ): HomeEconomicsLine =>
    comparable && profitAvailable
      ? {
          id,
          label,
          weight,
          amount: signed(cents),
          aux: pct(cents, revenueBase),
          ...(cents < 0 ? { tone: 'negative' as const } : {}),
          // A profit is only as certain as what it subtracts: uncounted costs or estimated payment fees.
          ...(profitEstimated ? { estimated: true } : {}),
        }
      : {
          id,
          label,
          weight,
          amount: DASH,
          sub: t(comparable ? 'homeGovernance.economics.incomplete' : 'homeGovernance.economics.mixedCurrencies'),
        };
  lines.push(
    profitLine(
      'gross-profit',
      t('homeGovernance.economics.grossProfit'),
      grossProfit,
      'subtotal',
      revenueInUsd,
    ),
  );
  for (const currency of currencies.filter((entry) =>
    fixedByCurrency.has(entry),
  )) {
    const categories = fixedByCurrency.get(currency)!;
    const total = sumBy([...categories.values()], (cents) => cents);
    lines.push({
      id: `fixed-${currency}`,
      label: t('homeGovernance.economics.fixedCosts'),
      indent: true,
      sub: multiple
        ? currency.toUpperCase()
        : t('homeGovernance.economics.fixedCostsSub', {
            count: categories.size,
          }),
      amount: cost(total, currency),
      aux: currency === USD ? pct(total, revenueBase) : undefined,
    });
  }
  lines.push(
    profitLine(
      'operating-profit',
      t('homeGovernance.economics.operatingProfit'),
      operatingProfit,
      'total',
      operatingInUsd,
    ),
  );

  const voiceMeasured = ((period.costs?.measuredMask ?? 0) & measuredVoice) !== 0;
  const costLines: HomeEconomicsLine[] = COST_PARTS.map((entry) => ({
    ...entry,
    cents: period.costs?.[entry.part] ?? 0,
  }))
    .filter((entry) => entry.cents !== 0)
    .sort((a, b) => b.cents - a.cents)
    .map((entry) => ({
      id: `cost-${entry.part}`,
      label: entry.label(),
      amount: money(entry.cents),
      aux: pct(entry.cents, costTotal),
      ...(entry.estimated || (entry.part === 'voiceCents' && !voiceMeasured)
        ? { estimated: true, amountSub: t('homeGovernance.economics.estimate') }
        : {}),
    }));
  const fixedLines: HomeEconomicsLine[] = currencies.flatMap((currency) =>
    [...(fixedByCurrency.get(currency) ?? [])]
      .sort(([, a], [, b]) => b - a)
      .map(([category, cents]) => ({
        id: `fixed-${currency}-${category}`,
        label: category,
        amount: money(cents, currency),
        ...(multiple ? { sub: currency.toUpperCase() } : {}),
      })),
  );

  const facts: HomeEconomicsFact[] = revenueInUsd
    ? [
        {
          key: 'net-revenue',
          label: t('homeGovernance.economics.netRevenue'),
          value: money(usd.net),
          detail: t(
            usd.feeEstimated
              ? 'homeGovernance.economics.afterEstimatedFees'
              : 'homeGovernance.economics.afterFees',
            { amount: money(usd.fee) },
          ),
        },
        {
          key: 'gross-margin',
          label: t('homeGovernance.economics.grossMargin'),
          value: profitAvailable && revenueBase > 0 ? profitAmount(pct(grossProfit, revenueBase)!) : DASH,
          detail: incomplete ? t('homeGovernance.economics.incompleteTitle')
            : t('homeGovernance.economics.toRun', { amount: money(costTotal) }),
        },
        {
          key: 'operating-profit',
          label: t('homeGovernance.economics.operatingProfit'),
          value: operatingInUsd && profitAvailable ? profitAmount(signed(operatingProfit)) : DASH,
          ...(!operatingInUsd
            ? { detail: t('homeGovernance.economics.mixedCurrencies') }
            : incomplete
            ? { detail: t('homeGovernance.economics.incompleteTitle') }
            : revenueBase > 0 ? {
                detail: t('homeGovernance.economics.margin', {
                  percent: pct(operatingProfit, revenueBase)!,
                }),
              }
            : {}),
          ...(operatingInUsd && profitAvailable && operatingProfit < 0 ? { tone: 'danger' as const } : {}),
        },
      ]
    : [
        {
          key: 'net-revenue',
          label: t('homeGovernance.economics.netRevenue'),
          value: DASH,
          detail: t('homeGovernance.economics.mixedCurrencies'),
        },
        {
          key: 'gross-margin',
          label: t('homeGovernance.economics.grossMargin'),
          value: DASH,
          detail: t('homeGovernance.economics.toRun', {
            amount: money(costTotal),
          }),
        },
        {
          key: 'operating-profit',
          label: t('homeGovernance.economics.operatingProfit'),
          value: DASH,
        },
      ];

  return {
    facts,
    lines,
    costLines,
    fixedLines,
    incomplete,
    empty:
      period.revenue.length === 0 &&
      period.fixedCosts.length === 0 &&
      costTotal === 0,
  };
}
