import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import type { DeploymentChangeView, DeploymentVersionView } from './deploymentVersionViews';
import { measureFigure, measureOf, measureSuffix, type DeploymentTestReading, type TestAnswer } from './testReading';
import { VersionBadge } from './VersionBadge';
import { VersionPicture } from './VersionPicture';
import { changeTitle } from './versionWords';

const PICTURE_PX = 104;

/** One test among many: what it asks, each version with its number, and where it stands. */
export const TestRow = React.memo(function TestRow({ change, version, reading, answer, words, phone, onOpen }: Readonly<{
    change: DeploymentChangeView;
    version: DeploymentVersionView;
    reading: DeploymentTestReading | null;
    /** Only once the test may say one. */
    answer: TestAnswer | null;
    words: string;
    phone: boolean;
    onOpen: (key: string) => void;
}>) {
    const { theme } = useUnistyles();
    const goal = reading?.comparison.goals.find((candidate) => candidate.purpose === 'main');
    const keptId = version.test?.state === 'kept' ? version.test.keptVersionId : null;
    const keptNew = version.choices.some((choice) => choice.id === keptId && !choice.original);
    const measure = goal && reading ? measureOf(reading, goal.id) : null;
    const people = goal?.versions.reduce((sum, entry) => sum + entry.n, 0) ?? 0;
    const line = [change.sentence, measure ? [measureSuffix(measure.kind, false), measure.title].filter(Boolean).join(' ') : null].filter(Boolean).join(' · ');
    const state = (
        <View style={phone ? styles.statePhone : styles.state}>
            <Text variant="body" emphasis="semiBold" style={answer?.winner ? styles.won : styles.title} numberOfLines={2}>{answer?.title ?? words}</Text>
            {people > 0 ? <Text variant="body" style={styles.quiet}>{t('visitorVersions.people', { people: formatWithCachedNumberFormatter(people) })}</Text> : null}
        </View>
    );
    return (
        <Pressable testID={`visitor-tests.${change.key}`} accessibilityRole="button" accessibilityLabel={`${changeTitle(change)}. ${answer?.title ?? words}`}
            onPress={() => onOpen(change.key)} style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [styles.row, phone ? styles.rowPhone : null, hovered ? styles.rowHovered : null]}>
            <View style={styles.words}>
                <Text variant="label" emphasis="semiBold" style={styles.title} numberOfLines={2}>{changeTitle(change)}</Text>
                {line ? <Text variant="body" style={styles.quiet} numberOfLines={2}>{line}</Text> : null}
                {phone ? state : null}
            </View>
            <View style={styles.versions}>
                {version.choices.map((choice, index) => {
                    const value = goal?.versions.find((entry) => entry.version === choice.id)?.value;
                    const won = keptId !== null ? keptNew && keptId === choice.id : answer?.winner === true && answer.versionId === choice.id;
                    return (
                        <View key={choice.id} style={styles.version}>
                            <VersionPicture version={choice} heightPx={60} />
                            <View style={styles.figure}>
                                <VersionBadge original={choice.original} index={index} winner={won} replaced={keptNew} />
                                {goal && measure && value != null ? <Text variant="label" emphasis="semiBold" style={[styles.number, won ? styles.won : styles.title]}>{measureFigure(measure.kind, goal.unit, value)}</Text> : null}
                            </View>
                        </View>
                    );
                })}
            </View>
            {phone ? null : state}
            {phone ? null : <Icon name="caret-right" size={14} color={theme.colors.text.secondary} />}
        </Pressable>
    );
});

const styles = StyleSheet.create((theme) => ({
    row: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s24, paddingVertical: theme.space.s14, borderBottomWidth: 1, borderBottomColor: theme.colors.border.divider },
    rowPhone: { flexDirection: 'column', alignItems: 'stretch', gap: theme.space.s12 },
    rowHovered: { backgroundColor: theme.colors.surface.hover },
    words: { flex: 1, minWidth: 0, gap: theme.space.s2 },
    versions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s12, maxWidth: PICTURE_PX * 4 + theme.space.s12 * 3 },
    version: { width: PICTURE_PX, gap: theme.space.s6 },
    figure: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minHeight: 20 },
    number: { fontVariant: ['tabular-nums'] },
    state: { width: 150 },
    statePhone: { flexDirection: 'row', flexWrap: 'wrap', columnGap: theme.space.s8, marginTop: theme.space.s4 },
    title: { color: theme.colors.text.primary },
    won: { color: theme.colors.state.success.foreground },
    quiet: { color: theme.colors.text.secondary },
}));
