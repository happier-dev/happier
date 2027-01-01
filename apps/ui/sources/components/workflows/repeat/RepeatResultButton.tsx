import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useArtifactInventoryRead } from '@/components/artifacts/useArtifactInventoryRead';
import type { ReturnedResultRow } from '@/components/results/useReturnedResults';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { DateLeaf } from '@/components/workflows/run/DateLeaf';
import { useArtifact, useArtifactsLoaded } from '@/sync/domains/state/storage';
import { t } from '@/text';
import type { RepeatWord } from '@/text/translations/repeatResultTranslations.shared';
import { isRepeatResultOn, pickRepeatResultSchedule, showRepeatResultSheet, useRepeatResultSchedules } from './RepeatResultSheet';
import { describeRepeatEdition, readRepeatWord, type RepeatEdition } from './repeatDates';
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
 * Under what the newest answer made, in the chat: have one like it every month, or when the next one comes once that is on.
 * What earlier answers made says nothing about it.
 */
export function RepeatResultLine(props: Readonly<{ artifactId: string; bodyVersion: number | undefined; serverId: string; sessionId?: string }>) {
    const held = useArtifact(props.artifactId);
    const inventoryLoaded = useArtifactsLoaded('browserListed');
    const found = useRepeatResultRow(held, props.bodyVersion, props.serverId, props.sessionId);
    // What this device already holds draws at once; otherwise this joins the one inventory read.
    if (held === null && !inventoryLoaded) return <InventoryRead />;
    return found ? <RepeatResultOffer {...found} /> : null;
}

const INVENTORY_OPTIONS = { includeProvenance: true } as const;
function InventoryRead() {
    useArtifactInventoryRead(true, 'browserListed', INVENTORY_OPTIONS);
    return null;
}

function RepeatResultOffer({ row, sessionId }: Readonly<{ row: ReturnedResultRow; sessionId: string }>) {
    const { schedules, status } = useRepeatResultSchedules(sessionId);
    const open = React.useCallback(() => showRepeatResultSheet(row), [row]);
    if (status === 'loading' && schedules.length === 0) return null;
    return <RepeatResultEntry on={describeRepeatSchedule(pickRepeatResultSchedule(schedules))} onPress={open} />;
}

export function RepeatResultEntry(props: Readonly<{ on: ReturnType<typeof describeRepeatSchedule>; onPress: () => void }>) {
    const { theme } = useUnistyles();
    const { on } = props;
    if (!on) return <View style={styles.button}>
        <RoundButton testID="repeat-result.open" size="small" display="secondary" title={t('repeatResult.everyMore.month')}
            leading={<Icon name="calendar" size={14} color={theme.colors.text.primary} />} onPress={props.onPress} />
    </View>;
    return <View testID="repeat-result.on" style={styles.on}>
        <DateLeaf atMs={on.next?.at ?? null} timeZone={on.next?.timeZone} />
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
    words: { flex: 1, minWidth: 0 },
    quiet: { color: theme.colors.text.secondary },
}));
