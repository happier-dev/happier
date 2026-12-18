import { createHash } from 'node:crypto';

import type { AutomationScheduleSchema } from '@happier-dev/protocol/automations/automationSchedule';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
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

export function privateBrokerOccurrenceOperationId(domain: string,
    { homeId, accountId, triggerId }: Readonly<{ homeId: string; accountId: string; triggerId: string }>,
    scheduledFor: number,
) {
    const digest = createHash('sha256').update(createCanonicalJsonSigningInput([
        domain, homeId, accountId, triggerId, scheduledFor,
    ])).digest('hex');
    return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-8${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
}
