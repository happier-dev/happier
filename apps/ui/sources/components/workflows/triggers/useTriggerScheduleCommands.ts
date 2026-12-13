import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { t } from '@/text';
import type { PluginUiJsonValueV1 } from '@happier-dev/protocol/plugins/ui';
import { isRecord } from '@happier-dev/protocol/common/records';
import { formatTriggerInterval } from './formatTriggerSummary';
import { readDeviceTimeZone, type TriggerWhenValue } from './sessionTriggerForm';
import { buildSimpleScheduleCron, formatScheduleTimeInput, parseScheduleTime, SIMPLE_SCHEDULE_REPEATS } from './triggerSchedule';

const REPEAT_LABEL_KEYS = { daily: 'everyDay', weekdays: 'weekdays', weekly: 'weekly' } as const;

/** The controlled schedule draft is shared by its visible fields and mounted commands. */
export function useTriggerScheduleCommands(props: Readonly<{
    currentUiContextCommandScope?: string;
    when: Extract<TriggerWhenValue, { kind: 'schedule' }>;
    onChange: (next: TriggerWhenValue) => void;
}>) {
    const { when, currentUiContextCommandScope: scope } = props;
    const repeatValue = when.once ? 'once' : when.schedule?.repeat ?? (when.everyMs === undefined ? 'custom' : 'interval');
    const authoredRepeats = [
        { id: 'once', label: t('workflows.triggers.once.label') },
        ...SIMPLE_SCHEDULE_REPEATS.map(repeat => ({ id: repeat, label: t(`workflows.triggers.popover.${REPEAT_LABEL_KEYS[repeat]}`) })),
        { id: 'custom', label: t('automationChip.cron') },
    ];
    const retainedRepeat = when.everyMs !== undefined ? formatTriggerInterval(when.everyMs)
        : repeatValue === 'hourly' ? t('workflows.triggers.popover.everyHour') : null;
    const repeatOptions = retainedRepeat === null ? authoredRepeats : [{ id: repeatValue, label: retainedRepeat }, ...authoredRepeats];
    const readValue = (input?: PluginUiJsonValueV1) => isRecord(input)
        && typeof input.value === 'string' ? input.value : null;
    const changeRepeat = (repeat: string) => {
        if (repeat === 'once') {
            props.onChange({ kind: 'schedule', schedule: null, expression: '', timezone: readDeviceTimeZone(),
                once: when.once ?? { date: '', time: '09:00', relative: '' } });
            return true;
        }
        if (repeat === 'custom') {
            props.onChange({ kind: 'schedule', schedule: null, expression: when.expression, timezone: when.timezone });
            return true;
        }
        const selected = SIMPLE_SCHEDULE_REPEATS.find(candidate => candidate === repeat);
        if (selected === undefined) return false;
        const schedule = { ...(when.schedule ?? { hour: 9, minute: 0, day: 1 }), repeat: selected };
        props.onChange({ kind: 'schedule', schedule, expression: buildSimpleScheduleCron(schedule), timezone: when.timezone });
        return true;
    };
    const changeTime = (value: string) => {
        if (when.schedule === null) return false;
        const time = parseScheduleTime(when.schedule, value);
        if (time === null) return false;
        const schedule = { ...when.schedule, ...time };
        props.onChange({ ...when, schedule, expression: buildSimpleScheduleCron(schedule) });
        return true;
    };
    const changeExpression = (expression: string) => {
        if (when.once !== undefined || when.schedule !== null || when.everyMs !== undefined) return false;
        props.onChange({ ...when, expression });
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
        ...(when.once === undefined && when.schedule === null && when.everyMs === undefined ? [{ key: 'expression', title: t('workflows.triggers.popover.expression'),
            description: JSON.stringify({ control: `${scope}.schedule.expression`, value: when.expression, input: { value: 'cron expression' } }),
            invoke: (input?: PluginUiJsonValueV1) => { const value = readValue(input); return value !== null && changeExpression(value); } }] : []),
    ], { foregroundOverlay: true, contextKey: scope });

    return {
        repeatValue,
        repeatOptions,
        useRepeatSelect: retainedRepeat !== null,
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
        commitExpression: (value: string) => { if (scope === undefined) changeExpression(value); else void commands.invoke('expression', { value }); },
    };
}
