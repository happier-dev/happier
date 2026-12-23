import * as React from 'react';
import { View } from 'react-native';
import { AttentionQuietHoursWindowInputSchema } from '@happier-dev/protocol/account/settings/attentionDeliveryPolicy';
import { MAINTENANCE_WINDOW_WEEKDAYS_V1, type MaintenanceWindowWeekdayV1 } from '@happier-dev/protocol/machines/maintenanceWindowV1';
import { Item } from '@/components/ui/lists/Item';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { getCachedDateTimeFormat } from '@/components/workflows/presentation/workflowDateFormatCache';
import { t, usePreferredLanguage } from '@/text';
import { resolveAppLocalDateTimePicker } from './LocalDateTimeEditor';

/** A 24-hour local time, typed or picked, in one settings row. */
export function LocalTimeField(props: Readonly<{
    title: string; value: string; testID: string; disabled: boolean; invalid: boolean; onChange: (value: string) => void;
}>) {
    const [open, setOpen] = React.useState(false);
    const anchor = React.useRef<React.ElementRef<typeof View> | null>(null);
    const picker = resolveAppLocalDateTimePicker();
    const parsed = AttentionQuietHoursWindowInputSchema.shape.startLocalTime.safeParse(props.value);
    const [hour, minute] = parsed.success ? parsed.data.split(':').map(Number) : [0, 0];
    return <>
        <Item title={props.title} showChevron={false} accessoryLayout="stacked" rightElement={
            <View ref={anchor}><FieldTextInput value={props.value} testID={props.testID} accessibilityLabel={props.title}
                accessibilityHint={t('settingsNotifications.quietHours.timeFormat')} keyboardType="numbers-and-punctuation"
                editable={!props.disabled} error={props.invalid ? t('settingsNotifications.quietHours.invalidTime') : undefined}
                onChangeText={props.onChange} trailing={picker ? <IconButton testID={props.testID + '-picker'} accessibilityLabel={props.title}
                    disabled={props.disabled} iconName="clock" onPress={() => setOpen(value => !value)} /> : undefined} /></View>} />
        {picker && open && !props.disabled ? picker.renderPicker({ mode: 'time', anchorRef: anchor,
            value: new Date(2000, 0, 1, hour, minute), minimumDate: new Date(2000, 0, 1),
            onDismiss: () => setOpen(false), onChange: value => props.onChange(
                String(value.getHours()).padStart(2, '0') + ':' + String(value.getMinutes()).padStart(2, '0')) }) : null}
    </>;
}

/** The person's own weekday names, Monday first. */
export function useWeekdayLabels(): ReadonlyArray<Readonly<{ day: MaintenanceWindowWeekdayV1; title: string }>> {
    const language = usePreferredLanguage();
    return React.useMemo(() => {
        const formatter = getCachedDateTimeFormat(language, { weekday: 'long' });
        return MAINTENANCE_WINDOW_WEEKDAYS_V1.map((day, index) => {
            const date = new Date(2024, 0, 1 + index, 12);
            return { day, title: formatter ? formatter.format(date) : date.toDateString().slice(0, 3) };
        });
    }, [language]);
}

/** The days a repeating local-time window starts; none chosen means every day. */
export function WeekdaysField(props: Readonly<{
    days: readonly MaintenanceWindowWeekdayV1[]; disabled: boolean; testID: string; onChange: (days: MaintenanceWindowWeekdayV1[]) => void;
}>) {
    const [open, setOpen] = React.useState(false);
    const labels = useWeekdayLabels();
    const { days } = props;
    const summary = days.length === 0 ? t('settingsNotifications.quietHours.everyDay')
        : labels.filter(({ day }) => days.includes(day)).map(({ title }) => title).join(', ');
    return <DropdownMenu testID={props.testID} open={open} onOpenChange={setOpen} closeOnSelect={false}
        itemTrigger={{ title: t('settingsNotifications.quietHours.days'), showSelectedSubtitle: false,
            subtitle: t('settingsNotifications.quietHours.daysHint'), detailFormatter: () => summary,
            itemProps: { testID: props.testID + '-trigger', disabled: props.disabled, accessoryLayout: 'stacked' } }}
        items={[{ id: 'all', testID: props.testID + ':all', title: t('settingsNotifications.quietHours.everyDay'), checked: days.length === 0 },
            ...labels.map(({ day, title }) => ({ id: day, title, checked: days.includes(day), testID: props.testID + ':' + day }))]}
        onSelect={id => {
            if (id === 'all') props.onChange([]);
            else {
                const day = MAINTENANCE_WINDOW_WEEKDAYS_V1.find(value => value === id);
                if (day) props.onChange(days.includes(day) ? days.filter(value => value !== day) : [...days, day]);
            }
        }} />;
}
