import { t } from '@/text';
import { formatMoment } from '@/utils/datetime/formatMoment';

export function formatExhaustedAccountPoolWait(nextCheckAtMs: number | null, nowMs: number): string {
    const nextStep = nextCheckAtMs === null
        ? t('session.usageLimitRecovery.banner.retryManually')
        : t('session.usageLimitRecovery.banner.retryAt', { time: formatMoment(nextCheckAtMs, nowMs) });
    return `${t('multiProviderPools.exhausted')}\n${nextStep}`;
}
