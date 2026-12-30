import * as React from 'react';
import { resolveUsageCalendarInstant } from '@happier-dev/protocol/usage/usageCalendar';

import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { projectScheduledWorkflowRows } from '@/components/workflows/triggers/scheduledWorkflowRows';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { useHostActivelyViewed } from '@/utils/runtime/useHostActivelyViewed';
import { selectUsageLaterToday } from './usageHowYouWorkPresentation';

const ACCOUNT_SCHEDULE = { scope: 'account_all' } as const;

/** The Account's scheduled runs still ahead today on the Usage clock, read once for the day and its Later today. */
export function useUsageLaterToday(serverId: string, timeZoneOffsetMinutes: number, shown: boolean) {
  const presented = useLayoutPresentationActive();
  const viewed = useHostActivelyViewed();
  const active = useActiveServerAccountScopeLifetime();
  const enabled = shown && presented && active !== null && areServerProfileIdentifiersEquivalent(active.scope.serverId, serverId);
  const read = useWorkflowTriggerSets(enabled ? ACCOUNT_SCHEDULE : null);
  const schedule = React.useMemo(() => projectScheduledWorkflowRows(read.sets), [read.sets]);
  const deadline = React.useCallback((nowMs: number) => {
    const next = schedule.find(({ trigger }) => trigger.nextRunAt !== null && trigger.nextRunAt > nowMs)?.trigger.nextRunAt;
    if (next == null) return null;
    const nextDaybreak = resolveUsageCalendarInstant(next, timeZoneOffsetMinutes).bucketStartMs;
    return nextDaybreak > nowMs ? nextDaybreak : next;
  }, [schedule, timeZoneOffsetMinutes]);
  const nowMs = useSessionListRuntimeDeadlineNowMs(deadline, enabled && viewed && read.status === 'ready');
  const points = React.useMemo(() => selectUsageLaterToday(schedule, nowMs, timeZoneOffsetMinutes),
    [schedule, nowMs, timeZoneOffsetMinutes]);
  // It draws its coverage until the read settles, then only when a run is still ahead today.
  return { enabled, read, nowMs, points, draws: enabled && (read.status !== 'ready' || points.length > 0) };
}

export type UsageLaterTodayRead = ReturnType<typeof useUsageLaterToday>;
