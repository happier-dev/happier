import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { Typography } from '@/constants/Typography';

import type { ExperimentStartDraft, ExperimentStartSubject } from './experimentStartDraft';

/** What an agent proposes to try, before the person chooses how: the number it is about, what must stay, how it's measured. */
export function ExperimentProposal(props: Readonly<{ subject: ExperimentStartSubject; draft: ExperimentStartDraft }>) {
    const { subject, draft } = props;
    const { theme } = useUnistyles();
    const goal = `${t(`experiments.comparators.${draft.comparator}`)} ${draft.goodEnough} ${draft.unit}`;
    return (
        <View testID="experiment-proposal" style={styles.root}>
            <View style={styles.head}>
                <Text variant="display">{subject.stated ?? goal}</Text>
                <Text variant="body" style={styles.quiet}>{subject.stated === undefined ? t('experiments.proposalGoal') : t('experiments.proposalNow', { target: goal })}</Text>
            </View>
            {draft.mustStay.length === 0 ? null : (
                <View style={styles.row}>
                    <Text variant="body" style={[styles.quiet, styles.label]}>{t('experiments.mustStay')}</Text>
                    <View style={styles.value}>
                        {draft.mustStay.map((name) => (
                            <View key={name} style={styles.line}>
                                <Icon name="check" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                                <Text variant="body" style={styles.fill}>{name}</Text>
                            </View>
                        ))}
                    </View>
                </View>
            )}
            {draft.measurement ? (
                <View style={styles.row}>
                    <Text variant="body" style={[styles.quiet, styles.label]}>{t('experiments.scriptLabel')}</Text>
                    <View style={styles.value}>
                        {[draft.measurement, ...(subject.checks ?? [])].map((command) => <Text key={command} variant="body" selectable style={styles.script}>{command}</Text>)}
                    </View>
                </View>
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { gap: theme.space.s12, paddingVertical: theme.space.s4 },
    head: { gap: theme.space.s2 },
    quiet: { color: theme.colors.text.secondary },
    row: { flexDirection: 'row', flexWrap: 'wrap', columnGap: theme.space.s16, rowGap: theme.space.s4 },
    label: { width: 104 },
    value: { flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 0, gap: theme.space.s4 },
    line: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    fill: { flex: 1, minWidth: 0 },
    script: { ...Typography.mono() },
}));
