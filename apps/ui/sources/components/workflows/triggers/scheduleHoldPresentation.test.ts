import { describe, expect, it, vi } from 'vitest';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock();
});

const { presentScheduleHold, presentSpendingLimitPause, readTriggerScheduleHold } =
  await import('./scheduleHoldPresentation');
const { formatNextScheduledRun, formatNextScheduledRunTime } =
  await import('./formatTriggerSummary');

const { formatCalendarDate } = await import('./triggerSchedule');
const { t: textKey } = await import('@/text');

const triggerId = AutomationTriggerIdSchema.parse('hourly-trigger');
const reasonOnly = { triggerId, reason: 'open_occurrence' as const };
const running = { ...reasonOnly, runId: 'run-7', runState: 'running' as const };
const interrupted = {
  ...reasonOnly,
  runId: 'run-8',
  runState: 'interrupted' as const,
};

const now = 1_700_000_000_000;

describe('presentScheduleHold', () => {
  it('says a schedule waits for its running previous run and links that run', () => {
    expect(presentScheduleHold(running, now - 1, now)).toEqual({
      text: 'workflows.triggers.row.heldByRun',
      short: 'workflows.triggers.row.heldShort',
      runId: 'run-7',
    });
  });

  it('says nothing about an interrupted previous run, which holds nothing', () => {
    expect(presentScheduleHold(interrupted, now - 1, now)).toBeNull();
    expect(presentScheduleHold(running, now - 1, now, { id: 'run-7', state: 'interrupted' })).toBeNull();
  });

  it('says at once that access to the computer ended, with no run to open', () => {
    expect(presentScheduleHold({ triggerId, reason: 'machine_access_ended' }, now + 5 * 60_000, now)).toEqual({
      text: 'workflows.triggers.row.heldByEndedAccess',
      short: 'workflows.triggers.row.heldByEndedAccessShort',
    });
  });

  it.each([['machine_restricted', 'heldByRestricted'], ['sign_in_ended', 'heldByEndedSignIn'], ['signed_out', 'heldBySignOut']] as const)(
    'says at once why the computer has no sign-in: %s', (reason, key) => {
      expect(presentScheduleHold({ triggerId, reason }, now + 5 * 60_000, now)).toEqual({
        text: `workflows.triggers.row.${key}`, short: `workflows.triggers.row.${key}Short` });
    });

  it('presents nothing without a hold, and only reads the hold of the asked trigger', () => {
    expect(presentScheduleHold(undefined, null, now)).toBeNull();
    expect(
      readTriggerScheduleHold({ scheduleHolds: [running] }, 'other-trigger'),
    ).toBeUndefined();
    expect(
      readTriggerScheduleHold({ scheduleHolds: [running] }, triggerId),
    ).toBe(running);
    expect(readTriggerScheduleHold({}, triggerId)).toBeUndefined();
  });
});

describe('presentSpendingLimitPause', () => {
  // The first instant of February for a limit set two hours ahead of UTC: still January in UTC.
  const until = Date.UTC(2027, 0, 31, 22);
  const paused = (facts: { pausedUntil: number; pauseSource?: 'spending_limit' }, timeZoneOffsetMinutes = 120) => ({
    triggers: [{ id: triggerId, revision: 1, enabled: true, createdAt: 1, updatedAt: 1, nextRunAt: until, kind: 'schedule',
      schedule: { kind: 'cron', scheduleExpr: '0 9 1 * *', everyMs: null, timezone: null }, triggerDefinitionEnvelope: null, ...facts }],
    context: { executionTarget: { kind: 'session' }, spendingLimits: { [triggerId]: { basis: 'money_billed', unit: 'cost_usd', amount: '5',
      period: { kind: 'month', timeZoneOffsetMinutes }, response: 'pause' } } },
  } satisfies Pick<WorkflowTriggerSetV1, 'triggers' | 'context'>);

  it('names the first of the month its limit counts by, until that day comes', () => {
    const set = paused({ pausedUntil: until, pauseSource: 'spending_limit' });
    const date = formatCalendarDate({ month: 2, day: 1 });
    expect(presentSpendingLimitPause(set, triggerId, until - 1)).toEqual({
      text: textKey('stayInCharge.limitMonthlyPaused', { date }), short: textKey('stayInCharge.limitMonthlyPausedShort', { date }) });
    expect(presentSpendingLimitPause(set, triggerId, until)).toBeNull();
  });

  it('says nothing of a limit when a person paused it', () => {
    expect(presentSpendingLimitPause(paused({ pausedUntil: until }), triggerId, until - 1)).toBeNull();
  });
});

describe('next scheduled run with a hold', () => {
  const hold = presentScheduleHold(running, now - 1, now);

  it('replaces Pending with the reason once the occurrence is due', () => {
    expect(formatNextScheduledRun(now - 1, true, now, hold)).toBe(
      'workflows.triggers.row.heldByRun',
    );
    expect(formatNextScheduledRun(null, true, now, hold)).toBe(
      'workflows.triggers.row.heldByRun',
    );
    expect(formatNextScheduledRunTime(now - 1, true, now, hold)).toBe(
      'workflows.triggers.row.heldShort',
    );
  });

  it('keeps Pending, a future time and Off unchanged otherwise', () => {
    expect(formatNextScheduledRun(now - 1, true, now)).toBe(
      'automations.list.nextRunPending',
    );
    expect(
      formatNextScheduledRunTime(now + 5 * 60_000, true, now,
        presentScheduleHold(running, now + 5 * 60_000, now)),
    ).not.toBe('workflows.triggers.row.heldShort');
    expect(formatNextScheduledRun(now - 1, false, now, hold)).toBe(
      'automations.list.noNextRun',
    );
  });
});
