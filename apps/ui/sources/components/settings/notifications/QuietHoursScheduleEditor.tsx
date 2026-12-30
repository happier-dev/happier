import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { AttentionQuietHoursInputSchema, AttentionQuietHoursWindowInputSchema,
    type AttentionQuietHoursInput } from '@happier-dev/protocol/account/settings/attentionDeliveryPolicy';
import { Item } from '@/components/ui/lists/Item';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { LocalTimeField, WeekdaysField } from '@/components/ui/dateTime/LocalScheduleFields';
import { t } from '@/text';
import { useNavigation } from '@/components/appShell/workspace/destinationRoute';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { useUnsavedDraftNavigationGuard } from '@/utils/navigation/useUnsavedDraftNavigationGuard';

type Window = AttentionQuietHoursInput['windows'][number];

/** Drafts exist only while this editor is open; the established setting Action owns the write. */
export function QuietHoursScheduleEditor(props: Readonly<{
    initial: AttentionQuietHoursInput;
    testIDPrefix: string;
    onSave: (schedule: AttentionQuietHoursInput) => Promise<boolean>;
    onCancel: () => void;
}>): React.ReactElement {
    const [draft, setDraft] = React.useState(() => ({ ...props.initial,
        windows: props.initial.windows.map(window => ({ ...window, ...(window.days ? { days: [...window.days] } : {}) })) }));
    const [showErrors, setShowErrors] = React.useState(false);
    const [pending, setPending] = React.useState(false);
    const prefix = props.testIDPrefix;
    const navigation = useNavigation();
    const isDirty = retainDeep(props.initial, draft) !== props.initial;
    useUnsavedDraftNavigationGuard({ navigation, isDirty, focused: isDirty,
        onDiscard: props.onCancel, tag: 'notification-quiet-hours-draft' });
    const zoneValid = AttentionQuietHoursInputSchema.shape.timezone.safeParse(draft.timezone).success;
    const updateWindow = (index: number, window: Window) => setDraft(current => ({ ...current,
        windows: current.windows.map((value, at) => at === index ? window : value) }));
    const save = async () => {
        setShowErrors(true);
        const parsed = AttentionQuietHoursInputSchema.safeParse(draft);
        if (!parsed.success || pending) return;
        setPending(true);
        try { await props.onSave(parsed.data); }
        finally { setPending(false); }
    };
    return <>
        <Item title={t('settingsNotifications.quietHours.timezone')} showChevron={false} accessoryLayout="stacked"
            subtitle={t('settingsNotifications.quietHours.timezoneHint')}
            rightElement={<FieldTextInput testID={prefix + '-timezone'} value={draft.timezone}
                accessibilityLabel={t('settingsNotifications.quietHours.timezone')}
                autoCapitalize="none" editable={!pending} error={showErrors && !zoneValid ? t('settingsNotifications.quietHours.invalidTimezone') : undefined}
                onBlur={() => { if (!zoneValid) setShowErrors(true); }}
                onChangeText={timezone => setDraft(current => ({ ...current, timezone }))} />} />
        {draft.windows.map((window, index) => <React.Fragment key={index}>
            <Item title={t('settingsNotifications.quietHours.windowTitle', { number: index + 1 })}
                subtitle={t('settingsNotifications.quietHours.overnightHint')} showChevron={false}
                rightElement={<RoundButton size="small" display="inverted" title={t('common.remove')}
                    testID={prefix + '-window-' + index + '-remove'} disabled={pending}
                    onPress={() => setDraft(current => ({ ...current, windows: current.windows.filter((_, at) => at !== index) }))} />} />
            <LocalTimeField title={t('settingsNotifications.quietHours.startTime')} value={window.startLocalTime}
                testID={prefix + '-window-' + index + '-start'} disabled={pending}
                invalid={showErrors && !AttentionQuietHoursWindowInputSchema.shape.startLocalTime.safeParse(window.startLocalTime).success}
                onChange={startLocalTime => updateWindow(index, { ...window, startLocalTime })} />
            <LocalTimeField title={t('settingsNotifications.quietHours.endTime')} value={window.endLocalTime}
                testID={prefix + '-window-' + index + '-end'} disabled={pending}
                invalid={showErrors && !AttentionQuietHoursWindowInputSchema.shape.endLocalTime.safeParse(window.endLocalTime).success}
                onChange={endLocalTime => updateWindow(index, { ...window, endLocalTime })} />
            <WeekdaysField days={window.days ?? []} disabled={pending} testID={prefix + '-window-' + index + '-days'}
                onChange={days => updateWindow(index, { ...window, days })} />
        </React.Fragment>)}
        <SectionContentRow><View style={styles.actions}>
            <RoundButton testID={prefix + '-add'} size="small" display="secondary" disabled={pending}
                title={t('settingsNotifications.quietHours.addWindow')}
                onPress={() => setDraft(current => ({ ...current, windows: [...current.windows,
                    { startLocalTime: '22:00', endLocalTime: '07:00' }] }))} />
        </View></SectionContentRow>
        <SectionContentRow><View style={styles.actions}>
            <RoundButton testID={prefix + '-save'} size="small" title={t('common.save')} disabled={pending} onPress={() => { void save(); }} />
            <RoundButton testID={prefix + '-cancel'} size="small" display="inverted" title={t('common.cancel')}
                disabled={pending} onPress={props.onCancel} />
        </View></SectionContentRow>
    </>;
}

const styles = StyleSheet.create(theme => ({
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8, alignItems: 'center' },
}));
