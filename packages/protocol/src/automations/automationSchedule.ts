import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import type { AutomationRunCause } from './automationRunCause.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';

export const AUTOMATION_OVERLAP_POLICIES_V1 = [
  'skip_duplicate',
  'keep_latest',
  'queue_all',
  'allow_concurrent',
] as const;
export const AutomationOverlapPolicyV1Schema = lazyZodSchema(() => z.enum(AUTOMATION_OVERLAP_POLICIES_V1));
export type AutomationOverlapPolicyV1 = z.infer<typeof AutomationOverlapPolicyV1Schema>;

export const AutomationOnceScheduleSchema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('once'),
  scheduledAt: z.number().check(z.int(), z.nonnegative(), z.refine(value => Number.isFinite(new Date(value).getTime()), 'Invalid schedule instant')),
}));

/** Persisted schedule value, shared by trigger definitions and deliberate setup preferences. */
export const AutomationScheduleSchema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  AutomationOnceScheduleSchema,
  z.strictObject({ kind: z.literal('cron'), scheduleExpr: z.string(), everyMs: z.null(), timezone: z.nullable(z.string()) }),
  z.strictObject({ kind: z.literal('interval'), scheduleExpr: z.null(), everyMs: z.number().check(z.int()), timezone: z.nullable(z.string()) }),
]));

/** The Home reads a hosted Data View at most this often. */
export const HOSTED_DATA_VIEW_MIN_INTERVAL_MS = 15 * 60_000;

export type AutomationScheduleFields = Readonly<{
  scheduleKind: 'cron' | 'interval' | 'once';
  scheduleExpr: string | null;
  everyMs: number | null;
  timezone: string | null;
  scheduledAt: Date | null;
}>;

export function resolveAutomationCronTimezone(timezone?: string | null): string {
  return timezone?.trim() || 'UTC';
}

/** The schedule zone available to defaults at an occurrence's due instant. */
export function resolveAutomationScheduleOccurrenceTimezone(
  scheduleKind: AutomationScheduleFields['scheduleKind'],
  timezone?: string | null,
): string | null {
  if (scheduleKind === 'cron') return resolveAutomationCronTimezone(timezone);
  if (scheduleKind === 'once') return null;

  // Retained intervals can store arbitrary text because their cadence is elapsed time.
  const intervalZone = timezone?.trim();
  if (!intervalZone) return null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: intervalZone });
    return intervalZone;
  } catch {
    return null;
  }
}

/** The frozen instant used for calendar defaults on a schedule date or saved Run now. */
export function readAutomationCalendarInputTime(cause: AutomationRunCause | undefined): number | undefined {
  if (cause?.kind === 'manual') return cause.invokedAt;
  return cause?.kind === 'trigger' && cause.triggerKind === 'schedule' ? cause.evidence.scheduledFor : undefined;
}

/** The whole calendar month before the one an instant falls in, as that zone's own dates. */
export function previousCalendarMonth(at: number, timeZone: string | undefined): Readonly<{ startDate: string; endDate: string }> | undefined {
  if (timeZone === undefined) return undefined;
  const due = new Date(at);
  if (!Number.isFinite(due.getTime())) return undefined;
  const localMonth = new Intl.DateTimeFormat('en-US', { timeZone, calendar: 'iso8601', year: 'numeric', month: 'numeric' })
    .formatToParts(due);
  const year = Number(localMonth.find(part => part.type === 'year')?.value);
  const month = Number(localMonth.find(part => part.type === 'month')?.value);
  const day = new Date(0);
  day.setUTCFullYear(year, month - 2, 1);
  const startDate = day.toISOString().slice(0, 10);
  day.setUTCFullYear(year, month - 1, 0);
  return { startDate, endDate: day.toISOString().slice(0, 10) };
}

type AutomationScheduleValue = z.infer<typeof AutomationOnceScheduleSchema>
  | Readonly<{ kind: 'cron'; scheduleExpr: string; timezone?: string | null }>
  | Readonly<{ kind: 'interval'; everyMs: number; timezone?: string | null }>;

/** The schedule fields written by Home and compared on a create replay. */
export function automationScheduleFields(schedule: AutomationScheduleValue): AutomationScheduleFields {
  return {
    scheduleKind: schedule.kind,
    scheduleExpr: schedule.kind === 'cron' ? schedule.scheduleExpr : null,
    everyMs: schedule.kind === 'interval' ? schedule.everyMs : null,
    timezone: schedule.kind === 'once' ? null : schedule.timezone ?? null,
    scheduledAt: schedule.kind === 'once' ? new Date(schedule.scheduledAt) : null,
  };
}

export function hasSameAutomationScheduleFields(
    current: Readonly<{
        scheduleKind: "cron" | "interval" | "once" | null;
        scheduleExpr: string | null;
        everyMs: number | null;
        timezone: string | null;
        scheduledAt?: Date | null;
    }>,
    next: AutomationScheduleFields,
): boolean {
    return current.scheduleKind === next.scheduleKind
        && current.scheduleExpr === next.scheduleExpr
        && current.everyMs === next.everyMs
        && (current.scheduledAt?.getTime() ?? null) === (next.scheduledAt?.getTime() ?? null)
        && current.timezone === next.timezone;
}

/** Read-only draft evaluation through the Automation query owner; never saves a trigger. */
export const AutomationSchedulePreviewRequestSchema = lazyZodSchema(() => z.strictObject({
  proposedSchedule: AutomationScheduleSchema,
}));
const automationSchedulePreviewReady = lazyZodSchema(() => z.strictObject({ status: z.literal('ready'), nextRunAt: z.number() }));
const automationSchedulePreviewInvalid = lazyZodSchema(() => z.strictObject({ status: z.literal('invalid_schedule') }));
export const AutomationSchedulePreviewResultSchema = createAnswerReadSchema(lazyZodSchema(() => z.discriminatedUnion('status', [
  automationSchedulePreviewReady, automationSchedulePreviewInvalid,
])));
export type AutomationSchedulePreviewResult = z.infer<typeof AutomationSchedulePreviewResultSchema>;

export const AUTOMATION_SCHEDULE_PREVIEW_QUERY_V2 = 'schedulePreviewV2';
/** The opted-in result can also read a Home that only knows about the first occurrence. */
export const AutomationSchedulePreviewResultV2Schema = createAnswerReadSchema(lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ ...automationSchedulePreviewReady.shape, nextRunAts: z.optional(z.array(z.number())) }), automationSchedulePreviewInvalid,
])));
export type AutomationSchedulePreviewResultV2 = z.infer<typeof AutomationSchedulePreviewResultV2Schema>;

export const AUTOMATION_PREFERRED_SLOT_PATH_V1 = '/v3/automations/schedule/preferred-slot';
/** Local wall-clock preferences and occupied instants supplied by an authorized caller. */
export const AutomationPreferredSlotRequestV1Schema = lazyZodSchema(() => z.strictObject({
  timeZone: z.string().check(z.minLength(1)),
  preferredTimes: z.array(z.string().check(z.regex(/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/))).check(z.minLength(1)),
  occupied: z.array(AutomationOnceScheduleSchema.shape.scheduledAt),
  /** The first instant that may be offered, for a day the person chose; absent, the search starts now. */
  notBefore: z.optional(AutomationOnceScheduleSchema.shape.scheduledAt),
}));
export type AutomationPreferredSlotRequestV1 = z.infer<typeof AutomationPreferredSlotRequestV1Schema>;
