import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { PieceMark } from '@happier-dev/plugin-ui/presentation';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { useWorkTheme } from '@/components/work/workTheme';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import type { WorkFailureGroup } from './workPieces';
import { useOptionalWorkSelection } from './workSelection';
import { describeGoOnFailure, useWorkStops } from './workStops';

/** Several that failed the same way stand together: one reason, one press. */
export function WorkFailureCards(props: Readonly<{ groups: readonly WorkFailureGroup[] }>) {
    return <View style={styles.cards}>{props.groups.map(group => <WorkFailureCard key={group.key} group={group} />)}</View>;
}

function WorkFailureCard({ group: { cause, pieces } }: Readonly<{ group: WorkFailureGroup }>) {
    const theme = useWorkTheme();
    const selection = useOptionalWorkSelection();
    const { failedHelpers, tryAgain } = useWorkStops();
    const count = pieces.length;
    const helpers = [...new Set(pieces.flatMap(piece => piece.workerKeys))].flatMap(key => failedHelpers.get(key) ?? []);
    const able = helpers.filter(({ outcome }) => outcome?.status !== 'pending' && outcome?.status !== 'done');
    const trying = helpers.some(({ outcome }) => outcome?.status === 'pending');
    // Where only some of them can go on, it says how many the press reaches.
    const reached = pieces.filter(piece => piece.workerKeys.some(key => failedHelpers.has(key))).length;
    const notes = [
        ...(helpers.length > 0 && reached < count ? [t('stepIn.coverage', { what: t('sessionWork.workflowCapacity.retry'), applies: reached, total: count })] : []),
        ...new Set(able.flatMap(({ outcome }) => describeGoOnFailure(outcome) ?? [])),
    ];
    const keys = pieces.map(({ key }) => key);
    const chosen = selection !== null && keys.every(key => selection.keys.has(key));
    return (
        <View testID="session-work-failed-together" style={[styles.card, chosen ? styles.chosen : null]}>
            <Text variant="label" emphasis="semiBold" accessibilityRole="header" style={styles.title}>{t('sessionWork.failedTogether.title', { count })}</Text>
            <Text variant="body" style={styles.cause}>{[cause.summary, cause.reset].filter(Boolean).join(' ')}</Text>
            <View style={[styles.marks, count > LARGE_MARKS ? styles.manyMarks : null]} accessible={false} importantForAccessibility="no-hide-descendants">
                {pieces.map(piece => <PieceMark key={piece.key} state={piece.group} size={count > LARGE_MARKS ? 13 : 22} theme={theme} />)}
            </View>
            <View style={styles.actions}>
                {able.length > 0 || trying ? (
                    <RoundButton testID="session-work-failed-together-retry" size="small" display="secondary" title={t('sessionWork.workflowCapacity.retry')} loading={trying}
                        onPress={() => fireAndForget(tryAgain(able.map(({ key }) => key)), { tag: 'WorkFailureCards.tryAgain' })} />
                ) : null}
                {selection === null ? null : (
                    <RoundButton testID="session-work-failed-together-choose" size="small" display="inverted"
                        title={chosen ? t('sessionWork.failedTogether.chosen') : t('sessionWork.failedTogether.choose', { count })}
                        onPress={() => selection.select(chosen ? [...selection.keys].filter(key => !keys.includes(key)) : [...selection.keys, ...keys])} />
                )}
            </View>
            {notes.length === 0 ? null : <Text variant="meta" testID="session-work-failed-together-note" style={styles.note}>{notes.join(' ')}</Text>}
        </View>
    );
}

/** Up to here each piece keeps the size it has on a card. */
const LARGE_MARKS = 8;

const styles = StyleSheet.create((theme) => ({
    cards: { gap: 12 },
    card: {
        padding: 13, paddingBottom: 11, borderRadius: 13, borderWidth: 1, borderCurve: 'continuous',
        borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.inset,
    },
    // Half a pixel more edge, taken from the inset, so nothing moves.
    chosen: { borderColor: theme.colors.text.primary, borderWidth: 1.5, padding: 12.5, paddingBottom: 10.5 },
    title: { color: theme.colors.text.primary },
    cause: { color: theme.colors.text.secondary, marginTop: 3 },
    marks: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 4, rowGap: 3, marginTop: 7 },
    manyMarks: { columnGap: 3 },
    actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 10 },
    note: { color: theme.colors.text.secondary, marginTop: 7 },
}));
