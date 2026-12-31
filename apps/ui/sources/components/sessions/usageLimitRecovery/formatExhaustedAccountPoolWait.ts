import { t } from '@/text';
import { formatMoment } from '@/utils/datetime/formatMoment';

export function formatExhaustedAccountPoolNextStep(nextCheckAtMs: number | null, nowMs: number): string {
    return nextCheckAtMs === null
        ? t('session.usageLimitRecovery.banner.retryManually')
        : t('session.usageLimitRecovery.banner.retryAt', { time: formatMoment(nextCheckAtMs, nowMs) });
}

export function formatExhaustedAccountPoolWait(nextCheckAtMs: number | null, nowMs: number): string {
    return `${t('multiProviderPools.exhausted')}\n${formatExhaustedAccountPoolNextStep(nextCheckAtMs, nowMs)}`;
}
