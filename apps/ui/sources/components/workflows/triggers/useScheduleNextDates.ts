import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { buildTriggerDefinition, type TriggerWhenValue } from './sessionTriggerForm';
import { useProposedScheduleOccurrence } from './useProposedScheduleOccurrence';

type SchedulePreview = ReturnType<typeof useProposedScheduleOccurrence>;

/**
 * The next dates a monthly schedule falls on, in its own time zone, as the scheduler computed them; a Home that
 * only knows the first one gives one date. Null for every other schedule and while nothing is asked.
 */
export function useScheduleNextDates(
    when: Extract<TriggerWhenValue, { kind: 'schedule' }>,
    /** The host's own read of this draft; without one the dates are read here. */
    preview?: SchedulePreview,
    accountLifetime?: ServerAccountScopeLifetime | null,
): Readonly<{ text: string; failed: boolean }> | null {
    const monthly = when.schedule?.repeat === 'monthlyWeekday';
    const definition = monthly && preview === undefined ? buildTriggerDefinition({ when, enabled: true, sessionId: null }) : null;
    const read = useProposedScheduleOccurrence(definition?.kind === 'schedule' ? definition.schedule : null, accountLifetime);
    const shown = preview === undefined ? read : preview;
    if (!monthly || shown === null) return null;
    switch (shown.status) {
        case 'loading': return { text: t('common.loading'), failed: false };
        case 'failed': return { text: shown.message, failed: true };
        case 'invalid_schedule': return { text: t('workflows.triggers.popover.invalidSchedule'), failed: true };
        case 'ready': return { failed: false, text: joinHappierFacts(...(shown.nextRunAts?.length ? shown.nextRunAts : [shown.nextRunAt]).map(at =>
            formatWithCachedDateTimeFormatter(at, undefined, { day: 'numeric', month: 'short', timeZone: when.timezone ?? 'UTC' })
                // A date never breaks inside itself ("1 de fev.").
                .replace(/ /g, '\u00a0'))) };
    }
}
