import { BrokerPermissionPublicKeyV1Schema, BrokerPermissionRefV1Schema } from '../broker/brokerPermissionReferenceV1.js';
import { exactAnswerPart } from '../json/storedReadSchema.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

export const MACHINE_MAINTENANCE_GET_ACTION_ID_V1 = 'machines.maintenance.get' as const;
export const MACHINE_MAINTENANCE_SET_ACTION_ID_V1 = 'machines.maintenance.set' as const;

export const MAINTENANCE_WINDOW_WEEKDAYS_V1 = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type MaintenanceWindowWeekdayV1 = (typeof MAINTENANCE_WINDOW_WEEKDAYS_V1)[number];

const CLOCK_TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const CALENDAR_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isValidCalendarDate(value: string): boolean {
  const match = CALENDAR_DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const probe = new Date(Date.UTC(year, month - 1, day));
  return probe.getUTCFullYear() === year
    && probe.getUTCMonth() === month - 1
    && probe.getUTCDate() === day;
}

let cachedMaintenanceTimeFormatCtor: typeof Intl.DateTimeFormat | null = null;
const maintenanceDateTimeFormatters = new Map<string, Intl.DateTimeFormat | null>();

function getMaintenanceDateTimeFormatter(timeZone: string): Intl.DateTimeFormat | null {
  const Ctor = typeof Intl !== 'undefined' ? Intl.DateTimeFormat : undefined;
  if (typeof Ctor !== 'function') return null;
  if (cachedMaintenanceTimeFormatCtor !== Ctor) {
    maintenanceDateTimeFormatters.clear();
    cachedMaintenanceTimeFormatCtor = Ctor;
  }
  if (maintenanceDateTimeFormatters.has(timeZone)) {
    return maintenanceDateTimeFormatters.get(timeZone) ?? null;
  }
  try {
    const formatter = new Ctor('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    maintenanceDateTimeFormatters.set(timeZone, formatter);
    return formatter;
  } catch {
    maintenanceDateTimeFormatters.set(timeZone, null);
    return null;
  }
}

function isValidIanaTimeZone(value: string): boolean {
  if (!value || value.trim() !== value) return false;
  return getMaintenanceDateTimeFormatter(value) !== null;
}

function parseClockMinutes(clock: string): number {
  const match = CLOCK_TIME_RE.exec(clock);
  if (!match) throw new Error(`Invalid maintenance clock time: ${clock}`);
  return Number(match[1]) * 60 + Number(match[2]);
}

function previousCalendarDate(dateStr: string): string {
  const match = CALENDAR_DATE_RE.exec(dateStr);
  if (!match) throw new Error(`Invalid maintenance calendar date: ${dateStr}`);
  const prev = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) - 1));
  const y = String(prev.getUTCFullYear()).padStart(4, '0');
  const m = String(prev.getUTCMonth() + 1).padStart(2, '0');
  const d = String(prev.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

const UTC_WEEKDAY_BY_DAY_INDEX: readonly MaintenanceWindowWeekdayV1[] = [
  'sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat',
];

function weekdayForCalendarDate(dateStr: string): MaintenanceWindowWeekdayV1 {
  const match = CALENDAR_DATE_RE.exec(dateStr);
  if (!match) throw new Error(`Invalid maintenance calendar date: ${dateStr}`);
  const utc = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return UTC_WEEKDAY_BY_DAY_INDEX[utc.getUTCDay()]!;
}

const trimmedId = () => z.string().check(z.trim(), z.minLength(1));

export const MaintenanceWindowWeekdayV1Schema = lazyZodSchema(() => z.enum(MAINTENANCE_WINDOW_WEEKDAYS_V1));

export const MaintenanceWindowClockTimeV1Schema = lazyZodSchema(() =>
  z.string().check(z.regex(CLOCK_TIME_RE, 'Expected 24-hour HH:MM time')),
);

export const MaintenanceWindowDateV1Schema = lazyZodSchema(() =>
  z.string().check(z.refine(isValidCalendarDate, 'Expected valid YYYY-MM-DD calendar date')),
);

export const MaintenanceWindowTimeZoneV1Schema = lazyZodSchema(() =>
  z.string().check(z.minLength(1), z.refine(isValidIanaTimeZone, 'Expected valid IANA time zone')),
);

const ScheduleWindowBaseShape = () => ({
  startTime: MaintenanceWindowClockTimeV1Schema,
  endTime: MaintenanceWindowClockTimeV1Schema,
  timeZone: MaintenanceWindowTimeZoneV1Schema,
});

export const MaintenanceWindowScheduleV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('once'),
    date: MaintenanceWindowDateV1Schema,
    ...ScheduleWindowBaseShape(),
  }),
  z.strictObject({
    kind: z.literal('daily'),
    ...ScheduleWindowBaseShape(),
  }),
  z.strictObject({
    kind: z.literal('weekly'),
    daysOfWeek: z.array(MaintenanceWindowWeekdayV1Schema).check(z.minLength(1), z.maxLength(7)),
    ...ScheduleWindowBaseShape(),
  }),
]).check(z.superRefine((value, ctx) => {
  if (value.startTime === value.endTime) {
    ctx.addIssue({
      code: 'custom',
      path: ['endTime'],
      message: 'Maintenance window endTime must differ from startTime',
    });
  }
  if (value.kind === 'weekly') {
    const seen = new Set<string>();
    for (const [index, day] of value.daysOfWeek.entries()) {
      if (seen.has(day)) {
        ctx.addIssue({
          code: 'custom',
          path: ['daysOfWeek', index],
          message: `Duplicate weekday in maintenance window: ${day}`,
        });
      }
      seen.add(day);
    }
  }
})));
export type MaintenanceWindowScheduleV1 = z.infer<typeof MaintenanceWindowScheduleV1Schema>;

/** Canonical maintenance window shared by Managed Servers and Deployments. */
export const MaintenanceWindowV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  schedule: MaintenanceWindowScheduleV1Schema,
}));
export type MaintenanceWindowV1 = z.infer<typeof MaintenanceWindowV1Schema>;

export const MachineMaintenancePolicyModeV1Schema = lazyZodSchema(() => z.enum(['automatic', 'ask', 'off']));
export type MachineMaintenancePolicyModeV1 = z.infer<typeof MachineMaintenancePolicyModeV1Schema>;

export const MachineMaintenanceJobKindV1Schema = lazyZodSchema(() => z.enum(['reboot', 'osUpdates', 'happierUpdates', 'serviceRestart']));
export type MachineMaintenanceJobKindV1 = z.infer<typeof MachineMaintenanceJobKindV1Schema>;

export const MachineMaintenanceGrantsV1Schema = exactAnswerPart(lazyZodSchema(() => z.strictObject({
  reboot: MachineMaintenancePolicyModeV1Schema,
  osUpdates: MachineMaintenancePolicyModeV1Schema,
  happierUpdates: MachineMaintenancePolicyModeV1Schema,
  serviceRestart: z.optional(MachineMaintenancePolicyModeV1Schema),
})));
export type MachineMaintenanceGrantsV1 = z.infer<typeof MachineMaintenanceGrantsV1Schema>;

export const DEFAULT_MACHINE_MAINTENANCE_MODE_V1 = 'ask' satisfies MachineMaintenancePolicyModeV1;

export const DEFAULT_MACHINE_MAINTENANCE_GRANTS_V1: MachineMaintenanceGrantsV1 = Object.freeze({
  reboot: DEFAULT_MACHINE_MAINTENANCE_MODE_V1,
  osUpdates: DEFAULT_MACHINE_MAINTENANCE_MODE_V1,
  happierUpdates: DEFAULT_MACHINE_MAINTENANCE_MODE_V1,
});

const MachineRepairPermissionPinV1Schema = lazyZodSchema(() => z.extend(BrokerPermissionRefV1Schema, {
  brokerId: z.string().check(z.minLength(1)),
  receiptPublicKey: BrokerPermissionPublicKeyV1Schema,
}));
export type MachineRepairPermissionPinV1 = z.output<typeof MachineRepairPermissionPinV1Schema>;

export const MachineMaintenancePolicyV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  window: z.nullable(MaintenanceWindowV1Schema),
  grants: MachineMaintenanceGrantsV1Schema,
  repairPermission: z.optional(MachineRepairPermissionPinV1Schema),
}));
export const MACHINE_AUTOMATIC_RESTART_EVENT_V1 = 'machine-automatic-restart';

const restartIdV1 = () => z.string().check(z.minLength(1), z.maxLength(128));
const restartBootTimeV1 = () => z.number().check(z.int(), z.nonnegative());
export const MachineAutomaticRestartReportV1Schema = lazyZodSchema(() => z.discriminatedUnion('phase', [
  z.strictObject({ phase: z.literal('dispatch'), operationId: restartIdV1(), bootedAt: restartBootTimeV1() }),
  z.strictObject({ phase: z.literal('cancel'), operationId: restartIdV1() }),
  z.strictObject({ phase: z.literal('ready'), bootedAt: restartBootTimeV1() }),
  z.strictObject({ phase: z.literal('start-limit'), occurredAt: z.number().check(z.int(), z.minimum(1)) }),
]));
export type MachineAutomaticRestartReportV1 = z.infer<typeof MachineAutomaticRestartReportV1Schema>;

export type MachineMaintenancePolicyV1 = z.infer<typeof MachineMaintenancePolicyV1Schema>;

export const DEFAULT_MACHINE_MAINTENANCE_POLICY_V1: MachineMaintenancePolicyV1 = Object.freeze({
  v: 1,
  window: null,
  grants: DEFAULT_MACHINE_MAINTENANCE_GRANTS_V1,
});

export const MachineMaintenanceGetInputV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: trimmedId(),
  includeServiceRestart: z.optional(z.literal(true)),
}));
export type MachineMaintenanceGetInputV1 = z.infer<typeof MachineMaintenanceGetInputV1Schema>;

export const MachineMaintenanceGetResultV1Schema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(true),
  machineId: trimmedId(),
  policy: MachineMaintenancePolicyV1Schema,
}));
export type MachineMaintenanceGetResultV1 = z.infer<typeof MachineMaintenanceGetResultV1Schema>;

export const MachineMaintenanceSetInputV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: trimmedId(),
  window: z.optional(z.nullable(MaintenanceWindowV1Schema)),
  includeServiceRestart: z.optional(z.literal(true)),
  grants: z.optional(z.partial(MachineMaintenanceGrantsV1Schema)),
  repairPermission: z.optional(z.nullable(MachineRepairPermissionPinV1Schema)),
}).check(z.refine(input => input.window !== undefined || Object.keys(input.grants ?? {}).length > 0)));
export type MachineMaintenanceSetInputV1 = z.infer<typeof MachineMaintenanceSetInputV1Schema>;

export const MachineMaintenanceSetResultV1Schema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(true),
  machineId: trimmedId(),
  policy: MachineMaintenancePolicyV1Schema,
}));
export type MachineMaintenanceSetResultV1 = z.infer<typeof MachineMaintenanceSetResultV1Schema>;

export const MachineMaintenanceFailureV1Schema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(false),
  error: z.enum(['machine_unavailable', 'machine_access_denied']),
}));
export type MachineMaintenanceFailureV1 = z.infer<typeof MachineMaintenanceFailureV1Schema>;

export type MaintenanceWindowEvaluationV1 =
  | Readonly<{
      inWindow: true;
      occurrenceStartDate: string;
      timeZone: string;
      localDate: string;
      localTime: string;
    }>
  | Readonly<{
      inWindow: false;
      reason: 'outside_window';
      timeZone: string;
      localDate: string;
      localTime: string;
    }>;

function readLocalDateTimeParts(atMs: number, timeZone: string): Readonly<{
  localDate: string;
  localTime: string;
  localMinutes: number;
}> {
  const formatter = getMaintenanceDateTimeFormatter(timeZone);
  if (!formatter) {
    throw new RangeError(`Invalid time zone specified: ${timeZone}`);
  }
  const parts = formatter.formatToParts(new Date(atMs));
  let yearRaw = '';
  let monthRaw = '';
  let dayRaw = '';
  let hourRaw = '';
  let minuteRaw = '';
  for (let i = 0; i < parts.length; i += 1) {
    const entry = parts[i]!;
    if (entry.type === 'year') yearRaw = entry.value;
    else if (entry.type === 'month') monthRaw = entry.value;
    else if (entry.type === 'day') dayRaw = entry.value;
    else if (entry.type === 'hour') hourRaw = entry.value;
    else if (entry.type === 'minute') minuteRaw = entry.value;
  }
  const year = yearRaw.padStart(4, '0');
  const month = monthRaw.padStart(2, '0');
  const day = dayRaw.padStart(2, '0');
  const rawHour = Number(hourRaw);
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(minuteRaw);
  return {
    localDate: `${year}-${month}-${day}`,
    localTime: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
    localMinutes: hour * 60 + minute,
  };
}

function scheduleMatchesStartDate(schedule: MaintenanceWindowScheduleV1, startDate: string): boolean {
  if (schedule.kind === 'daily') return true;
  if (schedule.kind === 'once') return schedule.date === startDate;
  return schedule.daysOfWeek.includes(weekdayForCalendarDate(startDate));
}

/**
 * Canonical occurrence/window evaluator consumed by Managed Servers and Deployments.
 * Half-open interval [startTime, endTime) in the schedule's IANA time zone.
 * Overnight windows (endTime < startTime) identify their occurrence by the local start date.
 */
export function evaluateMaintenanceWindowV1(
  window: MaintenanceWindowV1,
  atMs: number,
): MaintenanceWindowEvaluationV1 {
  const { schedule } = window;
  const { localDate, localTime, localMinutes } = readLocalDateTimeParts(atMs, schedule.timeZone);
  const startMinutes = parseClockMinutes(schedule.startTime);
  const endMinutes = parseClockMinutes(schedule.endTime);

  if (startMinutes < endMinutes) {
    if (localMinutes >= startMinutes && localMinutes < endMinutes && scheduleMatchesStartDate(schedule, localDate)) {
      return {
        inWindow: true,
        occurrenceStartDate: localDate,
        timeZone: schedule.timeZone,
        localDate,
        localTime,
      };
    }
  } else {
    if (localMinutes >= startMinutes && scheduleMatchesStartDate(schedule, localDate)) {
      return {
        inWindow: true,
        occurrenceStartDate: localDate,
        timeZone: schedule.timeZone,
        localDate,
        localTime,
      };
    }
    const yesterday = previousCalendarDate(localDate);
    if (localMinutes < endMinutes && scheduleMatchesStartDate(schedule, yesterday)) {
      return {
        inWindow: true,
        occurrenceStartDate: yesterday,
        timeZone: schedule.timeZone,
        localDate,
        localTime,
      };
    }
  }

  return {
    inWindow: false,
    reason: 'outside_window',
    timeZone: schedule.timeZone,
    localDate,
    localTime,
  };
}

export type MachineMaintenanceAdmissionV1 =
  | Readonly<{
      admitted: true;
      mode: 'automatic' | 'ask';
      occurrenceStartDate: string;
      window: Extract<MaintenanceWindowEvaluationV1, { inWindow: true }>;
    }>
  | Readonly<{
      admitted: false;
      mode: 'off';
      reason: 'policy_off';
    }>
  | Readonly<{
      admitted: false;
      mode: 'ask';
      reason: 'approval_required';
    }>
  | Readonly<{
      admitted: false;
      mode: 'automatic' | 'ask';
      reason: 'window_not_configured';
    }>
  | Readonly<{
      admitted: false;
      mode: 'automatic' | 'ask';
      reason: 'outside_window';
      window: Extract<MaintenanceWindowEvaluationV1, { inWindow: false }>;
    }>
  | Readonly<{
      admitted: false;
      mode: 'automatic' | 'ask';
      reason: 'occurrence_already_consumed';
      occurrenceStartDate: string;
      window: Extract<MaintenanceWindowEvaluationV1, { inWindow: true }>;
    }>;

/**
 * Canonical per-job maintenance admission decision.
 * Decides Automatically / Ask me / Off, active window occurrence, and at-most-once-per-occurrence.
 */
export function admitMachineMaintenanceJobV1(input: Readonly<{
  policy: MachineMaintenancePolicyV1 | null | undefined;
  job: MachineMaintenanceJobKindV1;
  atMs: number;
  consumedOccurrenceStartDates?: readonly string[];
  approved?: true;
}>): MachineMaintenanceAdmissionV1 {
  const mode = input.policy?.grants[input.job] ?? DEFAULT_MACHINE_MAINTENANCE_MODE_V1;
  if (mode === 'off') return { admitted: false, mode: 'off', reason: 'policy_off' };
  if (mode === 'ask' && !input.approved) return { admitted: false, mode, reason: 'approval_required' };
  if (!input.policy?.window) return { admitted: false, mode, reason: 'window_not_configured' };

  const evaluation = evaluateMaintenanceWindowV1(input.policy.window, input.atMs);
  if (!evaluation.inWindow) {
    return { admitted: false, mode, reason: 'outside_window', window: evaluation };
  }
  if (input.consumedOccurrenceStartDates?.includes(evaluation.occurrenceStartDate)) {
    return {
      admitted: false,
      mode,
      reason: 'occurrence_already_consumed',
      occurrenceStartDate: evaluation.occurrenceStartDate,
      window: evaluation,
    };
  }
  return {
    admitted: true,
    mode,
    occurrenceStartDate: evaluation.occurrenceStartDate,
    window: evaluation,
  };
}
