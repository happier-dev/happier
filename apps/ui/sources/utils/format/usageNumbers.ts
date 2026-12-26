import { getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';
import {
    formatTokenCount as formatSharedTokenCount,
    formatTokenCountLong as formatSharedTokenCountLong,
    formatUsageCost as formatSharedUsageCost,
} from '@happier-dev/protocol/usage/usageFormatting';

/** Usage reads the selected app language, including when it differs from the device's. */
export function formatTokenCount(value: number | null, locales: Intl.LocalesArgument = getAppFormattingLocale()): string {
    return formatSharedTokenCount(value, locales);
}

export function formatTokenCountLong(value: number | null, locales: Intl.LocalesArgument = getAppFormattingLocale()): string {
    return formatSharedTokenCountLong(value, locales);
}

export function formatUsageCost(usd: number | null, currency: string, locales: Intl.LocalesArgument = getAppFormattingLocale()): string {
    return formatSharedUsageCost(usd, currency, locales);
}

export { formatPercent, formatIdentifierLabel }
    from '@happier-dev/protocol/usage/usageFormatting';
