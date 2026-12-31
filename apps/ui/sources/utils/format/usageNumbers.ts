import { getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';
import {
    formatTokenCount as formatSharedTokenCount,
    formatTokenCountLong as formatSharedTokenCountLong,
    formatUsageCost as formatSharedUsageCost,
    type UsageCostStyle,
} from '@happier-dev/protocol/usage/usageFormatting';

/** Usage reads the selected app language, including when it differs from the device's. */
export function formatTokenCount(value: number | null, locales: Intl.LocalesArgument = getAppFormattingLocale()): string {
    return formatSharedTokenCount(value, locales);
}

export function formatTokenCountLong(value: number | null, locales: Intl.LocalesArgument = getAppFormattingLocale()): string {
    return formatSharedTokenCountLong(value, locales);
}

export function formatUsageCost(usd: number | null, currency: string, locales: Intl.LocalesArgument = getAppFormattingLocale(),
    style: UsageCostStyle = 'exact'): string {
    return formatSharedUsageCost(usd, currency, locales, style);
}

/** "$38", "$4.80": whole from ten up. For lists whose rows keep the exact amount in their reading or opened detail. */
export function formatUsageCostShort(usd: number | null, currency: string): string {
    return formatUsageCost(usd, currency, undefined, 'short');
}

export { formatPercent, formatIdentifierLabel }
    from '@happier-dev/protocol/usage/usageFormatting';
