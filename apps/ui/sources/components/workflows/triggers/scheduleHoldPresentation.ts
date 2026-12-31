import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { t } from '@/text';

import { formatCalendarDate } from './triggerSchedule';

export type ScheduleHold = NonNullable<
  WorkflowTriggerSetV1['scheduleHolds']
>[number];

/**
 * Why a recurring schedule is not starting its next run, as every trigger surface says it. The
 * scheduler starts one run at a time, so a due schedule waits while an earlier run is still open.
 * Detailed schedule rows name the Run holding the schedule. Without access to any of its computers, or without a sign-in on
 * somebody else's, it can't start at all.
 */
export type ScheduleHoldPresentation = Readonly<{
  /** The sentence for a row's status line. */
  text: string;
  /** The same state for a compact trailing time slot. */
  short: string;
  /** The Run that holds the schedule, when one does. */
  runId?: string;
}>;

const COMPUTER_HOLD_KEYS = {
  machine_access_ended: { text: 'workflows.triggers.row.heldByEndedAccess', short: 'workflows.triggers.row.heldByEndedAccessShort' },
  machine_restricted: { text: 'workflows.triggers.row.heldByRestricted', short: 'workflows.triggers.row.heldByRestrictedShort' },
  sign_in_ended: { text: 'workflows.triggers.row.heldByEndedSignIn', short: 'workflows.triggers.row.heldByEndedSignInShort' },
  signed_out: { text: 'workflows.triggers.row.heldBySignOut', short: 'workflows.triggers.row.heldBySignOutShort' },
} as const satisfies Record<Exclude<ScheduleHold['reason'], 'open_occurrence'>, Readonly<{ text: string; short: string }>>;

export function readTriggerScheduleHold(
  set: Pick<WorkflowTriggerSetV1, 'scheduleHolds'> | null | undefined,
  triggerId: string | null | undefined,
): ScheduleHold | undefined {
  if (!set?.scheduleHolds || !triggerId) return undefined;
  return set.scheduleHolds.find((hold) => hold.triggerId === triggerId);
}

/**
 * A schedule whose monthly limit was reached rests until that limit's next month, or until the person resumes it. The
 * day is the limit's own, so it reads as the first of the month wherever the person is now.
 */
export function presentSpendingLimitPause(
  set: Pick<WorkflowTriggerSetV1, 'triggers' | 'context'> | null | undefined,
  triggerId: string | null | undefined,
  nowMs: number,
): ScheduleHoldPresentation | null {
  const trigger = set?.triggers.find((candidate) => candidate.id === triggerId);
  if (trigger?.kind !== 'schedule' || trigger.pauseSource !== 'spending_limit'
    || trigger.pausedUntil === undefined || trigger.pausedUntil <= nowMs) return null;
  const period = set?.context?.spendingLimits?.[trigger.id]?.period;
  const offsetMinutes = period?.kind === 'month' ? period.timeZoneOffsetMinutes : -new Date(trigger.pausedUntil).getTimezoneOffset();
  const day = new Date(trigger.pausedUntil + offsetMinutes * 60_000);
  const date = formatCalendarDate({ month: day.getUTCMonth() + 1, day: day.getUTCDate() });
  return { text: t('stayInCharge.limitMonthlyPaused', { date }), short: t('stayInCharge.limitMonthlyPausedShort', { date }) };
}

/** The first held trigger of a set, for a row that speaks for the whole set (a retained 0.2 set). */
export function readSetScheduleHold(
  set: Pick<WorkflowTriggerSetV1, 'scheduleHolds' | 'triggers'>,
): ScheduleHold | undefined {
  return set.scheduleHolds?.find((hold) =>
    set.triggers.some((trigger) => trigger.id === hold.triggerId),
  );
}

/**
 * The hold a schedule says now, or null: only once a time is due. A run that was interrupted meanwhile
 * holds nothing any more.
 */
export function presentScheduleHold(
  hold: ScheduleHold | null | undefined,
  nextRunAt: number | null,
  nowMs: number,
  holdingRun?: Pick<WorkflowRunSummaryV1, 'id' | 'state'> | null,
): ScheduleHoldPresentation | null {
  if (!hold) return null;
  if (hold.reason !== 'open_occurrence') {
    const { text, short } = COMPUTER_HOLD_KEYS[hold.reason];
    return { text: t(text), short: t(short) };
  }
  if (!('runId' in hold)) return null;
  const state = holdingRun?.id === hold.runId ? holdingRun.state : hold.runState;
  if (state === 'interrupted' || (nextRunAt !== null && nextRunAt > nowMs)) return null;
  return {
    text: t('workflows.triggers.row.heldByRun'),
    short: t('workflows.triggers.row.heldShort'),
    runId: hold.runId,
  };
}
