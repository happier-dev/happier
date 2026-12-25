import type { AutomationScheduleSchema } from '@happier-dev/protocol/automations/automationSchedule';
import type { z } from 'zod/mini';

import { computeNextDueAtForAutomation } from '@/app/automations/automationSchedulingService';

export function isPrivateBrokerDueOccurrence(
    { schedule, startsAt }: Readonly<{ schedule: z.output<typeof AutomationScheduleSchema>; startsAt: number }>,
    scheduledFor: number,
    now: number,
) {
    if (scheduledFor < startsAt || scheduledFor > now) return false;
    if (schedule.kind === 'once') return scheduledFor === schedule.scheduledAt;
    return computeNextDueAtForAutomation({ now: new Date(scheduledFor - 1), scheduleKind: schedule.kind,
        everyMs: schedule.everyMs, scheduleExpr: schedule.scheduleExpr, timezone: schedule.timezone,
        intervalAnchor: new Date(startsAt),
    })?.getTime() === scheduledFor;
}
