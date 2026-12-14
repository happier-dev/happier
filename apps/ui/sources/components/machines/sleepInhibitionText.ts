import { t } from '@/text';

import type { SleepInhibitionPresentation } from '@/sync/domains/machines/sleepInhibitionPresentation';

/**
 * One wording for the machine list badge and the machine settings detail, so
 * the same window is never described as indefinite in one place and expiring
 * in another.
 */
export function describeSleepInhibition(presentation: SleepInhibitionPresentation | null): string {
    if (!presentation) return t('machine.notifications.unknown');
    switch (presentation.phase) {
        case 'inactive':
            return t('machine.notifications.telemetrySleepInactive');
        case 'indefinite':
            return t('machine.notifications.telemetrySleepIndefinite', { provider: presentation.provider });
        case 'active':
            return t('machine.notifications.telemetrySleepRemaining', {
                provider: presentation.provider,
                minutes: Math.max(1, Math.ceil((presentation.remainingMs ?? 0) / 60_000)),
            });
        case 'expired':
            return t('machine.notifications.telemetrySleepExpired');
    }
}
