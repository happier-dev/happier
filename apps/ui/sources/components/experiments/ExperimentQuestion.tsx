import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldErrorText } from '@/components/ui/forms/FieldTextInput';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import { describeExperimentReason } from './experimentCopy';
import { describeExperimentTryQuestion } from './experimentQuestionTitles';
import type { ExperimentTry, ExperimentView } from './experimentView';
import type { ExperimentAnswering } from './useExperimentAnswer';

/** Between two tries: what the last one brought, and whether it goes on. */
export function ExperimentQuestion(props: ExperimentAnswering & Readonly<{ view: ExperimentView; item: ExperimentTry }>) {
    const { view, item, onAnswer, answering } = props;
    const { theme } = useUnistyles();
    // Only a better try can be built on; after one that nobody could decide, the person says whether it goes on at all.
    const better = item.outcome === 'kept';
    const refusal = better ? 'leave_out' : 'finish';
    return (
        <View testID="experiment-question" style={styles.root}>
            <View style={styles.mark}><Icon name="hand" size={ICON_SIZE.md} color={theme.colors.text.primary} /></View>
            <View style={styles.body}>
                <View style={styles.words}>
                    <Text variant="body" emphasis="semiBold">{describeExperimentTryQuestion(view, item)}</Text>
                    <Text variant="body" style={styles.quiet}>{better ? t('experiments.rounds.fromThis')
                        : t('experiments.rounds.next', { reason: describeExperimentReason(item, view).replace(/[.\u3002]$/, '') })}</Text>
                    {props.withSteps ? <Text testID="experiment-question-with-steps" variant="body" style={styles.quiet}>{t('workflows.run.stepsEdit.goesWithAnswer')}</Text> : null}
                    {props.problem ? <FieldErrorText testID="experiment-question-problem">{props.problem}</FieldErrorText> : null}
                </View>
                {onAnswer ? (
                    <View style={styles.buttons}>
                        <RoundButton testID={better ? 'experiment-leave-out' : 'experiment-finish'} size="small" display="secondary" title={better ? t('common.no') : t('experiments.rounds.finish')} loading={answering === refusal} disabled={answering !== null} onPress={() => onAnswer(refusal)} />
                        <RoundButton testID="experiment-continue" size="small" title={better ? t('common.yes') : t('experiments.resume')} loading={answering === 'continue'} disabled={answering !== null} onPress={() => onAnswer('continue')} />
                    </View>
                ) : null}
            </View>
        </View>
    );
}

/** The words keep this much before the buttons go below them. */
const WORDS_MINIMUM_PX = 230;
/** Across a wide page the answer stays near its question. */
const MAXIMUM_PX = 860;

const styles = StyleSheet.create((theme) => ({
    root: { width: '100%', maxWidth: MAXIMUM_PX, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, paddingVertical: theme.space.s8, paddingHorizontal: theme.space.s12, borderRadius: 12, backgroundColor: theme.colors.surface.inset },
    mark: { width: ICON_SIZE.md, alignItems: 'center' },
    body: { flex: 1, minWidth: 0, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s16, rowGap: theme.space.s8 },
    words: { flexGrow: 1, flexShrink: 1, flexBasis: WORDS_MINIMUM_PX, minWidth: 0 },
    buttons: { flexDirection: 'row', gap: theme.space.s8 },
    quiet: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
}));
