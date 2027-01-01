import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID } from '@happier-dev/protocol/account/settings/notificationChannels';
import { HAPPIER_FILTER_CHIP_METRICS, HappierFilterChip, resolveHappierFocusRingVisible } from '@happier-dev/plugin-ui/presentation';

import { ICON_SIZE, Icon, type IconName } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import type { NotificationSendTo } from '@/components/workflows/triggers/sessionTriggerForm';
import { formatNotificationSendTo, useNotificationSendToChoice } from '@/components/workflows/triggers/useNotificationSendToChoice';
import { t } from '@/text';

const PHONE = BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID;
/** A mail channel's id names it: `happier.channel.email/…`. */
const EMAIL = /(?:^|\.)email(?:\/|$)/u;

type CheckSendToProps = Readonly<{
    testID: string;
    /** The places a computer can send to; null when only the Home tells. */
    options: readonly Readonly<{ value: string; label: string; unavailableReason?: string }>[] | null;
    /** The places chosen beside the Inbox and the phone, which every check tells. */
    selected: readonly NotificationSendTo[];
    /** Null where the places are only shown. */
    onChange: ((selected: readonly NotificationSendTo[]) => void) | null;
    machineId: string | null;
    /** The Home tells the phone and the Inbox itself, so another place is an extra. */
    homeTells: boolean;
    failure: Readonly<{ message: string; retry: () => void }> | null;
}>;

/** Where a check's message goes, all of it in view: the Inbox, the phone and every other place somebody set up. */
export function CheckSendTo(props: CheckSendToProps) {
    const styles = stylesheet;
    const { selected, homeTells, testID, onChange } = props;
    const extras = (props.options ?? []).filter(option => option.value !== PHONE);
    const { toggle, recipientsUnavailable } = useNotificationSendToChoice({ selected, machineId: props.machineId, onChange: next => onChange?.(next) });
    const own = <>
        <SendToChip testID={`${testID}:inbox`} label={t('viewChecks.inbox')} icon="tray" on />
        <SendToChip testID={`${testID}:phone`} label={t('viewChecks.phone')} icon="device-mobile" on />
    </>;
    const others = extras.map(option => {
        const chosen = selected.find(entry => entry.channelId === option.value);
        return <SendToChip key={option.value} testID={`${testID}:${option.value}`} icon={EMAIL.test(option.value) ? 'envelope' : 'paper-plane-tilt'} on={chosen !== undefined}
            label={chosen ? formatNotificationSendTo(option.label, chosen.destination) : option.label} hint={option.unavailableReason}
            {...(onChange && (option.unavailableReason === undefined || chosen) ? { onPress: () => toggle(option.value) } : {})} />;
    });
    // Why a place can't be chosen now; the same for all of them, as their computer is off or missing.
    const why = onChange ? extras.find(option => option.unavailableReason !== undefined && !selected.some(entry => entry.channelId === option.value))?.unavailableReason : undefined;
    const group = (title: string, chips: React.ReactNode) => <View style={styles.group}>
        <Text variant="meta" style={styles.quiet}>{title}</Text>
        <View role="group" accessibilityLabel={title} style={styles.chips}>{chips}</View>
    </View>;
    return <>
        {homeTells ? <>{group(t('viewChecks.homeTells'), own)}{others.length > 0 ? group(t(onChange ? 'viewChecks.alsoTo' : 'workflows.triggers.then.sendTo'), others) : null}</>
            : group(t('workflows.triggers.then.sendTo'), <>{own}{others}</>)}
        {why ? <Text testID={`${testID}-off`} variant="meta" style={styles.quiet}>{why}</Text> : null}
        {props.failure ? <SurfaceStateCard testID={`${testID}-failed`} kind="error" size="line" title={t('workflows.triggers.then.sendToFailed')} reason={props.failure.message}
            action={{ testID: `${testID}-retry`, label: t('common.retry'), onPress: props.failure.retry }} /> : null}
        {recipientsUnavailable ? <SurfaceStateCard testID={`${testID}-recipients-unavailable`} size="line" kind="unavailable"
            title={t('workflows.bi.scheduledDestinationUnavailable')} /> : null}
    </>;
}

/** One place: ticked when the message goes there. Without `onPress` it says so and can't be changed. */
function SendToChip(props: Readonly<{ testID: string; label: string; icon: IconName; on: boolean; hint?: string; onPress?: () => unknown }>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const ink = props.on ? theme.colors.text.primary : theme.colors.text.secondary;
    const body = <>
        <Icon name={props.on ? 'check' : props.icon} size={ICON_SIZE.xs} color={ink} />
        <Text variant="body" emphasis="medium" numberOfLines={1} style={[styles.label, { color: ink }]}>{props.label}</Text>
    </>;
    if (!props.onPress) return <View testID={props.testID} accessible role="checkbox" accessibilityRole="checkbox" accessibilityLabel={props.label} accessibilityHint={props.hint}
        accessibilityState={{ checked: props.on, disabled: true }} aria-checked={props.on} aria-disabled style={[styles.fixed, props.on ? styles.on : null]}>{body}</View>;
    return <HappierFilterChip testID={props.testID} gap={theme.space.s6} accessibilityRole="checkbox" checked={props.on} accessibilityLabel={props.label} onPress={() => { void props.onPress?.(); }}
        style={state => [styles.edge, props.on ? styles.on : null, state.pressed ? styles.pressed : null,
            focusRingStyle({ focused: resolveHappierFocusRingVisible(state.focused), color: theme.colors.border.focus })]}>{body}</HappierFilterChip>;
}

const stylesheet = StyleSheet.create(theme => ({
    group: { gap: theme.space.s8 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s6 },
    quiet: { color: theme.colors.text.secondary },
    label: { flexShrink: 1 },
    edge: { borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base },
    on: { backgroundColor: theme.colors.surface.selected },
    pressed: { backgroundColor: theme.colors.surface.pressed },
    fixed: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, minHeight: HAPPIER_FILTER_CHIP_METRICS.minHeightPx, maxWidth: '100%', flexShrink: 1,
        paddingHorizontal: HAPPIER_FILTER_CHIP_METRICS.paddingHorizontalPx, borderRadius: HAPPIER_FILTER_CHIP_METRICS.radiusPx, borderWidth: 1,
        borderColor: theme.colors.border.default },
}));
