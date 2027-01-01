import { t } from '@/text';
import { formatCalendarDate } from '@/utils/datetime/cachedIntlFormatters';

export function publicLinkExpiryDate(days: number): number;
export function publicLinkExpiryDate(days: number | null | undefined): number | null | undefined;
export function publicLinkExpiryDate(days: number | null | undefined): number | null | undefined {
    return typeof days === 'number' ? Date.now() + days * 86_400_000 : days;
}

export function describePublicLinkExpiry(expiresAt: number | null): string {
    if (expiresAt === null) return t('session.collaboration.pane.linkNeverExpires');
    return t('session.collaboration.pane.linkExpires', { date: formatCalendarDate(expiresAt) });
}
