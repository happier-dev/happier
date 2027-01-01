import type { UsageAnalyticsContribution, UsageCoverageTotalBound } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { WorkSpendingLimitV1 } from '@happier-dev/protocol/usage/workSpendingLimitV1';

import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { formatUsageCost } from '@/utils/format/usageNumbers';

type Unit = WorkSpendingLimitV1['unit'];

/** One press moves by a round number that fits the size of the amount. The smallest limit is one such step. */
function stepAt(amount: number, unit: Unit): number {
    if (unit === 'cost_usd') return amount < 100 ? 1 : amount < 1000 ? 10 : 100;
    return amount < 1_000_000 ? 100_000 : amount < 100_000_000 ? 1_000_000 : 10_000_000;
}

function withAmount<Limit extends WorkSpendingLimitV1>(limit: Limit, amount: number): Limit {
    return { ...limit, amount: String(amount) };
}

/** The limit one press lower or higher; null where there is none lower. */
export function moveWorkSpendingLimit<Limit extends WorkSpendingLimitV1>(limit: Limit, direction: -1 | 1): Limit | null {
    const amount = Number(limit.amount);
    if (direction === 1) {
        const step = stepAt(amount, limit.unit);
        return withAmount(limit, (Math.floor(amount / step) + 1) * step);
    }
    // The step below a round number is the smaller one: 1 million goes to 900 thousand.
    const step = stepAt(amount * 0.999, limit.unit);
    const lower = (Math.ceil(amount / step) - 1) * step;
    return lower > 0 ? withAmount(limit, lower) : null;
}

/**
 * The first limit of a job: some room above what it used, and a question when it is reached. A job that is paid per use
 * counts the money billed; work in a plan, or of an unknown kind, counts tokens.
 */
export function firstWorkSpendingLimit(used: Readonly<{ rows: readonly UsageAnalyticsContribution[]; tokens: number | null; money: number | null }>): WorkSpendingLimitV1 {
    const paidPerUse = Boolean(used.money) && used.rows.every(({ cost }) => cost.billingContext === 'api_usage');
    const terms = { period: { kind: 'job' }, response: 'ask' } as const;
    const limit: WorkSpendingLimitV1 = paidPerUse
        ? { ...terms, basis: 'money_billed', unit: 'cost_usd', amount: '0' }
        : { ...terms, basis: 'tokens', unit: 'total_tokens', amount: '0' };
    const wanted = (paidPerUse ? used.money ?? 0 : used.tokens ?? 0) * 1.4;
    const step = stepAt(wanted, limit.unit);
    return withAmount(limit, Math.max(1, Math.ceil(wanted / step)) * step);
}

/** The limit a schedule begins with: it counts by calendar month where the person is, and pauses the schedule. */
export function firstMonthlySpendingLimit(basis: WorkSpendingLimitV1['basis'], timeZoneOffsetMinutes: number): WorkSpendingLimitV1 {
    const terms = { period: { kind: 'month', timeZoneOffsetMinutes }, response: 'pause' } as const;
    return basis === 'tokens' ? { ...terms, basis, unit: 'total_tokens', amount: '5000000' }
        : { ...terms, basis, unit: 'cost_usd', amount: '5' };
}

/** A schedule's limit in words: "$5.00 a month". */
export function describeMonthlySpendingLimit(limit: WorkSpendingLimitV1): string {
    const amount = formatLimitAmount(limit);
    switch (limit.basis) {
        case 'tokens': return t('stayInCharge.limitMonthlyTokens', { amount });
        case 'money_billed': return t('stayInCharge.limitMonthlyBilled', { amount });
        case 'value_at_api_prices': return t('stayInCharge.limitMonthlyAtPrices', { amount });
    }
}

function formatLimitAmount(limit: WorkSpendingLimitV1, amount = Number(limit.amount)): string {
    return limit.unit === 'cost_usd' ? formatUsageCost(amount, 'USD')
        : formatWithCachedNumberFormatter(amount, undefined, { notation: 'compact', compactDisplay: 'long', maximumFractionDigits: 2 });
}

/** Three digits, rounded down: an amount just under its limit never reads as though it had reached it. */
function roundUsedDown(used: number): number {
    if (used <= 0) return 0;
    const step = 10 ** (Math.floor(Math.log10(used)) - 2);
    return Number((Math.floor(used / step) * step).toPrecision(3));
}

/** Both amounts are written out, so "2.1 million of 5 million" compares in every language's own large units. */
function describeUsedAgainstLimit(used: number, limit: WorkSpendingLimitV1): string {
    const of = t('stayInCharge.usedOf', { used: formatLimitAmount(limit, roundUsedDown(used)), limit: formatLimitAmount(limit) });
    return limit.unit === 'cost_usd' ? of : t('stayInCharge.limitUsedTokens', { amount: of });
}

/**
 * What a schedule used this month, against its limit: "Used this month: $3.20 of $5.00". It says when more may have been
 * used, and never shows an amount, or a zero, for what isn't known.
 */
export function describeMonthlySpendingUsed(used: number | null, bound: UsageCoverageTotalBound, limit: WorkSpendingLimitV1): string {
    if (used === null || used <= 0 && bound !== 'exact') return t('stayInCharge.limitUsedUnknown');
    const words = describeUsedAgainstLimit(used, limit);
    switch (bound) {
        case 'exact': return t('stayInCharge.limitUsed', { amount: words });
        case 'at_least': return t('stayInCharge.limitUsedAtLeast', { amount: words });
        case 'partial':
        case 'unknown': return t('stayInCharge.limitUsedPartial', { amount: words });
    }
}

/** A job's limit that can't be decided: what is recorded, and what the limit therefore doesn't do. */
export function describeUndecidedWorkLimit(used: number | null, limit: WorkSpendingLimitV1): string {
    if (!used) return t('stayInCharge.limitUndecidedUnknown');
    const amount = describeUsedAgainstLimit(used, limit);
    switch (limit.response) {
        case 'tell': return t('stayInCharge.limitUndecidedTell', { amount });
        case 'ask': return t('stayInCharge.limitUndecidedAsk', { amount });
        case 'pause': return t('stayInCharge.limitUndecidedPause', { amount });
    }
}

/** The limit in words, with what it counts. */
export function describeWorkSpendingLimit(limit: WorkSpendingLimitV1): string {
    const amount = formatLimitAmount(limit);
    switch (limit.basis) {
        case 'tokens': return t('stayInCharge.limitTokens', { amount });
        case 'money_billed': return t('stayInCharge.limitBilled', { amount });
        case 'value_at_api_prices': return t('stayInCharge.limitAtPrices', { amount });
    }
}

/** "8.1 of 12 million": what was used in the unit of its limit, so both numbers compare. */
export function describeUsedOfLimit(used: number, limit: WorkSpendingLimitV1): string {
    if (limit.unit === 'cost_usd') return t('stayInCharge.usedOf', { used: formatUsageCost(used, 'USD'), limit: formatLimitAmount(limit) });
    const amount = Number(limit.amount);
    const size = amount >= 1_000_000_000 ? 1_000_000_000 : amount >= 1_000_000 ? 1_000_000 : amount >= 1000 ? 1000 : 1;
    // Rounded down: a job just under its limit never reads as though it had reached it.
    const shown = Math.floor(used / size * 10) / 10;
    return t('stayInCharge.usedOf', { used: formatWithCachedNumberFormatter(shown, undefined, { maximumFractionDigits: 1 }), limit: formatLimitAmount(limit) });
}
