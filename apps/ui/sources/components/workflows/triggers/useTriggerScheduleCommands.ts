import { useRef } from 'react';

import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { t } from '@/text';
import type { PluginUiJsonValueV1 } from '@happier-dev/protocol/plugins/ui';
import { isRecord } from '@happier-dev/protocol/common/records';
import { AutomationIntervalDurationMsV1Schema } from '@happier-dev/protocol/automations/automationColumnBoundsV1';
import { monthlyDayId, monthlyDayOptions, weekdayName } from './formatTriggerSummary';
import { readDeviceTimeZone, type TriggerWhenValue } from './sessionTriggerForm';
import { buildSimpleScheduleCron, formatScheduleTimeInput, parseScheduleTime, parseSimpleSchedule, readTriggerIntervalUnit,
    SIMPLE_SCHEDULE_REPEATS, SIMPLE_SCHEDULE_WEEKDAYS, TRIGGER_INTERVAL_UNIT_MS, type SimpleSchedule, type TriggerIntervalUnit } from './triggerSchedule';

const REPEAT_LABEL_KEYS = { daily: 'everyDay', weekdays: 'weekdays', weekly: 'weekly' } as const;
const INTERVAL_UNITS = Object.keys(TRIGGER_INTERVAL_UNIT_MS) as TriggerIntervalUnit[];

function readIntervalDuration(value: string, unit: TriggerIntervalUnit): number | null {
    if (!/^\d+$/u.test(value.trim())) return null;
    const parsed = AutomationIntervalDurationMsV1Schema.safeParse(Number(value) * TRIGGER_INTERVAL_UNIT_MS[unit]);
    return parsed.success ? parsed.data : null;
}

function readScheduleTimezone(value: string): string | null {
    const timezone = value.trim();
    try {
        new Intl.DateTimeFormat(undefined, { timeZone: timezone });
        return timezone;
    } catch (error) {
        if (error instanceof RangeError) return null;
        throw error;
    }
}

/** The controlled schedule draft is shared by its visible fields and mounted commands. */
export function useTriggerScheduleCommands(props: Readonly<{
    currentUiContextCommandScope?: string;
    recurringTimezoneFixed?: boolean;
    /** What only makes sense again and again, such as nightly backups, offers no single time. */
    recurringOnly?: boolean;
    when: Extract<TriggerWhenValue, { kind: 'schedule' }>;
    onChange: (next: TriggerWhenValue) => void;
}>) {
    const { when, currentUiContextCommandScope: scope } = props;
    const expressionDraftRef = useRef<(() => string) | null>(null);
    const customCron = when.once === undefined && when.schedule === null && when.everyMs === undefined;
    const timezone = when.timezone ?? 'UTC';
    const canChangeTimezone = when.once === undefined && when.everyMs === undefined && props.recurringTimezoneFixed !== true;
    const repeatValue = when.once ? 'once' : when.schedule?.repeat ?? (when.everyMs === undefined ? 'custom' : 'interval');
    const intervalUnit = when.everyMs === undefined ? null : when.intervalUnit ?? readTriggerIntervalUnit(when.everyMs);
    const interval = intervalUnit === null || when.everyMs === undefined ? null : {
        amount: String(when.everyMs / TRIGGER_INTERVAL_UNIT_MS[intervalUnit]),
        unit: intervalUnit,
        units: INTERVAL_UNITS.map(id => ({ id, title: t(`workflows.triggers.popover.interval.${id}`) })),
    };
    const authoredRepeats = [
        ...(props.recurringOnly ? [] : [{ id: 'once', label: t('workflows.triggers.once.label') }]),
        { id: 'interval', label: t('workflows.triggers.popover.interval.mode') },
        ...SIMPLE_SCHEDULE_REPEATS.map(repeat => ({ id: repeat, label: t(`workflows.triggers.popover.${REPEAT_LABEL_KEYS[repeat]}`) })),
        { id: 'monthlyWeekday', label: t('workflows.triggers.popover.monthly') },
        { id: 'custom', label: t('newSession.automationChip.cron') },
    ];
    const retainedRepeat = repeatValue === 'hourly' ? t('workflows.triggers.popover.everyHour') : null;
    const repeatOptions = retainedRepeat === null ? authoredRepeats : [{ id: repeatValue, label: retainedRepeat }, ...authoredRepeats];
    const readValue = (input?: PluginUiJsonValueV1) => isRecord(input)
        && typeof input.value === 'string' ? input.value : null;
    const changeRepeat = (repeat: string) => {
        if (repeat === repeatValue) return true;
        if (repeat === 'once') {
            props.onChange({ kind: 'schedule', schedule: null, expression: '', timezone: readDeviceTimeZone(),
                once: when.once ?? { date: '', time: '09:00', relative: '' } });
            return true;
        }
        if (repeat === 'custom') {
            props.onChange({ kind: 'schedule', schedule: null, expression: when.expression, timezone: when.timezone });
            return true;
        }
        if (repeat === 'interval') {
            props.onChange({ kind: 'schedule', schedule: null, expression: '', timezone: when.timezone,
                everyMs: TRIGGER_INTERVAL_UNIT_MS.hours, intervalUnit: 'hours' });
            return true;
        }
        const current = when.schedule ?? parseSimpleSchedule(when.expression);
        // The time and the weekday stay; cron also writes Sunday as 7.
        const kept = current === null ? { hour: 9, minute: 0, day: 1 } : { hour: current.hour, minute: current.minute, day: current.day % 7 };
        const selected = SIMPLE_SCHEDULE_REPEATS.find(candidate => candidate === repeat);
        if (selected === undefined && repeat !== 'monthlyWeekday') return false;
        const schedule: SimpleSchedule = selected !== undefined ? { ...kept, repeat: selected }
            : { ...kept, repeat: 'monthlyWeekday', ordinal: current?.repeat === 'monthlyWeekday' ? current.ordinal : 'first' };
        props.onChange({ kind: 'schedule', schedule, expression: buildSimpleScheduleCron(schedule), timezone: when.timezone });
        return true;
    };
    const editSimpleSchedule = (schedule: SimpleSchedule) => {
        props.onChange({ ...when, schedule, expression: buildSimpleScheduleCron(schedule) });
    };
    const changeTime = (value: string) => {
        if (when.schedule === null) return false;
        const time = parseScheduleTime(when.schedule, value);
        if (time === null) return false;
        editSimpleSchedule({ ...when.schedule, ...time });
        return true;
    };
    const weeklySchedule = when.schedule?.repeat === 'weekly' ? when.schedule : null;
    const monthlySchedule = when.schedule?.repeat === 'monthlyWeekday' ? when.schedule : null;
    const monthlyDays = monthlySchedule === null ? [] : monthlyDayOptions();
    const weekday = monthlySchedule !== null ? {
        value: monthlyDayId(monthlySchedule),
        options: monthlyDays.map(({ id, title }) => ({ id, title })),
        change: (id: string) => {
            const chosen = monthlyDays.find(candidate => candidate.id === id);
            if (chosen !== undefined) editSimpleSchedule({ ...monthlySchedule, ordinal: chosen.ordinal, day: chosen.day });
        },
    } : weeklySchedule === null ? null : {
        value: String(weeklySchedule.day),
        options: SIMPLE_SCHEDULE_WEEKDAYS.map(day => ({ id: String(day), title: weekdayName(day) })),
        change: (id: string) => {
            const day = SIMPLE_SCHEDULE_WEEKDAYS.find(candidate => String(candidate) === id);
            if (day !== undefined) editSimpleSchedule({ ...weeklySchedule, day });
        },
    };
    const changeExpression = (expression: string) => {
        if (!customCron) return false;
        props.onChange({ ...when, expression });
        return true;
    };
    const changeTimezone = (value: string) => {
        const next = readScheduleTimezone(value);
        if (next === null || next === timezone) return next;
        // A zone pick can happen while cron text is still focused. Carry both edits to the draft together.
        const expression = expressionDraftRef.current?.() ?? when.expression;
        props.onChange({ ...when, expression, timezone: next });
        return next;
    };
    const changeInterval = (amount: string, unit: TriggerIntervalUnit) => {
        if (interval === null) return false;
        if (amount === interval.amount && unit === interval.unit) return true;
        const everyMs = readIntervalDuration(amount, unit);
        if (everyMs === null) return false;
        props.onChange({ ...when, everyMs, intervalUnit: unit });
        return true;
    };
    const changeOnceDateTime = (date: string, time: string) => {
        if (when.once === undefined) return false;
        props.onChange({ ...when, once: { date, time, relative: '' } });
        return true;
    };
    const changeRelative = (relative: string) => {
        if (when.once === undefined) return false;
        props.onChange({ ...when, once: { date: when.once.date, time: when.once.time, relative } });
        return true;
    };
    const commands = useCurrentUiContextLocalCommands(scope === undefined ? [] : [
        { key: 'repeat', title: t('workflows.triggers.popover.repeat'),
            description: JSON.stringify({ control: `${scope}.schedule.repeat`, value: repeatValue,
                input: { value: authoredRepeats.map(option => option.id) } }),
            invoke: (input?: PluginUiJsonValueV1) => { const value = readValue(input); return value !== null && changeRepeat(value); } },
        ...(when.once === undefined ? [] : [
            { key: 'dateTime', title: t('workflows.triggers.popover.at'),
                description: JSON.stringify({ control: `${scope}.schedule.dateTime`, value: { date: when.once.date, time: when.once.time },
                    input: { date: 'YYYY-MM-DD', time: 'HH:MM' } }),
                invoke: (input?: PluginUiJsonValueV1) => isRecord(input) && typeof input.date === 'string' && typeof input.time === 'string'
                    && changeOnceDateTime(input.date, input.time) },
            { key: 'relative', title: t('workflows.triggers.once.relative'),
                description: JSON.stringify({ control: `${scope}.schedule.relative`, value: when.once.relative, input: { value: 'in 20 min' } }),
                invoke: (input?: PluginUiJsonValueV1) => { const value = readValue(input); return value !== null && changeRelative(value); } },
        ]),
        ...(when.schedule !== null ? [{ key: 'at', title: t('workflows.triggers.popover.at'),
            description: JSON.stringify({ control: `${scope}.schedule.at`, value: formatScheduleTimeInput(when.schedule),
                input: { value: when.schedule.repeat === 'hourly' ? ':MM' : 'HH:MM' } }),
            invoke: (input?: PluginUiJsonValueV1) => { const value = readValue(input); return value !== null && changeTime(value); } }] : []),
        ...(customCron ? [{ key: 'expression', title: t('workflows.triggers.popover.expression'),
            description: JSON.stringify({ control: `${scope}.schedule.expression`, value: when.expression, input: { value: 'cron expression' } }),
            invoke: (input?: PluginUiJsonValueV1) => { const value = readValue(input); return value !== null && changeExpression(value); } }] : []),
        ...(canChangeTimezone ? [{ key: 'timezone', title: t('workflows.triggers.popover.timezone'),
            description: JSON.stringify({ control: `${scope}.schedule.timezone`, value: timezone, input: { value: 'IANA time zone' } }),
            invoke: (input?: PluginUiJsonValueV1) => {
                const value = readValue(input);
                return value !== null && changeTimezone(value) !== null;
            } }] : []),
        ...(interval === null ? [] : [
            { key: 'period', title: t('workflows.triggers.popover.interval.period'),
                description: JSON.stringify({ control: `${scope}.schedule.period`, value: interval.amount, input: { value: 'positive whole number' } }),
                invoke: (input?: PluginUiJsonValueV1) => { const value = readValue(input); return value !== null && changeInterval(value, interval.unit); } },
            { key: 'unit', title: t('workflows.triggers.popover.interval.unit'),
                description: JSON.stringify({ control: `${scope}.schedule.unit`, value: interval.unit, input: { value: INTERVAL_UNITS } }),
                invoke: (input?: PluginUiJsonValueV1) => {
                    const value = readValue(input);
                    const unit = INTERVAL_UNITS.find(id => id === value);
                    return unit !== undefined && changeInterval(interval.amount, unit);
                } },
        ]),
    ], { foregroundOverlay: true, contextKey: scope });

    return {
        repeatValue,
        repeatOptions,
        useRepeatSelect: retainedRepeat !== null,
        weekday,
        interval,
        timezone,
        canChangeTimezone,
        expressionDraftRef,
        changeTimezone: (value: string) => {
            if (!canChangeTimezone || value === timezone) return;
            if (scope === undefined) return changeTimezone(value) ?? timezone;
            const next = readScheduleTimezone(value);
            if (next === null) return timezone;
            void commands.invoke('timezone', { value: next });
            return next;
        },
        changeIntervalUnit: (value: string) => {
            if (interval === null) return;
            if (scope !== undefined) { void commands.invoke('unit', { value }); return; }
            const unit = INTERVAL_UNITS.find(id => id === value);
            if (unit !== undefined) changeInterval(interval.amount, unit);
        },
        commitIntervalAmount: (value: string) => {
            if (interval === null || value === interval.amount) return;
            if (scope === undefined) { if (!changeInterval(value, interval.unit)) return interval.amount; }
            else if (readIntervalDuration(value, interval.unit) === null) return interval.amount;
            else void commands.invoke('period', { value });
        },
        changeRepeat: (repeat: string) => { if (scope === undefined) changeRepeat(repeat); else void commands.invoke('repeat', { value: repeat }); },
        changeOnceDateTime: (value: Readonly<{ date: string; time: string }>) => {
            if (scope === undefined) changeOnceDateTime(value.date, value.time);
            else void commands.invoke('dateTime', value);
        },
        commitRelative: (value: string) => { if (scope === undefined) changeRelative(value); else void commands.invoke('relative', { value }); },
        commitTime: (value: string) => {
            if (when.schedule === null) return;
            // The field retains its synchronous invalid-draft feedback; the Action owns the edit.
            if (scope === undefined) { if (!changeTime(value)) return formatScheduleTimeInput(when.schedule); }
            else { void commands.invoke('at', { value }); if (parseScheduleTime(when.schedule, value) === null) return formatScheduleTimeInput(when.schedule); }
        },
        commitExpression: (value: string) => {
            if (scope !== undefined) return commands.invoke('expression', { value });
            if (!changeExpression(value)) return when.expression;
        },
    };
}
