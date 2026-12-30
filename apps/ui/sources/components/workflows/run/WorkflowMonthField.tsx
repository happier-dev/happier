import * as React from 'react';
import { previousCalendarMonth } from '@happier-dev/protocol/automations/automationSchedule';
import { isJsonObject, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { HappierInputField } from '@happier-dev/plugin-ui/presentation';

import { FieldItem } from '@/components/ui/forms/FieldItem';
import type { WorkflowRunInputFieldState } from '@/sync/domains/workflows/workflowAuthoring';
import { formatWorkflowInputValue } from '@/sync/domains/workflows/workflowInputText';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';

type Field = React.ComponentProps<typeof HappierInputField<string>>;

const FOLLOWS_SCHEDULE = 'previous-month';
const OFFERED_MONTHS = 12;
const MONTH = Object.freeze({ month: 'long', year: 'numeric', timeZone: 'UTC' } as const);
const DAY = Object.freeze({ day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' } as const);

/** "December 2026" for a whole month; any other stretch of days, or a value of another shape, as what it is. */
export function describePeriod(value: JsonValue): string {
    const period = isJsonObject(value) ? value : null;
    const startDate = period?.startDate;
    const endDate = period?.endDate;
    const start = typeof startDate === 'string' ? Date.parse(startDate) : NaN;
    const end = typeof endDate === 'string' ? Date.parse(endDate) : NaN;
    if (!Number.isFinite(start) || !Number.isFinite(end)) return formatWorkflowInputValue(value, 'json');
    const next = new Date(end + 86_400_000);
    const whole = next.getUTCDate() === 1 && previousCalendarMonth(next.getTime(), 'UTC')?.startDate === startDate;
    return whole ? formatWithCachedDateTimeFormatter(start, undefined, MONTH)
        : `${formatWithCachedDateTimeFormatter(start, undefined, DAY)} – ${formatWithCachedDateTimeFormatter(end, undefined, DAY)}`;
}

/** The last twelve whole months, newest first. */
function listRecentMonths(nowMs: number): readonly Readonly<{ startDate: string; endDate: string }>[] {
    const months: Readonly<{ startDate: string; endDate: string }>[] = [];
    for (let at = nowMs; months.length < OFFERED_MONTHS;) {
        const month = previousCalendarMonth(at, 'UTC');
        if (month === undefined) break;
        months.push(month);
        at = Date.parse(month.startDate);
    }
    return months;
}

/** An input that takes the month before its start: on a schedule it follows each date, by hand it is one chosen month. */
export function WorkflowMonthField(props: Readonly<{
    testID: string;
    hint: Field['field'];
    field: WorkflowRunInputFieldState;
    /** The schedule's next date, when its Home has said it. */
    nextRunAt: number | null;
    problem: string | null;
    disabled: boolean;
    theme: Field['theme'];
    onChange: (value: JsonValue | undefined) => void;
}>): React.ReactElement {
    const { value, filledByScheduleInZone } = props.field;
    const choices = React.useMemo(() => {
        const months: readonly JsonValue[] = listRecentMonths(Date.now());
        const current = value === undefined || months.some(month => JSON.stringify(month) === JSON.stringify(value)) ? [] : [value];
        return new Map([...current, ...months].map(month => [JSON.stringify(month), month] as const));
    }, [value]);
    const options = React.useMemo(() => [
        ...(filledByScheduleInZone === undefined ? [] : [{ value: FOLLOWS_SCHEDULE, label: t('workflows.inputs.previousMonth') }]),
        ...Array.from(choices, ([id, month]) => ({ value: id, label: describePeriod(month) })),
    ], [choices, filledByScheduleInZone]);
    const selected = value !== undefined ? JSON.stringify(value) : filledByScheduleInZone === undefined ? undefined : FOLLOWS_SCHEDULE;
    const nextMonth = value !== undefined || props.nextRunAt === null ? undefined
        : previousCalendarMonth(props.nextRunAt, filledByScheduleInZone);
    const supportingText = props.problem ?? (selected !== FOLLOWS_SCHEDULE ? props.hint.description
        : nextMonth === undefined ? t('workflows.inputs.previousMonthHint')
            : t('workflows.inputs.usesMonth', { month: describePeriod(nextMonth) }));
    return (
        <FieldItem label={props.hint.title} supportingText={supportingText}>
            <HappierInputField<string> frame="none" field={{ ...props.hint, widget: 'select' }} value={selected} selection={selected}
                options={options} theme={props.theme} disabled={props.disabled} testID={props.testID}
                onChange={next => { if (typeof next === 'string') props.onChange(choices.get(next)); }} />
        </FieldItem>
    );
}
