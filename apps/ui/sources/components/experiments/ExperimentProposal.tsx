import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { Typography } from '@/constants/Typography';

import { capitalizeExperimentWords } from './experimentCopy';
import type { ExperimentStartDraft, ExperimentStartSubject } from './experimentStartDraft';

/** What an agent proposes to try, before the person chooses how: the number it is about, what must stay, how it's measured. */
export function ExperimentProposal(props: Readonly<{ subject: ExperimentStartSubject; draft: ExperimentStartDraft }>) {
    const { subject, draft } = props;
    const { theme } = useUnistyles();
    const goal = capitalizeExperimentWords(`${t(`experiments.comparators.${draft.comparator}`)} ${draft.goodEnough} ${draft.unit}`);
    /** "3.4 seconds": the number stands large, its unit beside it. An answer in other words stays whole. */
    const stated = subject.stated === undefined ? null : /^([-−]?\d[\d.,\s]*\d|[-−]?\d)\s*(.*)$/.exec(subject.stated.trim()) ?? ['', subject.stated, ''];
    const figure = stated === null ? goal : stated[1];
    return (
        <View testID="experiment-proposal" style={styles.root}>
            <View style={styles.head}>
                <Text variant="display" style={styles.figure}>{figure}</Text>
                <View style={styles.headWords}>
                    <Text variant="body">{stated === null ? t('experiments.proposalGoal') : stated[2]}</Text>
                    <Text variant="body" style={styles.quiet}>{stated === null ? draft.objective : t('experiments.proposalNow')}</Text>
                </View>
            </View>
            {stated === null ? null : <Fact label={t('experiments.startEnoughLabel')}><Text variant="body">{goal}</Text></Fact>}
            {draft.mustStay.length === 0 ? null : (
                <Fact label={t('experiments.mustStay')}>
                    <View style={styles.stays}>
                        {draft.mustStay.map((name) => (
                            <View key={name} style={styles.stay}>
                                <Icon name="check" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
                                <Text variant="body" style={styles.stayName}>{name}</Text>
                            </View>
                        ))}
                    </View>
                </Fact>
            )}
            {draft.measurement ? (
                <Fact label={t('experiments.scriptLabel')}>
                    {[draft.measurement, ...(subject.checks ?? [])].map((command) => <Text key={command} variant="body" selectable style={styles.script}>{command}</Text>)}
                </Fact>
            ) : null}
        </View>
    );
}

function Fact(props: Readonly<{ label: string; children: React.ReactNode }>) {
    return (
        <View style={styles.row}>
            <Text variant="body" style={[styles.quiet, styles.label]}>{props.label}</Text>
            <View style={styles.value}>{props.children}</View>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { gap: theme.space.s12, paddingVertical: theme.space.s4 },
    head: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s12, rowGap: theme.space.s2, paddingBottom: theme.space.s12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.border.default },
    figure: { fontVariant: ['tabular-nums'] },
    headWords: { flexShrink: 1, minWidth: 0 },
    quiet: { color: theme.colors.text.secondary },
    row: { flexDirection: 'row', flexWrap: 'wrap', columnGap: theme.space.s16, rowGap: theme.space.s4 },
    label: { width: 104 },
    value: { flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 0, gap: theme.space.s4 },
    stays: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s6 },
    stay: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, maxWidth: '100%', paddingVertical: theme.space.s2, paddingHorizontal: theme.space.s8, borderRadius: theme.borderRadius.md, backgroundColor: theme.colors.surface.inset },
    stayName: { flexShrink: 1 },
    script: { ...Typography.mono() },
}));
