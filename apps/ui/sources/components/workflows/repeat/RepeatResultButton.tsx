import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useArtifactInventoryRead } from '@/components/artifacts/useArtifactInventoryRead';
import type { ReturnedResultRow } from '@/components/results/useReturnedResults';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { useArtifact, useArtifactsLoaded } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { isRepeatResultOn, pickRepeatResultSchedule, showRepeatResultSheet, useRepeatResultSchedules } from './RepeatResultSheet';
import { describeRepeatEdition, readRepeatWord, type RepeatEdition, type RepeatWord } from './repeatDates';
import { readRepeatResultForm, type RepeatResultSchedule } from './repeatResult';
import { useRepeatResultRow } from './useRepeatResultRow';

/** The schedule in the words of these windows; null while it is off or its day is unknown. */
export function describeRepeatSchedule(schedule: RepeatResultSchedule | null): Readonly<{ word: RepeatWord; next: RepeatEdition | null }> | null {
    if (!schedule || !isRepeatResultOn(schedule)) return null;
    const form = readRepeatResultForm(schedule);
    if (!form) return null;
    const word = readRepeatWord(form.when);
    const at = schedule.trigger.nextRunAt;
    return { word, next: typeof at === 'number' ? describeRepeatEdition(at, form.when.timezone ?? 'UTC', word === 'month') : null };
}

/**
 * Under what an answer made, in the chat: have one like it every month. Once one is on, the newest answer says when the
 * next one comes and older answers say nothing about it.
 */
export function RepeatResultLine(props: Readonly<{ artifactId: string; bodyVersion: number | undefined; serverId: string; sessionId?: string; newest: boolean }>) {
    const held = useArtifact(props.artifactId);
    const inventoryLoaded = useArtifactsLoaded('browserListed');
    const found = useRepeatResultRow(held, props.bodyVersion, props.serverId, props.sessionId);
    // What this device already holds draws at once; otherwise this joins the one inventory read.
    if (held === null && !inventoryLoaded) return <InventoryRead />;
    return found ? <RepeatResultOffer {...found} newest={props.newest} /> : null;
}

function InventoryRead() {
    useArtifactInventoryRead(true, 'browserListed');
    return null;
}

function RepeatResultOffer({ row, sessionId, newest }: Readonly<{ row: ReturnedResultRow; sessionId: string; newest: boolean }>) {
    const { schedules, status } = useRepeatResultSchedules(sessionId);
    const open = React.useCallback(() => showRepeatResultSheet(row), [row]);
    if (status === 'loading' && schedules.length === 0) return null;
    const on = describeRepeatSchedule(pickRepeatResultSchedule(schedules));
    return on && !newest ? null : <RepeatResultEntry on={on} onPress={open} />;
}

export function RepeatResultEntry(props: Readonly<{ on: ReturnType<typeof describeRepeatSchedule>; onPress: () => void }>) {
    const { theme } = useUnistyles();
    const { on } = props;
    if (!on) return <View style={styles.button}>
        <RoundButton testID="repeat-result.open" size="small" display="secondary" title={t('repeatResult.everyMore.month')}
            leading={<Icon name="calendar" size={14} color={theme.colors.text.primary} />} onPress={props.onPress} />
    </View>;
    return <View testID="repeat-result.on" style={styles.on}>
        <View style={styles.leaf} aria-hidden accessible={false} importantForAccessibility="no-hide-descendants">
            {on.next ? <>
                <Text variant="micro" numberOfLines={1} style={styles.leafMonth}>{on.next.monthShort}</Text>
                <Text variant="label" emphasis="semiBold" style={styles.leafDay}>{on.next.day}</Text>
            </> : <Icon name="calendar" size={18} color={theme.colors.text.secondary} />}
        </View>
        <View style={styles.words}>
            <Text variant="label" emphasis="semiBold" numberOfLines={1}>{t(`repeatResult.isOn.${on.word}`)}</Text>
            {on.next ? <Text variant="meta" numberOfLines={2} style={styles.quiet}>{t('repeatResult.nextLine', { date: on.next.fullDate, month: on.next.about })}</Text> : null}
        </View>
        <RoundButton testID="repeat-result.change-on" size="small" display="secondary" title={t('common.change')} onPress={props.onPress} />
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    button: { alignItems: 'flex-start' },
    on: {
        flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, padding: theme.space.s8, paddingRight: theme.space.s12,
        borderRadius: theme.borderRadius.lg,
        borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base,
    },
    leaf: {
        width: 40, height: 44, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', borderRadius: theme.borderRadius.md,
        borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base,
    },
    leafMonth: { alignSelf: 'stretch', textAlign: 'center', color: theme.colors.text.secondary, backgroundColor: theme.colors.surface.inset, lineHeight: 15 },
    leafDay: { flex: 1, fontSize: 18, lineHeight: 26, fontVariant: ['tabular-nums'] },
    words: { flex: 1, minWidth: 0 },
    quiet: { color: theme.colors.text.secondary },
}));
